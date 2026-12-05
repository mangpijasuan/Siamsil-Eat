import { expect, test } from "@playwright/test";
import { AUTH, expectNoSidewaysScroll, watchProblems } from "./helpers";

test.use({ storageState: AUTH.owner });

// Owners do not switch plans themselves: they ask, and the plan stays the same until the founder approves it.
test("the owner requests a plan, sees it pending after a reload, and withdraws it", async ({ page }) => {
  const problems = watchProblems(page);
  await page.goto("/pricing");
  const simple = page.locator("article.plan").filter({ has: page.getByRole("heading", { name: /Simple: 3%/ }) });
  await expect(simple.getByRole("button", { name: "Request this plan" })).toBeVisible();
  try {
    await simple.getByRole("button", { name: "Request this plan" }).click();
    await expect(page.getByText(/Your plan stays the same until it is approved/).first()).toBeVisible();

    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: /You asked for/ })).toContainText("Simple: 3%");
    await expect(simple.getByRole("button", { name: "Requested" })).toBeDisabled();
    // The plan itself has not changed.
    await expect(page.locator("article.plan.current")).toContainText("All-in: 6%");
    await expectNoSidewaysScroll(page);

    await page.getByRole("button", { name: "Withdraw" }).click();
    await expect(page.getByText("Request withdrawn.")).toBeVisible();
    await expect(page.getByText(/You asked for/)).toHaveCount(0);
    await expect(simple.getByRole("button", { name: "Request this plan" })).toBeVisible();
  } finally {
    const { pendingRequest } = await (await page.request.get("/api/staff/pricing")).json();
    if (pendingRequest) await page.request.delete("/api/staff/pricing/request", { data: { id: pendingRequest.id } });
  }
  expect(problems.list()).toEqual([]);
});
