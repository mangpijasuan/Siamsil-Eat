import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, withTenant } from "../lib/db";
import { outbox } from "../lib/mailer";
import { ABANDONED_CHECKOUT_MINUTES, applyPaymentEvent, getOrderByToken, listOrderHistory, releaseAbandonedCheckouts } from "../lib/orders";
import { getProvider } from "../lib/payments/provider";
import type { FakeProvider } from "../lib/payments/fake";
import { POST as checkout } from "../app/api/r/[slug]/checkout/route";
import { POST as createPromo } from "../app/api/staff/promos/route";
import { PUT as putHours } from "../app/api/staff/hours/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

let a: Fixture;
let ownerToken: string;
let slug: string;
let provider: FakeProvider;

const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
const staffReq = (method: string, body?: unknown) =>
  new Request("http://localhost/x", { method, headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${ownerToken}` }, body: body === undefined ? undefined : JSON.stringify(body) });

async function cardOrder(promoCode?: string, ip = randomIp()) {
  const res = await checkout(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), "x-forwarded-for": ip },
      body: JSON.stringify({ items: [{ itemId: a.itemId, quantity: 2, optionIds: [] }], customer: { name: "Mai", phone: "918-555-0100" }, ...(promoCode ? { promoCode } : {}) }),
    }),
    { params: Promise.resolve({ slug }) },
  );
  const body = await res.json();
  const id = res.status === 201
    ? ((await asOwner((c) => c.query("select id from orders where restaurant_id = $1 and number = $2", [a.restaurantId, body.order.number]))).rows[0].id as string)
    : null;
  return { res, body, id };
}
const row = async (id: string) => (await asOwner((c) => c.query(
  `select o.status, o.expiry_retry_at, p.status as payment_status, p.client_secret, p.provider_payment_id
   from orders o left join payments p on p.order_id = o.id where o.id = $1`, [id]))).rows[0];
const uses = async (code: string) => (await asOwner((c) => c.query("select uses from promo_codes where restaurant_id = $1 and code = $2", [a.restaurantId, code]))).rows[0].uses as number;
const age = (id: string, minutes: number) => asOwner((c) => c.query("update orders set created_at = now() - make_interval(mins => $2) where id = $1", [id, minutes]));
async function newCode(code: string, maxUses: number | null) {
  expect((await createPromo(staffReq("POST", { code, kind: "percent", value: 10, maxUses }), {})).status).toBe(201);
}

beforeAll(async () => {
  a = await createFixture("abandoned");
  slug = (await asOwner((c) => c.query("select slug from restaurants where id = $1", [a.restaurantId]))).rows[0].slug;
  outbox.length = 0;
  await requestLogin(a.ownerEmail);
  ownerToken = (await consumeLoginToken(new URL(outbox[0].url).searchParams.get("token")!))!.sessionToken;
  const periods = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "23:45" }));
  expect((await putHours(staffReq("PUT", { periods }), {})).status).toBe(200);
  provider = (await getProvider()) as FakeProvider;
});
beforeEach(() => {
  provider.calls = [];
  provider.authorizedIds.clear();
  provider.failRelease = false;
});
afterAll(async () => {
  await deleteFixture(a);
  await pool.end();
});

describe("abandoned card checkouts", () => {
  it("are released after the window: the payment is cancelled, the promo use comes back and staff never see the order", async () => {
    await newCode("ABANDON1", 1);
    const order = await cardOrder("ABANDON1");
    expect(order.res.status).toBe(201);
    expect(await uses("ABANDON1")).toBe(1);
    expect((await cardOrder("ABANDON1")).res.status).toBe(422); // the only use is held by the unpaid checkout

    await age(order.id!, ABANDONED_CHECKOUT_MINUTES + 1);
    await releaseAbandonedCheckouts();
    const released = await row(order.id!);
    expect(released).toMatchObject({ status: "abandoned", payment_status: "canceled", client_secret: null });
    expect(provider.calls).toContainEqual({ action: "release", id: released.provider_payment_id });
    expect(await uses("ABANDON1")).toBe(0);
    expect((await cardOrder("ABANDON1")).res.status).toBe(201);

    // The guest's page says so; the staff order list leaves it out, as it does an unpaid checkout.
    expect((await getOrderByToken(order.body.orderToken)).status).toBe("abandoned");
    const history = await withTenant(a.restaurantId, (db) => listOrderHistory(db, { limit: 100 }));
    expect(history.orders.map((o: { id: string }) => o.id)).not.toContain(order.id);
  });

  it("are left alone inside the window", async () => {
    const order = await cardOrder();
    await age(order.id!, ABANDONED_CHECKOUT_MINUTES - 2);
    await releaseAbandonedCheckouts();
    expect((await row(order.id!)).status).toBe("pending_payment");
    expect(provider.calls.filter((c) => c.action === "release")).toEqual([]);
  });

  it("are not released when the card went through and only the webhook is late; the webhook still places the order", async () => {
    await newCode("LATEHOOK", 5);
    const order = await cardOrder("LATEHOOK");
    await age(order.id!, ABANDONED_CHECKOUT_MINUTES + 1);
    provider.authorizedIds.add((await row(order.id!)).provider_payment_id);
    await releaseAbandonedCheckouts();
    const held = await row(order.id!);
    expect(held.status).toBe("pending_payment");
    expect(new Date(held.expiry_retry_at).getTime()).toBeGreaterThan(Date.now() + 5 * 60_000); // not asked about again every minute
    expect(await uses("LATEHOOK")).toBe(1);
    const due = (await pool.query("select order_id from checkouts_abandoned($1, 100)", [ABANDONED_CHECKOUT_MINUTES])).rows.map((r) => r.order_id);
    expect(due).not.toContain(order.id);

    await applyPaymentEvent({
      eventId: `evt-${crypto.randomUUID()}`, type: "authorized", providerPaymentId: held.provider_payment_id,
      restaurantId: a.restaurantId, orderId: order.id, account: null,
    });
    expect(await row(order.id!)).toMatchObject({ status: "awaiting_acceptance", expiry_retry_at: null });
  });

  it("ignore a payment event that arrives after the checkout was released", async () => {
    const order = await cardOrder();
    await age(order.id!, ABANDONED_CHECKOUT_MINUTES + 1);
    await releaseAbandonedCheckouts();
    const released = await row(order.id!);
    expect(released.status).toBe("abandoned");
    const result = await applyPaymentEvent({
      eventId: `evt-${crypto.randomUUID()}`, type: "authorized", providerPaymentId: released.provider_payment_id,
      restaurantId: a.restaurantId, orderId: order.id, account: null,
    });
    expect(result).toBe("ignored");
    expect((await row(order.id!)).status).toBe("abandoned");
  });

  it("are tried again later, not lost, when the payment provider cannot be reached", async () => {
    const order = await cardOrder();
    await age(order.id!, ABANDONED_CHECKOUT_MINUTES + 1);
    provider.failRelease = true;
    await expect(releaseAbandonedCheckouts()).resolves.toBeGreaterThanOrEqual(0);
    const failed = await row(order.id!);
    expect(failed.status).toBe("pending_payment");
    // Held back for a while, not retried on the next minute's sweep.
    expect(new Date(failed.expiry_retry_at).getTime()).toBeGreaterThan(Date.now() + 5 * 60_000);
    provider.failRelease = false;
    await releaseAbandonedCheckouts();
    expect((await row(order.id!)).status).toBe("pending_payment");
    expect(provider.calls.filter((c) => c.action === "release")).toEqual([]);

    await asOwner((c) => c.query("update orders set expiry_retry_at = now() - interval '1 minute' where id = $1", [order.id]));
    await releaseAbandonedCheckouts();
    expect((await row(order.id!)).status).toBe("abandoned");
  });

  it("are released even when no payment was ever started for them", async () => {
    await newCode("NOPAY1", 5);
    const order = await cardOrder("NOPAY1");
    // As if the payment provider failed after the order was saved: the order exists, its payment does not.
    await asOwner((c) => c.query("delete from payments where order_id = $1", [order.id]));
    await age(order.id!, ABANDONED_CHECKOUT_MINUTES + 1);
    await releaseAbandonedCheckouts();
    expect((await row(order.id!)).status).toBe("abandoned");
    expect(await uses("NOPAY1")).toBe(0);
  });
});

describe("promo codes at checkout", () => {
  it("count wrong codes against the same limit as the quote", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 9; attempt++) statuses.push((await cardOrder(`NOPE${attempt}`, ip)).res.status);
    expect(statuses.slice(0, 8)).toEqual(Array(8).fill(422));
    expect(statuses[8]).toBe(429);
  });
});
