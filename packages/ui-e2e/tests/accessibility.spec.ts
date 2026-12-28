// Every component passes an automated accessibility check in dark and in light: axe over the
// packed consumer's pages, the default look's, the whole experience's overview, one unit and
// one budget, and the consumer that brings its own tokens and no stylesheet.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type Consumer, NOW, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

/** Rules about a page's own outline, its main landmark and its first heading, which a page
 * built around the library's components decides rather than the components. */
const PAGE_OUTLINE = ["region", "landmark-one-main", "page-has-heading-one"];

const PAGES: { name: string; path: string; ready: string; outline?: "consumer's" }[] = [
  { name: "the default look", path: "/look.html", ready: ".obs-history-chart svg" },
  { name: "the overview", path: "/explorer.html", ready: ".obs-budget-list li.obs-row" },
  {
    name: "one page's unit",
    path: `/explorer.html#/unit/${encodeURIComponent("page/docs")}`,
    ready: ".obs-tree-node",
  },
  {
    name: "one budget",
    path: `/explorer.html#/budget/${encodeURIComponent("page/home")}/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`,
    ready: ".obs-history-chart svg",
  },
  // This consumer lays its page out itself, sections with no main landmark: its outline is its own.
  {
    name: "a consumer with its own tokens",
    path: "/static.html",
    ready: ".obs-change-row",
    outline: "consumer's",
  },
];

async function open(page: Page, path: string, ready: string, theme: "light" | "dark") {
  await page.clock.install({ time: NOW });
  if (theme === "dark") {
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () =>
        document.documentElement.classList.add("dark"),
      );
    });
  }
  await page.goto(`${consumer.url}${path}`);
  await expect(page.locator(ready).first()).toBeVisible();
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
}

for (const theme of ["light", "dark"] as const) {
  for (const { name, path, ready, outline } of PAGES) {
    test(`${name} has no accessibility violation in ${theme}`, async ({ page }) => {
      await open(page, path, ready, theme);
      const axe = new AxeBuilder({ page });
      const results = await (outline ? axe.disableRules(PAGE_OUTLINE) : axe).analyze();
      const violations = results.violations.map((violation) => ({
        id: violation.id,
        nodes: violation.nodes
          .slice(0, 5)
          .map((node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`),
      }));
      expect(violations).toEqual([]);
    });
  }
}

test("an open hint and an open phone row pass too", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/explorer.html", ".obs-row-toggle", "light");
  await page.locator(".obs-row-toggle").first().click();
  await page.locator(".obs-hint-button").first().focus();
  await expect(page.getByRole("tooltip").first()).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`a chart with a commit open, its tooltip open and a percentage chosen passes in ${theme}`, async ({
    page,
  }) => {
    const budget = PAGES.find(({ name }) => name === "one budget");
    if (!budget) throw new Error("no page of one budget");
    await open(page, budget.path, budget.ready, theme);
    const passes = async () => {
      const results = await new AxeBuilder({ page }).analyze();
      expect(
        results.violations.map(({ id, nodes }) => ({
          id,
          nodes: nodes.map((node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`),
        })),
      ).toEqual([]);
    };
    const chart = page.getByRole("figure");
    await chart.getByRole("combobox", { name: "Expected range" }).selectOption("90%");
    await chart.getByRole("slider").focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    await expect(chart.getByRole("dialog")).toBeVisible();
    await passes();
    // Hovered, so that the popover stays open beside it.
    await chart.getByRole("button", { name: "About the expected range" }).hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await expect(chart.getByRole("dialog")).toBeVisible();
    await passes();
  });
}
