import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, withTenant } from "../lib/db";
import type Stripe from "stripe";
import { outbox } from "../lib/mailer";
import { getProvider, resetProviderForTests } from "../lib/payments/provider";
import type { FakeProvider } from "../lib/payments/fake";
import { StripeProvider } from "../lib/payments/stripe";
import { REVIVE_WINDOW_MS, applyPaymentEvent, expireStaleOrders, listOrderHistory, recoverPendingPayments, reconcilePendingRefunds } from "../lib/orders";
import { buildReport } from "../lib/reports";
import { POST as checkout } from "../app/api/r/[slug]/checkout/route";
import { GET as orderStatus } from "../app/api/orders/[token]/route";
import { POST as webhook } from "../app/api/webhooks/stripe/route";
import { POST as accept } from "../app/api/staff/orders/[id]/accept/route";
import { POST as decline } from "../app/api/staff/orders/[id]/decline/route";
import { GET as listOrders } from "../app/api/staff/orders/route";
import { POST as ready } from "../app/api/staff/orders/[id]/ready/route";
import { POST as complete } from "../app/api/staff/orders/[id]/complete/route";
import { POST as cancelOrder } from "../app/api/staff/orders/[id]/cancel/route";
import { PUT as putHours } from "../app/api/staff/hours/route";
import { POST as cron } from "../app/api/internal/expire-orders/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

let a: Fixture;
let b: Fixture;
let slugA: string;
let ownerToken: string;
let provider: FakeProvider;

async function signIn(email: string) {
  outbox.length = 0;
  await requestLogin(email);
  const token = new URL(outbox[0].url).searchParams.get("token")!;
  return (await consumeLoginToken(token))!.sessionToken;
}

const slugCtx = (slug: string) => ({ params: Promise.resolve({ slug }) });
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, opts: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}) =>
  new Request("http://localhost/test", {
    method,
    headers: {
      "content-type": "application/json",
      ...(opts.token ? { cookie: `${SESSION_COOKIE}=${opts.token}` } : {}),
      ...opts.headers,
    },
    body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
  });

const customer = { name: "Mai", phone: "918-555-0100" };
let keyCounter = 0;
const newKey = () => `test-key-${Date.now()}-${keyCounter++}`;

async function placeOrder(f: Fixture = a, slug = slugA, quantity = 2, key = newKey()) {
  const res = await checkout(
    req("POST", { body: { items: [{ itemId: f.itemId, quantity }], customer, pickupTime: undefined }, headers: { "idempotency-key": key, "x-forwarded-for": `10.${keyCounter++ % 250}.0.1` } }),
    slugCtx(slug),
  );
  return { res, key, body: await res.json() };
}

/** Pretends the card form succeeded and the provider told us so. */
async function authorize(orderId: string, restaurantId: string, type: "authorized" | "failed" | "canceled" | "captured" = "authorized") {
  const pay = await asOwner((c) => c.query("select provider_payment_id from payments where order_id = $1", [orderId]));
  return webhook(
    req("POST", {
      body: {
        eventId: `evt-${crypto.randomUUID()}`,
        type,
        providerPaymentId: pay.rows[0].provider_payment_id,
        restaurantId,
        orderId,
        account: null,
      },
    }),
    slugCtx(""),
  );
}

const orderIdFor = async (number: number, restaurantId: string) =>
  (await asOwner((c) => c.query("select id from orders where restaurant_id = $1 and number = $2", [restaurantId, number]))).rows[0].id as string;

beforeAll(async () => {
  a = await createFixture("orders-a");
  b = await createFixture("orders-b");
  slugA = (await asOwner((c) => c.query("select slug from restaurants where id = $1", [a.restaurantId]))).rows[0].slug;
  await asOwner((c) => c.query("update restaurants set tax_rate_bps = 875 where id = $1", [a.restaurantId]));
  ownerToken = await signIn(a.ownerEmail);
  provider = (await getProvider()) as FakeProvider;
  const periods = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "23:45" }));
  expect((await putHours(req("PUT", { token: ownerToken, body: { periods } }), slugCtx(""))).status).toBe(200);
});

beforeEach(() => {
  provider.calls = [];
  provider.failCapture = false;
  provider.failRefund = false;
  provider.failRetrieve = false;
  provider.failCancel = false;
  provider.lookups = 0;
  provider.beforeRetrieve = undefined;
  provider.beforeCancel = undefined;
});

afterAll(async () => {
  await deleteFixture(a);
  await deleteFixture(b);
  await pool.end();
});


// A card can be held at the provider while the webhook that tells us never arrives (the endpoint was disabled, or the
// app was down for longer than the provider keeps retrying). The order then waits in pending_payment, invisible to the
// kitchen and the Orders list. These tests drive the worker's recovery with the fake provider and no webhook.

const total = async (orderId: string) => (await asOwner((c) => c.query("select amount_cents from payments where order_id = $1", [orderId]))).rows[0].amount_cents as number;
const intentOf = async (orderId: string) => (await asOwner((c) => c.query("select provider_payment_id from payments where order_id = $1", [orderId]))).rows[0].provider_payment_id as string;
const rowOf = async (orderId: string) => (await asOwner((c) => c.query(
  "select o.status, p.status as pay, o.accept_deadline, p.authorization_checked_at from orders o join payments p on p.order_id = o.id where o.id = $1", [orderId],
))).rows[0];
const ageOrder = (orderId: string, minutes: number) =>
  asOwner((c) => c.query("update orders set created_at = now() - make_interval(mins => $2) where id = $1", [orderId, minutes]));
const forgetLookup = (orderId: string) =>
  asOwner((c) => c.query("update payments set authorization_checked_at = null where order_id = $1", [orderId]));
const heldAtProvider = async (orderId: string, cents?: number) =>
  provider.states.set(await intentOf(orderId), { status: "authorized", amountCents: cents ?? (await total(orderId)) });
const inKitchen = async (orderId: string) =>
  ((await (await listOrders(req("GET", { token: ownerToken }), slugCtx(""))).json()).orders as { id: string }[]).some((o) => o.id === orderId);
const missedWebhook = async (minutesOld: number, held = true) => {
  const { body } = await placeOrder();
  const id = await orderIdFor(body.order.number, a.restaurantId);
  await ageOrder(id, minutesOld);
  if (held) await heldAtProvider(id);
  return { id, token: body.orderToken as string };
};
const sweep = () => recoverPendingPayments(50);
const cancelsFor = async (orderId: string) => { const pi = await intentOf(orderId); return provider.calls.filter((c) => c.action === "cancel" && c.id === pi).length; };

describe("a payment whose authorization webhook never arrived", () => {
  it("is left alone while the normal webhook may still be on its way", async () => {
    const { id } = await missedWebhook(1);
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    expect(provider.lookups).toBe(0);
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment", pay: "requires_payment" });
  });

  it("reaches the kitchen when the hold is found shortly after the order, and can be accepted", async () => {
    const { id, token } = await missedWebhook(3);
    const before = Date.now();
    expect(await sweep()).toMatchObject({ recovered: 1, released: 0 });
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "awaiting_acceptance", pay: "authorized" });
    // The kitchen gets the usual five minutes from now, not from when the guest ordered.
    expect(row.accept_deadline.getTime() - before).toBeGreaterThan(4 * 60_000);
    expect(row.accept_deadline.getTime() - before).toBeLessThanOrEqual(5 * 60_000 + 5_000);
    expect(await inKitchen(id)).toBe(true);
    const status = await (await orderStatus(req("GET"), { params: Promise.resolve({ token }) })).json();
    expect(status.status).toBe("awaiting_acceptance");

    expect((await accept(req("POST", { token: ownerToken }), idCtx(id))).status).toBe(200);
    expect(provider.calls.filter((c) => c.action === "capture")).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ status: "accepted", pay: "captured" });
  });

  it("is recovered once however often the sweep runs, and a late webhook then changes nothing", async () => {
    const { id } = await missedWebhook(4);
    expect(await sweep()).toMatchObject({ recovered: 1 });
    const first = await rowOf(id);
    await forgetLookup(id);
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    // The real webhook finally arrives: answered, but the order and its deadline are as they were.
    expect(await (await authorize(id, a.restaurantId)).json()).toMatchObject({ result: "applied" });
    const after = await rowOf(id);
    expect(after).toMatchObject({ status: "awaiting_acceptance", pay: "authorized" });
    expect(after.accept_deadline.getTime()).toBe(first.accept_deadline.getTime());
    const pi = await intentOf(id);
    const events = await asOwner((c) => c.query("select count(*)::int as n from webhook_events where event_id like $1", [`recovery:${pi}:%`]));
    expect(events.rows[0].n).toBe(1);
  });

  it("is recovered once when two sweeps run at the same moment", async () => {
    const { id } = await missedWebhook(4);
    const [one, two] = await Promise.all([sweep(), sweep()]);
    expect(one.recovered + two.recovered).toBeLessThanOrEqual(1);
    expect(await rowOf(id)).toMatchObject({ status: "awaiting_acceptance", pay: "authorized" });
  });

  it("has its hold released, not sent to the kitchen, when it is too old to honor", async () => {
    const { id, token } = await missedWebhook(Math.ceil(REVIVE_WINDOW_MS / 60_000) + 20);
    expect(await sweep()).toMatchObject({ recovered: 0, released: 1 });
    expect(await cancelsFor(id)).toBe(1);
    expect(await rowOf(id)).toMatchObject({ status: "cancelled", pay: "canceled" });
    expect(await inKitchen(id)).toBe(false);
    const status = await (await orderStatus(req("GET"), { params: Promise.resolve({ token }) })).json();
    expect(status.status).toBe("cancelled");
    expect(provider.calls.some((c) => c.action === "capture")).toBe(false);
  });

  it("stays cancelled if the authorization webhook arrives after the hold was released", async () => {
    const { id } = await missedWebhook(40);
    await sweep();
    // Refused, not applied: the payment is already released, so the late event cannot bring the order back.
    expect(await (await authorize(id, a.restaurantId)).json()).toMatchObject({ result: "ignored" });
    expect(await rowOf(id)).toMatchObject({ status: "cancelled", pay: "canceled" });
    expect(await inKitchen(id)).toBe(false);
    expect(await cancelsFor(id)).toBe(1);
  });

  it("gives the promo code's use back when its hold is released", async () => {
    const code = `RECOV${Date.now() % 100000}`;
    await asOwner((c) => c.query(
      "insert into promo_codes (restaurant_id, code, kind, value, max_uses) values ($1, $2, 'percent', 10, 5)", [a.restaurantId, code],
    ));
    const used = async () => (await asOwner((c) => c.query("select uses from promo_codes where restaurant_id = $1 and code = $2", [a.restaurantId, code]))).rows[0].uses as number;
    const res = await checkout(
      req("POST", { body: { items: [{ itemId: a.itemId, quantity: 2 }], customer, promoCode: code }, headers: { "idempotency-key": newKey(), "x-forwarded-for": "10.9.9.9" } }),
      slugCtx(slugA),
    );
    const body = await res.json();
    const id = await orderIdFor(body.order.number, a.restaurantId);
    expect(await used()).toBe(1);
    await ageOrder(id, 45);
    await heldAtProvider(id);
    await sweep();
    expect(await rowOf(id)).toMatchObject({ status: "cancelled" });
    expect(await used()).toBe(0);
  });

  it("is left alone, and looked at again later, while the guest has not finished paying", async () => {
    const { id } = await missedWebhook(3, false);
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    expect(provider.lookups).toBe(1);
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment", pay: "requires_payment" });
    // Not asked again for a minute...
    await sweep();
    expect(provider.lookups).toBe(1);
    // ...then asked again, and picked up as soon as the hold appears.
    await forgetLookup(id);
    await heldAtProvider(id);
    expect(await sweep()).toMatchObject({ recovered: 1 });
    expect(provider.lookups).toBe(2);
  });

  it("follows the provider when the payment was captured or canceled somewhere else", async () => {
    const captured = await missedWebhook(3, false);
    provider.states.set(await intentOf(captured.id), { status: "captured", amountCents: await total(captured.id) });
    const canceled = await missedWebhook(3, false);
    provider.states.set(await intentOf(canceled.id), { status: "canceled", amountCents: 0 });
    expect(await sweep()).toMatchObject({ reconciled: 2 });
    expect(await rowOf(captured.id)).toMatchObject({ status: "accepted", pay: "captured" });
    expect(await rowOf(canceled.id)).toMatchObject({ status: "cancelled", pay: "canceled" });
  });

  it("changes nothing when the provider cannot be asked, and tries again after a minute", async () => {
    const { id } = await missedWebhook(3);
    provider.failRetrieve = true;
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment", pay: "requires_payment" });
    expect((await rowOf(id)).authorization_checked_at).not.toBeNull();
    provider.failRetrieve = false;
    await sweep();
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment" }); // still inside its minute
    await forgetLookup(id);
    expect(await sweep()).toMatchObject({ recovered: 1 });
  });

  it("leaves a hold alone when its amount does not match the order", async () => {
    const { id } = await missedWebhook(3, false);
    await heldAtProvider(id, (await total(id)) + 1);
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment", pay: "requires_payment" });
    expect(provider.calls.some((c) => c.action === "cancel")).toBe(false);
  });

  it("keeps the order and tries the release again when the provider refuses to release the hold", async () => {
    const { id } = await missedWebhook(40);
    provider.failCancel = true;
    expect(await sweep()).toMatchObject({ released: 0 });
    expect(await rowOf(id)).toMatchObject({ status: "pending_payment", pay: "requires_payment" });
    provider.failCancel = false;
    await forgetLookup(id);
    expect(await sweep()).toMatchObject({ released: 1 });
    expect(await rowOf(id)).toMatchObject({ status: "cancelled", pay: "canceled" });
  });

  it("leaves the hold with the kitchen when the real webhook lands while the provider is being asked", async () => {
    const { id } = await missedWebhook(40);
    // The webhook arrives and is fully applied after recovery decided to look, before it decides what to do.
    provider.beforeRetrieve = async () => { await authorize(id, a.restaurantId); };
    expect(await sweep()).toMatchObject({ recovered: 0, released: 0 });
    expect(await cancelsFor(id)).toBe(0);
    expect(await rowOf(id)).toMatchObject({ status: "awaiting_acceptance", pay: "authorized" });
    expect(await inKitchen(id)).toBe(true);
    expect((await accept(req("POST", { token: ownerToken }), idCtx(id))).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ status: "accepted", pay: "captured" });
  });

  it("asks a webhook that lands in the middle of a release to retry, and the retry finds the order already cancelled", async () => {
    const { id } = await missedWebhook(40);
    let late: Response | undefined;
    provider.beforeCancel = async () => {
      // The release has claimed the order's payment step and is calling the provider with no lock held.
      late = await authorize(id, a.restaurantId);
    };
    expect(await sweep()).toMatchObject({ released: 1 });
    expect(late!.status).toBe(503);
    // Stripe retries the event; by then the hold is released and the order cancelled.
    expect(await (await authorize(id, a.restaurantId)).json()).toMatchObject({ result: "ignored" });
    expect(await rowOf(id)).toMatchObject({ status: "cancelled", pay: "canceled" });
    expect(await cancelsFor(id)).toBe(1);
    expect(await inKitchen(id)).toBe(false);
  });

  it("is run by the worker, which reports what it did", async () => {
    const { id } = await missedWebhook(3);
    const run = await cron(req("POST", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), slugCtx(""));
    expect(run.status).toBe(200);
    expect((await run.json()).payments).toMatchObject({ recovered: expect.any(Number), released: expect.any(Number) });
    expect(await rowOf(id)).toMatchObject({ status: "awaiting_acceptance" });
  });

  it("reads Stripe's payment states into ours", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    try {
      const stripe = new StripeProvider("sk_test_fixture");
      const retrieve = vi.spyOn(stripe["stripe"].paymentIntents, "retrieve");
      const ask = async (fields: Record<string, unknown>) => {
        retrieve.mockResolvedValueOnce(fields as unknown as Stripe.Response<Stripe.PaymentIntent>);
        return stripe.retrieveAuthorization("pi_x", "acct_x");
      };
      expect(await ask({ status: "requires_capture", amount_capturable: 1314 })).toEqual({ status: "authorized", amountCents: 1314 });
      expect(await ask({ status: "succeeded", amount_received: 1314 })).toEqual({ status: "captured", amountCents: 1314 });
      expect(await ask({ status: "canceled" })).toEqual({ status: "canceled", amountCents: 0 });
      expect(await ask({ status: "processing" })).toEqual({ status: "processing", amountCents: 0 });
      expect(await ask({ status: "requires_payment_method" })).toEqual({ status: "unpaid", amountCents: 0 });
      expect(await ask({ status: "requires_action" })).toEqual({ status: "unpaid", amountCents: 0 });
      expect(retrieve).toHaveBeenCalledWith("pi_x", undefined, { stripeAccount: "acct_x" });
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });
});
