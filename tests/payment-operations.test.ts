import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, poolSize } from "../lib/db";
import { HttpError } from "../lib/http";
import { outbox } from "../lib/mailer";
import { ABANDONED_CHECKOUT_MINUTES, PAYMENT_OPERATION_STALE_MS, applyPaymentEvent, releaseAbandonedCheckouts } from "../lib/orders";
import { getProvider } from "../lib/payments/provider";
import type { FakeProvider } from "../lib/payments/fake";
import { POST as checkout } from "../app/api/r/[slug]/checkout/route";
import { POST as accept } from "../app/api/staff/orders/[id]/accept/route";
import { POST as decline } from "../app/api/staff/orders/[id]/decline/route";
import { POST as cancelOrder } from "../app/api/staff/orders/[id]/cancel/route";
import { POST as markReady } from "../app/api/staff/orders/[id]/ready/route";
import { PUT as putHours } from "../app/api/staff/hours/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

// Payment provider calls must not run while a database transaction holds the order's row lock (or any connection):
// a slow provider would otherwise tie up the pool for every restaurant. These tests look at the database while the
// fake provider's call is in flight.

let a: Fixture;
let slug: string;
let ownerToken: string;
let provider: FakeProvider;

const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const staffReq = (body: unknown = {}) =>
  new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${ownerToken}` }, body: JSON.stringify(body) });
const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

async function startCheckout(key = crypto.randomUUID()) {
  const res = await checkout(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key, "x-forwarded-for": randomIp() },
      body: JSON.stringify({ items: [{ itemId: a.itemId, quantity: 2, optionIds: [] }], customer: { name: "Mai", phone: "918-555-0100" } }),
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
  `select o.status, o.payment_operation, o.payment_operation_at, p.status as payment_status, p.provider_payment_id, p.refund_status
   from orders o left join payments p on p.order_id = o.id where o.id = $1`, [id]))).rows[0];
async function paymentEvent(id: string, type: "authorized" | "captured" | "canceled", eventId = `evt-${crypto.randomUUID()}`) {
  return applyPaymentEvent({
    eventId, type, providerPaymentId: (await row(id)).provider_payment_id,
    restaurantId: a.restaurantId, orderId: id, account: null,
  });
}
/** A card order that the card form authorized, waiting for the kitchen. */
async function waitingOrder() {
  const order = await startCheckout();
  expect(order.res.status).toBe(201);
  await paymentEvent(order.id!, "authorized");
  return order.id!;
}
/** Proves no transaction holds the order's row lock right now: another connection can lock it without waiting. */
const rowIsUnlocked = (id: string) => asOwner((c) => c.query("select id from orders where id = $1 for update nowait", [id]));

beforeAll(async () => {
  a = await createFixture("payops");
  slug = (await asOwner((c) => c.query("select slug from restaurants where id = $1", [a.restaurantId]))).rows[0].slug;
  outbox.length = 0;
  await requestLogin(a.ownerEmail);
  ownerToken = (await consumeLoginToken(new URL(outbox[0].url).searchParams.get("token")!))!.sessionToken;
  const periods = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "23:45" }));
  const hours = new Request("http://localhost/x", { method: "PUT", headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${ownerToken}` }, body: JSON.stringify({ periods }) });
  expect((await putHours(hours, {})).status).toBe(200);
  provider = (await getProvider()) as FakeProvider;
});
beforeEach(() => {
  provider.calls = [];
  provider.during = null;
  provider.failCapture = false;
  provider.failRefund = false;
  provider.failRelease = false;
});
afterAll(async () => {
  await deleteFixture(a);
  await pool.end();
});

describe("the payment provider is called with no lock held", () => {
  it("when a checkout starts its card payment", async () => {
    let checked = false;
    provider.during = async (action) => {
      if (action !== "authorize") return;
      const pending = await asOwner((c) => c.query("select id from orders where restaurant_id = $1 and status = 'pending_payment' order by created_at desc limit 1", [a.restaurantId]));
      await rowIsUnlocked(pending.rows[0].id);
      checked = true;
    };
    expect((await startCheckout()).res.status).toBe(201);
    expect(checked).toBe(true);
  });

  it("when the kitchen accepts: other actions wait their turn and webhooks are asked to retry", async () => {
    const id = await waitingOrder();
    const deferredEventId = `evt-${crypto.randomUUID()}`;
    let during: Record<string, unknown> = {};
    provider.during = async (action) => {
      if (action !== "capture") return;
      await rowIsUnlocked(id);
      const declined = await decline(staffReq(), idCtx(id));
      const event = await paymentEvent(id, "captured", deferredEventId).catch((error: unknown) => error);
      during = { order: await row(id), declineStatus: declined.status, decline: await declined.json(), event };
    };
    const res = await accept(staffReq({ prepMinutes: 10 }), idCtx(id));
    expect(res.status).toBe(200);
    expect(during.order).toMatchObject({ status: "awaiting_acceptance", payment_operation: "capture" });
    expect(during.declineStatus).toBe(409);
    expect(during.decline).toEqual({ error: "This order's payment is being updated. Try again in a moment." });
    expect(during.event).toBeInstanceOf(HttpError);
    expect((during.event as HttpError).status).toBe(503);
    expect(await row(id)).toMatchObject({ status: "accepted", payment_status: "captured", payment_operation: null, payment_operation_at: null });
    // The deferred webhook, retried by the provider later with the same event id, is processed and changes nothing.
    expect(await paymentEvent(id, "captured", deferredEventId)).toBe("applied");
    expect(await row(id)).toMatchObject({ status: "accepted", payment_status: "captured" });
  });

  it("when the kitchen declines", async () => {
    const id = await waitingOrder();
    let checked = false;
    provider.during = async (action) => {
      if (action !== "cancel") return;
      await rowIsUnlocked(id);
      checked = true;
    };
    expect((await decline(staffReq(), idCtx(id))).status).toBe(200);
    expect(checked).toBe(true);
    expect(await row(id)).toMatchObject({ status: "declined", payment_status: "canceled", payment_operation: null });
  });

  it("when an owner cancels and refunds", async () => {
    const id = await waitingOrder();
    expect((await accept(staffReq({ prepMinutes: 10 }), idCtx(id))).status).toBe(200);
    let checked = false;
    provider.during = async (action) => {
      if (action !== "refund") return;
      await rowIsUnlocked(id);
      expect((await row(id)).payment_operation).toBe("refund");
      checked = true;
    };
    const res = await cancelOrder(staffReq(), idCtx(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "cancelled", refundStatus: "succeeded" });
    expect(checked).toBe(true);
    expect(await row(id)).toMatchObject({ status: "cancelled", payment_status: "refunded", refund_status: "succeeded", payment_operation: null });
  });

  it("while a refund is in flight, the kitchen cannot move the order along", async () => {
    const id = await waitingOrder();
    expect((await accept(staffReq({ prepMinutes: 10 }), idCtx(id))).status).toBe(200);
    let readyStatus = 0;
    provider.during = async (action) => {
      if (action !== "refund") return;
      readyStatus = (await markReady(staffReq(), idCtx(id))).status;
    };
    expect((await cancelOrder(staffReq(), idCtx(id))).status).toBe(200);
    expect(readyStatus).toBe(409);
    expect(await row(id)).toMatchObject({ status: "cancelled", refund_status: "succeeded" });
  });

  it("when an abandoned checkout is released", async () => {
    const order = await startCheckout();
    await asOwner((c) => c.query("update orders set created_at = now() - make_interval(mins => $2) where id = $1", [order.id, ABANDONED_CHECKOUT_MINUTES + 1]));
    let checked = false;
    provider.during = async (action) => {
      if (action !== "release") return;
      await rowIsUnlocked(order.id!);
      checked = true;
    };
    await releaseAbandonedCheckouts();
    expect(checked).toBe(true);
    expect(await row(order.id!)).toMatchObject({ status: "abandoned", payment_status: "canceled", payment_operation: null });
  });
});

describe("a payment step that does not finish", () => {
  it("is given up when the provider fails, so the action can be tried again at once", async () => {
    const id = await waitingOrder();
    provider.failCapture = true;
    expect((await accept(staffReq(), idCtx(id))).status).toBe(502);
    expect(await row(id)).toMatchObject({ status: "awaiting_acceptance", payment_operation: null });
    provider.failCapture = false;
    expect((await accept(staffReq(), idCtx(id))).status).toBe(200);

    const refunded = await waitingOrder();
    expect((await accept(staffReq(), idCtx(refunded))).status).toBe(200);
    provider.failRefund = true;
    expect((await cancelOrder(staffReq(), idCtx(refunded))).status).toBe(502);
    expect(await row(refunded)).toMatchObject({ status: "accepted", payment_operation: null });
  });

  it("holds the order while fresh, and is taken over once stale, as after a crash", async () => {
    const id = await waitingOrder();
    await asOwner((c) => c.query("update orders set payment_operation = 'capture', payment_operation_at = now() where id = $1", [id]));
    expect((await accept(staffReq(), idCtx(id))).status).toBe(409);

    await asOwner((c) => c.query("update orders set payment_operation_at = now() - make_interval(secs => $2) where id = $1", [id, PAYMENT_OPERATION_STALE_MS / 1000 + 1]));
    expect((await accept(staffReq(), idCtx(id))).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: "accepted", payment_operation: null });
  });
});

describe("a claim taken over while its provider call was in flight", () => {
  it("is left to the request that took it over", async () => {
    const id = await waitingOrder();
    const takenOverAt = new Date(Date.now() + 1000);
    provider.during = async (action) => {
      if (action !== "capture") return;
      // As if this request stalled past the stale limit and another request claimed the step afresh.
      await asOwner((c) => c.query("update orders set payment_operation_at = $2 where id = $1", [id, takenOverAt]));
    };
    const res = await accept(staffReq({ prepMinutes: 10 }), idCtx(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "awaiting_acceptance" });
    const after = await row(id);
    expect(after).toMatchObject({ status: "awaiting_acceptance", payment_operation: "capture" });
    expect(new Date(after.payment_operation_at).getTime()).toBe(takenOverAt.getTime());
  });
});

describe("a checkout released by the abandoned sweep while its payment was being started", () => {
  it("gets no payment, and the payment the provider started is released", async () => {
    let swept = false;
    provider.during = async (action) => {
      if (action !== "authorize" || swept) return;
      swept = true;
      const pending = await asOwner((c) => c.query("select id from orders where restaurant_id = $1 and status = 'pending_payment' order by created_at desc limit 1", [a.restaurantId]));
      await asOwner((c) => c.query("update orders set created_at = now() - make_interval(mins => $2) where id = $1", [pending.rows[0].id, ABANDONED_CHECKOUT_MINUTES + 1]));
      await releaseAbandonedCheckouts();
    };
    const order = await startCheckout();
    expect(order.res.status).toBe(201);
    expect(order.body.payment).toBeNull();
    expect(order.body.order.status).toBe("abandoned");
    const count = await asOwner((c) => c.query("select count(*)::int as n from payments where order_id = $1", [order.id]));
    expect(count.rows[0].n).toBe(0);
    expect(provider.calls.filter((c) => c.action === "release")).toHaveLength(1);
  });
});

describe("a checkout whose first payment request is refused", () => {
  it("asks the provider once more before giving up", async () => {
    let attempts = 0;
    provider.during = async (action) => {
      if (action !== "authorize") return;
      attempts += 1;
      if (attempts === 1) throw new Error("idempotency key in use");
    };
    const order = await startCheckout();
    expect(order.res.status).toBe(201);
    expect(attempts).toBe(2);
    expect(order.body.payment.clientSecret).toBeTruthy();
  });
});

describe("two checkout requests with the same key at once", () => {
  it("share one order and one payment", async () => {
    const key = crypto.randomUUID();
    const [first, second] = await Promise.all([startCheckout(key), startCheckout(key)]);
    expect([first.res.status, second.res.status]).toEqual([201, 201]);
    expect(first.id).toBe(second.id);
    const count = await asOwner((c) => c.query("select count(*)::int as n from payments where order_id = $1", [first.id]));
    expect(count.rows[0].n).toBe(1);
  });
});

describe("pool size", () => {
  it("comes from DB_POOL_MAX within 1 to 100, and is 10 otherwise", () => {
    expect(poolSize(undefined)).toBe(10);
    expect(poolSize("25")).toBe(25);
    for (const bad of ["0", "101", "abc", "2.5", ""]) expect(poolSize(bad)).toBe(10);
  });
});
