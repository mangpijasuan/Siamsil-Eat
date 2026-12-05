import { requireStaff } from "@/lib/auth";
import { HttpError, handle, json } from "@/lib/http";
import { PLANS, estimateMonthly } from "@/lib/pricing";
import { pricingState } from "@/lib/pricing-requests";

const numberParam = (url: URL, name: string, fallback: number, min: number, max: number) => {
  const raw = Number(url.searchParams.get(name) ?? fallback);
  if (!Number.isFinite(raw)) throw new HttpError(400, `${name} must be a number`);
  return Math.min(max, Math.max(min, Math.round(raw)));
};

// The plans, which one is active, any pending request, recent changes, and what each would cost at a given monthly online sales figure.
export const GET = handle(async (req) => {
  const staff = await requireStaff(req, ["owner"]);
  const url = new URL(req.url);
  const sales = numberParam(url, "monthlySalesCents", 1_000_000, 0, 100_000_000);
  const avg = numberParam(url, "avgOrderCents", 3000, 100, 100_000);
  const state = await pricingState(staff.restaurantId);
  return json({
    ...state,
    plans: Object.values(PLANS).map((p) => ({ ...p, estimate: estimateMonthly(p, sales, avg) })),
  });
});

// Plans are set by the founder, not by the restaurant: owners ask for one with POST /api/staff/pricing/request.
// This route used to switch plans directly and now refuses, so an old page cannot change a plan.
export const PUT = handle(async (req) => {
  await requireStaff(req, ["owner"]);
  throw new HttpError(403, "Plan changes are reviewed before they apply. Request the plan instead.");
});
