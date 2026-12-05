import type { Client } from "pg";
import { PLANS, isPlanKey, type PlanKey } from "./pricing";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The founder's side of pricing plans. Runs over the table-owner connection (DATABASE_OWNER_URL), never inside the
// app: the database refuses plan and fee changes from the app role. Every change is recorded in pricing_plan_changes
// by a trigger, with the name given here.

export type PendingRequest = { id: string; restaurant: string; slug: string; from: string; to: string; createdAt: Date };

export async function pendingPlanRequests(client: Client): Promise<PendingRequest[]> {
  const { rows } = await client.query(
    `select q.id, r.name as restaurant, r.slug, q.current_plan as "from", q.plan as "to", q.created_at as "createdAt"
     from pricing_plan_requests q join restaurants r on r.id = q.restaurant_id
     where q.status = 'pending' order by q.created_at`,
  );
  return rows;
}

function cleanName(by: string): string {
  const name = by.trim();
  if (!name) throw new Error("Say who is making the change");
  return name.slice(0, 100);
}

/**
 * Puts a restaurant on a plan. New orders use it; orders already placed keep the fee they were created with.
 * With a request id, the request is marked approved (it must be pending, for this restaurant and this plan).
 */
export async function setPricingPlan(
  client: Client,
  input: { restaurant: string; plan: string; by: string; requestId?: string; note?: string },
): Promise<{ restaurantId: string; from: string; to: PlanKey }> {
  if (!isPlanKey(input.plan)) throw new Error(`Unknown plan: ${input.plan}`);
  const plan = PLANS[input.plan];
  if (plan.unavailable) throw new Error(`This plan is not available yet: ${plan.unavailable}`);
  const by = cleanName(input.by);

  await client.query("begin");
  try {
    // An id is matched as an id only, anything else as a slug only, so the lookup can never find two restaurants.
    const byId = UUID.test(input.restaurant);
    const found = await client.query(
      `select id, pricing_plan from restaurants where ${byId ? "id = $1::uuid" : "slug = $1"} for update`,
      [input.restaurant],
    );
    if (found.rowCount !== 1) throw new Error(`No restaurant with slug or id ${input.restaurant}`);
    const { id: restaurantId, pricing_plan: from } = found.rows[0];

    if (input.requestId) {
      const request = await client.query(
        "select plan, status from pricing_plan_requests where id = $1 and restaurant_id = $2 for update",
        [input.requestId, restaurantId],
      );
      if (request.rowCount !== 1) throw new Error("That request is not for this restaurant");
      if (request.rows[0].status !== "pending") throw new Error(`That request is already ${request.rows[0].status}`);
      if (request.rows[0].plan !== input.plan) throw new Error(`That request asked for ${request.rows[0].plan}, not ${input.plan}`);
      await client.query(
        "update pricing_plan_requests set status = 'approved', decided_at = clock_timestamp(), decided_by = $2 where id = $1",
        [input.requestId, by],
      );
    }
    // Any other request still pending is answered by this change, so it cannot be approved later by mistake.
    await client.query(
      "update pricing_plan_requests set status = 'declined', decided_at = clock_timestamp(), decided_by = $2 where restaurant_id = $1 and status = 'pending'",
      [restaurantId, `${by} (superseded by a direct plan change)`],
    );

    // Read by the trigger that records the change; local to this transaction.
    await client.query("select set_config('app.pricing_changed_by', $1, true), set_config('app.pricing_request_id', $2, true), set_config('app.pricing_note', $3, true)", [
      by, input.requestId ?? "", input.note?.trim().slice(0, 500) ?? "",
    ]);
    await client.query(
      // The change time moves only when something changes, as the history (written by a trigger) does.
      `update restaurants set pricing_plan = $2, platform_fee_bps = $3, fee_model = $4,
         pricing_plan_changed_at = case when (pricing_plan, platform_fee_bps, fee_model) is distinct from ($2, $3::int, $4)
           then clock_timestamp() else pricing_plan_changed_at end
       where id = $1`,
      [restaurantId, input.plan, plan.feeBps, plan.model],
    );
    await client.query("commit");
    return { restaurantId, from, to: input.plan };
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

/** Declines a pending request. The restaurant keeps its plan. */
export async function declinePlanRequest(client: Client, requestId: string, by: string): Promise<void> {
  const result = await client.query(
    "update pricing_plan_requests set status = 'declined', decided_at = clock_timestamp(), decided_by = $2 where id = $1 and status = 'pending'",
    [requestId, cleanName(by)],
  );
  if (result.rowCount !== 1) throw new Error("No pending request with that id");
}
