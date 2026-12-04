import type { Client, PoolClient } from "pg";

// A read-only check, run once by the founder: refunds recorded before the refund ledger existed were assumed to have
// returned Siamsil's whole fee. A refund made in the Stripe Dashboard could have kept it. This compares each such
// payment's recorded fee refund with what Stripe reports, and changes nothing.

export type FeeLookup = (input: { paymentIntentId: string; accountId: string | null }) => Promise<{ feeRefundedCents: number } | null>;

export type FeeCheckRow = {
  restaurant: string;
  orderNumber: number;
  paymentIntentId: string;
  recordedCents: number;
  stripeCents: number | null;
};

export async function checkRefundFees(db: Client | PoolClient, lookup: FeeLookup, options: { allSources?: boolean } = {}) {
  const { rows } = await db.query<{ restaurant: string; order_number: number; provider_payment_id: string; account_id: string | null; recorded: number }>(
    `select r.name as restaurant, o.number as order_number, p.provider_payment_id, coalesce(o.provider_account_id, r.stripe_account_id) as account_id,
       sum(f.fee_refunded_cents)::int as recorded
     from payment_refunds f
     join payments p on p.id = f.payment_id
     join orders o on o.id = f.order_id
     join restaurants r on r.id = f.restaurant_id
     where p.provider = 'stripe'
     group by r.name, o.number, p.provider_payment_id, o.provider_account_id, r.stripe_account_id
     -- Stripe reports the fee refunded across all of a payment's refunds, so every ledger row of the payment is summed;
     -- without allSources, only payments with a Dashboard refund are checked.
     having $1 or bool_or(f.source = 'stripe_dashboard')
     order by r.name, o.number`,
    [options.allSources ?? false],
  );
  const matched: FeeCheckRow[] = [];
  const differs: FeeCheckRow[] = [];
  const failed: (FeeCheckRow & { error: string })[] = [];
  for (const row of rows) {
    const base = { restaurant: row.restaurant, orderNumber: row.order_number, paymentIntentId: row.provider_payment_id, recordedCents: row.recorded };
    try {
      const fee = await lookup({ paymentIntentId: row.provider_payment_id, accountId: row.account_id });
      const entry = { ...base, stripeCents: fee ? fee.feeRefundedCents : 0 };
      (entry.stripeCents === entry.recordedCents ? matched : differs).push(entry);
    } catch (error) {
      failed.push({ ...base, stripeCents: null, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { matched, differs, failed };
}
