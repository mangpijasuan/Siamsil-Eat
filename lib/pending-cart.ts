// Clearing the cart after a card payment that leaves the page (a bank's 3D Secure check redirects the browser away
// before the checkout's own code can run). Just before handing over to the card form, the storefront notes which cart
// belongs to which order. The order status page then clears that cart once the order is placed, and keeps it if the
// payment failed, so the guest can go back to the menu and try again with everything still in the cart.
import { lastOrderKey, savedOrderSchema, type SavedOrder } from "./reorder";

export const PENDING_CART_KEY = "siamsil:pending-cart";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

type KeyValue = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type PendingCart = {
  v: 1;
  /** The order the cart was sent as. */
  token: string;
  slug: string;
  /** Where the storefront keeps this cart, and the cart exactly as it was stored when the order was sent. */
  cartKey: string;
  cart: string;
  /** What "Order again" should offer once the order is placed (pickup orders only). */
  lastOrder: SavedOrder | null;
  savedAt: number;
};

export function markPendingCart(storage: KeyValue, pending: Omit<PendingCart, "v" | "savedAt">, now = Date.now()) {
  storage.setItem(PENDING_CART_KEY, JSON.stringify({ v: 1, savedAt: now, ...pending }));
}

export function forgetPendingCart(storage: KeyValue) {
  storage.removeItem(PENDING_CART_KEY);
}

function read(storage: KeyValue, now: number): PendingCart | null {
  try {
    const p = JSON.parse(storage.getItem(PENDING_CART_KEY) ?? "null") as PendingCart | null;
    if (!p || p.v !== 1 || typeof p.token !== "string" || typeof p.cartKey !== "string" || typeof p.cart !== "string"
      || typeof p.slug !== "string" || typeof p.savedAt !== "number" || now - p.savedAt > MAX_AGE_MS) return null;
    return p;
  } catch {
    return null;
  }
}

export type PendingCartOutcome = "none" | "waiting" | "kept" | "cleared";

/** Statuses of an order that went through. Any other final status (failed, cancelled, declined, expired) keeps the cart. */
export const PLACED_STATUSES: ReadonlySet<string> = new Set(["awaiting_acceptance", "accepted", "ready", "completed"]);

/**
 * Called by the order status page with the order's current status. While the payment is still being confirmed nothing
 * changes. Once the order is placed the cart is emptied, unless the guest has changed it since (then it is a new cart and
 * is left alone), and the order is offered under "Order again". An order that ended without going through keeps the
 * cart, so the guest can go back to the menu and try again. The note is removed only after every write has worked, so
 * a write that fails is tried again on the next poll.
 */
export function settlePendingCart(storage: KeyValue, token: string, status: string, now = Date.now()): PendingCartOutcome {
  const raw = storage.getItem(PENDING_CART_KEY);
  const pending = read(storage, now);
  if (!pending) {
    if (raw !== null) forgetPendingCart(storage);
    return "none";
  }
  if (pending.token !== token) return "none";
  if (status === "pending_payment") return "waiting";
  if (!PLACED_STATUSES.has(status)) {
    forgetPendingCart(storage);
    return "kept";
  }
  if (storage.getItem(pending.cartKey) === pending.cart) storage.setItem(pending.cartKey, "[]");
  const lastOrder = pending.lastOrder ? savedOrderSchema.safeParse(pending.lastOrder) : null;
  if (lastOrder?.success) storage.setItem(lastOrderKey(pending.slug), JSON.stringify(lastOrder.data));
  forgetPendingCart(storage);
  return "cleared";
}
