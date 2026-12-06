import { HttpError } from "../http";

export type AuthorizationInput = {
  orderId: string;
  restaurantId: string;
  amountCents: number;
  feeCents: number;
  connectedAccountId: string | null;
  description: string;
};

export type Authorization = { providerPaymentId: string; clientSecret: string };

/** What a provider tells us happened, in our own words. */
export type Refund = { id: string; status: "pending" | "failed" | "succeeded" };
export type RefundInput = {
  orderId: string;
  restaurantId: string;
  providerPaymentId: string;
  connectedAccountId: string | null;
  feeCents: number;
  attempt: number;
};

/** A refund made outside Siamsil (in the Stripe Dashboard): its amount and the fee Stripe says was given back. */
export type OutsideRefund = {
  attempt: null;
  amountCents: number;
  /** Everything refunded so far of Siamsil's fee on this payment, or null when the payment had no fee. */
  feeRefundedTotalCents: number | null;
};

/** A customer's dispute (chargeback) of a card payment. */
export type Dispute = { id: string; amountCents: number; reason: string; status: string; openedAt: Date };

/**
 * Where a card payment stands at the provider, in our own words. Used to recover when a webhook never arrived.
 * "authorized" means a hold exists and `amountCents` is the amount held. "unpaid" covers every state where the
 * customer has not finished paying (no card yet, or a challenge still open).
 */
export type AuthorizationState = {
  status: "unpaid" | "processing" | "authorized" | "captured" | "canceled";
  amountCents: number;
};

export type PaymentEvent = {
  eventId: string;
  type: "authorized" | "captured" | "canceled" | "failed" | "refund" | "dispute";
  occurredAt?: Date;
  retryable?: boolean;
  refund?: Refund & ({ attempt: number } | OutsideRefund);
  dispute?: Dispute;
  providerPaymentId: string;
  restaurantId: string | null;
  orderId: string | null;
  account: string | null;
};

export interface PaymentProvider {
  readonly name: "stripe" | "fake";
  /** Holds the money on the customer's card. Nothing is charged until capture. */
  createAuthorization(input: AuthorizationInput): Promise<Authorization>;
  capture(providerPaymentId: string, connectedAccountId: string | null): Promise<void>;
  cancel(providerPaymentId: string, connectedAccountId: string | null): Promise<void>;
  /**
   * Cancels a payment the customer never finished. Answers "authorized" instead, and leaves the payment alone, when the
   * card already went through (its webhook is late), so a real order is never released by mistake.
   */
  releaseUnpaid(providerPaymentId: string, connectedAccountId: string | null): Promise<"released" | "authorized">;
  /** Returns the whole payment to the customer, including Siamsil's application fee. */
  refund(input: RefundInput): Promise<Refund>;
  retrieveRefund?(id: string, connectedAccountId: string | null): Promise<Refund>;
  /** Asks the provider where a payment stands. Never changes anything. */
  retrieveAuthorization?(providerPaymentId: string, connectedAccountId: string | null): Promise<AuthorizationState>;
  /** Checks the signature and translates the event. Returns null for events we do not use. */
  parseWebhook(rawBody: string, signature: string | null): PaymentEvent | null | Promise<PaymentEvent | null>;
  publicConfig(connectedAccountId: string | null): { publishableKey: string | null; connectedAccountId: string | null };
}

let cached: PaymentProvider | undefined;

export async function getProvider(): Promise<PaymentProvider> {
  if (cached) return cached;
  if (process.env.PAYMENTS_PROVIDER === "fake") {
    if (process.env.NODE_ENV === "production") throw new Error("The fake payment provider cannot run in production");
    const { FakeProvider } = await import("./fake");
    return (cached = new FakeProvider());
  }
  if (!process.env.STRIPE_SECRET_KEY || (process.env.NODE_ENV === "production" && !process.env.STRIPE_WEBHOOK_SECRET)) {
    throw new HttpError(503, "Payments are not set up yet");
  }
  const { StripeProvider } = await import("./stripe");
  return (cached = new StripeProvider(process.env.STRIPE_SECRET_KEY));
}

export const resetProviderForTests = () => {
  cached = undefined;
};
