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

const withdrawBody = z.object({ id: z.string().uuid() });

// An owner withdraws the request they are looking at, by id, so a stale page cannot withdraw a newer request.
export const DELETE = handle(async (req) => {
  const staff = await requireStaff(req, ["owner"]);
  const { id } = withdrawBody.parse(await req.json());
  await withdrawPlanRequest(staff.restaurantId, id);
  return json({ pendingRequest: null });
});
