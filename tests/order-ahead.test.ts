import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool } from "../lib/db";
import { zonedParts } from "../lib/hours";
import { outbox } from "../lib/mailer";
import { expireStaleOrders } from "../lib/orders";
import { getProvider } from "../lib/payments/provider";
import type { FakeProvider } from "../lib/payments/fake";
import { GET as menu } from "../app/api/r/[slug]/menu/route";
import { GET as pickupTimes } from "../app/api/r/[slug]/pickup-slots/route";
import { POST as checkout } from "../app/api/r/[slug]/checkout/route";
import { GET as orderStatus } from "../app/api/orders/[token]/route";
import { POST as webhook } from "../app/api/webhooks/stripe/route";
import { PUT as putHours } from "../app/api/staff/hours/route";
import { GET as listOrders } from "../app/api/staff/orders/route";
import { POST as accept } from "../app/api/staff/orders/[id]/accept/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

// Order-ahead: the storefront sells tomorrow's (or tonight's) pickup while nobody is in the kitchen. The test restaurant is
// always at about midday (see middayZone), so hours of 18:00 to 22:00 make it closed now and open later today.

let a: Fixture;
let slug: string;
let timezone: string;
let token: string;
let provider: FakeProvider;
let n = 0;

const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) }) as { params: Promise<never> };
const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/test", {
    method,
    headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${token}`, "x-forwarded-for": `10.9.${n++ % 250}.1`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const open = async (opens: string, closes: string) => {
  const periods = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens, closes }));
  expect((await putHours(req("PUT", { periods }), ctx({}))).status).toBe(200);
};
async function paidOrder(pickupTime?: string, beforePaying?: () => Promise<void>) {
  const res = await checkout(
    req("POST", { items: [{ itemId: a.itemId, quantity: 1 }], customer: { name: "Mai", phone: "918-555-0100" }, pickupTime }, { "idempotency-key": crypto.randomUUID() }),
    ctx({ slug }),
  );
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(201);
  await beforePaying?.();
  const { rows: [row] } = await asOwner((c) => c.query(
    "select o.id, p.provider_payment_id as pi from orders o join payments p on p.order_id = o.id where o.restaurant_id = $1 and o.number = $2", [a.restaurantId, body.order.number]));
  const paid = await webhook(
    req("POST", { eventId: `evt-${crypto.randomUUID()}`, type: "authorized", providerPaymentId: row.pi, restaurantId: a.restaurantId, orderId: row.id, account: null }), ctx({}));
  expect(await paid.json()).toMatchObject({ result: "applied" });
  return { id: row.id as string, token: body.orderToken as string };
}
const rowOf = async (id: string) => (await asOwner((c) => c.query("select status, accept_deadline from orders where id = $1", [id]))).rows[0];
const guestSees = async (orderToken: string) => (await orderStatus(req("GET"), ctx({ token: orderToken }))).json();
const kitchenSees = async (id: string) =>
  ((await (await listOrders(req("GET"), ctx({}))).json()).orders as { id: string; opensAt: string | null; acceptDeadline: string }[]).find((o) => o.id === id);
const local = (d: Date | string) => { const p = zonedParts(new Date(d), timezone); return `${p.hour}:${String(p.minute).padStart(2, "0")}`; };

beforeAll(async () => {
  a = await createFixture("order-ahead");
  ({ slug, timezone } = (await asOwner((c) => c.query("select slug, timezone from restaurants where id = $1", [a.restaurantId]))).rows[0]);
  outbox.length = 0;
  await requestLogin(a.ownerEmail);
  token = (await consumeLoginToken(new URL(outbox[0].url).searchParams.get("token")!))!.sessionToken;
  provider = (await getProvider()) as FakeProvider;
});

afterAll(async () => {
  await deleteFixture(a);
  await pool.end();
});

describe("an order placed while the restaurant is closed", () => {
  it("waits until 15 minutes after opening, is not expired by the worker, and can be accepted", async () => {
    await open("18:00", "22:00");
    const store = await (await menu(req("GET"), ctx({ slug }))).json();
    expect(store.restaurant.openNow).toBe(false);
    expect(local(store.restaurant.opensAt)).toBe("18:00");

    const { slots } = await (await pickupTimes(req("GET"), ctx({ slug }))).json();
    const order = await paidOrder(slots[2]);
    const row = await rowOf(order.id);
    expect(row.status).toBe("awaiting_acceptance");
    expect(local(row.accept_deadline)).toBe("18:15");
    expect(row.accept_deadline.getTime() - Date.now()).toBeGreaterThan(60 * 60_000);

    // The bug: five minutes later the worker cancelled it, in an empty kitchen. Now it leaves the hold alone.
    provider.calls = [];
    await expireStaleOrders();
    expect((await rowOf(order.id)).status).toBe("awaiting_acceptance");
    expect(provider.calls).toEqual([]);

    // Both sides are told when it will be answered.
    expect(local((await guestSees(order.token)).opensAt)).toBe("18:00");
    const ticket = (await kitchenSees(order.id))!;
    expect([local(ticket.opensAt!), local(ticket.acceptDeadline)]).toEqual(["18:00", "18:15"]);

    // Someone in early may accept before opening. The guest's chosen pickup time stands.
    expect((await accept(req("POST", { prepMinutes: 15 }), ctx({ id: order.id }))).status).toBe(200);
    const seen = await guestSees(order.token);
    expect(seen).toMatchObject({ status: "accepted", opensAt: null, pickupAt: slots[2] });
  });

  it("is still released if nobody answers after the opening", async () => {
    await open("18:00", "22:00");
    const { slots } = await (await pickupTimes(req("GET"), ctx({ slug }))).json();
    const order = await paidOrder(slots[0]);
    await asOwner((c) => c.query("update orders set accept_deadline = now() - interval '1 minute' where id = $1", [order.id]));
    await expireStaleOrders();
    expect((await rowOf(order.id)).status).toBe("expired");
  });
});

describe("the usual five minutes", () => {
  const fiveMinutes = async (id: string) => {
    const left = (await rowOf(id)).accept_deadline.getTime() - Date.now();
    expect(left).toBeGreaterThan(4 * 60_000);
    expect(left).toBeLessThanOrEqual(5 * 60_000);
  };

  it("apply while the restaurant is open, with nothing said about opening", async () => {
    await open("00:00", "23:45");
    const order = await paidOrder();
    await fiveMinutes(order.id);
    expect((await guestSees(order.token)).opensAt).toBeNull();
    expect((await kitchenSees(order.id))!.opensAt).toBeNull();
    expect((await (await menu(req("GET"), ctx({ slug }))).json()).restaurant.opensAt).toBeNull();
  });

  it("apply to an order for right now whose card clears after closing, so its hold is not kept overnight", async () => {
    await open("00:00", "23:45");
    const order = await paidOrder(undefined, () => open("18:00", "22:00"));
    await fiveMinutes(order.id);
    expect((await guestSees(order.token)).opensAt).toBeNull();
  });
});
