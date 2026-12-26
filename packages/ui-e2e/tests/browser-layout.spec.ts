// Where things stand on the page: a desktop row's values inline with its trend and the change
// after them on one line; a phone row collapsed to what changed, opening on a tap in a fixed
// order; one budget on a phone leading with what changed; nothing scrolling sideways; and every
// explanation behind a hint that opens by hover, tap and focus and closes on Escape.
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  openGallery,
  palette,
  reachEverything,
  SITE_PART,
  scrollsSideways,
} from "../support/gallery";
import { type Consumer, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

const lcpHash = `#/budget/${SITE_PART}/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`;

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("not drawn");
  return found;
}

test("at desktop width a row shows its baseline and current values inline with its trend, then the change, on one line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openGallery(page, consumer, "view=explorer&source=static");
  const row = page.locator(
    "li.obs-row[data-id=lcp-ms][data-unit='example.test/acme/site'] .obs-row-desktop",
  );
  await expect(row).toBeVisible();
  const values = row.locator(".obs-row-values");
  // The values sit in the trend's own cell: no column of their own.
  await expect(values.locator(".obs-baseline-value")).toHaveText("226");
  await expect(values.locator("svg.obs-trend")).toHaveCount(1);
  await expect(values.locator(".obs-current-value")).toContainText("231 ms");
  const baseline = await box(values.locator(".obs-baseline-value"));
  const trend = await box(values.locator("svg.obs-trend"));
  const current = await box(values.locator(".obs-current-value"));
  const change = await box(row.locator(".obs-change"));
  const name = await box(row.locator(".obs-name"));
  expect(baseline.x + baseline.width).toBeLessThanOrEqual(trend.x + 1);
  expect(trend.x + trend.width).toBeLessThanOrEqual(current.x + 1);
  expect(current.x + current.width).toBeLessThan(change.x);
  expect(name.x + name.width).toBeLessThan(baseline.x);
  // One line: every part shares the row's band.
  for (const part of [baseline, trend, current, change]) {
    expect(part.y).toBeLessThan(name.y + name.height + 4);
    expect(part.y + part.height).toBeGreaterThan(name.y);
  }
  await expect(row.locator(".obs-change")).toHaveText("+36.2 ms (+19%)");
  await expect(page.locator("li.obs-row[data-id=lcp-ms] .obs-row-phone").first()).toBeHidden();
  expect(await scrollsSideways(page)).toBe(false);
});

test.describe("at phone width, by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a collapsed row says what changed and opens on a tap in order", async ({ page }) => {
    await openGallery(page, consumer, "view=explorer&source=static");
    await reachEverything(page);
    const rows = page.locator("li.obs-row");
    await rows.first().waitFor();
    await expect(page.locator("li.obs-row .obs-row-desktop").first()).toBeHidden();
    const lcp = page.locator(
      "li.obs-row[data-id=lcp-ms][data-unit='example.test/acme/site'] .obs-row-phone",
    );
    const toggle = lcp.getByRole("button");
    await expect(toggle.locator(".obs-row-summary")).toHaveText("+36.2 ms (+19%) worse · 9.0σ");
    // Every row of a list of several units carries its unit, whether or not its name repeats.
    await expect(toggle.locator(".obs-name")).toHaveText("lcp-ms · acme/site");
    await expect(
      page.locator(
        "li.obs-row[data-id=lcp-ms][data-unit='example.test/acme/shop'] .obs-row-phone .obs-name",
      ),
    ).toHaveText("lcp-ms · acme/shop");
    await expect(
      page.locator("li.obs-row[data-id=frame-rate] .obs-row-phone .obs-name"),
    ).toHaveText("frame-rate · acme/site");
    // The step glyph alone carries the verdict's colour.
    const colours = await palette(page);
    const glyph = toggle.locator("svg.obs-step-glyph");
    expect(await glyph.evaluate((node) => getComputedStyle(node).stroke)).toBe(colours.worse);
    const better = page.locator("li.obs-row[data-id=ttfb-ms] .obs-row-phone svg.obs-step-glyph");
    expect(await better.evaluate((node) => getComputedStyle(node).stroke)).toBe(colours.better);

    const detail = lcp.locator(".obs-row-detail");
    await expect(detail).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(detail).toBeVisible();
    // In order: the values before and after, the trend, where it is, the suspected commit, and
    // a link to its history.
    const order = await detail.evaluate((node) => {
      const all = [...node.querySelectorAll("*")];
      const at = (selector: string) => all.findIndex((element) => element.matches(selector));
      const term = (text: string) =>
        all.findIndex((element) => element.tagName === "DT" && element.textContent === text);
      return [
        at(".obs-row-values-phone"),
        at("svg.obs-trend"),
        term("Where"),
        term("Suspected"),
        at(".obs-open-history"),
      ];
    });
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    await expect(detail.locator(".obs-row-values-phone")).toContainText("226 → 231 ms");
    await expect(detail.locator(".obs-row-values-phone")).toContainText("2026-01-09 05:10 UTC");
    await expect(detail.locator("dd").first()).toHaveText("acme/site / pages/home");
    await expect(detail.getByRole("link", { name: /Commit e764e02/ })).toHaveAttribute(
      "href",
      /\/commit\/e764e02/,
    );
    await detail.getByRole("link", { name: "Open history" }).tap();
    await expect(page.locator(".obs-budget-page")).toBeVisible();
    expect(await scrollsSideways(page)).toBe(false);
  });

  test("one budget leads with what changed, then its chart and suspected commit; the rest opens on a tap", async ({
    page,
  }) => {
    await openGallery(page, consumer, "view=explorer&source=static", lcpHash);
    const budget = page.locator(".obs-budget-page");
    await budget.waitFor();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("lcp-ms");
    const change = page.locator(".obs-budget-change");
    await expect(change).toHaveText("+36.2 ms (+19%)");
    const facts = page.locator(".obs-budget-facts");
    await expect(facts).toContainText(/^Worse · 9\.0σ · 226 → 231 ms/);
    const large = await change.evaluate((node) =>
      Number.parseFloat(getComputedStyle(node).fontSize),
    );
    const small = await facts.evaluate((node) =>
      Number.parseFloat(getComputedStyle(node).fontSize),
    );
    expect(large).toBeGreaterThan(small * 1.5);
    // The glyph stands beside the change.
    const glyph = await box(page.locator(".obs-budget-headline svg.obs-step-glyph"));
    const changeBox = await box(change);
    expect(glyph.x + glyph.width).toBeLessThanOrEqual(changeBox.x);
    expect(
      Math.abs(glyph.y + glyph.height / 2 - (changeBox.y + changeBox.height / 2)),
    ).toBeLessThan(changeBox.height / 2);
    // Then the chart, then the suspected commit, then the four folded sections.
    const tops = await Promise.all(
      [".obs-budget-headline", ".obs-budget-facts", ".obs-history-chart", ".obs-suspected-row"].map(
        async (selector) => (await box(page.locator(selector))).y,
      ),
    );
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
    const folds = page.locator("details.obs-fold");
    await expect(folds.locator("summary .obs-fold-title")).toHaveText([
      "Commits",
      "Baseline history",
      "Measurements",
      "Settings",
    ]);
    await expect(folds.locator("summary .obs-count")).toHaveText(["1", "2 steps", "163", "5"]);
    for (const fold of await folds.all()) {
      await expect(fold).not.toHaveAttribute("open", "");
      await fold.locator("summary").tap();
      await expect(fold).toHaveAttribute("open", "");
    }
    expect(await scrollsSideways(page)).toBe(false);
  });

  test("nothing scrolls sideways on any page, the menu open or closed", async ({ page }) => {
    for (const [query, hash] of [
      ["view=explorer&source=static", ""],
      ["view=explorer&source=static&group=page", `#/unit/${encodeURIComponent("page/docs")}/guide`],
      ["view=explorer&source=live", lcpHash],
      [
        "view=explorer&source=static",
        `#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
      ],
      ["view=list&source=static", ""],
    ] as const) {
      await openGallery(page, consumer, query, hash);
      await page.locator(".obs-row, .obs-budget-page, .obs-change-row").first().waitFor();
      expect(await scrollsSideways(page), `${query}${hash}`).toBe(false);
      const menu = page.getByRole("button", { name: "Menu" });
      if (await menu.isVisible()) {
        await menu.tap();
        expect(await scrollsSideways(page), `${query}${hash} with the menu open`).toBe(false);
      }
    }
  });
});

/** The text of every hint, read by opening each one. */
async function hintTexts(page: Page): Promise<string[]> {
  const texts: string[] = [];
  for (const hint of await page.locator(".obs-hint-button").all()) {
    if (!(await hint.isVisible())) continue;
    await hint.focus();
    texts.push((await page.getByRole("tooltip").innerText()).trim());
    await page.keyboard.press("Escape");
  }
  return texts;
}

test("no explanatory sentence shows by default; each lives in a hint", async ({ page }) => {
  for (const [query, hash] of [
    ["view=explorer&source=static", ""],
    ["view=explorer&source=static", lcpHash],
    ["view=explorer&source=static&group=page", `#/unit/site-wide`],
    ["view=list&source=static", ""],
  ] as const) {
    await openGallery(page, consumer, query, hash);
    await page.locator(".obs-row, .obs-budget-page").first().waitFor();
    await page.waitForTimeout(300);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    const shown = await page.locator("body").innerText();
    const hints = await hintTexts(page);
    expect(hints.length, `${query}${hash}`).toBeGreaterThan(0);
    for (const text of hints) {
      expect(text.length).toBeGreaterThan(0);
      for (const sentence of text.split(/(?<=\.)\s+/).filter((each) => each.length > 30)) {
        expect(shown, `${query}${hash}`).not.toContain(sentence);
      }
    }
    // Nothing on the page reads as a sentence: no line ends in a full stop.
    const lines = shown
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(lines.filter((line) => /[a-z]{3}\.$/.test(line) && line.split(" ").length > 5)).toEqual(
      [],
    );
  }
});

test.describe("each hint", () => {
  test.use({ hasTouch: true });

  test("opens by hover, tap and keyboard focus, and closes on Escape", async ({ page }) => {
    await openGallery(page, consumer, "view=explorer&source=static");
    const button = page.getByRole("button", { name: "About Open regressions" });
    const tooltip = page.getByRole("tooltip");
    await button.waitFor();

    await button.hover();
    await expect(tooltip).toBeVisible();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(tooltip).toHaveAttribute(
      "id",
      (await button.getAttribute("aria-describedby")) ?? "none",
    );
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await page.mouse.move(0, 0);

    await button.tap();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    // A second tap after it opened closes it.
    await button.tap();
    await expect(tooltip).toBeVisible();
    await button.tap();
    await expect(tooltip).toHaveCount(0);

    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("Tab");
    await button.focus();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(button).toBeFocused();
  });
});
