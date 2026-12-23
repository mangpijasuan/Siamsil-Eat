import { expect, test, type Page } from "@playwright/test";
import { AUTH, expectNoSidewaysScroll, watchProblems } from "./helpers";

/** Opens the cart on a phone, where it is a sheet, and goes to checkout. On a wide screen the cart is already on the page. */
async function toCheckout(page: Page) {
  const bar = page.locator(".cart-bar button");
  if (await bar.isVisible().catch(() => false)) await bar.click();
  await page.getByRole("button", { name: /Checkout|Continue/i }).first().click();
}

test("a customer orders a dish with a required choice and pays; the kitchen accepts it and the customer sees it", async ({ page, browser }, testInfo) => {
  const problems = watchProblems(page);
  const name = `E2E ${testInfo.project.name} ${Date.now() % 100000}`;
  await page.goto("/r/e2e-kitchen");
  await page.getByRole("button", { name: /Noodle bowl/ }).first().click();
  const sheet = page.getByRole("dialog");

  // The required choice is enforced in the browser: adding without choosing keeps the sheet open and says so.
  await sheet.getByRole("button", { name: /Add to order/ }).click();
  await expect(sheet.getByText("Choose one")).toBeVisible();
  await sheet.locator('input[type="radio"]').first().check({ force: true });
  await sheet.getByRole("button", { name: /Add to order/ }).click();
  await expect(sheet).toBeHidden();

  await toCheckout(page);
  await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel(/^Phone/).fill("918-555-0142");
  await page.getByRole("button", { name: /Continue to payment/ }).click();
  await page.getByRole("button", { name: /Simulate a successful card/ }).click();
  await page.waitForURL(/\/order\//);
  await expectNoSidewaysScroll(page);
  await expect(page.locator("main")).toContainText(/kitchen/i);

  // A guest with an order in progress can go back to the menu, and is told that doing so does not affect the order.
  const back = page.getByRole("link", { name: /Back to the menu/ });
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute("href", "/r/e2e-kitchen");
  await expect(page.getByText(/Leaving this page does not affect your order/)).toBeVisible();
  await expectNoSidewaysScroll(page);

  // The kitchen (signed in as the owner) sees the order and accepts it through the API the kitchen screen uses.
  const owner = await browser.newContext({ storageState: AUTH.owner, baseURL: testInfo.project.use.baseURL });
  const listed = await owner.request.get("/api/staff/orders");
  expect(listed.status()).toBe(200);
  const order = (await listed.json()).orders.find((o: { customerName: string }) => o.customerName === name);
  expect(order, "the new order is in the kitchen's list").toBeTruthy();
  expect(order.items[0].name).toBe("Noodle bowl");
  const accepted = await owner.request.post(`/api/staff/orders/${order.id}/accept`, { data: { prepMinutes: 10 } });
  expect(accepted.status()).toBe(200);
  await owner.close();

  // The customer's page updates by itself (it polls).
  await expect(page.locator("main")).toContainText(/accepted|being prepared|preparing/i, { timeout: 30_000 });
  expect(problems.list()).toEqual([]);
});

test("the server refuses a dish whose required choice is missing", async ({ request }) => {
  const menu = await (await request.get("/api/r/e2e-kitchen/menu")).json();
  const dish = menu.categories.flatMap((c: { items: { id: string; name: string }[] }) => c.items).find((i: { name: string }) => i.name === "Noodle bowl");
  const res = await request.post("/api/r/e2e-kitchen/checkout", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { items: [{ itemId: dish.id, quantity: 1, optionIds: [] }], customer: { name: "No Choice", phone: "918-555-0100" } },
  });
  expect(res.status()).toBe(422);
  expect(JSON.stringify(await res.json())).toMatch(/Choose at least 1 for Protein/);
});

// A bank's card check (3D Secure) sends the browser away before the checkout can empty the cart, so the order page does it
// when the guest comes back: only once the order is placed, and never after a failed payment.
test("the order page empties the cart after a card payment that left for the bank, and keeps it if the payment failed", async ({ page, request }) => {
  const menu = await (await request.get("/api/r/e2e-kitchen/menu")).json();
  const dish = menu.categories.flatMap((c: { items: unknown[] }) => c.items).find((i: { name: string }) => i.name === "Noodle bowl");
  const optionIds = [dish.modifierGroups[0].options[0].id];
  const cart = JSON.stringify([{ itemId: dish.id, quantity: 1, optionIds, note: "" }]);

  async function cardOrder(outcome: "authorized" | "failed") {
    const res = await request.post("/api/r/e2e-kitchen/checkout", {
      headers: { "Idempotency-Key": crypto.randomUUID() },
      data: { items: [{ itemId: dish.id, quantity: 1, optionIds }], customer: { name: `Bank check ${outcome}`, phone: "918-555-0177" } },
    });
    expect(res.status()).toBe(201);
    const { orderToken } = await res.json();
    expect((await request.post("/api/dev/pay", { data: { orderToken, outcome } })).status()).toBe(200);
    return orderToken as string;
  }
  // Stands in for the checkout just before the bank's check. Set from a plain same-site page, so no storefront is running
  // that could save its own cart over this one.
  async function leaveForBank(token: string) {
    await page.goto("/api/live");
    await page.evaluate(({ token, cart }) => {
      localStorage.removeItem("steos:last-order:e2e-kitchen");
      localStorage.setItem("cart:e2e-kitchen", cart);
      localStorage.setItem("siamsil:pending-cart", JSON.stringify({ v: 1, savedAt: Date.now(), token, slug: "e2e-kitchen", cartKey: "cart:e2e-kitchen", cart, lastOrder: null }));
    }, { token, cart });
  }
  const stored = () => page.evaluate(() => ({ cart: localStorage.getItem("cart:e2e-kitchen"), pending: localStorage.getItem("siamsil:pending-cart") }));

  const failed = await cardOrder("failed");
  await leaveForBank(failed);
  await page.goto(`/order/${failed}`);
  await expect(page.locator("main")).toContainText(/didn't go through/i);
  await expect.poll(stored).toEqual({ cart, pending: null });

  const paid = await cardOrder("authorized");
  await leaveForBank(paid);
  await page.goto(`/order/${paid}`);
  await expect(page.locator("main")).toContainText(/kitchen/i);
  await expect.poll(stored).toEqual({ cart: "[]", pending: null });
});
