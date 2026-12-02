import crypto from "node:crypto";
import type { Authorization, AuthorizationInput, AuthorizationState, PaymentEvent, PaymentProvider, Refund, RefundInput } from "./provider";

/** Development and test stand-in. It records calls and never talks to the network. */
export class FakeProvider implements PaymentProvider {
  readonly name = "fake" as const;
  calls: { action: "authorize" | "capture" | "cancel" | "refund"; id: string; amountCents?: number; feeCents?: number }[] = [];
  failCapture = false;
  failRefund = false;
  failRetrieve = false;
  failCancel = false;
  /** How many times recovery asked where a payment stands. */
  lookups = 0;
  /** Tests use these to make something else happen at an exact moment inside recovery. */
  beforeRetrieve?: () => Promise<void>;
  beforeCancel?: () => Promise<void>;
  /** What the pretend provider says about each payment. A payment nobody has paid for reads as "unpaid". */
  states = new Map<string, AuthorizationState>();

  async createAuthorization(input: AuthorizationInput): Promise<Authorization> {
    // Same order id -> same payment, like a real idempotency key.
    const id = `fake_pi_${crypto.createHash("sha256").update(input.orderId).digest("hex").slice(0, 24)}`;
    this.calls.push({ action: "authorize", id, amountCents: input.amountCents, feeCents: input.feeCents });
    return { providerPaymentId: id, clientSecret: `${id}_secret` };
  }
  async capture(id: string) {
    if (this.failCapture) throw new Error("capture failed");
    this.calls.push({ action: "capture", id });
  }
  async cancel(id: string) {
    await this.beforeCancel?.();
    if (this.failCancel) throw new Error("cancel failed");
    this.calls.push({ action: "cancel", id });
    this.states.set(id, { status: "canceled", amountCents: 0 });
  }
  async retrieveAuthorization(id: string): Promise<AuthorizationState> {
    this.lookups++;
    await this.beforeRetrieve?.();
    if (this.failRetrieve) throw new Error("lookup failed");
    return this.states.get(id) ?? { status: "unpaid", amountCents: 0 };
  }
  async refund(input: RefundInput): Promise<Refund> {
    if (this.failRefund) throw new Error("refund failed");
    this.calls.push({ action: "refund", id: input.providerPaymentId });
    return { id: `fake_refund_${input.orderId}_${input.attempt}`, status: "succeeded" };
  }
  parseWebhook(rawBody: string): PaymentEvent | null {
    return JSON.parse(rawBody) as PaymentEvent;
  }
  publicConfig() {
    return { publishableKey: null, connectedAccountId: null };
  }
}
