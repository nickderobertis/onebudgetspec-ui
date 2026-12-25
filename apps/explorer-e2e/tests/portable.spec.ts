// The built binary on every platform: its built-in page and its API on one address, over a
// cache another program filled, so nothing remote is asked before the page's own refresh.
import { expect, test } from "@playwright/test";
import { isList } from "../support/documents";
import { Explorer, open } from "../support/journey";

let explorer: Explorer;
test.beforeAll(async () => {
  explorer = await Explorer.start("known");
});
test.afterAll(async () => explorer.close());

test("the binary serves the explorer page, which reads the API beside it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, explorer);
  const region = page.getByRole("region", { name: "onebudgetspec explorer" });
  await expect(region.getByRole("heading", { level: 1 })).toHaveText("All repositories");
  await expect(
    region.getByRole("navigation").getByRole("link", { name: /acme\/site/ }),
  ).toBeVisible();
  await expect(
    region.getByRole("list", { name: "Open regressions" }).getByRole("listitem").first(),
  ).toBeVisible();
  const units = await explorer.api("units", isList);
  expect(units.units.map((unit) => unit.unit)).toEqual(explorer.corpus.repositories);
  expect(units.rows).toEqual([]);
  expect(errors).toEqual([]);
});

test("without JavaScript the page does not render, and the page served carries why", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const response = await page.goto(`${explorer.url}/`);
  // Chromium keeps parsing <noscript> as raw text when Playwright turns scripts off, so the
  // fallback has no rendered text or role to find: the document served is what carries it.
  expect(await response?.text()).toContain(
    "<noscript>The onebudgetspec explorer needs JavaScript. Enable it and reload the page.</noscript>",
  );
  await expect(page.getByRole("region", { name: "onebudgetspec explorer" })).toHaveCount(0);
  await context.close();
});

test("the page wears the default tokens, and an ancestor restyles it", async ({ page }) => {
  await open(page, explorer);
  const region = page.getByRole("region", { name: "onebudgetspec explorer" });
  // The defaults are onepipeline-ui's design system's: its foreground and its page background.
  await expect(region).toHaveCSS("color", "rgb(19, 25, 40)");
  await expect(region).toHaveCSS("background-color", "rgb(248, 249, 252)");
  await page.evaluate(() => {
    document.body.style.setProperty("--obs-color-text", "rgb(1, 2, 3)");
    document.body.style.setProperty("--obs-color-page", "rgb(4, 5, 6)");
  });
  await expect(region).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(region).toHaveCSS("background-color", "rgb(4, 5, 6)");
});
