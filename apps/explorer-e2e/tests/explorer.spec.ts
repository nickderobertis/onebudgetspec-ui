import { expect, test } from "@playwright/test";

test("the built explorer opens on its named landing region", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  const region = page.getByRole("region", { name: "onebudgetspec explorer" });
  await expect(region.getByRole("heading", { level: 1 })).toHaveText("onebudgetspec explorer");
  await expect(region).toContainText("No budgets to show yet.");
  expect(errors).toEqual([]);
});

test("without JavaScript the explorer does not render, and the page carries why", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  // Chromium keeps parsing <noscript> as text when Playwright turns scripts off, so the
  // document's fallback is read rather than seen.
  expect(await page.locator("noscript").textContent()).toBe(
    "The onebudgetspec explorer needs JavaScript. Enable it and reload the page.",
  );
  await expect(page.getByRole("region", { name: "onebudgetspec explorer" })).toHaveCount(0);
  await context.close();
});
