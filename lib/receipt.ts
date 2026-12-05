/** The payment line a receipt prints. Kept apart from the page so it can be tested without a browser. */
export type ReceiptPaymentInput = {
  orderStatus: string;
  paidAt: string | null;
  paymentStatus: string | null;
  refundStatus: string | null;
};

const ENDED = new Set(["declined", "cancelled", "expired", "payment_failed"]);

// paid_at is kept after a refund for reporting, so the refund state has to be checked before it.
export function receiptPaymentLabel(r: ReceiptPaymentInput): { label: string; showMethod: boolean } {
  if (r.paymentStatus === "refunded") return { label: "Refunded", showMethod: true };
  if (r.refundStatus === "pending") return { label: "Refund pending", showMethod: true };
  if (r.paidAt) return { label: "Paid", showMethod: true };
  if (ENDED.has(r.orderStatus)) return { label: "Cancelled, not charged", showMethod: false };
  return { label: "Not paid yet", showMethod: false };
}
