import { describe, expect, it } from "vitest";
import { receiptPaymentLabel } from "../lib/receipt";

const paidAt = "2026-12-01T18:00:00.000Z";

describe("receiptPaymentLabel", () => {
  it("shows a refunded order as refunded even though it keeps its paid time", () => {
    expect(receiptPaymentLabel({ orderStatus: "cancelled", paidAt, paymentStatus: "refunded", refundStatus: "succeeded" }))
      .toEqual({ label: "Refunded", showMethod: true });
  });
  it("shows a refund that has started but not settled", () => {
    expect(receiptPaymentLabel({ orderStatus: "cancelled", paidAt, paymentStatus: "captured", refundStatus: "pending" }).label)
      .toBe("Refund pending");
  });
  it("shows a paid order as paid, including one whose refund failed", () => {
    expect(receiptPaymentLabel({ orderStatus: "completed", paidAt, paymentStatus: "captured", refundStatus: null }).label).toBe("Paid");
    expect(receiptPaymentLabel({ orderStatus: "accepted", paidAt, paymentStatus: "captured", refundStatus: "failed" }).label).toBe("Paid");
  });
  it("shows an order that ended before payment as not charged", () => {
    for (const orderStatus of ["declined", "cancelled", "expired", "payment_failed"]) {
      expect(receiptPaymentLabel({ orderStatus, paidAt: null, paymentStatus: "canceled", refundStatus: null }))
        .toEqual({ label: "Cancelled, not charged", showMethod: false });
    }
  });
  it("shows an open unpaid order as not paid yet", () => {
    expect(receiptPaymentLabel({ orderStatus: "accepted", paidAt: null, paymentStatus: null, refundStatus: null }).label).toBe("Not paid yet");
  });
});
