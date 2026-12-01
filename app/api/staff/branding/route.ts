import { requireStaff } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { HttpError, handle, json } from "@/lib/http";
import { brandingEditSchema } from "@/lib/restaurant-branding";
import { getBranding, updateBranding } from "@/lib/settings";

// The restaurant's public look. Staff can read it for tenant-branded operational screens; only owners can change it.
export const GET = handle(async (req) => {
  const staff = await requireStaff(req);
  return json(await withTenant(staff.restaurantId, (db) => getBranding(db)));
});

export const PUT = handle(async (req) => {
  const staff = await requireStaff(req);
  if (staff.role !== "owner") throw new HttpError(403, "Not allowed for your role");
  const edit = brandingEditSchema.parse(await req.json());
  return json(await withTenant(staff.restaurantId, (db) => updateBranding(db, staff.restaurantId, edit)));
});
