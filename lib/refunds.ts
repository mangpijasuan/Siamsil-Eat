import { eq, sql } from "drizzle-orm";
import { paymentDisputes, paymentRefunds, payments } from "../db/schema";
import type { Tx } from "./db";
import type { Dispute } from "./payments/provider";

// The ledger of refunds and the record of disputes. Reports read refunds from payment_refunds, one row per refund, so
// a partial refund or one that kept Siamsil's fee is counted as it really happened.

type PaymentRow = typeof payments.$inferSelect;

/** What has been refunded of a payment so far: the amount and the part of Siamsil's fee returned or waived. */
export async function refundedSoFar(db: Tx, paymentId: string): Promise<{ amountCents: number; feeCents: number }> {
  const [row] = await db
    .select({
      amountCents: sql<number>`coalesce(sum(${paymentRefunds.amountCents}), 0)::int`,
      feeCents: sql<number>`coalesce(sum(${paymentRefunds.feeRefundedCents} + ${paymentRefunds.feeWaivedCents}), 0)::int`,
    })
    .from(paymentRefunds)
    .where(eq(paymentRefunds.paymentId, paymentId));
  return row;
}

/**
 * Adds a refund to the ledger once (a repeated event for the same provider refund changes nothing). Returns whether
 * it was new.
 */
export async function addRefund(
  db: Tx,
  payment: PaymentRow,
  refund: { providerRefundId: string; amountCents: number; feeRefundedCents: number; feeWaivedCents?: number; source: "siamsil" | "stripe_dashboard" | "in_person"; at: Date },
): Promise<boolean> {
  if (refund.amountCents <= 0) return false;
  const inserted = await db
    .insert(paymentRefunds)
    .values({
      restaurantId: payment.restaurantId,
      orderId: payment.orderId,
      paymentId: payment.id,
      providerRefundId: refund.providerRefundId,
      amountCents: refund.amountCents,
      feeRefundedCents: Math.max(0, refund.feeRefundedCents),
      feeWaivedCents: Math.max(0, refund.feeWaivedCents ?? 0),
      source: refund.source,
      refundedAt: refund.at,
    })
    .onConflictDoNothing()
    .returning({ id: paymentRefunds.id });
  return inserted.length > 0;
}

/**
 * Records the rest of a payment as refunded, when it is refunded in full. Siamsil's own card refund returns the fee
 * through Stripe; an in-person refund waives the invoiced fee instead, which is kept apart because no money moved.
 */
export async function addFullRefund(db: Tx, payment: PaymentRow, providerRefundId: string, feeCents: number, source: "siamsil" | "in_person", at: Date) {
  const so = await refundedSoFar(db, payment.id);
  const fee = Math.max(0, feeCents - so.feeCents);
  await addRefund(db, payment, {
    providerRefundId,
    amountCents: payment.amountCents - so.amountCents,
    feeRefundedCents: source === "in_person" ? 0 : fee,
    feeWaivedCents: source === "in_person" ? fee : 0,
    source,
    at,
  });
}

/**
 * Records a dispute or its latest state. An older event delivered late does not undo a newer one. Returns what
 * happened, so the caller can raise the right alert.
 */
export async function recordDispute(db: Tx, payment: PaymentRow, dispute: Dispute, at: Date): Promise<"opened" | "updated" | "stale"> {
  const closed = ["won", "lost", "warning_closed"].includes(dispute.status);
  const rows = await db.execute(sql`
    insert into payment_disputes
      (restaurant_id, order_id, payment_id, provider_dispute_id, amount_cents, reason, status, opened_at, closed_at, event_at)
    values (${payment.restaurantId}, ${payment.orderId}, ${payment.id}, ${dispute.id}, ${dispute.amountCents}, ${dispute.reason},
      ${dispute.status}, ${dispute.openedAt.toISOString()}, ${closed ? at.toISOString() : null}, ${at.toISOString()})
    on conflict (provider_dispute_id) do update set
      amount_cents = excluded.amount_cents, reason = excluded.reason, status = excluded.status,
      closed_at = case when excluded.closed_at is null then null else coalesce(${paymentDisputes}.closed_at, excluded.closed_at) end,
      event_at = excluded.event_at, updated_at = now()
    -- A newer event wins. Two events in the same second (Stripe's precision) cannot be ordered, but a closed dispute
    -- never reopens at Stripe, so on a tie a closed state is kept rather than replaced by an open one.
    where ${paymentDisputes}.event_at < excluded.event_at
       or (${paymentDisputes}.event_at = excluded.event_at and (${paymentDisputes}.closed_at is null or excluded.closed_at is not null))
    returning (xmax = 0) as inserted`);
  if (rows.rows.length === 0) return "stale";
  return rows.rows[0].inserted ? "opened" : "updated";
}
