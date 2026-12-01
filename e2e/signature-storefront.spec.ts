import { expect, test } from "@playwright/test";
import { expectNoSidewaysScroll } from "./helpers";

const photo = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='900' height='600'%3E%3Crect width='900' height='600' fill='%236b4332'/%3E%3C/svg%3E";

async function mockBranding(page: import("@playwright/test").Page, variant: "signature" | "default" | "missing" | "paused") {
  await page.route("**/api/r/e2e-kitchen/menu", async (route) => {
    const response = await route.fetch();
    const menu = await response.json();
    const first = menu.categories[0].items[0];
    first.imageUrl = variant === "missing" ? null : photo;
    menu.restaurant.branding = { ...(variant === "default" ? {} : { template: "signature" }), featured: [first.name] };
    if (variant === "paused") menu.restaurant.orderingOpen = false;
    await route.fulfill({ response, json: menu });
  });
}

test("Signature uses a featured photo while retaining the shared order action", async ({ page }) => {
  await mockBranding(page, "signature");
  await page.goto("/r/e2e-kitchen");
  await expect(page.locator(".storefront-signature .store-v2-hero-inner.with-photo")).toBeVisible();
  await expect(page.locator(".storefront-signature .store-v2-hero-photo")).toHaveAttribute("src", photo);
  await expect(page.getByRole("button", { name: /your order/i }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test("existing restaurants retain their presentation", async ({ page }) => {
  await mockBranding(page, "default");
  await page.goto("/r/e2e-kitchen");
  await expect(page.locator(".storefront-v2 .store-v2-hero-inner.with-photo")).toBeVisible();
  await expect(page.locator(".storefront-signature")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
});

test("Signature handles missing photos and paused ordering", async ({ page }) => {
  await mockBranding(page, "missing");
  await page.goto("/r/e2e-kitchen");
  await expect(page.locator(".storefront-signature .store-v2-hero-copy")).toBeVisible();
  await expect(page.locator(".store-v2-hero-photo")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await page.unroute("**/api/r/e2e-kitchen/menu");
  await mockBranding(page, "paused");
  await page.reload();
  await expect(page.getByText("Ordering paused", { exact: true })).toBeVisible();
  await expect(page.locator(".item-card").first()).toBeDisabled();
  await expect(page.locator(".add-fab")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
});
