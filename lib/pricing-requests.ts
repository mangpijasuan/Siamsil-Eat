import { and, desc, eq } from "drizzle-orm";
import { pricingPlanChanges, pricingPlanRequests, restaurants } from "../db/schema";
import { alert } from "./alerts";
import { withTenant } from "./db";
import { HttpError } from "./http";
import { PLANS, isPlanKey } from "./pricing";

// A restaurant's pricing plan is set by the founder (see scripts/pricing-plan.ts). Owners can see the plans, ask for
// one and withdraw the request; the database refuses any plan or fee change made through the app.

export type PlanRequest = { id: string; plan: string; currentPlan: string; createdAt: string };

/** The restaurant's plan, its pending request if any, and its last few plan changes. */
export async function pricingState(restaurantId: string) {
  return withTenant(restaurantId, async (db) => {
    const [r] = await db.select({ plan: restaurants.pricingPlan, changedAt: restaurants.pricingPlanChangedAt }).from(restaurants);
    const [pending] = await db.select().from(pricingPlanRequests).where(eq(pricingPlanRequests.status, "pending"));
    const changes = await db.select().from(pricingPlanChanges).orderBy(desc(pricingPlanChanges.changedAt)).limit(5);
    return {
      current: r.plan,
      changedAt: r.changedAt?.toISOString() ?? null,
      pendingRequest: pending ? toRequest(pending) : null,
      history: changes.map((c) => ({ from: c.fromPlan, to: c.toPlan, changedAt: c.changedAt.toISOString() })),
    };
  });
}

/** Records an owner's request for a plan, replacing any request still pending, and tells the founder. */
export async function requestPlan(restaurantId: string, staffUserId: string, key: string): Promise<PlanRequest> {
  if (!isPlanKey(key)) throw new HttpError(400, "Unknown plan");
  const plan = PLANS[key];
  if (plan.unavailable) throw new HttpError(409, `This plan is not available yet: ${plan.unavailable}`);
  const request = await withTenant(restaurantId, async (db) => {
    // Locks the restaurant row so two requests at once cannot both be pending.
    const [r] = await db.select({ plan: restaurants.pricingPlan, name: restaurants.name }).from(restaurants).for("update");
    if (r.plan === key) throw new HttpError(409, "This is already your plan");
    await db.update(pricingPlanRequests).set({ status: "withdrawn", decidedAt: new Date(), decidedBy: "replaced by a new request" })
      .where(eq(pricingPlanRequests.status, "pending"));
    const [row] = await db.insert(pricingPlanRequests)
      .values({ restaurantId, plan: key, currentPlan: r.plan, requestedBy: staffUserId })
      .returning();
    return { row, name: r.name };
  });
  await alert(`pricing-plan-request:${restaurantId}`, "A restaurant asked to change its pricing plan", {
    restaurant: request.name, restaurantId, from: request.row.currentPlan, to: key, requestId: request.row.id,
  });
  return toRequest(request.row);
}

/** Withdraws the restaurant's pending request. */
export async function withdrawPlanRequest(restaurantId: string): Promise<void> {
  const withdrawn = await withTenant(restaurantId, (db) =>
    db.update(pricingPlanRequests).set({ status: "withdrawn", decidedAt: new Date(), decidedBy: "owner" })
      .where(and(eq(pricingPlanRequests.status, "pending"), eq(pricingPlanRequests.restaurantId, restaurantId)))
      .returning({ id: pricingPlanRequests.id }),
  );
  if (withdrawn.length === 0) throw new HttpError(404, "There is no pending plan request");
}

function toRequest(row: typeof pricingPlanRequests.$inferSelect): PlanRequest {
  return { id: row.id, plan: row.plan, currentPlan: row.currentPlan, createdAt: row.createdAt.toISOString() };
}
