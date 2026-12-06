import { and, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { menuCategories, menuItems, orderItems, orders, paymentDisputes, paymentRefunds, payments, restaurants } from "../db/schema";
import type { Tx } from "./db";
import { estimateProcessingCents } from "./fees";

export type Report = {
  from: string;
  to: string;
  timezone: string;
  paidOrders: number;
  /** Food total before discounts. */
  subtotalCents: number;
  /** Discounts and promo codes given. */
  discountCents: number;
  taxCents: number;
  tipCents: number;
  grossCents: number;
  /** Fees Siamsil earned on these orders, whether taken from the card payment or invoiced. */
  platformFeeCents: number;
  /** The part of the Siamsil fee on orders the restaurant collected itself (cash, own card machine). Billed separately. */
  platformFeeInvoicedCents: number;
  /** Card fees on online payments, estimated at the standard rate. Stripe's own reports have the exact figure. */
  processingEstimateCents: number;
  /** Paid orders by how they were paid. */
  byMethod: Record<"card_online" | "cash" | "card_terminal" | "other", { orders: number; grossCents: number }>;
  /** Paid orders by where they came from. */
  byType: Record<"pickup" | "dine_in" | "counter", { orders: number; grossCents: number }>;
  /** What the restaurant keeps from card payments: gross minus Siamsil fee and estimated card fees. Tax is not income. */
  netEstimateCents: number;
  netSalesCents: number;
  netChargedCents: number;
  /**
   * Refunds made in the period, each counted for what was actually returned: a partial refund for its amount, and
   * Siamsil's fee only where Stripe gave it back.
   */
  /** feeRefundedCents: Siamsil's fee Stripe returned. feeWaivedCents: invoiced fee waived for in-person refunds. */
  refunds: { count: number; totalCents: number; feeRefundedCents: number; feeWaivedCents: number };
  /** Customer disputes (chargebacks) of card payments: opened and lost in the period, and still open now. */
  disputes: { opened: number; openedCents: number; lost: number; lostCents: number; open: number };
  notCompleted: { declined: number; expired: number; paymentFailed: number };
  averageOrderCents: number;
  /** Food sales (before discounts) by menu category, in menu order, including categories with no sales. Items no longer on the menu fall under "Other". */
  byCategory: { name: string; sortOrder: number; salesCents: number }[];
  days: { date: string; orders: number; grossCents: number; refundCents: number }[];
  topItems: { name: string; quantity: number; salesCents: number }[];
};

function localDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Sales and fee totals for one restaurant. Runs inside withTenant, so it only ever sees that restaurant. */
export async function buildReport(db: Tx, from: Date, to: Date): Promise<Report> {
  const [r] = await db.select({ timezone: restaurants.timezone }).from(restaurants);
  const timezone = r.timezone;

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      createdAt: orders.createdAt,
      capturedAt: payments.capturedAt,
      refundedAt: payments.refundedAt,
      subtotal: orders.subtotalCents,
      discount: orders.discountCents,
      tax: orders.taxCents,
      tip: orders.tipCents,
      total: orders.totalCents,
      fee: orders.feeCents,
      feeCollection: orders.feeCollection,
      orderType: orders.orderType,
      method: payments.method,
    })
    .from(orders)
    .leftJoin(payments, eq(payments.orderId, orders.id))
    .where(or(
      and(gte(orders.createdAt, from), lt(orders.createdAt, to)),
      and(gte(payments.capturedAt, from), lt(payments.capturedAt, to)),
    ));

  const inPeriod = (at: Date | null): at is Date => at !== null && at >= from && at < to;
  const paid = rows.flatMap((row) => inPeriod(row.capturedAt) ? [{ ...row, at: row.capturedAt }] : []);
  const created = rows.filter((row) => inPeriod(row.createdAt));
  const sum = (list: typeof rows, pick: (o: (typeof rows)[number]) => number) => list.reduce((s, o) => s + pick(o), 0);

  const grossCents = sum(paid, (o) => o.total);
  const platformFeeCents = sum(paid, (o) => o.fee);
  // Only online card payments have fees we can estimate. Cash costs nothing, and a restaurant's own card machine has
  // terms we do not know.
  const processingEstimateCents = sum(paid.filter((o) => o.method === "card_online"), (o) => estimateProcessingCents(o.total));
  const platformFeeInvoicedCents = sum(paid.filter((o) => o.feeCollection === "invoice"), (o) => o.fee);
  const byMethod = { card_online: { orders: 0, grossCents: 0 }, cash: { orders: 0, grossCents: 0 }, card_terminal: { orders: 0, grossCents: 0 }, other: { orders: 0, grossCents: 0 } };
  const byType = { pickup: { orders: 0, grossCents: 0 }, dine_in: { orders: 0, grossCents: 0 }, counter: { orders: 0, grossCents: 0 } };
  for (const o of paid) {
    const m = byMethod[o.method && o.method in byMethod ? (o.method as keyof typeof byMethod) : "other"];
    m.orders += 1;
    m.grossCents += o.total;
    const t = byType[o.orderType in byType ? (o.orderType as keyof typeof byType) : "pickup"];
    t.orders += 1;
    t.grossCents += o.total;
  }
  const taxCents = sum(paid, (o) => o.tax);

  // Refunds come from the ledger, one row per refund. A partial refund returns its share of the order's tax and food.
  const refunded = await db
    .select({
      amount: paymentRefunds.amountCents, returned: paymentRefunds.feeRefundedCents, waived: paymentRefunds.feeWaivedCents, at: paymentRefunds.refundedAt,
      total: orders.totalCents, tax: orders.taxCents, subtotal: orders.subtotalCents, discount: orders.discountCents,
    })
    .from(paymentRefunds)
    .innerJoin(orders, eq(orders.id, paymentRefunds.orderId))
    .where(and(gte(paymentRefunds.refundedAt, from), lt(paymentRefunds.refundedAt, to)));
  const share = (r: (typeof refunded)[number], cents: number) => (r.total > 0 ? Math.round((cents * r.amount) / r.total) : 0);
  const refundedCents = refunded.reduce((s, r) => s + r.amount, 0);
  const feeRefundedCents = refunded.reduce((s, r) => s + r.returned, 0);
  const feeWaivedCents = refunded.reduce((s, r) => s + r.waived, 0);

  const disputes = await db
    .select({ amount: paymentDisputes.amountCents, status: paymentDisputes.status, openedAt: paymentDisputes.openedAt, closedAt: paymentDisputes.closedAt })
    .from(paymentDisputes)
    .where(or(
      and(gte(paymentDisputes.openedAt, from), lt(paymentDisputes.openedAt, to)),
      and(gte(paymentDisputes.closedAt, from), lt(paymentDisputes.closedAt, to)),
      isNull(paymentDisputes.closedAt),
    ));
  const openedDisputes = disputes.filter((d) => inPeriod(d.openedAt));
  const lostDisputes = disputes.filter((d) => d.status === "lost" && inPeriod(d.closedAt));
  const byDay = new Map<string, { orders: number; grossCents: number; refundCents: number }>();
  function reportDay(at: Date) {
    const key = localDate(at, timezone);
    const day = byDay.get(key) ?? { orders: 0, grossCents: 0, refundCents: 0 };
    byDay.set(key, day);
    return day;
  }
  for (const o of paid) {
    const day = reportDay(o.at);
    day.orders += 1;
    day.grossCents += o.total;
  }
  for (const r of refunded) reportDay(r.at).refundCents += r.amount;

  const paidIds = paid.map((o) => o.id);
  const items = paidIds.length
    ? await db
        .select({ name: orderItems.name, quantity: orderItems.quantity, line: orderItems.lineTotalCents })
        .from(orderItems)
        .where(inArray(orderItems.orderId, paidIds))
    : [];
  const categoryRows = paidIds.length
    ? await db
        .select({ name: menuCategories.name, sortOrder: menuCategories.sortOrder, line: orderItems.lineTotalCents })
        .from(orderItems)
        .leftJoin(menuItems, eq(orderItems.itemId, menuItems.id))
        .leftJoin(menuCategories, eq(menuItems.categoryId, menuCategories.id))
        .where(inArray(orderItems.orderId, paidIds))
    : [];
  // Every category is listed, even with no sales, so a chart can give each one a colour that never changes.
  const byCategory = new Map<string, { sortOrder: number; salesCents: number }>();
  for (const c of await db.select({ name: menuCategories.name, sortOrder: menuCategories.sortOrder }).from(menuCategories)) {
    byCategory.set(c.name, { sortOrder: c.sortOrder, salesCents: 0 });
  }
  for (const c of categoryRows) {
    const name = c.name ?? "Other";
    const row = byCategory.get(name) ?? { sortOrder: c.name ? (c.sortOrder ?? 0) : 10_001, salesCents: 0 };
    row.salesCents += c.line;
    byCategory.set(name, row);
  }
  const byItem = new Map<string, { quantity: number; salesCents: number }>();
  for (const i of items) {
    const row = byItem.get(i.name) ?? { quantity: 0, salesCents: 0 };
    row.quantity += i.quantity;
    row.salesCents += i.line;
    byItem.set(i.name, row);
  }

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    timezone,
    paidOrders: paid.length,
    subtotalCents: sum(paid, (o) => o.subtotal),
    discountCents: sum(paid, (o) => o.discount),
    taxCents,
    tipCents: sum(paid, (o) => o.tip),
    grossCents,
    platformFeeCents,
    platformFeeInvoicedCents,
    processingEstimateCents,
    byMethod,
    byType,
    byCategory: [...byCategory.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    // A refund costs the restaurant what it returned, less the tax in it (not income) and any of Siamsil's fee Stripe
    // gave back. A Dashboard refund that kept the fee costs the restaurant the whole amount.
    netEstimateCents: grossCents - taxCents - platformFeeCents - processingEstimateCents
      - refunded.reduce((s, r) => s + r.amount - share(r, r.tax) - r.returned - r.waived, 0)
      // A lost dispute is money Stripe took back, counted in the period it closed. An open dispute is not a loss yet.
      - lostDisputes.reduce((s, d) => s + d.amount, 0),
    // Sales after discounts, less the share of them that was refunded.
    netSalesCents: sum(paid, (o) => o.subtotal - o.discount) - refunded.reduce((s, r) => s + share(r, r.subtotal - r.discount), 0),
    netChargedCents: grossCents - refundedCents,
    refunds: { count: refunded.length, totalCents: refundedCents, feeRefundedCents, feeWaivedCents },
    disputes: {
      opened: openedDisputes.length,
      openedCents: openedDisputes.reduce((s, d) => s + d.amount, 0),
      lost: lostDisputes.length,
      lostCents: lostDisputes.reduce((s, d) => s + d.amount, 0),
      open: disputes.filter((d) => d.closedAt === null).length,
    },
    notCompleted: {
      declined: created.filter((o) => o.status === "declined").length,
      expired: created.filter((o) => o.status === "expired").length,
      paymentFailed: created.filter((o) => o.status === "payment_failed").length,
    },
    averageOrderCents: paid.length ? Math.round(grossCents / paid.length) : 0,
    days: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
    topItems: [...byItem.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.salesCents - a.salesCents)
      .slice(0, 10),
  };
}
