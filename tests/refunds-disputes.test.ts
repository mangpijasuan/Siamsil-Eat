import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, withTenant } from "../lib/db";
import { log } from "../lib/log";
import { outbox } from "../lib/mailer";
import { getProvider, resetProviderForTests } from "../lib/payments/provider";
import type { FakeProvider } from "../lib/payments/fake";
import type { StripeProvider } from "../lib/payments/stripe";
import { applyPaymentEvent } from "../lib/orders";
import { buildReport } from "../lib/reports";
import { POST as checkout } from "../app/api/r/[slug]/checkout/route";
import { POST as webhook } from "../app/api/webhooks/stripe/route";
import { POST as accept } from "../app/api/staff/orders/[id]/accept/route";
import { POST as ready } from "../app/api/staff/orders/[id]/ready/route";
import { POST as complete } from "../app/api/staff/orders/[id]/complete/route";
import { POST as cancelOrder } from "../app/api/staff/orders/[id]/cancel/route";
import { PUT as putHours } from "../app/api/staff/hours/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

// Refunds and disputes are recorded as they happened at Stripe, so reports match it: a partial Dashboard refund is
// counted for its amount, a refund that kept Siamsil's fee keeps it in the numbers, and a dispute is recorded and
// raises an alert at once.

let a: Fixture;
let slug: string;
let ownerToken: string;
let counter = 0;
const ACCOUNT = "acct_refunds_fixture";
const SECRET = "whsec_refunds_fixture";

const ctx = { params: Promise.resolve({}) };
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const staffReq = (body: unknown = {}) =>
  new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${ownerToken}` }, body: JSON.stringify(body) });

type CardOrder = { id: string; paymentId: string; intent: string; amount: number; fee: number; tax: number; subtotal: number };

/** A card order taken through the fake provider, accepted and completed, then made to look like a Stripe payment. */
async function completedCardOrder(): Promise<CardOrder> {
  const res = await checkout(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": `rd-${Date.now()}-${counter++}`, "x-forwarded-for": `10.9.${counter % 250}.1` },
      body: JSON.stringify({ items: [{ itemId: a.itemId, quantity: 2, optionIds: [] }], customer: { name: "Mai", phone: "918-555-0100" } }),
    }),
    { params: Promise.resolve({ slug }) },
  );
  expect(res.status).toBe(201);
  const number = (await res.json()).order.number;
  const id = (await asOwner((c) => c.query("select id from orders where restaurant_id = $1 and number = $2", [a.restaurantId, number]))).rows[0].id as string;
  const pay = (await asOwner((c) => c.query("select provider_payment_id from payments where order_id = $1", [id]))).rows[0];
  await applyPaymentEvent({ eventId: `evt-${crypto.randomUUID()}`, type: "authorized", providerPaymentId: pay.provider_payment_id, restaurantId: a.restaurantId, orderId: id, account: null });
  expect((await accept(staffReq({ prepMinutes: 5 }), idCtx(id))).status).toBe(200);
  expect((await ready(staffReq(), idCtx(id))).status).toBe(200);
  expect((await complete(staffReq(), idCtx(id))).status).toBe(200);
  await asOwner((c) => c.query("update orders set provider_account_id = $2 where id = $1", [id, ACCOUNT]));
  const row = (await asOwner((c) => c.query(
    `update payments p set provider = 'stripe' from orders o where o.id = p.order_id and p.order_id = $1
     returning p.id, p.provider_payment_id, p.amount_cents, p.fee_cents, o.tax_cents, o.subtotal_cents`, [id],
  ))).rows[0];
  return { id, paymentId: row.id, intent: row.provider_payment_id, amount: row.amount_cents, fee: row.fee_cents, tax: row.tax_cents, subtotal: row.subtotal_cents };
}

let stripe: Stripe;
let feeRefunded = 0;
let intents: Map<string, { orderId: string }>;

function useStripe() {
  vi.stubEnv("PAYMENTS_PROVIDER", "stripe");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  resetProviderForTests();
}

async function stripeClient() {
  stripe = ((await getProvider()) as StripeProvider)["stripe"];
  vi.spyOn(stripe.paymentIntents, "retrieve").mockImplementation((async (intentId: string) => ({
    id: intentId,
    metadata: { order_id: intents.get(intentId)?.orderId, restaurant_id: intents.has(intentId) ? a.restaurantId : undefined },
    latest_charge: { application_fee: "fee_fixture" },
  })) as unknown as typeof stripe.paymentIntents.retrieve);
  vi.spyOn(stripe.applicationFees, "retrieve").mockImplementation((async () => ({ amount_refunded: feeRefunded })) as unknown as typeof stripe.applicationFees.retrieve);
}

async function deliver(type: string, object: Record<string, unknown>, created = Math.floor(Date.now() / 1000), eventId = `evt_${crypto.randomUUID()}`) {
  const payload = JSON.stringify({ id: eventId, type, account: ACCOUNT, created, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  const res = await webhook(new Request("http://localhost/x", { method: "POST", headers: { "stripe-signature": signature }, body: payload }), ctx);
  return res.json();
}
const outsideRefund = (o: CardOrder, id: string, amount: number, status = "succeeded") =>
  ({ id, object: "refund", payment_intent: o.intent, amount, currency: "usd", status, metadata: {} });
const dispute = (o: CardOrder, id: string, status: string, amount = o.amount) =>
  ({ id, object: "dispute", payment_intent: o.intent, charge: "ch_fixture", amount, reason: "fraudulent", status, created: Math.floor(Date.now() / 1000) - 60 });

const state = async (o: CardOrder) => (await asOwner((c) => c.query(
  "select o.status as order_status, p.status as payment_status, p.refunded_at from orders o join payments p on p.order_id = o.id where o.id = $1", [o.id],
))).rows[0];
const ledger = async (o: CardOrder) => (await asOwner((c) => c.query(
  "select provider_refund_id, amount_cents, fee_refunded_cents, source from payment_refunds where order_id = $1 order by refunded_at, created_at", [o.id],
))).rows;
const alerts = () => vi.mocked(log.error).mock.calls.map(([event]) => event).filter((e) => e.startsWith("alert."));
const report = () => withTenant(a.restaurantId, (db) => buildReport(db, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000)));

beforeAll(async () => {
  a = await createFixture("refunds");
  slug = (await asOwner((c) => c.query("select slug from restaurants where id = $1", [a.restaurantId]))).rows[0].slug;
  await asOwner((c) => c.query("update restaurants set tax_rate_bps = 1000 where id = $1", [a.restaurantId]));
  outbox.length = 0;
  await requestLogin(a.ownerEmail);
  ownerToken = (await consumeLoginToken(new URL(outbox[0].url).searchParams.get("token")!))!.sessionToken;
  const periods = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "23:45" }));
  const hours = new Request("http://localhost/x", { method: "PUT", headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${ownerToken}` }, body: JSON.stringify({ periods }) });
  expect((await putHours(hours, {})).status).toBe(200);
});
beforeEach(async () => {
  feeRefunded = 0;
  intents = new Map();
  await asOwner((c) => c.query("delete from orders where restaurant_id = $1", [a.restaurantId]));
  vi.spyOn(log, "error");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetProviderForTests();
  await getProvider();
});
afterAll(async () => {
  await deleteFixture(a);
  await pool.end();
});

describe("a refund made in the Stripe Dashboard", () => {
  it("in part is recorded for its amount, keeps the order and the fee, and raises an alert", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    const before = await report();

    expect(await deliver("refund.created", outsideRefund(o, "re_part1", 500))).toMatchObject({ result: "applied" });
    expect(await state(o)).toMatchObject({ order_status: "completed", payment_status: "captured", refunded_at: null });
    expect(await ledger(o)).toEqual([{ provider_refund_id: "re_part1", amount_cents: 500, fee_refunded_cents: 0, source: "stripe_dashboard" }]);
    expect(alerts()).toContain("alert.payment-partial-refund:re_part1");

    const after = await report();
    expect(after.refunds).toEqual({ count: 1, totalCents: 500, feeRefundedCents: 0, feeWaivedCents: 0 });
    expect(after.netChargedCents).toBe(before.netChargedCents - 500);
    // The restaurant keeps $5.00 less the tax in it; the fee was not returned, so none comes back.
    const taxShare = Math.round((o.tax * 500) / o.amount);
    expect(after.netEstimateCents).toBe(before.netEstimateCents - (500 - taxShare));
    expect(after.netSalesCents).toBe(before.netSalesCents - Math.round((o.subtotal * 500) / o.amount));
  });

  it("is counted once however often Stripe sends it, and the rest of the payment completes the refund", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();

    await deliver("refund.created", outsideRefund(o, "re_a", 500));
    expect(await deliver("refund.updated", outsideRefund(o, "re_a", 500))).toMatchObject({ result: "applied" });
    expect(await ledger(o)).toHaveLength(1);

    // The second refund returns the rest of the payment, and this time the whole fee is returned with it.
    feeRefunded = o.fee;
    await deliver("refund.created", outsideRefund(o, "re_b", o.amount - 500));
    expect(await ledger(o)).toEqual([
      { provider_refund_id: "re_a", amount_cents: 500, fee_refunded_cents: 0, source: "stripe_dashboard" },
      { provider_refund_id: "re_b", amount_cents: o.amount - 500, fee_refunded_cents: o.fee, source: "stripe_dashboard" },
    ]);
    expect(await state(o)).toMatchObject({ payment_status: "refunded", refunded_at: expect.any(Date) });
    expect((await report()).refunds).toEqual({ count: 2, totalCents: o.amount, feeRefundedCents: o.fee, feeWaivedCents: 0 });
  });

  it("is not recorded until it succeeds", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    expect(await deliver("refund.created", outsideRefund(o, "re_pending", 500, "pending"))).toMatchObject({ handled: false });
    expect(await ledger(o)).toEqual([]);
  });

  it("raises an alert when it cannot be matched to an order", async () => {
    const o = await completedCardOrder(); // its PaymentIntent has no Siamsil metadata in this test
    useStripe();
    await stripeClient();
    expect(await deliver("refund.created", outsideRefund(o, "re_unknown", 500))).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:refund:evt_/));
    expect(await ledger(o)).toEqual([]);
  });

  it("raises an alert when it cannot be used, but not while it is still pending", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    await deliver("refund.created", outsideRefund(o, "re_pending", 500, "pending"));
    expect(alerts()).not.toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:refund:evt_/));
    expect(await deliver("refund.created", { ...outsideRefund(o, "re_eur", 500), currency: "eur" })).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:refund:evt_/));
    expect(await ledger(o)).toEqual([]);
  });

  it("raises an alert when it names no payment, or carries a broken refund attempt", async () => {
    const o = await completedCardOrder();
    useStripe();
    await stripeClient();
    expect(await deliver("refund.created", { ...outsideRefund(o, "re_nopi", 500), payment_intent: null })).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:refund:evt_/));
    vi.mocked(log.error).mockClear();
    expect(await deliver("refund.updated", { ...outsideRefund(o, "re_bad", 500), metadata: { refund_attempt: "zero" } })).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:refund:evt_/));
  });
});

describe("Siamsil's own refund", () => {
  it("is recorded in the ledger with the fee it returns, and only the rest after a partial refund", async () => {
    const o = await completedCardOrder();
    // Back to an accepted card order on the fake provider, which the owner then cancels.
    await asOwner((c) => c.query("update orders set status = 'accepted' where id = $1", [o.id]));
    await asOwner((c) => c.query("update payments set provider = 'fake' where id = $1", [o.paymentId]));
    await asOwner((c) => c.query(
      "insert into payment_refunds (restaurant_id, order_id, payment_id, provider_refund_id, amount_cents, fee_refunded_cents, source, refunded_at) values ($1, $2, $3, 're_earlier', 300, 5, 'stripe_dashboard', now())",
      [a.restaurantId, o.id, o.paymentId],
    ));
    expect((await cancelOrder(staffReq(), idCtx(o.id))).status).toBe(200);
    const rows = await ledger(o);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ amount_cents: o.amount - 300, fee_refunded_cents: o.fee - 5, source: "siamsil" });
  });
});

describe("a dispute", () => {
  it("is recorded and raises an alert when opened, follows Stripe's updates in order, and shows in the report", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    const now = Math.floor(Date.now() / 1000);
    const disputes = async () => (await asOwner((c) => c.query("select provider_dispute_id, status, amount_cents, reason, closed_at from payment_disputes where order_id = $1", [o.id]))).rows;

    expect(await deliver("charge.dispute.created", dispute(o, "dp_1", "needs_response"), now)).toMatchObject({ result: "applied" });
    expect(await disputes()).toEqual([{ provider_dispute_id: "dp_1", status: "needs_response", amount_cents: o.amount, reason: "fraudulent", closed_at: null }]);
    expect(alerts()).toContain("alert.payment-dispute:dp_1");
    const open = await report();
    expect(open.disputes).toEqual({ opened: 1, openedCents: o.amount, lost: 0, lostCents: 0, open: 1 });

    await deliver("charge.dispute.closed", dispute(o, "dp_1", "lost"), now + 20);
    // An older update delivered late does not reopen it.
    await deliver("charge.dispute.updated", dispute(o, "dp_1", "under_review"), now + 10);
    expect(await disputes()).toEqual([expect.objectContaining({ status: "lost", closed_at: expect.any(Date) })]);
    expect(alerts()).toContain("alert.payment-dispute-closed:dp_1");
    const lost = await report();
    expect(lost.disputes).toEqual({ opened: 1, openedCents: o.amount, lost: 1, lostCents: o.amount, open: 0 });
    // Only a lost dispute comes off "What you keep".
    expect(lost.netEstimateCents).toBe(open.netEstimateCents - o.amount);
    // The order and payment are left as they were: the money is settled by Stripe, not by Siamsil.
    expect(await state(o)).toMatchObject({ order_status: "completed", payment_status: "captured" });
  });

  it("raises an alert when it cannot be matched to an order", async () => {
    const o = await completedCardOrder();
    useStripe();
    await stripeClient();
    expect(await deliver("charge.dispute.created", dispute(o, "dp_unknown", "needs_response"))).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:dispute:evt_/));
  });

  it("raises an alert when Stripe gives no PaymentIntent, even through the charge", async () => {
    const o = await completedCardOrder();
    useStripe();
    await stripeClient();
    vi.spyOn(stripe.charges, "retrieve").mockResolvedValue({ payment_intent: null } as unknown as Stripe.Response<Stripe.Charge>);
    expect(await deliver("charge.dispute.created", { ...dispute(o, "dp_nopi", "needs_response"), payment_intent: null })).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:dispute:evt_/));
  });

  it("raises an alert when the order is found but the payment is not the one disputed", async () => {
    const o = await completedCardOrder();
    intents.set("pi_someone_else", { orderId: o.id });
    useStripe();
    await stripeClient();
    expect(await deliver("charge.dispute.created", { ...dispute(o, "dp_other", "needs_response"), payment_intent: "pi_someone_else" })).toMatchObject({ result: "ignored" });
    expect(alerts()).toContainEqual(expect.stringMatching(/^alert\.payment-event-unmatched:dispute:evt_/));
  });

  it("finds the payment through the charge when Stripe leaves out the PaymentIntent", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    const charges = vi.spyOn(stripe.charges, "retrieve").mockResolvedValue({ payment_intent: o.intent } as unknown as Stripe.Response<Stripe.Charge>);
    expect(await deliver("charge.dispute.created", { ...dispute(o, "dp_2", "needs_response"), payment_intent: null })).toMatchObject({ result: "applied" });
    expect(charges).toHaveBeenCalledWith("ch_fixture", undefined, { stripeAccount: ACCOUNT });
  });
});

describe("refund and dispute records", () => {
  it("stay closed when an open update from the same second arrives last", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    const now = Math.floor(Date.now() / 1000);
    await deliver("charge.dispute.created", dispute(o, "dp_tie", "needs_response"), now);
    await deliver("charge.dispute.closed", dispute(o, "dp_tie", "lost"), now + 5);
    // Stripe's timestamps are whole seconds: an update from the same second as the closing one, delivered after it.
    await deliver("charge.dispute.updated", dispute(o, "dp_tie", "under_review"), now + 5);
    const [row] = (await asOwner((c) => c.query("select status, closed_at from payment_disputes where provider_dispute_id = 'dp_tie'"))).rows;
    expect(row).toMatchObject({ status: "lost", closed_at: expect.any(Date) });
    // An open update from the same second still replaces another open state.
    await deliver("charge.dispute.created", dispute(o, "dp_tie2", "warning_needs_response"), now);
    await deliver("charge.dispute.updated", dispute(o, "dp_tie2", "warning_under_review"), now);
    expect((await asOwner((c) => c.query("select status from payment_disputes where provider_dispute_id = 'dp_tie2'"))).rows[0].status).toBe("warning_under_review");
  });

  it("get a closing alert, not an opening one, when Stripe first reports the dispute already closed", async () => {
    const o = await completedCardOrder();
    intents.set(o.intent, { orderId: o.id });
    useStripe();
    await stripeClient();
    await deliver("charge.dispute.closed", dispute(o, "dp_warn", "warning_closed"), Math.floor(Date.now() / 1000));
    expect(alerts()).toContain("alert.payment-dispute-closed:dp_warn");
    expect(alerts()).not.toContain("alert.payment-dispute:dp_warn");
  });

  it("cannot name a payment of another order", async () => {
    const x = await completedCardOrder();
    const y = await completedCardOrder();
    const pay = (await asOwner((c) => c.query("select id from payments where order_id = $1", [y.id]))).rows[0].id;
    await expect(asOwner((c) => c.query(
      "insert into payment_refunds (restaurant_id, order_id, payment_id, provider_refund_id, amount_cents, source, refunded_at) values ($1, $2, $3, 're_x', 100, 'siamsil', now())",
      [a.restaurantId, x.id, pay],
    ))).rejects.toThrow(/foreign key/);
    await expect(asOwner((c) => c.query(
      "insert into payment_disputes (restaurant_id, order_id, payment_id, provider_dispute_id, amount_cents, reason, status, opened_at, event_at) values ($1, $2, $3, 'dp_x', 100, 'fraudulent', 'needs_response', now(), now())",
      [a.restaurantId, x.id, pay],
    ))).rejects.toThrow(/foreign key/);
  });
});

describe("the fake provider", () => {
  it("is used again after each test", async () => {
    expect((await getProvider()).name).toBe("fake");
    expect(((await getProvider()) as FakeProvider).calls).toBeDefined();
  });
});
