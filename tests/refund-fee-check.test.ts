import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRefundFees, type FeeLookup } from "../lib/refund-fee-check";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

let a: Fixture;
let name: string;

async function refundedPayment(number: number, intent: string, fee: number, source: string, account: string | null) {
  await asOwner(async (c) => {
    const o = await c.query(
      `insert into orders (restaurant_id, number, status, customer_name, customer_phone, pickup_type, pickup_at, subtotal_cents, tax_cents,
         tip_cents, total_cents, fee_cents, fee_snapshot, idempotency_key, public_token_hash, provider_account_id)
       values ($1, $2, 'cancelled', 'x', '', 'asap', now(), 1000, 100, 0, 1100, 40, '{}', $3, $3, $4) returning id`,
      [a.restaurantId, number, `k-${intent}`, account],
    );
    const p = await c.query(
      `insert into payments (restaurant_id, order_id, provider, provider_payment_id, status, amount_cents, fee_cents, captured_at, refunded_at)
       values ($1, $2, 'stripe', $3, 'refunded', 1100, 40, now(), now()) returning id`,
      [a.restaurantId, o.rows[0].id, intent],
    );
    await c.query(
      `insert into payment_refunds (restaurant_id, order_id, payment_id, provider_refund_id, amount_cents, fee_refunded_cents, source, refunded_at)
       values ($1, $2, $3, $4, 1100, $5, $6, now())`,
      [a.restaurantId, o.rows[0].id, p.rows[0].id, `re_${intent}`, fee, source],
    );
  });
}

beforeAll(async () => {
  a = await createFixture("feecheck");
  name = (await asOwner((c) => c.query("select name from restaurants where id = $1", [a.restaurantId]))).rows[0].name;
  await refundedPayment(1, "pi_match", 40, "stripe_dashboard", "acct_1");
  await refundedPayment(2, "pi_kept", 40, "stripe_dashboard", null);
  await refundedPayment(3, "pi_broken", 40, "stripe_dashboard", "acct_1");
  await refundedPayment(4, "pi_own", 40, "siamsil", "acct_1");
  // One payment refunded in part in the Dashboard (fee kept) and then the rest by Siamsil (fee returned).
  await refundedPayment(5, "pi_mixed", 0, "stripe_dashboard", "acct_1");
  await asOwner((c) => c.query(
    "insert into payment_refunds (restaurant_id, order_id, payment_id, provider_refund_id, amount_cents, fee_refunded_cents, source, refunded_at) select restaurant_id, order_id, payment_id, 're_pi_mixed_2', 100, 40, 'siamsil', now() from payment_refunds where provider_refund_id = 're_pi_mixed'",
  ));
});
afterAll(() => deleteFixture(a));

const stripe: Record<string, number | null> = { pi_match: 40, pi_kept: 0, pi_own: 40, pi_mixed: 40 };
const asked: { paymentIntentId: string; accountId: string | null }[] = [];
const lookup: FeeLookup = async (input) => {
  asked.push(input);
  if (!(input.paymentIntentId in stripe)) throw new Error("No such payment_intent");
  return { feeRefundedCents: stripe[input.paymentIntentId]! };
};
const mine = <T extends { restaurant: string }>(rows: T[]) => rows.filter((r) => r.restaurant === name);

describe("checking old refunds against Stripe", () => {
  it("reports Dashboard refunds that kept the fee and ones it could not check, and changes nothing", async () => {
    const before = await asOwner((c) => c.query("select fee_refunded_cents from payment_refunds where restaurant_id = $1 order by provider_refund_id", [a.restaurantId]));
    const result = await asOwner((c) => checkRefundFees(c, lookup));
    // A payment with Dashboard and Siamsil refunds is compared on its whole fee refund, as Stripe reports it.
    expect(mine(result.matched).map((r) => r.paymentIntentId)).toEqual(["pi_match", "pi_mixed"]);
    expect(mine(result.differs)).toEqual([{ restaurant: name, orderNumber: 2, paymentIntentId: "pi_kept", recordedCents: 40, stripeCents: 0 }]);
    expect(mine(result.failed)).toEqual([expect.objectContaining({ paymentIntentId: "pi_broken", error: "No such payment_intent" })]);
    // Siamsil's own refunds are left out unless asked for; the connected account comes from the order or the restaurant.
    expect(asked.some((x) => x.paymentIntentId === "pi_own")).toBe(false);
    expect(asked.find((x) => x.paymentIntentId === "pi_match")?.accountId).toBe("acct_1");
    const after = await asOwner((c) => c.query("select fee_refunded_cents from payment_refunds where restaurant_id = $1 order by provider_refund_id", [a.restaurantId]));
    expect(after.rows).toEqual(before.rows);
  });

  it("checks every Stripe refund with allSources", async () => {
    const result = await asOwner((c) => checkRefundFees(c, lookup, { allSources: true }));
    expect(mine(result.matched).map((r) => r.paymentIntentId)).toEqual(["pi_match", "pi_own", "pi_mixed"]);
  });
});
