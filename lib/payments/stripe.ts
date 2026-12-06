import Stripe from "stripe";
import { HttpError } from "../http";
import { log } from "../log";
import type { Authorization, AuthorizationInput, AuthorizationState, PaymentEvent, PaymentProvider, Refund, RefundInput } from "./provider";

/**
 * Stripe Connect direct charges: the payment lives on the restaurant's own connected account and Siamsil
 * takes an application fee. Cards are authorized with manual capture, then captured when the kitchen accepts.
 */
function refundStatus(status: Stripe.Refund["status"]): Refund["status"] {
  if (status === "succeeded") return "succeeded";
  if (status === "failed" || status === "canceled") return "failed";
  return "pending";
}

export class StripeProvider implements PaymentProvider {
  readonly name = "stripe" as const;
  private stripe: Stripe;

  constructor(secretKey: string) {
    this.stripe = new Stripe(secretKey, { timeout: 5000, maxNetworkRetries: 1 });
  }

  async createAuthorization(input: AuthorizationInput): Promise<Authorization> {
    if (!input.connectedAccountId) throw new HttpError(503, "This restaurant cannot take card payments yet");
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amountCents,
        currency: "usd",
        capture_method: "manual",
        allowed_payment_method_types: ["card"],
        ...(input.feeCents > 0 ? { application_fee_amount: input.feeCents } : {}),
        description: input.description,
        metadata: { order_id: input.orderId, restaurant_id: input.restaurantId },
      },
      { stripeAccount: input.connectedAccountId, idempotencyKey: `order-${input.orderId}` },
    );
    if (!intent.client_secret) throw new Error("Stripe returned no client secret");
    return { providerPaymentId: intent.id, clientSecret: intent.client_secret };
  }

  async capture(id: string, account: string | null) {
    const intent = await this.stripe.paymentIntents.capture(id, undefined, { stripeAccount: account ?? undefined, idempotencyKey: `capture-${id}` });
    if (intent.status !== "succeeded") throw new Error("Stripe has not confirmed capture");
  }

  async cancel(id: string, account: string | null) {
    const options = { stripeAccount: account ?? undefined };
    try {
      await this.stripe.paymentIntents.cancel(id, undefined, { ...options, idempotencyKey: `cancel-${id}` });
    } catch (error) {
      const intent = await this.stripe.paymentIntents.retrieve(id, undefined, options);
      if (intent.status !== "canceled") throw error;
    }
  }

  async releaseUnpaid(id: string, account: string | null): Promise<"released" | "authorized"> {
    const options = { stripeAccount: account ?? undefined };
    const paid = (status: Stripe.PaymentIntent.Status) => status === "requires_capture" || status === "processing" || status === "succeeded";
    const intent = await this.stripe.paymentIntents.retrieve(id, undefined, options);
    if (paid(intent.status)) return "authorized";
    if (intent.status === "canceled") return "released";
    try {
      await this.stripe.paymentIntents.cancel(id, { cancellation_reason: "abandoned" }, { ...options, idempotencyKey: `abandon-${id}` });
    } catch (error) {
      // The card may have gone through, or another cancel won, between the two calls.
      const again = await this.stripe.paymentIntents.retrieve(id, undefined, options);
      if (again.status === "canceled") return "released";
      if (paid(again.status)) return "authorized";
      throw error;
    }
    return "released";
  }

  async refund(input: RefundInput): Promise<Refund> {
    const refund = await this.stripe.refunds.create({
      payment_intent: input.providerPaymentId,
      ...(input.feeCents > 0 ? { refund_application_fee: true } : {}),
      metadata: {
        order_id: input.orderId,
        restaurant_id: input.restaurantId,
        refund_attempt: String(input.attempt),
      },
    }, {
      stripeAccount: input.connectedAccountId ?? undefined,
      idempotencyKey: `refund-${input.orderId}-${input.attempt}`,
    });
    return { id: refund.id, status: refundStatus(refund.status) };
  }

  async retrieveRefund(id: string, account: string | null): Promise<Refund> {
    const refund = await this.stripe.refunds.retrieve(id, undefined, { stripeAccount: account ?? undefined });
    return { id: refund.id, status: refundStatus(refund.status) };
  }

  async retrieveAuthorization(id: string, account: string | null): Promise<AuthorizationState> {
    const intent = await this.stripe.paymentIntents.retrieve(id, undefined, { stripeAccount: account ?? undefined });
    switch (intent.status) {
      case "requires_capture": return { status: "authorized", amountCents: intent.amount_capturable };
      case "succeeded": return { status: "captured", amountCents: intent.amount_received };
      case "canceled": return { status: "canceled", amountCents: 0 };
      case "processing": return { status: "processing", amountCents: 0 };
      default: return { status: "unpaid", amountCents: 0 };
    }
  }

  async parseWebhook(rawBody: string, signature: string | null): Promise<PaymentEvent | null> {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw new HttpError(503, "Webhook secret is not configured");
    if (!signature) throw new HttpError(400, "Missing signature");
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      throw new HttpError(400, "Invalid signature");
    }
    const occurredAt = new Date(event.created * 1000);
    if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed") {
      const refund = event.data.object;
      const intentId = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
      // A refund Siamsil cannot use is still returned, without an order, so it raises the unmatched-event alert.
      const unmatched = (warning: string, fields: Record<string, unknown> = {}): PaymentEvent => {
        log.warn(warning, { eventId: event.id, ...fields });
        return { eventId: event.id, type: "refund", occurredAt, providerPaymentId: intentId ?? "", restaurantId: null, orderId: null, account: event.account ?? null };
      };
      if (!intentId) return unmatched("stripe.refund_without_payment");
      const base = { eventId: event.id, type: "refund" as const, occurredAt, providerPaymentId: intentId, account: event.account ?? null };
      const attemptMetadata = refund.metadata?.refund_attempt;
      if (attemptMetadata === undefined) {
        // A refund made in the Stripe Dashboard. It is only recorded once it has succeeded; Stripe sends refund.updated
        // when a pending one does. Anything else is logged, never dropped silently.
        if (refund.status !== "succeeded") {
          log.info("stripe.outside_refund_not_final", { eventId: event.id, refundStatus: refund.status });
          return null;
        }
        if (!event.account || refund.currency !== "usd" || refund.amount <= 0) {
          return unmatched("stripe.outside_refund_unusable", { connected: !!event.account, currency: refund.currency, amount: refund.amount });
        }
        // Dashboard refunds have no order metadata. Read the original direct charge's PaymentIntent, and the platform's
        // application fee on its charge, which says how much of Siamsil's fee was given back (a Dashboard refund keeps
        // it unless "refund application fee" was chosen).
        const intent = await this.stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] }, { stripeAccount: event.account });
        const charge = typeof intent.latest_charge === "object" ? intent.latest_charge : null;
        const feeId = typeof charge?.application_fee === "string" ? charge.application_fee : charge?.application_fee?.id;
        const fee = feeId ? await this.stripe.applicationFees.retrieve(feeId) : null;
        return {
          ...base,
          restaurantId: intent.metadata?.restaurant_id ?? null,
          orderId: intent.metadata?.order_id ?? null,
          refund: { id: refund.id, status: "succeeded", attempt: null, amountCents: refund.amount, feeRefundedTotalCents: fee ? fee.amount_refunded : null },
        };
      }
      const attempt = Number(attemptMetadata);
      if (!Number.isSafeInteger(attempt) || attempt < 1) return unmatched("stripe.refund_bad_attempt", { attempt: attemptMetadata });
      return {
        ...base,
        restaurantId: refund.metadata?.restaurant_id ?? null,
        orderId: refund.metadata?.order_id ?? null,
        refund: { id: refund.id, status: refundStatus(refund.status), attempt },
      };
    }

    if (event.type.startsWith("charge.dispute.")) {
      const dispute = event.data.object as Stripe.Dispute;
      const details = { id: dispute.id, amountCents: dispute.amount, reason: dispute.reason, status: dispute.status, openedAt: new Date(dispute.created * 1000) };
      // A dispute that cannot be placed is still returned, without an order, so it raises the unmatched-event alert.
      const unmatched = (warning: string): PaymentEvent => {
        log.warn(warning, { eventId: event.id });
        return { eventId: event.id, type: "dispute", occurredAt, providerPaymentId: "", restaurantId: null, orderId: null, account: event.account ?? null, dispute: details };
      };
      if (!event.account) return unmatched("stripe.dispute_without_account");
      let intentId = typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id ?? null;
      if (!intentId) {
        const charge = typeof dispute.charge === "string"
          ? await this.stripe.charges.retrieve(dispute.charge, undefined, { stripeAccount: event.account })
          : dispute.charge;
        intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null;
      }
      if (!intentId) return unmatched("stripe.dispute_without_payment");
      const intent = await this.stripe.paymentIntents.retrieve(intentId, undefined, { stripeAccount: event.account });
      return {
        eventId: event.id,
        type: "dispute",
        occurredAt,
        providerPaymentId: intentId,
        restaurantId: intent.metadata?.restaurant_id ?? null,
        orderId: intent.metadata?.order_id ?? null,
        account: event.account,
        dispute: details,
      };
    }

    const types: Record<string, PaymentEvent["type"]> = {
      "payment_intent.amount_capturable_updated": "authorized",
      "payment_intent.succeeded": "captured",
      "payment_intent.canceled": "canceled",
      "payment_intent.payment_failed": "failed",
    };
    const type = types[event.type];
    if (!type) return null;
    const intent = event.data.object as Stripe.PaymentIntent;
    if (type === "authorized" && (intent.status !== "requires_capture" || intent.amount_capturable <= 0)) return null;
    return {
      eventId: event.id,
      type,
      occurredAt,
      retryable: type === "failed" && intent.status === "requires_payment_method",
      providerPaymentId: intent.id,
      restaurantId: intent.metadata?.restaurant_id ?? null,
      orderId: intent.metadata?.order_id ?? null,
      account: event.account ?? null,
    };
  }

  publicConfig(connectedAccountId: string | null) {
    return { publishableKey: process.env.STRIPE_PUBLISHABLE_KEY ?? null, connectedAccountId };
  }
}
