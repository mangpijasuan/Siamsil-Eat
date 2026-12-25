"use client";

import { endedPayLaterNote, shouldKeepPolling } from "@/lib/order-status";
import { use, useEffect, useState } from "react";
import { Icon, type IconName } from "../../icons";
import { Alert, Button, Skeleton } from "../../ui";
import { HelpSheet } from "../../t/help";
import { clockTime, money } from "@/lib/format";
import { settlePendingCart } from "@/lib/pending-cart";

type Order = {
  restaurant: { name: string; slug: string; timezone: string };
  orderType: string;
  paymentMode: string;
  paid: boolean;
  paymentState: "paid" | "refunded" | "unpaid";
  table: { label: string; qrToken: string } | null;
  number: number;
  status: string;
  /** Set while the restaurant is closed and will answer this order after it opens. */
  opensAt: string | null;
  /** Set once a refund has started: the customer is told how it is going. */
  refundStatus: "pending" | "succeeded" | "failed" | null;
  customerName: string;
  pickupAt: string;
  prepMinutes: number | null;
  subtotalCents: number;
  discountCents: number;
  discountLabel: string | null;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  arrivedAt: string | null;
  arrivedNote: string | null;
  items: { name: string; quantity: number; options: { name: string }[]; note: string | null; lineTotalCents: number }[];
};

type Look = { title: string; body: string; icon: IconName; tone: "live" | "success" | "danger" | "neutral"; step: number };

// step: how far along the 4-step tracker the order is (0 = placed … 3 = picked up), -1 = stopped.
const STATES: Record<string, Look> = {
  pending_payment: { title: "Confirming your payment", body: "This takes a few seconds. Keep this page open.", icon: "card", tone: "live", step: 0 },
  awaiting_acceptance: { title: "Sent to the kitchen", body: "Waiting for the restaurant to accept, usually within a few minutes. Your card is on hold, not charged yet.", icon: "receipt", tone: "live", step: 0 },
  accepted: { title: "Being prepared", body: "The kitchen accepted your order and your card has been charged.", icon: "fire", tone: "live", step: 1 },
  ready: { title: "Ready for pickup", body: "Your order is ready. Head to the counter and give your name.", icon: "bag", tone: "success", step: 2 },
  completed: { title: "Picked up", body: "Enjoy your meal, and thanks for ordering direct.", icon: "check", tone: "success", step: 3 },
  declined: { title: "The restaurant couldn't take this order", body: "You weren't charged. The hold on your card has been released.", icon: "x", tone: "danger", step: -1 },
  expired: { title: "The restaurant didn't respond in time", body: "You weren't charged. The hold on your card has been released.", icon: "clock", tone: "neutral", step: -1 },
  cancelled: { title: "Order cancelled", body: "If you were charged, a full refund is on its way to your card.", icon: "refund", tone: "neutral", step: -1 },
  payment_failed: { title: "Payment didn't go through", body: "You weren't charged. Go back to the menu to try again.", icon: "card", tone: "danger", step: -1 },
  abandoned: { title: "Checkout timed out", body: "Payment wasn't finished, so you weren't charged. Go back to the menu to order again.", icon: "clock", tone: "neutral", step: -1 },
};
const STEPS = ["Placed", "Preparing", "Ready", "Picked up"];
const DINE_IN_STEPS = ["Placed", "Preparing", "Ready", "Served"];

/** Wording for a seated guest: no pickup, and a server brings the food. */
function dineInLook(order: Order, base: Look): Look {
  const later = order.paymentMode === "pay_later";
  switch (order.status) {
    case "awaiting_acceptance":
      return { ...base, title: "Sent to the kitchen", body: later ? "The kitchen will confirm your order in a moment. You'll pay when you're done." : "The kitchen will confirm in a moment. Your card is on hold, not charged yet." };
    case "accepted":
      return { ...base, title: "Being prepared", body: later ? "The kitchen is preparing your order." : "The kitchen accepted your order and your card has been charged." };
    case "ready":
      return { ...base, title: "On its way to your table", body: `A server will bring your order to table ${order.table?.label ?? ""}.`.replace(" .", ".") };
    case "completed":
      return { ...base, title: "Enjoy your meal", body: order.paid ? "Thanks for dining with us." : "Ask for the bill whenever you're ready." };
    case "declined":
    case "expired":
    case "cancelled": {
      const note = later ? endedPayLaterNote(order) : null;
      return note ? { ...base, body: note } : base;
    }
    default:
      return base;
  }
}
/** An order placed while the restaurant is closed: nobody is there to accept it yet. */
function closedLook(order: Order, base: Look): Look {
  const opens = clockTime(order.opensAt!, order.restaurant.timezone);
  return { ...base, title: "Order received", body: `The restaurant is closed right now and will confirm your order after it opens (${opens}). Your card is on hold, not charged yet.`, icon: "clock" };
}
const FINAL = new Set(["completed", "declined", "expired", "cancelled", "payment_failed", "abandoned"]);

/** A pickup guest tells the kitchen they have arrived, with an optional note about where to find them. */
function ArrivalCard({ token, order, onArrived }: { token: string; order: Order; onArrived: (a: { arrivedAt: string; arrivedNote: string | null }) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (order.arrivedAt) {
    return (
      <section className="card" aria-label="Arrival">
        <Alert tone="success">The restaurant knows you're here.{order.arrivedNote ? ` Your note: “${order.arrivedNote}”.` : ""}</Alert>
      </section>
    );
  }
  async function send() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/orders/${token}/arrived`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: note.trim() || undefined }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError("No connection. Check your internet and try again.");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setError(data.error ?? "That didn't work. Try again.");
    onArrived(data);
  }
  return (
    <section className="card stack" aria-labelledby="arrive-h" style={{ "--gap": "12px" } as React.CSSProperties}>
      <div>
        <h2 id="arrive-h">Here for your order?</h2>
        <p className="muted">Let the kitchen know you've arrived.</p>
      </div>
      <label className="field">
        <span className="label">Where will they find you? (optional)</span>
        <input className="input" maxLength={60} value={note} placeholder="For example: blue car, space 4" onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button variant="primary" size="lg" block icon="bell" loading={busy} onClick={send}>I'm here</Button>
    </section>
  );
}

export default function OrderPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [order, setOrder] = useState<Order | null>(null);
  const [missing, setMissing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const res = await fetch(`/api/orders/${token}`, { cache: "no-store" }).catch(() => null);
      if (stop) return;
      setOffline(!res);
      if (res?.status === 404) return setMissing(true);
      let next: Order | null = null;
      if (res?.ok) {
        next = await res.json();
        setOrder(next);
        // Finish a checkout that left for the bank's card check: empty the cart once the order is placed.
        try {
          settlePendingCart(localStorage, token, next!.status);
        } catch {}
      }
      // Stop polling once nothing more can happen to the order. A refund in progress can, and so can an unpaid pay-later bill.
      if (!next || shouldKeepPolling(next)) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [token]);

  useEffect(() => {
    if (order) document.title = `${order.opensAt ? "Order received" : STATES[order.status]?.title ?? "Your order"} · ${order.restaurant.name}`;
  }, [order]);

  if (missing) {
    return (
      <main className="container container-sm page">
        <div className="empty">
          <Icon name="receipt" size={36} />
          <p className="strong" style={{ color: "var(--text)" }}>We couldn't find this order.</p>
          <p className="small">Check that you opened the full link.</p>
        </div>
      </main>
    );
  }
  if (!order) {
    return (
      <main className="container container-sm page stack" aria-busy="true">
        <div className="card stack" style={{ alignItems: "center" }}>
          <Skeleton height={64} width={64} style={{ borderRadius: "50%" }} />
          <Skeleton height={24} width="60%" />
          <Skeleton height={16} width="80%" />
        </div>
      </main>
    );
  }

  const dineIn = order.orderType === "dine_in" && !!order.table;
  const baseLook = STATES[order.status] ?? { title: "Order update", body: "", icon: "info" as IconName, tone: "neutral" as const, step: -1 };
  const look = dineIn ? dineInLook(order, baseLook) : order.opensAt ? closedLook(order, baseLook) : baseLook;
  const steps = dineIn ? DINE_IN_STEPS : STEPS;
  const pickup = clockTime(order.pickupAt, order.restaurant.timezone, true);
  const live = !FINAL.has(order.status);
  // What a customer is told about a refund. A refund the restaurant hands back in person is not shown here.
  const refundMessage = order.refundStatus === "pending"
    ? "Your refund is processing."
    : order.refundStatus === "succeeded" ? "Your payment was refunded in full." : null;
  const unpaidAtTable = dineIn && order.paymentMode === "pay_later" && !order.paid && !["declined", "cancelled", "expired", "payment_failed", "abandoned"].includes(order.status);

  return (
    <main className="container container-sm page stack" style={{ "--gap": "16px" } as React.CSSProperties}>
      <div className="row-between">
        <div>
          <div className="strong">{order.restaurant.name}</div>
          <div className="subtle">Order #{order.number} · {order.customerName}</div>
        </div>
        {live && (
          <span className={`badge ${offline ? "badge-warning" : "badge-success"}`}>
            <span className={`dot ${offline ? "" : "dot-live"}`} />
            {offline ? "Reconnecting" : "Live"}
          </span>
        )}
      </div>

      <section className="card status-hero" aria-live="polite">
        <div className={`status-icon ${look.tone === "live" ? "live" : look.tone}`}>
          <Icon name={look.icon} size={30} />
        </div>
        <h1 style={{ fontSize: "1.6rem", marginBottom: 8 }}>{look.title}</h1>
        <p className="muted" style={{ maxWidth: 420, margin: "0 auto" }}>{refundMessage ?? look.body}</p>
        {look.step >= 0 && (
          <>
            <ol className="progress" style={{ marginTop: 22 }} aria-label="Order progress">
              {steps.map((s, i) => (
                <li key={s} className={i < look.step || order.status === "completed" ? "done" : i === look.step ? "current" : ""} aria-current={i === look.step ? "step" : undefined}>
                  {s}
                </li>
              ))}
            </ol>
            {dineIn ? (
              <div className="pickup-box" style={{ marginTop: 18 }}>
                <Icon name="table" size={20} />
                <span>
                  Table <strong>{order.table!.label}</strong>
                  {order.prepMinutes && order.status === "accepted" ? <span className="muted"> · about {order.prepMinutes} min</span> : null}
                </span>
              </div>
            ) : (
              order.status !== "completed" && (
                <div className="pickup-box" style={{ marginTop: 18 }}>
                  <Icon name="clock" size={20} />
                  <span>
                    Pickup <strong>{pickup}</strong>
                    {order.prepMinutes && order.status === "accepted" ? <span className="muted"> · about {order.prepMinutes} min</span> : null}
                  </span>
                </div>
              )
            )}
          </>
        )}
        {look.step < 0 ? (
          <a className="btn btn-primary" style={{ marginTop: 18 }} href={dineIn ? `/t/${order.table!.qrToken}` : `/r/${order.restaurant.slug}`}>
            <Icon name="arrowLeft" size={18} /> Back to the menu
          </a>
        ) : (
          <>
            <a className="btn" style={{ marginTop: 18 }} href={dineIn ? `/t/${order.table!.qrToken}` : `/r/${order.restaurant.slug}`}>
              <Icon name="arrowLeft" size={18} /> Back to the menu
            </a>
            {live && <p className="subtle" style={{ marginTop: 8 }}>Leaving this page does not affect your order. Use your browser's Back button to return to it.</p>}
          </>
        )}
      </section>

      {!dineIn && order.orderType === "pickup" && (order.status === "accepted" || order.status === "ready") && (
        <ArrivalCard token={token} order={order} onArrived={(a) => setOrder((o) => (o ? { ...o, ...a } : o))} />
      )}

      {dineIn && (
        <section className="card stack" aria-label="At your table" style={{ "--gap": "12px" } as React.CSSProperties}>
          {unpaidAtTable && (
            <Alert tone="info">Pay at the table when you're done. Ask for the bill below, or flag down a server.</Alert>
          )}
          {dineIn && order.paid && <Alert tone="success">Paid. Thank you!</Alert>}
          <div className="row wrap">
            <a className="btn grow" href={`/t/${order.table!.qrToken}`}>
              <Icon name="plus" size={18} /> Order more
            </a>
            <Button className="grow" icon="bell" onClick={() => setHelpOpen(true)}>
              {unpaidAtTable ? "Ask for the bill" : "Call a waiter"}
            </Button>
          </div>
        </section>
      )}
      {helpOpen && dineIn && <HelpSheet token={order.table!.qrToken} label={order.table!.label} onClose={() => setHelpOpen(false)} />}

      <section className="card" aria-labelledby="receipt">
        <h2 id="receipt" style={{ marginBottom: 6 }}>Receipt</h2>
        <div>
          {order.items.map((i, n) => (
            <div key={n} className="row-between" style={{ padding: "8px 0", alignItems: "flex-start" }}>
              <div>
                <span className="strong num">{i.quantity}×</span> {i.name}
                {i.options.length > 0 && <div className="subtle">{i.options.map((o) => o.name).join(", ")}</div>}
                {i.note && <div className="subtle">“{i.note}”</div>}
              </div>
              <span className="num">{money(i.lineTotalCents)}</span>
            </div>
          ))}
        </div>
        <div className="totals">
          <div className="row-between muted"><span>Subtotal</span><span>{money(order.subtotalCents)}</span></div>
          {order.discountCents > 0 && <div className="row-between" style={{ color: "var(--success)" }}><span>{order.discountLabel ?? "Discount"}</span><span>− {money(order.discountCents)}</span></div>}
          <div className="row-between muted"><span>Tax</span><span>{money(order.taxCents)}</span></div>
          {order.tipCents > 0 && <div className="row-between muted"><span>Tip</span><span>{money(order.tipCents)}</span></div>}
          <div className="row-between grand"><span>Total</span><span>{money(order.totalCents)}</span></div>
        </div>
      </section>
      <p className="subtle" style={{ textAlign: "center" }}>Bookmark this page to check on your order. It updates by itself.</p>
    </main>
  );
}
