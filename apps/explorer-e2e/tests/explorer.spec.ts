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
  const response = await page.goto("/");
  // Chromium keeps parsing <noscript> as raw text when Playwright turns scripts off, so the
  // fallback has no rendered text or role to find: the document served is what carries it.
  expect(await response?.text()).toContain(
    "<noscript>The onebudgetspec explorer needs JavaScript. Enable it and reload the page.</noscript>",
  );
  await expect(page.getByRole("region", { name: "onebudgetspec explorer" })).toHaveCount(0);
  await context.close();
});
