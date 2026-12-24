import crypto from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { diningTables, orderItems, orders, payments, restaurants } from "../db/schema";
import { priceCart, type CartLineInput } from "./cart";
import { PromoError, loadPromo, normalizeCode, promoRule, redeemPromo, retakePromoUse, returnPromoUse } from "./promos";
import { pool, withTenant, type Tx } from "./db";
import { applicationFee, type FeeModel } from "./fees";
import { alert } from "./alerts";
import { deliverQueuedAlerts, queueAlert, queueAlertNow } from "./alert-outbox";
import { HttpError, OperationalError } from "./http";
import { log } from "./log";
import { getProvider } from "./payments/provider";
import { addFullRefund, addRefund, recordDispute, refundedSoFar } from "./refunds";
import type { PaymentEvent, PaymentProvider, Refund } from "./payments/provider";
import { ACCEPT_WINDOW_MINUTES, acceptDeadline, answeredAfterOpening, type OpeningHours } from "./acceptance";
import { asapPickup, openingPeriods, orderingEnabled, pickupSlots, type Store } from "./storefront";

/**
 * How long a card checkout may stay unpaid before it is released. Long enough for a slow card form and a bank's
 * 3D Secure check; short enough that an abandoned checkout does not hold a limited promo code for long.
 */
export const ABANDONED_CHECKOUT_MINUTES = 30;
const RELEASE_RETRY_MINUTES = 10;
const MIN_CHARGE_CENTS = 50;

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

function orderTokenSecret(): string {
  const secret = process.env.ORDER_TOKEN_SECRET;
  if (process.env.NODE_ENV === "production" && (!secret || secret.length < 32 || /change-me|dev-only/i.test(secret))) {
    throw new Error("Production requires a strong ORDER_TOKEN_SECRET");
  }
  if (secret) return secret;
  return "dev-only-order-token-secret";
}

// Preserve status links issued before orders had their own token source.
export function orderToken(restaurantId: string, legacyKey: string): string {
  return crypto.createHmac("sha256", orderTokenSecret()).update(`${restaurantId}:${legacyKey}`).digest("base64url");
}

function newOrderToken(restaurantId: string, orderId: string): string {
  return crypto.createHmac("sha256", orderTokenSecret()).update(`order-link:${restaurantId}:${orderId}`).digest("base64url");
}

export type CheckoutInput = {
  items: CartLineInput[];
  tipCents: number;
  promoCode?: string;
  pickupTime?: string;
  customer: { name: string; phone: string };
};

type OrderRow = typeof orders.$inferSelect;

// Calls to the payment provider never run inside a transaction that holds an order's row lock: a slow provider would
// otherwise hold a pooled connection per call in flight and could exhaust the pool for every restaurant. An order
// records the provider step it is waiting on (claimed under a short lock), the call is made with no transaction open,
// and a second short transaction records the outcome. Every provider call uses a fixed idempotency key, so a step left
// behind by a crash is taken over and repeated once it is stale.
type PaymentOperation = "capture" | "cancel" | "refund" | "release";
export const PAYMENT_OPERATION_STALE_MS = 2 * 60_000;

/** True while another request is waiting on the payment provider for this order. */
function paymentOperationInProgress(order: OrderRow, now = Date.now()): boolean {
  return !!order.paymentOperation && !!order.paymentOperationAt && now - order.paymentOperationAt.getTime() < PAYMENT_OPERATION_STALE_MS;
}

function refuseWhileBusy(order: OrderRow) {
  if (paymentOperationInProgress(order)) throw new HttpError(409, "This order's payment is being updated. Try again in a moment.");
}

/** One request's claim on an order's payment step: the step and the moment it was claimed. */
type PaymentClaim = { operation: PaymentOperation; at: Date };

async function claimPaymentOperation(db: Tx, orderId: string, operation: PaymentOperation): Promise<PaymentClaim> {
  // Stored to the millisecond, so the claim reads back exactly as written.
  const claim = { operation, at: new Date() };
  await db.update(orders).set({ paymentOperation: operation, paymentOperationAt: claim.at }).where(eq(orders.id, orderId));
  return claim;
}

/** True while this claim is still the order's: a stale claim can be taken over by another request. */
function holdsClaim(order: OrderRow, claim: PaymentClaim): boolean {
  return order.paymentOperation === claim.operation && order.paymentOperationAt?.getTime() === claim.at.getTime();
}

/** Clears this claim only, never a newer one another request took over. */
async function clearPaymentOperation(db: Tx, orderId: string, claim: PaymentClaim) {
  await db.update(orders).set({ paymentOperation: null, paymentOperationAt: null })
    .where(and(eq(orders.id, orderId), eq(orders.paymentOperation, claim.operation), eq(orders.paymentOperationAt, claim.at)));
}

/** Gives up a claimed step after the provider call failed, so the action can be tried again at once. */
async function abandonPaymentOperation(restaurantId: string, orderId: string, claim: PaymentClaim) {
  try {
    await withTenant(restaurantId, (db) => clearPaymentOperation(db, orderId, claim));
  } catch (error) {
    // The claim goes stale by itself, so the order is only held back for a couple of minutes.
    log.error("payment.operation_clear_failed", { orderId, operation: claim.operation, error });
  }
}

/** Set when the order comes from a table's QR code. */
export type DineInContext = { tableId: string; tableLabel: string; payLater: boolean };

async function loadPayment(db: Tx, orderId: string) {
  const rows = await db.select().from(payments).where(eq(payments.orderId, orderId));
  return rows[0] ?? null;
}

/** A keyed fingerprint of a request, so a reused idempotency key can be told apart from a genuine retry. */
export function signRequest(...parts: unknown[]): string {
  return crypto.createHmac("sha256", orderTokenSecret()).update(JSON.stringify(parts)).digest("hex");
}

function fingerprint(input: CheckoutInput, retryProof?: string, dineIn?: DineInContext): string {
  const lines = input.items.map((line) => JSON.stringify([
    line.itemId, line.quantity, [...line.optionIds].sort(), line.note?.trim() || null,
  ])).sort();
  return crypto.createHmac("sha256", orderTokenSecret()).update(JSON.stringify([
    "checkout-v1", retryProof ?? null, lines, input.tipCents,
    input.pickupTime ? new Date(input.pickupTime).toISOString() : null,
    input.customer.name, input.customer.phone,
    // Appended only for table orders, so fingerprints stored for pickup orders keep matching.
    ...(dineIn ? [["dine-in", dineIn.tableId, dineIn.payLater]] : []),
    // Likewise only when a code is used, so fingerprints stored for orders without one keep matching.
    ...(input.promoCode?.trim() ? [["promo", normalizeCode(input.promoCode)]] : []),
  ])).digest("hex");
}

async function legacyFingerprint(db: Tx, order: OrderRow): Promise<string> {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  return fingerprint({
    items: items.map((item) => ({
      itemId: item.itemId ?? "",
      quantity: item.quantity,
      optionIds: (item.options as { id: string }[]).map((option) => option.id),
      note: item.note ?? undefined,
    })),
    tipCents: order.tipCents,
    pickupTime: order.pickupType === "scheduled" ? order.pickupAt.toISOString() : undefined,
    customer: { name: order.customerName, phone: order.customerPhone },
  });
}

async function paymentAccount(db: Tx, order: OrderRow): Promise<string | null> {
  if (order.requestFingerprint) return order.providerAccountId;
  const [restaurant] = await db.select({ account: restaurants.stripeAccountId }).from(restaurants);
  return restaurant?.account ?? null;
}

export async function createCheckout(
  store: Store, input: CheckoutInput, idempotencyKey: string, now = new Date(), retryProof?: string, dineIn?: DineInContext,
) {
  const { restaurant } = store;
  const payLater = !!dineIn?.payLater;
  const requestFingerprint = fingerprint(input, retryProof, dineIn);

  const saved = await withTenant(restaurant.id, async (db) => {
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${restaurant.id + ":" + idempotencyKey}, 0))`);
    const [existing] = await db.select().from(orders).where(eq(orders.idempotencyKey, idempotencyKey));
    if (existing) {
      const matches = existing.requestFingerprint
        ? existing.requestFingerprint === requestFingerprint
        : await legacyFingerprint(db, existing) === fingerprint(input);
      if (!matches) {
        throw new HttpError(409, "This request key was already used for a different order");
      }
      return existing;
    }

    const [account] = await db.select().from(restaurants).where(eq(restaurants.id, restaurant.id)).for("update");
    if (!account || !orderingEnabled({ ...restaurant, ...account })) {
      throw new HttpError(409, "Online ordering is paused right now");
    }
    if (dineIn && !account.dineInEnabled) throw new HttpError(409, "This restaurant is not taking table orders right now");
    if (payLater && !account.payLaterEnabled) throw new HttpError(409, "Paying at the table is not available. Please pay by card.");
    const currentStore = { ...store, restaurant: { ...restaurant, ...account } };
    // The code is checked again here, under the restaurant lock, whatever the quote said: it may have run out since.
    const promo = input.promoCode?.trim() ? await loadPromo(db, input.promoCode) : null;
    if (input.promoCode?.trim() && !promo) throw new PromoError("That promo code isn't valid");
    const cart = priceCart(store.menu, input.items, { taxRateBps: account.taxRateBps, tipCents: input.tipCents, discount: promo ? promoRule(promo, now) : undefined });
    // The minimum only exists because card processors reject tiny charges; a bill paid at the table has no such limit.
    if (!payLater && cart.totalCents < MIN_CHARGE_CENTS) throw new HttpError(422, "The order total must be at least $0.50");
    if (cart.totalCents > 99_999_999) throw new HttpError(422, "The order total exceeds the supported payment limit");

    let pickupAt: Date | null;
    if (dineIn) {
      // Seated guests do not choose a pickup time; this is the kitchen's estimate of when food comes out.
      pickupAt = new Date(now.getTime() + account.minPrepMinutes * 60_000);
    } else if (input.pickupTime) {
      pickupAt = new Date(input.pickupTime);
      if (!pickupSlots(currentStore, now).some((slot) => slot.getTime() === pickupAt?.getTime())) {
        throw new HttpError(422, "Cart has problems", [{ line: null, message: "That pickup time is no longer available" }]);
      }
    } else {
      pickupAt = asapPickup(currentStore, now);
      if (!pickupAt) throw new HttpError(409, "ASAP pickup is unavailable. Choose a scheduled pickup time.");
    }

    if (!payLater) {
      const provider = await getProvider();
      if (provider.name === "stripe" && (!account.stripeAccountId || !process.env.STRIPE_PUBLISHABLE_KEY)) {
        throw new HttpError(503, "This restaurant cannot take card payments yet");
      }
    }
    const fee = applicationFee({
      // The fee base is the food at its full price. A discount is the restaurant's cost, not a reduction in Siamsil's fee.
      // (The fee is capped at the amount charged, so a deep discount can never make it exceed the total.)
      subtotalCents: cart.subtotalCents, totalCents: cart.totalCents,
      feeBps: account.platformFeeBps, model: account.feeModel as FeeModel,
    });
    const id = crypto.randomUUID();
    await db.update(restaurants).set({ nextOrderNumber: account.nextOrderNumber + 1 }).where(eq(restaurants.id, restaurant.id));
    if (promo) await redeemPromo(db, promo.id);
    const [order] = await db.insert(orders).values({
      id,
      restaurantId: restaurant.id,
      locationId: restaurant.defaultLocationId,
      number: account.nextOrderNumber,
      // Pay-later orders go straight to the kitchen (no card to authorize) and never get an acceptance deadline, so
      // the expiry sweep, which only looks at orders with a deadline, can never release or cancel them.
      ...(payLater ? { status: "awaiting_acceptance" } : {}),
      orderType: dineIn ? "dine_in" : "pickup",
      tableId: dineIn?.tableId ?? null,
      paymentMode: payLater ? "pay_later" : "online",
      feeCollection: payLater ? "invoice" : "platform",
      customerName: input.customer.name,
      customerPhone: input.customer.phone,
      pickupType: !dineIn && input.pickupTime ? "scheduled" : "asap",
      pickupAt,
      subtotalCents: cart.subtotalCents,
      discountCents: cart.discountCents,
      promoCode: promo?.code ?? null,
      promoId: promo?.id ?? null,
      taxCents: cart.taxCents,
      tipCents: cart.tipCents,
      totalCents: cart.totalCents,
      feeCents: fee.applicationFeeCents,
      feeSnapshot: { ...fee, plan: account.pricingPlan },
      idempotencyKey,
      requestFingerprint,
      providerAccountId: account.stripeAccountId,
      publicTokenHash: sha256(newOrderToken(restaurant.id, id)),
    }).returning();
    await db.insert(orderItems).values(cart.lines.map((line) => ({
      restaurantId: restaurant.id,
      orderId: order.id,
      itemId: line.itemId,
      name: line.name,
      unitPriceCents: line.unitPriceCents,
      quantity: line.quantity,
      options: line.options,
      note: line.note,
      lineTotalCents: line.lineTotalCents,
    })));
    return order;
  });

  // The payment is started with no transaction open. Two requests racing with the same key both reach the provider,
  // which answers both with the same payment (its idempotency key is the order id), and only one row is stored.
  const current = await withTenant(restaurant.id, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, saved.id));
    return { order, payment: await loadPayment(db, order.id), account: await paymentAccount(db, order) };
  });
  const { account } = current;
  let { order } = current;
  let payment: typeof payments.$inferSelect | null = current.payment;
  const token = order.requestFingerprint ? newOrderToken(restaurant.id, order.id) : orderToken(restaurant.id, idempotencyKey);
  const summary = (o: OrderRow) => ({ number: o.number, status: o.status, totalCents: o.totalCents, pickupAt: o.pickupAt.toISOString() });
  if (order.status !== "pending_payment") return { orderToken: token, order: summary(order), payment: null };

  const provider = await getProvider();
  if (!payment) {
    const input = {
      orderId: order.id, restaurantId: restaurant.id, amountCents: order.totalCents, feeCents: order.feeCents,
      connectedAccountId: account, description: `${restaurant.name} order #${order.number}`,
    };
    const auth = await provider.createAuthorization(input).catch(async (error: unknown) => {
      if (error instanceof HttpError) throw error;
      // A request racing this one with the same key can make Stripe refuse this call while its own is in flight.
      // Asked again a moment later, Stripe answers with that request's payment.
      await new Promise((resolve) => setTimeout(resolve, 500));
      return provider.createAuthorization(input);
    }).catch((error: unknown) => {
      if (error instanceof HttpError) throw error;
      throw new OperationalError("payment-authorization", "We could not start the payment. Please try again.");
    });
    const stored = await withTenant(restaurant.id, async (db) => {
      // The order is locked and read again: the abandoned-checkout sweep may have released it meanwhile, and a payment
      // must never be attached to an order that is no longer waiting for one.
      const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id)).for("update");
      if (fresh.status !== "pending_payment") return { order: fresh, payment: null, attached: false };
      await db.insert(payments).values({
        restaurantId: restaurant.id, orderId: order.id, provider: provider.name, providerPaymentId: auth.providerPaymentId,
        clientSecret: auth.clientSecret, amountCents: order.totalCents, feeCents: order.feeCents,
      }).onConflictDoNothing();
      return { order: fresh, payment: await loadPayment(db, order.id), attached: true };
    });
    order = stored.order;
    payment = stored.payment;
    if (!stored.attached) {
      // The payment the provider just started belongs to no order, so its hold is released (best effort: it was
      // never shown to the guest, so it cannot be paid).
      await provider.releaseUnpaid(auth.providerPaymentId, account).catch((error: unknown) =>
        log.error("checkout.orphan_release_failed", { orderId: order.id, error }));
      return { orderToken: token, order: summary(order), payment: null };
    }
    if (!payment) throw new OperationalError("payment-authorization", "We could not start the payment. Please try again.");
  }
  if (payment.provider !== provider.name) throw new HttpError(503, "This order's payment provider is unavailable");
  // A payment whose secret was cleared can no longer be paid: it was captured, cancelled or released.
  if (order.status !== "pending_payment" || !payment.clientSecret) {
    if (order.status === "pending_payment") throw new OperationalError("payment-authorization", "We could not start the payment. Please try again.");
    return { orderToken: token, order: summary(order), payment: null };
  }
  return {
    orderToken: token, order: summary(order),
    payment: { provider: provider.name, clientSecret: payment.clientSecret, ...provider.publicConfig(account) },
  };
}

/** The opening hours an order is answered in. */
async function openingHours(db: Tx, order: Pick<OrderRow, "locationId">): Promise<OpeningHours> {
  const [restaurant] = await db.select({ timeZone: restaurants.timezone }).from(restaurants);
  return { timeZone: restaurant.timeZone, periods: await openingPeriods(db, order.locationId) };
}

/** For an order that arrived while the restaurant was closed: when it opens and can answer. Null once it is open. */
async function opensAtFor(order: OrderRow, now: Date, hours: () => Promise<OpeningHours>): Promise<string | null> {
  // Inside the normal window there is nothing to look up, which is every order that arrives during service.
  const waits = order.status === "awaiting_acceptance" && order.acceptDeadline !== null
    && order.acceptDeadline.getTime() > now.getTime() + ACCEPT_WINDOW_MINUTES * 60_000;
  return waits ? answeredAfterOpening(now, order.acceptDeadline, await hours())?.toISOString() ?? null : null;
}

/** What the customer's private status page may show. */
export async function getOrderByToken(token: string) {
  const found = await pool.query("select * from public_order_by_token($1)", [sha256(token)]);
  const row = found.rows[0];
  if (!row) throw new HttpError(404, "Order not found");
  return withTenant(row.restaurant_id, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, row.order_id));
    if (!order) throw new HttpError(404, "Order not found");
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const payment = await loadPayment(db, order.id);
    const [r] = await db.select({ name: restaurants.name, slug: restaurants.slug, timezone: restaurants.timezone }).from(restaurants);
    // The holder of this private link already scanned this table's code, so it is what lets them order more or call a waiter.
    const [table] = order.tableId ? await db.select({ label: diningTables.label, qrToken: diningTables.qrToken }).from(diningTables).where(eq(diningTables.id, order.tableId)) : [];
    const inPersonRefunded = order.paymentMode === "pay_later" && (payment?.status === "refunded" || !!payment?.refundedAt);
    return {
      restaurant: r,
      orderType: order.orderType,
      paymentMode: order.paymentMode,
      // Money taken in person and later handed back is "refunded", not "paid": paidAt keeps the historical capture time
      // for reports, but the guest must never be told a cancelled order was paid.
      paid: !!order.paidAt && !inPersonRefunded,
      paymentState: (inPersonRefunded ? "refunded" : order.paidAt ? "paid" : "unpaid") as "paid" | "refunded" | "unpaid",
      table: table ?? null,
      number: order.number,
      status: order.status,
      opensAt: await opensAtFor(order, new Date(), () => openingHours(db, order)),
      // In-person refunds on pay-later orders are the restaurant's to hand back, so no card-refund message.
      refundStatus: order.paymentMode === "online" ? payment?.refundStatus ?? null : null,
      customerName: order.customerName,
      arrivedAt: order.arrivedAt?.toISOString() ?? null,
      arrivedNote: order.arrivedNote,
      pickupAt: order.pickupAt.toISOString(),
      pickupType: order.pickupType,
      prepMinutes: order.prepMinutes,
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      discountLabel: order.discountCents > 0 ? (order.promoCode ? `Promo ${order.promoCode}` : "Discount") : null,
      taxCents: order.taxCents,
      tipCents: order.tipCents,
      totalCents: order.totalCents,
      items: items.map((i) => ({ name: i.name, quantity: i.quantity, options: i.options, note: i.note, lineTotalCents: i.lineTotalCents })),
    };
  });
}

async function recordRefund(
  db: Tx, order: OrderRow, payment: NonNullable<Awaited<ReturnType<typeof loadPayment>>>,
  refund: Refund, attempt: number, at: Date,
) {
  if (payment.refundedAt || attempt < payment.refundAttempt) return;
  if (attempt === payment.refundAttempt && payment.refundStatus === "failed" && refund.status === "pending") return;
  const succeeded = refund.status === "succeeded";
  await db.update(payments).set({
    status: succeeded ? "refunded" : "captured",
    refundId: refund.id, refundAttempt: attempt, refundStatus: refund.status, refundCheckedAt: new Date(),
    refundedAt: succeeded ? at : null,
  }).where(eq(payments.id, payment.id));
  // Siamsil's own refunds return the whole payment and its fee (refund_application_fee). Whatever an earlier partial
  // refund already returned is not counted twice.
  if (succeeded) await addFullRefund(db, payment, refund.id, payment.feeCents, "siamsil", at);

  if (refund.status !== "failed" && order.status !== "completed") {
    await db.update(orders).set({ status: "cancelled", cancelledAt: order.cancelledAt ?? at }).where(eq(orders.id, order.id));
  } else if (order.status === "cancelled" && payment.refundStatus === "pending") {
    await db.update(orders).set({ status: order.readyAt ? "ready" : "accepted", cancelledAt: null }).where(eq(orders.id, order.id));
  }
}

/** Records a provider event and applies it in the same transaction. */
export const ARRIVAL_NOTE_MAX = 60;

/**
 * A guest's note to the kitchen, tidied: control characters become spaces, invisible and direction-changing characters (which can
 * make text display backwards or hide it) are removed, whitespace is collapsed, and empty means none.
 */
export function cleanArrivalNote(raw: string | null | undefined): string | null {
  const note = (raw ?? "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (note.length > ARRIVAL_NOTE_MAX) throw new HttpError(400, `Keep the note under ${ARRIVAL_NOTE_MAX + 1} characters`);
  return note || null;
}

/**
 * A pickup guest tells the kitchen they have arrived. Works only through the guest's private order link, only for a pickup order
 * the kitchen has accepted, and only once: pressing it again returns the first arrival and never changes it.
 */
export async function markGuestArrived(token: string, noteRaw?: string | null) {
  const note = cleanArrivalNote(noteRaw);
  const found = await pool.query("select * from public_order_by_token($1)", [sha256(token)]);
  const row = found.rows[0];
  if (!row) throw new HttpError(404, "Order not found");
  return withTenant(row.restaurant_id, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, row.order_id)).for("update");
    if (!order) throw new HttpError(404, "Order not found");
    if (order.orderType !== "pickup") throw new HttpError(409, "Arrival notices are for pickup orders");
    if (order.arrivedAt && ["accepted", "ready", "completed"].includes(order.status)) {
      return { arrivedAt: order.arrivedAt.toISOString(), arrivedNote: order.arrivedNote };
    }
    if (order.status === "awaiting_acceptance") throw new HttpError(409, "The restaurant hasn't accepted this order yet");
    if (!["accepted", "ready"].includes(order.status)) throw new HttpError(409, "This order is no longer active");
    const now = new Date();
    await db.update(orders).set({ arrivedAt: now, arrivedNote: note }).where(eq(orders.id, order.id));
    return { arrivedAt: now.toISOString(), arrivedNote: note };
  });
}

/**
 * Records a provider event and applies it in the same transaction. A late or repeated event is answered "applied" but
 * often changes nothing; pass `report` to learn whether this event moved an order or payment (payment recovery needs it).
 */
export async function applyPaymentEvent(event: PaymentEvent, report?: { changed: boolean }): Promise<"applied" | "duplicate" | "ignored"> {
  if (!event.restaurantId || !event.orderId) {
    // Money moved on a payment Siamsil cannot place. Never dropped silently.
    if (event.type === "refund" || event.type === "dispute") {
      const id = await queueAlertNow(`payment-event-unmatched:${event.type}:${event.eventId}`, "A Stripe refund or dispute could not be matched to an order", { eventId: event.eventId, type: event.type });
      if (id) await deliverQueuedAlerts([id]);
    }
    return "ignored";
  }
  const orderId = event.orderId;
  const restaurantId = event.restaurantId;
  const provider = await getProvider();
  // Alerts are saved in the transaction and sent once it has committed: a rolled-back event never raises one, and one
  // that committed is never lost (the order worker retries any that could not be sent).
  const queued: string[] = [];
  const result = await withTenant(event.restaurantId, async (db): Promise<"applied" | "duplicate" | "ignored"> => {
    const seen = await db.execute(
      sql`insert into webhook_events (provider, event_id, type) values (${provider.name}, ${event.eventId}, ${event.type}) on conflict do nothing returning event_id`,
    );
    if (seen.rows.length === 0) return "duplicate";

    // A refund or dispute whose order, account or payment does not match is money Siamsil cannot place: alert on it.
    const unmatched = async () => {
      if (event.type === "refund" || event.type === "dispute") {
        queued.push(await queueAlert(db, `payment-event-unmatched:${event.type}:${event.eventId}`, "A Stripe refund or dispute could not be matched to an order", { eventId: event.eventId, type: event.type }));
      }
      return "ignored" as const;
    };
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order || (provider.name === "stripe" && event.account !== await paymentAccount(db, order))) return await unmatched();
    // A request is waiting on the provider for this order; its outcome is recorded first, then this event is retried.
    if (paymentOperationInProgress(order)) throw new HttpError(503, "This order's payment is being updated. Retry this event.");
    const payment = await loadPayment(db, order.id);
    if (!payment) throw new HttpError(503, "The payment is still being registered. Retry this event.");
    if (payment.provider !== provider.name || payment.providerPaymentId !== event.providerPaymentId) return await unmatched();

    const at = event.occurredAt ?? new Date();
    if (event.type === "dispute" && event.dispute) {
      const dispute = event.dispute;
      const outcome = await recordDispute(db, payment, dispute, at);
      const fields = { orderId, restaurantId, disputeId: dispute.id, amountCents: dispute.amountCents, reason: dispute.reason, status: dispute.status };
      // The alert follows the dispute's status, not whether this was its first event: a dispute Stripe first reports
      // already closed (or closed as a warning) gets a closing alert, never a "respond by the deadline" one.
      const closed = ["won", "lost", "warning_closed"].includes(dispute.status);
      if (outcome !== "stale" && closed) {
        queued.push(await queueAlert(db, `payment-dispute-closed:${dispute.id}`, `A card payment dispute was closed: ${dispute.status}`, fields));
      } else if (outcome === "opened") {
        queued.push(await queueAlert(db, `payment-dispute:${dispute.id}`, "A customer disputed a card payment. Respond in the Stripe Dashboard before the deadline", fields));
      }
    } else if (event.type === "refund" && event.refund) {
      const refund = event.refund;
      if (refund.attempt === null) {
        if (provider.name !== "stripe" || !event.account || refund.status !== "succeeded") return "ignored";
        if (!payment.capturedAt) throw new HttpError(503, "The capture is still being registered. Retry this event.");
        // A refund made in the Stripe Dashboard, in full or in part. It is recorded as it happened, with the part of
        // Siamsil's fee Stripe says it gave back.
        const so = await refundedSoFar(db, payment.id);
        const feeRefunded = refund.feeRefundedTotalCents === null ? 0 : Math.min(payment.feeCents, refund.feeRefundedTotalCents) - so.feeCents;
        const added = await addRefund(db, payment, {
          providerRefundId: refund.id, amountCents: refund.amountCents, feeRefundedCents: feeRefunded, source: "stripe_dashboard", at,
        });
        if (so.amountCents + (added ? refund.amountCents : 0) >= payment.amountCents) {
          await recordRefund(db, order, payment, refund, payment.refundAttempt, at);
        } else if (added) {
          queued.push(await queueAlert(db, `payment-partial-refund:${refund.id}`, "Part of a card payment was refunded in the Stripe Dashboard. The order is unchanged", {
            orderId, restaurantId, refundId: refund.id, amountCents: refund.amountCents, paymentCents: payment.amountCents,
          }));
        }
        if (added && feeRefunded <= 0 && payment.feeCents > 0) {
          log.info("payment.outside_refund_kept_fee", { orderId, refundId: refund.id });
        }
        return "applied";
      }
      if (!payment.capturedAt) throw new HttpError(503, "The capture is still being registered. Retry this event.");
      await recordRefund(db, order, payment, refund, refund.attempt, at);
    } else if (event.type === "captured") {
      if (!payment.capturedAt && !payment.refundedAt && payment.status !== "refunded") {
        if (report) report.changed = true;
        await db.update(payments).set({ status: "captured", capturedAt: at, clientSecret: null }).where(eq(payments.id, payment.id));
        if (["pending_payment", "awaiting_acceptance", "payment_failed"].includes(order.status)) {
          // A failed payment gave its promo use back; the order is going ahead after all, so take it again.
          if (order.status === "payment_failed") await retakePromoUse(db, order.promoId);
          await db.update(orders).set({ status: "accepted", decidedAt: at, paidAt: at }).where(eq(orders.id, order.id));
        }
      }
    } else if (payment.capturedAt || ["canceled", "refunded"].includes(payment.status)) {
      return "ignored";
    } else if (event.type === "authorized" && order.status === "pending_payment") {
      if (report) report.changed = true;
      await db.update(payments).set({ status: "authorized", clientSecret: null }).where(eq(payments.id, payment.id));
      await db.update(orders).set({
        status: "awaiting_acceptance", acceptDeadline: acceptDeadline(new Date(), order.pickupAt, await openingHours(db, order)),
        // A late webhook may follow a release attempt that set this; the acceptance countdown must not wait for it.
        expiryRetryAt: null,
      }).where(eq(orders.id, order.id));
    } else if (event.type === "failed" && !event.retryable && order.status === "pending_payment") {
      if (report) report.changed = true;
      await db.update(payments).set({ status: "failed", clientSecret: null }).where(eq(payments.id, payment.id));
      await db.update(orders).set({ status: "payment_failed" }).where(eq(orders.id, order.id));
      await returnPromoUse(db, order.promoId);
    } else if (event.type === "canceled" && ["pending_payment", "awaiting_acceptance", "payment_failed"].includes(order.status)) {
      if (report) report.changed = true;
      await db.update(payments).set({ status: "canceled", clientSecret: null }).where(eq(payments.id, payment.id));
      await db.update(orders).set({ status: "cancelled", decidedAt: at }).where(eq(orders.id, order.id));
      if (order.status !== "payment_failed") await returnPromoUse(db, order.promoId);
    }
    return "applied";
  });
  await deliverQueuedAlerts(queued);
  return result;
}

export type Decision = "accept" | "decline" | "expire";

/** Kitchen decision on an order that is waiting. Accept captures the money; decline and expiry release the hold. */
export async function decideOrder(
  restaurantId: string, orderId: string, decision: Decision, requestedAt?: Date, prepMinutes?: number, inPersonRefundReturned = false,
) {
  type Plan =
    | { done: { status: string; refundInPerson: boolean } }
    | { operation: PaymentOperation; claim: PaymentClaim; effective: Decision; now: Date; providerPaymentId: string; account: string | null };
  // First, a short transaction checks the order and, for a card order, claims the provider step.
  const plan = await withTenant(restaurantId, async (db): Promise<Plan> => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new HttpError(404, "Order not found");
    // A repeated confirmation of a decline whose refund was already recorded is answered, not refused, so a lost
    // response can be retried safely.
    if (order.status === "declined" && decision === "decline" && inPersonRefundReturned && order.paymentMode === "pay_later") {
      const settled = await loadPayment(db, order.id);
      if (settled?.provider === "manual" && settled.status === "refunded") return { done: { status: "declined", refundInPerson: true } };
    }
    if (order.status !== "awaiting_acceptance") throw new HttpError(409, `This order is already ${order.status.replaceAll("_", " ")}`);
    refuseWhileBusy(order);
    // Pay-later orders have no card payment at all: accepting only tells the kitchen to start.
    const online = order.paymentMode === "online";
    const payment = online ? await loadPayment(db, order.id) : null;
    if (online && !payment) throw new HttpError(409, "This order has no payment");

    const now = requestedAt ?? new Date();
    const lapsed = order.acceptDeadline !== null && order.acceptDeadline.getTime() <= now.getTime();
    const effective: Decision = lapsed ? "expire" : decision;
    if (effective === "expire" && !lapsed) throw new HttpError(409, "The acceptance deadline has not passed");

    if (!payment) return { done: await finishDecision(db, order, null, effective, now, prepMinutes, inPersonRefundReturned) };
    const operation: PaymentOperation = effective === "accept" ? "capture" : "cancel";
    const claim = await claimPaymentOperation(db, order.id, operation);
    return { operation, claim, effective, now, providerPaymentId: payment.providerPaymentId, account: await paymentAccount(db, order) };
  });
  if ("done" in plan) return plan.done;

  // Then the provider is called with no transaction open.
  try {
    const provider = await getProvider();
    if (plan.operation === "capture") await provider.capture(plan.providerPaymentId, plan.account);
    else await provider.cancel(plan.providerPaymentId, plan.account);
  } catch {
    await abandonPaymentOperation(restaurantId, orderId, plan.claim);
    throw plan.operation === "capture"
      ? new OperationalError("payment-capture", "The payment could not be captured. Try again.")
      : new OperationalError("payment-hold-release", "The card hold could not be released. Try again.");
  }

  // Finally a second short transaction records what the provider did.
  return withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    // Nothing else may decide an order while its step is claimed, so the claim is only lost after it went stale and
    // another request took the step over. That request repeats the same provider call and records the decision.
    if (!holdsClaim(order, plan.claim)) return { status: order.status, refundInPerson: false };
    await clearPaymentOperation(db, orderId, plan.claim);
    if (order.status !== "awaiting_acceptance") return { status: order.status, refundInPerson: false };
    return finishDecision(db, order, await loadPayment(db, order.id), plan.effective, plan.now, prepMinutes, inPersonRefundReturned);
  });
}

/** Records a decision once any card step is done: a card order's payment was captured or its hold released. */
async function finishDecision(
  db: Tx, order: OrderRow, payment: typeof payments.$inferSelect | null | undefined, effective: Decision, now: Date,
  prepMinutes: number | undefined, inPersonRefundReturned: boolean,
): Promise<{ status: string; refundInPerson: boolean }> {
  if (effective === "accept") {
    const decidedAt = new Date();
    const readyAt = prepMinutes === undefined ? order.pickupAt : new Date(decidedAt.getTime() + prepMinutes * 60_000);
    const pickupAt = order.pickupType === "scheduled" && order.pickupAt > readyAt ? order.pickupAt : readyAt;
    if (payment) await db.update(payments).set({ status: "captured", capturedAt: decidedAt, clientSecret: null }).where(eq(payments.id, payment.id));
    await db.update(orders)
      .set({ status: "accepted", decidedAt, prepMinutes: prepMinutes ?? null, pickupAt, ...(payment ? { paidAt: decidedAt } : {}) })
      .where(eq(orders.id, order.id));
    return { status: "accepted", refundInPerson: false };
  }

  if (payment) await db.update(payments).set({ status: "canceled", clientSecret: null }).where(eq(payments.id, payment.id));
  const status = effective === "decline" ? "declined" : "expired";
  // Declining an order the guest already paid for in person means handing the money back. The refund is only
  // recorded once staff confirm the money has been returned, never on a guess.
  const refundInPerson = !payment && !!order.paidAt;
  if (refundInPerson) {
    const manual = await loadPayment(db, order.id);
    if (!manual || manual.provider !== "manual" || manual.status !== "captured") {
      throw new HttpError(409, "There is no settled in-person payment to refund");
    }
    if (!inPersonRefundReturned) {
      throw new HttpError(409, "Return the payment in person and confirm the refund before declining this order");
    }
    await db.update(payments).set({ status: "refunded", refundStatus: "succeeded", refundedAt: now }).where(eq(payments.id, manual.id));
    // An in-person refund means Siamsil does not bill its fee for the order, as reports have always assumed.
    await addFullRefund(db, manual, `in_person_${manual.id}`, order.feeCents, "in_person", now);
  }
  await db.update(orders).set({ status, decidedAt: now }).where(eq(orders.id, order.id));
  await returnPromoUse(db, order.promoId);
  return { status, refundInPerson };
}

export type Step = "ready" | "complete";

/** Moves an accepted order along the kitchen line: accepted -> ready -> completed. */
export async function advanceOrder(restaurantId: string, orderId: string, step: Step, now = new Date()) {
  return withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new HttpError(404, "Order not found");
    // A refund in flight is about to cancel this order.
    refuseWhileBusy(order);
    const allowed: Record<Step, string[]> = { ready: ["accepted"], complete: ["accepted", "ready"] };
    if (!allowed[step].includes(order.status)) throw new HttpError(409, `This order is ${order.status.replaceAll("_", " ")}`);
    const patch = step === "ready"
      ? { status: "ready", readyAt: now }
      : { status: "completed", completedAt: now, readyAt: order.readyAt ?? now, ...(order.orderType === "dine_in" ? { servedAt: now } : {}) };
    await db.update(orders).set(patch).where(eq(orders.id, order.id));
    return { status: patch.status };
  });
}

/** Cancels an accepted order and refunds a card charge or records a confirmed in-person refund. */
export async function cancelAcceptedOrder(
  restaurantId: string, orderId: string, now = new Date(), inPersonRefundReturned = false,
) {
  type Result = { status: string; refundStatus: Refund["status"] | null; refundInPerson: boolean };
  type Plan = { done: Result } | { claim: PaymentClaim; attempt: number; providerPaymentId: string; account: string | null; feeCents: number };
  // First, a short transaction checks the order and, for a card refund, claims the provider step.
  const plan = await withTenant(restaurantId, async (db): Promise<Plan> => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new HttpError(404, "Order not found");
    const payment = await loadPayment(db, order.id);
    if (order.status === "cancelled" && order.paymentMode === "pay_later"
      && payment?.provider === "manual" && payment.status === "refunded" && inPersonRefundReturned) {
      return { done: { status: "cancelled", refundStatus: null, refundInPerson: true } };
    }
    if (!["accepted", "ready"].includes(order.status)) throw new HttpError(409, `This order is ${order.status.replaceAll("_", " ")}`);
    refuseWhileBusy(order);

    if (order.paymentMode === "pay_later") {
      if (payment) {
        if (payment.provider !== "manual" || payment.status !== "captured") {
          throw new HttpError(409, "There is no settled in-person payment to refund");
        }
        if (!inPersonRefundReturned) {
          throw new HttpError(409, "Return the payment in person and confirm the refund before cancelling this order");
        }
        await db.update(payments).set({ status: "refunded", refundStatus: "succeeded", refundedAt: now }).where(eq(payments.id, payment.id));
        await addFullRefund(db, payment, `in_person_${payment.id}`, order.feeCents, "in_person", now);
      }
      await db.update(orders).set({ status: "cancelled", cancelledAt: now }).where(eq(orders.id, order.id));
      return { done: { status: "cancelled", refundStatus: null, refundInPerson: !!payment } };
    }
    if (!payment || payment.status !== "captured") throw new HttpError(409, "There is no captured payment to refund");
    const claim = await claimPaymentOperation(db, order.id, "refund");
    return {
      claim, attempt: payment.refundAttempt + 1, providerPaymentId: payment.providerPaymentId,
      account: await paymentAccount(db, order), feeCents: payment.feeCents,
    };
  });
  if ("done" in plan) return plan.done;

  // Then the provider is called with no transaction open. The attempt number is part of the refund's idempotency key,
  // so repeating this step after a crash asks for the same refund, never a second one.
  let refund: Refund;
  try {
    const provider = await getProvider();
    refund = await provider.refund({
      orderId, restaurantId, providerPaymentId: plan.providerPaymentId, connectedAccountId: plan.account,
      feeCents: plan.feeCents, attempt: plan.attempt,
    });
  } catch {
    await abandonPaymentOperation(restaurantId, orderId, plan.claim);
    throw new OperationalError("payment-refund", "The refund could not be started. Try again.");
  }

  // Finally a second short transaction records the refund.
  return withTenant(restaurantId, async (db): Promise<Result> => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    const payment = await loadPayment(db, orderId);
    // The claim is only lost after it went stale and another request took the refund over. It asks for the same
    // refund (same attempt, same idempotency key) and records it, so this request reports what is recorded so far.
    if (!holdsClaim(order, plan.claim)) return { status: order.status, refundStatus: (payment?.refundStatus ?? null) as Result["refundStatus"], refundInPerson: false };
    await clearPaymentOperation(db, orderId, plan.claim);
    if (payment) await recordRefund(db, order, payment, refund, plan.attempt, now);
    return { status: refund.status === "failed" ? order.status : "cancelled", refundStatus: refund.status, refundInPerson: false };
  });
}

/** Releases every order that waited past its deadline. Meant to run every minute or so. */
export async function expireStaleOrders(limit = 50): Promise<number> {
  const due = await pool.query("select * from orders_past_deadline($1)", [limit]);
  let expired = 0;
  for (let index = 0; index < due.rows.length; index += 4) {
    await Promise.all(due.rows.slice(index, index + 4).map(async (row) => {
      try {
        await decideOrder(row.restaurant_id, row.order_id, "expire");
        expired++;
      } catch (error) {
        if (error instanceof HttpError && [404, 409].includes(error.status)) return;
        await alert("order-expiry", "Unable to expire an order and release its hold", { orderId: row.order_id, restaurantId: row.restaurant_id });
        try {
          await withTenant(row.restaurant_id, (db) => db.update(orders)
            .set({ expiryRetryAt: new Date(Date.now() + 2 * 60_000) })
            .where(and(eq(orders.id, row.order_id), eq(orders.status, "awaiting_acceptance"))));
        } catch {
          log.error("order.expiry_retry_failed", { orderId: row.order_id });
        }
      }
    }));
  }
  return expired;
}

/**
 * Releases one card checkout nobody finished paying for: the payment is cancelled, the promo use is given back, and the
 * order becomes "abandoned", which staff never see. Returns false, changing nothing, if the order moved on in the
 * meantime or the card turned out to have gone through (its webhook is late; that order is looked at again later).
 */
export async function releaseAbandonedCheckout(restaurantId: string, orderId: string, now = new Date()): Promise<boolean> {
  // First, a short transaction checks the order and claims the provider step.
  const plan = await withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order || order.status !== "pending_payment" || paymentOperationInProgress(order)) return null;
    if (now.getTime() - order.createdAt.getTime() < ABANDONED_CHECKOUT_MINUTES * 60_000) return null;
    const payment = await loadPayment(db, order.id);
    if (!payment) {
      // No payment was ever started, so there is nothing to cancel with the provider.
      await abandonCheckout(db, order, now);
      return { released: true } as const;
    }
    const provider = await getProvider();
    if (payment.provider !== provider.name) throw new Error("This checkout's payment provider is unavailable");
    const claim = await claimPaymentOperation(db, order.id, "release");
    return { claim, providerPaymentId: payment.providerPaymentId, account: await paymentAccount(db, order) };
  });
  if (!plan) return false;
  if ("released" in plan) return true;

  // Then the provider is called with no transaction open.
  let outcome: "released" | "authorized";
  try {
    outcome = await (await getProvider()).releaseUnpaid(plan.providerPaymentId, plan.account);
  } catch (error) {
    await abandonPaymentOperation(restaurantId, orderId, plan.claim);
    throw error;
  }

  // Finally a second short transaction records the outcome.
  const recorded = await withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    // Lost only after the claim went stale and another sweep took it over; that sweep records the outcome.
    if (!holdsClaim(order, plan.claim)) return "skipped" as const;
    await clearPaymentOperation(db, orderId, plan.claim);
    if (order.status !== "pending_payment") return "skipped" as const;
    if (outcome === "authorized") {
      await db.update(orders).set({ expiryRetryAt: new Date(now.getTime() + RELEASE_RETRY_MINUTES * 60_000) }).where(eq(orders.id, orderId));
      return "authorized" as const;
    }
    await db.update(payments).set({ status: "canceled", clientSecret: null }).where(eq(payments.orderId, orderId));
    await abandonCheckout(db, order, now);
    return "released" as const;
  });
  const released = recorded === "released";
  if (recorded === "authorized") {
    await alert("checkout-authorized-without-webhook", "A card checkout was paid but its payment webhook has not arrived", { orderId, restaurantId });
  }
  return released;
}

async function abandonCheckout(db: Tx, order: OrderRow, now: Date) {
  await db.update(orders).set({ status: "abandoned", decidedAt: now }).where(eq(orders.id, order.id));
  await returnPromoUse(db, order.promoId);
}

/** Releases every card checkout left unpaid for longer than ABANDONED_CHECKOUT_MINUTES. Meant to run every minute or so. */
export async function releaseAbandonedCheckouts(limit = 50): Promise<number> {
  const due = await pool.query("select * from checkouts_abandoned($1, $2)", [ABANDONED_CHECKOUT_MINUTES, limit]);
  let released = 0;
  for (let index = 0; index < due.rows.length; index += 4) {
    await Promise.all(due.rows.slice(index, index + 4).map(async (row) => {
      try {
        if (await releaseAbandonedCheckout(row.restaurant_id, row.order_id)) released++;
      } catch (error) {
        log.error("checkout.release_failed", { orderId: row.order_id, restaurantId: row.restaurant_id, error });
        await alert("checkout-release", "Unable to release an abandoned checkout", { orderId: row.order_id, restaurantId: row.restaurant_id });
        try {
          await withTenant(row.restaurant_id, (db) => db.update(orders)
            .set({ expiryRetryAt: new Date(Date.now() + RELEASE_RETRY_MINUTES * 60_000) })
            .where(and(eq(orders.id, row.order_id), eq(orders.status, "pending_payment"))));
        } catch {
          log.error("checkout.release_retry_failed", { orderId: row.order_id });
        }
      }
    }));
  }
  return released;
}

// --- Payments whose "authorized" webhook never arrived --------------------------------------------------------------
//
// An order waits in pending_payment until the provider says the card was authorized. If that webhook is lost (the
// endpoint was disabled, or the app was down for longer than the provider keeps retrying), the hold exists at the
// provider but the order never reaches the kitchen or the Orders list. The worker asks the provider instead, then either
// sends the order on or releases the hold. Unpaid checkouts are left to releaseAbandonedCheckouts.

/** A late authorization is still sent to the kitchen if the order is no older than this. Past it, the hold is released. */
export const REVIVE_WINDOW_MS = 10 * 60_000;

type RecoveryOutcome = "recovered" | "released" | "reconciled" | "skipped" | "error";

export async function recoverPendingPayments(limit = 12, now = new Date()): Promise<{ recovered: number; released: number; reconciled: number }> {
  const counts = { recovered: 0, released: 0, reconciled: 0 };
  const due = await pool.query("select * from pending_payments_due($1)", [limit]);
  if (due.rows.length === 0) return counts;
  const provider = await getProvider();
  if (!provider.retrieveAuthorization) return counts;

  for (let index = 0; index < due.rows.length; index += 4) {
    await Promise.all(due.rows.slice(index, index + 4).map(async (row) => {
      let outcome: RecoveryOutcome = "error";
      try {
        outcome = await recoverOnePayment(provider, row.restaurant_id, row.order_id, now);
      } catch (error) {
        log.error("payment.recovery_failed", { orderId: row.order_id, error: error instanceof Error ? error.message : String(error) });
        await alert("payment-recovery-failed", "Could not recover a payment whose confirmation is missing", { orderId: row.order_id, restaurantId: row.restaurant_id });
      }
      if (outcome === "recovered" || outcome === "released" || outcome === "reconciled") counts[outcome]++;
    }));
  }
  return counts;
}

async function recoverOnePayment(provider: PaymentProvider, restaurantId: string, orderId: string, now: Date): Promise<RecoveryOutcome> {
  // 1. Note that we looked, so a failing lookup is retried after a minute and not on every sweep. No lock is held while
  //    we wait for the provider, and an order another request is already updating with the provider is left alone.
  const look = await withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    const payment = order ? await loadPayment(db, order.id) : null;
    if (!order || !payment || order.status !== "pending_payment" || payment.status !== "requires_payment") return null;
    if (payment.provider !== provider.name || paymentOperationInProgress(order, now.getTime())) return null;
    if (payment.authorizationCheckedAt && now.getTime() - payment.authorizationCheckedAt.getTime() < 60_000) return null;
    await db.update(payments).set({ authorizationCheckedAt: now }).where(eq(payments.id, payment.id));
    return { order, payment, account: await paymentAccount(db, order) };
  });
  if (!look) return "skipped";

  const state = await provider.retrieveAuthorization!(look.payment.providerPaymentId, look.account);
  const apply = async (type: "authorized" | "captured" | "canceled") => {
    const report = { changed: false };
    // The same payment and state always gives the same event id, so repeating recovery can never apply it twice.
    await applyPaymentEvent({
      eventId: `recovery:${look.payment.providerPaymentId}:${type}`,
      type, occurredAt: now,
      providerPaymentId: look.payment.providerPaymentId, restaurantId, orderId, account: look.account,
    }, report);
    return report.changed;
  };

  if (state.status === "authorized") {
    if (state.amountCents !== look.payment.amountCents) {
      await alert("payment-recovery-mismatch", "A card hold does not match its order total, so it was left alone", { orderId, restaurantId });
      return "error";
    }
    if (now.getTime() - look.order.createdAt.getTime() > REVIVE_WINDOW_MS) return releaseStaleHold(provider, restaurantId, orderId, now);
    const changed = await apply("authorized");
    if (changed) await alert("payment-recovery-sent", "Sent an order to the kitchen after its payment confirmation never arrived", { orderId, restaurantId });
    return changed ? "recovered" : "skipped";
  }
  if (state.status === "captured" || state.status === "canceled") return (await apply(state.status)) ? "reconciled" : "skipped";
  // Still unpaid or processing: the customer may be mid-payment. Leave it; it is looked at again later.
  return "skipped";
}

/**
 * The card was held but the order is too old to send to the kitchen, so the hold is released. Like every provider call,
 * the cancel runs with no lock held: the step is claimed under a short lock, so a webhook arriving meanwhile is asked to
 * retry, and the outcome is recorded only if the order is still waiting for payment.
 */
async function releaseStaleHold(provider: PaymentProvider, restaurantId: string, orderId: string, now: Date): Promise<RecoveryOutcome> {
  const plan = await withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    const payment = order ? await loadPayment(db, order.id) : null;
    if (!order || !payment || order.status !== "pending_payment" || payment.status !== "requires_payment") return null;
    if (paymentOperationInProgress(order, now.getTime())) return null;
    const claim = await claimPaymentOperation(db, order.id, "cancel");
    return { claim, providerPaymentId: payment.providerPaymentId, account: await paymentAccount(db, order) };
  });
  if (!plan) return "skipped";

  try {
    await provider.cancel(plan.providerPaymentId, plan.account);
  } catch (error) {
    await abandonPaymentOperation(restaurantId, orderId, plan.claim);
    throw error;
  }

  const released = await withTenant(restaurantId, async (db) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order || !holdsClaim(order, plan.claim)) return false;
    await clearPaymentOperation(db, orderId, plan.claim);
    if (order.status !== "pending_payment") return false;
    await db.update(payments).set({ status: "canceled", clientSecret: null }).where(eq(payments.orderId, orderId));
    await db.update(orders).set({ status: "cancelled", decidedAt: now }).where(eq(orders.id, orderId));
    await returnPromoUse(db, order.promoId);
    return true;
  });
  if (released) await alert("payment-recovery-released", "Released a card hold for an order that never reached the kitchen", { orderId, restaurantId });
  return released ? "released" : "skipped";
}

/** Checks pending Stripe refunds even if a refund webhook was delayed or missed. */
export async function reconcilePendingRefunds(limit = 12): Promise<number> {
  const due = await pool.query("select * from stripe_refunds_due($1)", [limit]);
  if (due.rows.length === 0) return 0;
  const provider = await getProvider();
  const retrieve = provider.retrieveRefund?.bind(provider);
  if (!retrieve) return 0;

  let reconciled = 0;
  for (let index = 0; index < due.rows.length; index += 4) {
    await Promise.all(due.rows.slice(index, index + 4).map(async (row) => {
      // Read what to ask about, ask the provider with no transaction open, then record the answer under a short lock.
      const check = await withTenant(row.restaurant_id, async (db) => {
        const [order] = await db.select().from(orders).where(eq(orders.id, row.order_id));
        if (!order || paymentOperationInProgress(order)) return null;
        const payment = await loadPayment(db, order.id);
        if (!payment?.refundId || payment.refundStatus !== "pending" || payment.provider !== provider.name) return null;
        if (payment.refundCheckedAt && Date.now() - payment.refundCheckedAt.getTime() < 2 * 60_000) return null;
        return { paymentId: payment.id, refundId: payment.refundId, attempt: payment.refundAttempt, account: await paymentAccount(db, order) };
      });
      if (!check) return;
      let refund: Refund;
      try {
        refund = await retrieve(check.refundId, check.account);
      } catch {
        await withTenant(row.restaurant_id, (db) => db.update(payments).set({ refundCheckedAt: new Date() }).where(eq(payments.id, check.paymentId)))
          .catch(() => undefined);
        await alert("refund-reconciliation", "Could not reconcile a pending refund", { orderId: row.order_id });
        return;
      }
      const recorded = await withTenant(row.restaurant_id, async (db) => {
        const [order] = await db.select().from(orders).where(eq(orders.id, row.order_id)).for("update");
        const payment = order ? await loadPayment(db, order.id) : undefined;
        // Something else settled this refund while the provider was being asked.
        if (!order || !payment || payment.refundId !== check.refundId || payment.refundStatus !== "pending") return false;
        await recordRefund(db, order, payment, refund, check.attempt, new Date());
        return true;
      });
      if (recorded && refund.status !== "pending") reconciled++;
    }));
  }

  return reconciled;
}

export async function listActiveOrders(db: Tx, offset = 0, limit = 100) {
  const joined = await db
    .select({ o: orders, tableLabel: diningTables.label })
    .from(orders)
    .leftJoin(diningTables, eq(orders.tableId, diningTables.id))
    .where(inArray(orders.status, ["awaiting_acceptance", "accepted", "ready"]))
    .orderBy(sql`(${orders.status} = 'awaiting_acceptance') desc`, sql`${orders.acceptDeadline} asc nulls last`, desc(orders.createdAt), orders.id)
    .limit(limit + 1)
    .offset(offset);
  const rows = joined.map((j) => j.o);
  const labels = new Map(joined.map((j) => [j.o.id, j.tableLabel]));
  const page = rows.slice(0, limit);
  // Whole-restaurant totals, so a busy night's tiles are right even when the list below is paged.
  const tally = await db.select({ status: orders.status, n: sql<number>`count(*)::int` }).from(orders).where(inArray(orders.status, ["awaiting_acceptance", "accepted", "ready"])).groupBy(orders.status);
  const counts = { awaiting_acceptance: 0, accepted: 0, ready: 0 };
  for (const t of tally) counts[t.status as keyof typeof counts] = t.n;
  const items = page.length ? await db.select().from(orderItems).where(inArray(orderItems.orderId, page.map((o) => o.id))) : [];
  const now = new Date();
  // The kitchen asks every few seconds, so a night's worth of waiting orders shares one look at each location's hours.
  const hoursAt = new Map<string | null, OpeningHours>();
  const opensAt = new Map<string, string | null>();
  for (const o of page) {
    opensAt.set(o.id, await opensAtFor(o, now, async () => {
      const hours = hoursAt.get(o.locationId) ?? await openingHours(db, o);
      hoursAt.set(o.locationId, hours);
      return hours;
    }));
  }
  return { hasMore: rows.length > limit, counts, orders: page.map((o) => ({
    id: o.id,
    number: o.number,
    status: o.status,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    pickupAt: o.pickupAt.toISOString(),
    totalCents: o.totalCents,
    acceptDeadline: o.acceptDeadline?.toISOString() ?? null,
    opensAt: opensAt.get(o.id) ?? null,
    prepMinutes: o.prepMinutes,
    createdAt: o.createdAt.toISOString(),
    tipCents: o.tipCents,
    orderType: o.orderType,
    tableLabel: labels.get(o.id) ?? null,
    paymentMode: o.paymentMode,
    paidAt: o.paidAt?.toISOString() ?? null,
    arrivedAt: o.arrivedAt?.toISOString() ?? null,
    arrivedNote: o.arrivedNote,
    items: items.filter((i) => i.orderId === o.id).map((i) => ({ name: i.name, quantity: i.quantity, options: i.options, note: i.note })),
  })) };
}

// ------------------------------------------------------------ order history
export type HistoryFilter = { status?: "active" | "completed" | "closed"; type?: "pickup" | "dine_in" | "counter"; q?: string; limit?: number; offset?: number };

const ACTIVE = ["awaiting_acceptance", "accepted", "ready"];
const CLOSED = ["declined", "cancelled", "expired", "payment_failed"];

/** Recent orders, newest first, for the orders page and the dashboard. Excludes card checkouts never paid for. */
export async function listOrderHistory(db: Tx, filter: HistoryFilter = {}) {
  const limit = Math.min(Math.max(filter.limit ?? 25, 1), 100);
  const conditions = [sql`${orders.status} not in ('pending_payment', 'abandoned')`];
  if (filter.status === "active") conditions.push(inArray(orders.status, ACTIVE));
  if (filter.status === "completed") conditions.push(eq(orders.status, "completed"));
  if (filter.status === "closed") conditions.push(inArray(orders.status, CLOSED));
  if (filter.type) conditions.push(eq(orders.orderType, filter.type));
  const q = filter.q?.trim();
  if (q) {
    // "#21" or "21" finds an order number; anything else searches the name.
    const digits = q.replace(/^#/, "");
    conditions.push(/^\d{1,9}$/.test(digits) ? eq(orders.number, Number(digits)) : sql`${orders.customerName} ilike ${"%" + q.replace(/[%_\\]/g, "\\$&") + "%"}`);
  }
  const rows = await db
    .select({ o: orders, tableLabel: diningTables.label, refundedAt: payments.refundedAt })
    .from(orders)
    .leftJoin(diningTables, eq(orders.tableId, diningTables.id))
    .leftJoin(payments, and(eq(orders.id, payments.orderId), eq(orders.restaurantId, payments.restaurantId)))
    .where(and(...conditions))
    // Number breaks ties, so paging never skips or repeats an order that shares a timestamp.
    .orderBy(desc(orders.createdAt), desc(orders.number))
    .limit(limit + 1)
    .offset(filter.offset ?? 0);
  return {
    orders: rows.slice(0, limit).map(({ o, tableLabel, refundedAt }) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      orderType: o.orderType,
      tableLabel,
      customerName: o.customerName,
      paymentMode: o.paymentMode,
      paid: !!o.paidAt,
      refunded: !!refundedAt,
      totalCents: o.totalCents,
      discountCents: o.discountCents,
      createdAt: o.createdAt.toISOString(),
    })),
    hasMore: rows.length > limit,
  };
}
