import { z } from "zod";
import { requireStaff } from "@/lib/auth";
import { handle, json } from "@/lib/http";
import { requestPlan, withdrawPlanRequest } from "@/lib/pricing-requests";

const body = z.object({ plan: z.string() });

// An owner asks for a plan. Nothing changes until the founder approves it; new orders then use it.
export const POST = handle(async (req) => {
  const staff = await requireStaff(req, ["owner"]);
  const { plan } = body.parse(await req.json());
  return json({ pendingRequest: await requestPlan(staff.restaurantId, staff.staffUserId, plan) }, 201);
});

// An owner withdraws the pending request.
export const DELETE = handle(async (req) => {
  const staff = await requireStaff(req, ["owner"]);
  await withdrawPlanRequest(staff.restaurantId);
  return json({ pendingRequest: null });
});
