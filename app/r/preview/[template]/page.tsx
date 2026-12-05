import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { SESSION_COOKIE, staffFromSessionToken } from "@/lib/auth";
import { storefrontTemplateSchema } from "@/lib/restaurant-branding";
import { loadStoreById } from "@/lib/storefront";
import Storefront from "../../[slug]/Storefront";

export const metadata = { title: "Storefront preview", robots: { index: false, follow: false } };

export default async function StorefrontPreview({ params }: { params: Promise<{ template: string }> }) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const staff = token ? await staffFromSessionToken(token) : null;
  const candidate = (await params).template;
  const template = storefrontTemplateSchema.safeParse(candidate);
  if (staff?.role !== "owner" || (candidate !== "current" && !template.success)) notFound();
  const { restaurant } = await loadStoreById(staff.restaurantId);
  return <Storefront slug={restaurant.slug} preview={{ template: template.data ?? null }} />;
}
