import { and, eq, sql } from "drizzle-orm";
import { pricingPlanRequests, restaurants } from "../db/schema";
import { deliverQueuedAlerts, queueAlert } from "./alert-outbox";
import { withTenant } from "./db";
import { HttpError } from "./http";
import { PLANS, isPlanKey } from "./pricing";
import { allow } from "./ratelimit";

/** Plan requests a restaurant may make in a day. Each one is kept, so this bounds the table. */
export const PLAN_REQUESTS_PER_DAY = 10;

// A restaurant's pricing plan is set by the founder (see scripts/pricing-plan.ts). Owners can see the plans, ask for
// one and withdraw the request; the database refuses any plan or fee change made through the app.

export type PlanRequest = { id: string; plan: string; currentPlan: string; createdAt: string };

type StateRow = {
  plan: string;
  changed_at: string | null;
  pending: { id: string; plan: string; current_plan: string; created_at: string } | null;
  history: { from_plan: string; to_plan: string; changed_at: string }[];
};

/** The restaurant's plan, its pending request if any, and its last few plan changes. */
export async function pricingState(restaurantId: string) {
  // One statement, so all three parts come from the same moment even while the founder is changing the plan.
  const { rows } = await withTenant(restaurantId, (db) => db.execute(sql`
    select r.pricing_plan as plan, r.pricing_plan_changed_at as changed_at,
      (select row_to_json(q) from (
        select id, plan, current_plan, created_at from pricing_plan_requests where status = 'pending'
      ) q) as pending,
      coalesce((select json_agg(h) from (
        select from_plan, to_plan, changed_at from pricing_plan_changes order by changed_at desc limit 5
      ) h), '[]'::json) as history
    from restaurants r`));
  const row = rows[0] as StateRow;
  const iso = (value: string) => new Date(value).toISOString();
  return {
    current: row.plan,
    changedAt: row.changed_at ? iso(row.changed_at) : null,
    pendingRequest: row.pending
      ? { id: row.pending.id, plan: row.pending.plan, currentPlan: row.pending.current_plan, createdAt: iso(row.pending.created_at) }
      : null,
    history: row.history.map((c) => ({ from: c.from_plan, to: c.to_plan, changedAt: iso(c.changed_at) })),
  };
}

/** Records an owner's request for a plan, replacing any request still pending, and tells the founder. */
export async function requestPlan(restaurantId: string, staffUserId: string, key: string): Promise<PlanRequest> {
  if (!isPlanKey(key)) throw new HttpError(400, "Unknown plan");
  const plan = PLANS[key];
  if (plan.unavailable) throw new HttpError(409, `This plan is not available yet: ${plan.unavailable}`);
  // A retry of a request already waiting (its response lost, say) returns it as it is: no new request, alert or use of
  // the day's allowance. Checked again under the lock below, in case two arrive at once.
  const waiting = await withTenant(restaurantId, (db) =>
    db.select().from(pricingPlanRequests).where(and(eq(pricingPlanRequests.status, "pending"), eq(pricingPlanRequests.plan, key))));
  if (waiting[0]) return toRequest(waiting[0]);
  if (!(await allow(`pricing-plan-request:${restaurantId}`, PLAN_REQUESTS_PER_DAY, 24 * 60 * 60_000))) {
    throw new HttpError(429, "Too many plan requests today. Try again tomorrow.");
  }
  const request = await withTenant(restaurantId, async (db) => {
    // Locks the restaurant row so two requests at once cannot both be pending.
    const [r] = await db.select({ plan: restaurants.pricingPlan, name: restaurants.name }).from(restaurants).for("update");
    if (r.plan === key) throw new HttpError(409, "This is already your plan");
    const [same] = await db.select().from(pricingPlanRequests)
      .where(and(eq(pricingPlanRequests.status, "pending"), eq(pricingPlanRequests.plan, key)));
    if (same) return { row: same, alertId: null };
    await db.update(pricingPlanRequests).set({ status: "withdrawn", decidedAt: new Date(), decidedBy: "replaced by a new request" })
      .where(eq(pricingPlanRequests.status, "pending"));
    const [row] = await db.insert(pricingPlanRequests)
      .values({ restaurantId, plan: key, currentPlan: r.plan, requestedBy: staffUserId })
      .returning();
    // The founder's alert is saved with the request, so it is sent even if the app stops right after this commits
    // (lib/alert-outbox.ts). Each request has its own key, so one is never folded into another by the throttle.
    const alertId = await queueAlert(db, `pricing-plan-request:${row.id}`, "A restaurant asked to change its pricing plan", {
      restaurant: r.name, restaurantId, from: row.currentPlan, to: key, requestId: row.id,
    });
    return { row, alertId };
  });
  if (request.alertId) await deliverQueuedAlerts([request.alertId]);
  return toRequest(request.row);
}

/** Withdraws this request, only while it is still pending: never a newer one, nor one the founder already decided. */
export async function withdrawPlanRequest(restaurantId: string, requestId: string): Promise<void> {
  const withdrawn = await withTenant(restaurantId, (db) =>
    db.update(pricingPlanRequests).set({ status: "withdrawn", decidedAt: new Date(), decidedBy: "owner" })
      .where(and(
        eq(pricingPlanRequests.id, requestId),
        eq(pricingPlanRequests.status, "pending"),
        eq(pricingPlanRequests.restaurantId, restaurantId),
      ))
      .returning({ id: pricingPlanRequests.id }),
  );
  if (withdrawn.length === 0) throw new HttpError(404, "This request is no longer pending");
}

function toRequest(row: typeof pricingPlanRequests.$inferSelect): PlanRequest {
  return { id: row.id, plan: row.plan, currentPlan: row.currentPlan, createdAt: row.createdAt.toISOString() };
}
