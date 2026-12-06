import { describe, expect, it } from "vitest";
import { PENDING_CART_KEY, forgetPendingCart, markPendingCart, settlePendingCart } from "../lib/pending-cart";
import { lastOrderKey, type SavedOrder } from "../lib/reorder";

const NOW = Date.UTC(2026, 11, 4, 12);
const item = "00000000-0000-4000-8000-000000000001";
const cart = JSON.stringify([{ itemId: item, quantity: 2, optionIds: [], note: "" }]);
const lastOrder: SavedOrder = { v: 1, savedAt: NOW, lines: [{ itemId: item, name: "Noodle bowl", quantity: 2, optionIds: [], note: "" }] };

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

function sent(over: { lastOrder?: SavedOrder | null } = {}) {
  const s = storage({ "cart:cafe": cart });
  markPendingCart(s, { token: "tok", slug: "cafe", cartKey: "cart:cafe", cart, lastOrder: over.lastOrder === undefined ? lastOrder : over.lastOrder }, NOW);
  return s;
}

describe("settlePendingCart", () => {
  it("waits while the payment is still being confirmed", () => {
    const s = sent();
    expect(settlePendingCart(s, "tok", "pending_payment", NOW)).toBe("waiting");
    expect(s.data.get("cart:cafe")).toBe(cart);
    expect(s.data.has(PENDING_CART_KEY)).toBe(true);
  });

  it("empties the cart and remembers the order once it is placed", () => {
    const s = sent();
    expect(settlePendingCart(s, "tok", "awaiting_acceptance", NOW)).toBe("cleared");
    expect(s.data.get("cart:cafe")).toBe("[]");
    expect(JSON.parse(s.data.get(lastOrderKey("cafe"))!)).toEqual(lastOrder);
    expect(s.data.has(PENDING_CART_KEY)).toBe(false);
  });

  it("keeps the cart when the payment failed, so the guest can try again", () => {
    const s = sent();
    expect(settlePendingCart(s, "tok", "payment_failed", NOW)).toBe("kept");
    expect(s.data.get("cart:cafe")).toBe(cart);
    expect(s.data.has(lastOrderKey("cafe"))).toBe(false);
    expect(s.data.has(PENDING_CART_KEY)).toBe(false);
  });

  it("keeps the cart for an order that ended without going through", () => {
    for (const status of ["cancelled", "declined", "expired"]) {
      const s = sent();
      expect(settlePendingCart(s, "tok", status, NOW)).toBe("kept");
      expect(s.data.get("cart:cafe")).toBe(cart);
      expect(s.data.has(lastOrderKey("cafe"))).toBe(false);
      expect(s.data.has(PENDING_CART_KEY)).toBe(false);
    }
  });

  it("keeps the note when a write fails, so the next poll tries again", () => {
    const s = sent();
    const setItem = s.setItem;
    s.setItem = () => { throw new Error("QuotaExceededError"); };
    expect(() => settlePendingCart(s, "tok", "accepted", NOW)).toThrow();
    expect(s.data.has(PENDING_CART_KEY)).toBe(true);
    s.setItem = setItem;
    expect(settlePendingCart(s, "tok", "accepted", NOW)).toBe("cleared");
    expect(s.data.get("cart:cafe")).toBe("[]");
  });

  it("leaves a cart the guest changed since the order was sent", () => {
    const s = sent();
    const changed = JSON.stringify([{ itemId: item, quantity: 3, optionIds: [], note: "" }]);
    s.data.set("cart:cafe", changed);
    expect(settlePendingCart(s, "tok", "accepted", NOW)).toBe("cleared");
    expect(s.data.get("cart:cafe")).toBe(changed);
  });

  it("does nothing for a different order, and does not save Order again for a table order", () => {
    const s = sent({ lastOrder: null });
    expect(settlePendingCart(s, "other", "accepted", NOW)).toBe("none");
    expect(s.data.get("cart:cafe")).toBe(cart);
    expect(settlePendingCart(s, "tok", "accepted", NOW)).toBe("cleared");
    expect(s.data.has(lastOrderKey("cafe"))).toBe(false);
  });

  it("drops a note that is too old or unreadable without touching the cart", () => {
    const old = sent();
    expect(settlePendingCart(old, "tok", "accepted", NOW + 25 * 60 * 60 * 1000)).toBe("none");
    expect(old.data.get("cart:cafe")).toBe(cart);
    expect(old.data.has(PENDING_CART_KEY)).toBe(false);
    const junk = storage({ [PENDING_CART_KEY]: "{not json" });
    expect(settlePendingCart(junk, "tok", "accepted", NOW)).toBe("none");
    expect(junk.data.has(PENDING_CART_KEY)).toBe(false);
  });

  it("can be forgotten", () => {
    const s = sent();
    forgetPendingCart(s);
    expect(settlePendingCart(s, "tok", "accepted", NOW)).toBe("none");
  });
});
