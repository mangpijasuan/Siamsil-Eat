import { expect, test, type Page } from "@playwright/test";
import { AUTH, expectNoSidewaysScroll, watchProblems } from "./helpers";

// An order placed while the restaurant is closed waits until it opens. The rule itself is tested in tests/acceptance.test.ts and
// tests/order-ahead.test.ts; here the answers are staged, so what the guest and the kitchen see does not depend on the time of day.

const HOUR = 60 * 60_000;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

test("a guest ordering while the restaurant is closed is told, before paying, when it will be confirmed", async ({ page }) => {
  const problems = watchProblems(page);
  await page.route("**/api/r/e2e-kitchen/menu", async (route) => {
    const menu = await (await route.fetch()).json();
    await route.fulfill({ json: { ...menu, restaurant: { ...menu.restaurant, openNow: false, asap: null, opensAt: later(10 * HOUR) } } });
  });
  // A closed restaurant's first pickup time is hours away. The test restaurant is really open, so its next few times could lapse mid-test.
  await page.route("**/api/r/e2e-kitchen/pickup-slots", async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, slots: body.slots.filter((s: string) => Date.parse(s) > Date.now() + 10 * HOUR) } });
  });
  await page.goto("/r/e2e-kitchen");
  await expect(page.getByText("Closed now").first()).toBeVisible();
  await page.getByRole("button", { name: /Chicken rice bowl/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /Add to order/ }).click();
  const bar = page.locator(".cart-bar button");
  if (await bar.isVisible().catch(() => false)) await bar.click();
  await page.getByRole("button", { name: /Checkout|Continue/i }).first().click();
  await page.getByLabel(/^Name/).fill("Night Owl");
  await page.getByLabel(/^Phone/).fill("918-555-0142");
  await page.getByRole("button", { name: /Continue to payment/ }).click();
  await expect(page.getByText(/They're closed now and will confirm after they open \(.*\d{1,2}:\d{2} [AP]M\)/)).toBeVisible();
  await expectNoSidewaysScroll(page);
  expect(problems.list()).toEqual([]);
});

test("the guest's order page says the restaurant is closed, then changes by itself once it opens", async ({ page }) => {
  let opensAt: string | null = later(10 * HOUR);
  await page.route("**/api/orders/closed-now", (route) => route.fulfill({ json: {
    restaurant: { name: "E2E Kitchen", slug: "e2e-kitchen", timezone: "America/Chicago" }, orderType: "pickup", paymentMode: "online", paid: false,
    paymentState: "unpaid", table: null, number: 77, status: "awaiting_acceptance", opensAt, refundStatus: null, customerName: "Night Owl",
    arrivedAt: null, arrivedNote: null, pickupAt: later(12 * HOUR), pickupType: "scheduled", prepMinutes: null, subtotalCents: 1000,
    discountCents: 0, discountLabel: null, taxCents: 80, tipCents: 0, totalCents: 1080,
    items: [{ name: "Chicken rice bowl", quantity: 1, options: [], note: null, lineTotalCents: 1000 }],
  } }));
  await page.goto("/order/closed-now");
  await expect(page.getByRole("heading", { name: "Order received" })).toBeVisible();
  await expect(page.getByText(/closed right now and will confirm your order after it opens/)).toBeVisible();
  await expect(page.getByText(/on hold, not charged yet/)).toBeVisible();
  await expect(page.getByText(/within a few minutes/)).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  opensAt = null;
  await expect(page.getByRole("heading", { name: "Sent to the kitchen" })).toBeVisible();
});

test.describe("the kitchen", () => {
  test.use({ storageState: AUTH.owner });
  type Beeps = { __beeps: number };
  const beeps = (page: Page) => page.evaluate(() => (window as unknown as Beeps).__beeps);

  test("shows when to answer by, with no countdown and no beeping, until the restaurant opens", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Beeps;
      w.__beeps = 0;
      const create = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function () {
        w.__beeps++;
        return create.call(this);
      };
    });
    const order = { id: "n1", number: 51, status: "awaiting_acceptance", customerName: "Night Owl", customerPhone: "(918) 555-0142", tipCents: 0, prepMinutes: null, paidAt: null,
      paymentMode: "online", tableLabel: null, arrivedAt: null, arrivedNote: null, pickupAt: later(12 * HOUR), totalCents: 1080, createdAt: later(-HOUR), orderType: "pickup",
      items: [{ name: "Chicken rice bowl", quantity: 1, options: [], note: null }] };
    let wait: { opensAt: string | null; acceptDeadline: string } = { opensAt: later(10 * HOUR), acceptDeadline: later(10.25 * HOUR) };
    await page.route(/\/api\/staff\/orders\?/, (route) => route.fulfill({ json: { orders: [{ ...order, ...wait }], hasMore: false } }));

    await page.goto("/kitchen");
    const ticket = page.getByRole("article", { name: /Order 51/ });
    await expect(ticket.getByText("Respond by")).toBeVisible();
    await expect(ticket.getByRole("progressbar")).toHaveCount(0);
    await expect(ticket.getByRole("button", { name: /^Accept/ })).toBeEnabled();
    await page.getByRole("button", { name: "Sound off" }).click();
    await expect(page.getByRole("button", { name: "Sound on" })).toBeVisible();
    await page.waitForTimeout(2500); // the screen re-checks every second; a ringing order would have beeped by now
    expect(await beeps(page)).toBe(0);
    await expectNoSidewaysScroll(page);

    // Still open but about to close, with an order for tomorrow: it rings, and shows a time of day, not "Respond within 857:00".
    wait = { opensAt: null, acceptDeadline: later(14 * HOUR) };
    await expect.poll(() => beeps(page)).toBeGreaterThan(0);
    await expect(ticket.getByText("Respond by")).toBeVisible();

    // Opening time: the same order now counts down.
    wait = { opensAt: null, acceptDeadline: later(0.25 * HOUR) };
    await expect(ticket.getByText("Respond within")).toBeVisible();
    await expect(ticket.getByText(/^1[45]:\d\d$/)).toBeVisible();
  });
});
