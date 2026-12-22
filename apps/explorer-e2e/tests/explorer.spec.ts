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

test("the region wears the default tokens, and a consumer's ancestor restyles it", async ({
  page,
}) => {
  await page.goto("/");
  const region = page.getByRole("region", { name: "onebudgetspec explorer" });
  // The defaults are onepipeline-ui's design system's: its foreground, its page background and
  // the font stack its DAG view sets.
  await expect(region).toHaveCSS("color", "rgb(19, 25, 40)");
  await expect(region).toHaveCSS("background-color", "rgb(248, 249, 252)");
  // Read through an element given the stack itself, as the browser writes it back: Chromium on
  // macOS writes BlinkMacSystemFont as "system-ui".
  const stack = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.fontFamily =
      'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    document.body.append(probe);
    const family = getComputedStyle(probe).fontFamily;
    probe.remove();
    return family;
  });
  expect(stack).toMatch(/^Inter, ui-sans-serif, system-ui, -apple-system, /);
  await expect(region).toHaveCSS("font-family", stack);
  // A consumer sets the tokens on any ancestor of the region, here the page's body.
  await page.evaluate(() => {
    document.body.style.setProperty("--obs-color-text", "rgb(1, 2, 3)");
    document.body.style.setProperty("--obs-color-page", "rgb(4, 5, 6)");
    document.body.style.setProperty("--obs-font-sans", "Georgia, serif");
  });
  await expect(region).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(region).toHaveCSS("background-color", "rgb(4, 5, 6)");
  await expect(region).toHaveCSS("font-family", "Georgia, serif");
});
