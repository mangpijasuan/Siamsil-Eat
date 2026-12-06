import { expect, test } from "@playwright/test";
import { STOREFRONT_TEMPLATES } from "../lib/restaurant-branding";
import { storefrontDesigns } from "../app/r/[slug]/storefront-designs";
import { AUTH, expectNoSidewaysScroll } from "./helpers";

const menuUrl = "/api/r/e2e-kitchen/menu";
const edit = { color: null, colorDark: null, tagline: "Cooked to order", search: true, featured: [] };

test("an owner previews and publishes a design, and visitors cannot open the preview", async ({ page, browser, request, baseURL }) => {
  expect((await request.get("/r/preview/cafe")).status()).toBe(404);
  const owner = await browser.newContext({ storageState: AUTH.owner, baseURL });
  try {
    const settings = await owner.newPage();
    await settings.goto("/manage");
    await settings.getByRole("radio", { name: /Café/ }).check();
    const preview = settings.frameLocator('iframe[title="Café preview"]');
    await expect(preview.locator('[data-storefront-template="cafe"]')).toBeVisible();
    await expect(preview.locator(".item-card").first()).toBeDisabled();
    expect((await (await request.get(menuUrl)).json()).restaurant.branding.template).toBeUndefined();
    await settings.getByRole("button", { name: /Save storefront look/i }).click();
    await expect.poll(async () => (await (await request.get(menuUrl)).json()).restaurant.branding.template).toBe("cafe");
    await page.goto("/r/e2e-kitchen");
    await expect(page.locator('[data-storefront-template="cafe"]')).toBeVisible();
  } finally {
    await owner.request.put("/api/staff/branding", { data: { ...edit, template: null } });
    await owner.close();
  }
});

for (const template of STOREFRONT_TEMPLATES) {
  test(`${template}: responsive light and dark menus, with and without photos`, async ({ page, request }) => {
    const menu = await (await request.get(menuUrl)).json();
    for (const scheme of ["light", "dark"] as const) {
      for (const photos of [false, true]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.unroute(menuUrl);
        await page.route(menuUrl, async (route) => {
          const data = structuredClone(menu);
          data.restaurant.branding = { template, tagline: "Cooked to order" };
          // Local fixture image, used only to exercise the photo geometry.
          for (const category of data.categories) for (const item of category.items) item.imageUrl = photos ? "/brands/zogam-cafe.png" : null;
          await route.fulfill({ json: data });
        });
        await page.goto("/r/e2e-kitchen");
        const storefront = page.locator(`[data-storefront-template="${template}"]`);
        const design = storefrontDesigns[template];
        await expect(storefront).toHaveAttribute("data-hero-layout", design.hero);
        await expect(storefront).toHaveAttribute("data-menu-layout", design.menu);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator(".item-card").first()).toBeVisible();
        const photosOnPage = storefront.locator(".item-card img");
        if (photos) await expect(photosOnPage.first()).toBeVisible();
        else await expect(photosOnPage).toHaveCount(0);
        await expectNoSidewaysScroll(page);
        if (photos && scheme === "light" && process.env.STOREFRONT_SCREENSHOTS) {
          await page.screenshot({ path: `${process.env.STOREFRONT_SCREENSHOTS}/${template}-${page.viewportSize()?.width}.jpg`, quality: 65 });
        }
      }
    }
  });

  test(`${template}: guest can customize and pay`, async ({ page, browser, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "the real checkout is shared across viewport sizes");
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${STOREFRONT_TEMPLATES.indexOf(template) + 1}` });
    const owner = await browser.newContext({ storageState: AUTH.owner, baseURL });
    try {
      expect((await owner.request.put("/api/staff/branding", { data: { ...edit, template } })).ok()).toBe(true);
      await page.goto("/r/e2e-kitchen");
      await expect(page.locator(`[data-storefront-template="${template}"]`)).toBeVisible();
      await page.getByRole("button", { name: /Noodle bowl/ }).first().click();
      const item = page.getByRole("dialog");
      await item.locator('input[type="radio"]').first().check({ force: true });
      await item.getByRole("button", { name: /Add to order/ }).click();
      await page.getByLabel(/^Name/).fill(`Template ${template}`);
      await page.getByLabel(/^Phone/).fill("918-555-0142");
      await page.getByRole("button", { name: /Continue to payment/ }).click();
      await page.getByRole("button", { name: /Simulate a successful card/ }).click();
      await page.waitForURL(/\/order\//);
      await expect(page.locator("main")).toContainText(/kitchen/i);
      const pending = (await (await owner.request.get("/api/staff/orders")).json()).orders;
      const order = pending.find((entry: { customerName: string }) => entry.customerName === `Template ${template}`);
      expect(order).toBeTruthy();
      expect((await owner.request.post(`/api/staff/orders/${order.id}/decline`)).ok()).toBe(true);
    } finally {
      await owner.request.put("/api/staff/branding", { data: { ...edit, template: null } });
      await owner.close();
    }
  });
}
