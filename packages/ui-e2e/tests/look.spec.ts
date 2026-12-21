// With the shipped stylesheet and nothing overridden, a list, a tree, one budget's history, a
// RangeStrip and a WorseBadge look like onepipeline-ui: in a real browser, in dark and in
// light, their computed colours, corner radius and fonts equal those of onepipeline-ui's own
// stylesheet and fonts on reference elements beside them.
import { expect, type Page, test } from "@playwright/test";
import { type Consumer, NOW, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

type Theme = "light" | "dark";

/** One part of the look: the library's element and property, the reference's, and the
 * `--obs-` variable whose default gives it. */
interface Part {
  part: string;
  variable: string;
  library: { selector: string; property: string };
  reference: { selector: string; property: string };
  /** Focus the element before reading, for the focus ring. */
  focus?: boolean;
}

const PARTS: Part[] = [
  {
    part: "page",
    variable: "--obs-color-page",
    library: { selector: "section.obs-root", property: "background-color" },
    reference: { selector: "[data-ref=page]", property: "background-color" },
  },
  {
    part: "cards",
    variable: "--obs-color-surface",
    library: { selector: ".obs-tile", property: "background-color" },
    reference: { selector: "[data-ref=card]", property: "background-color" },
  },
  {
    part: "text",
    variable: "--obs-color-text",
    library: { selector: "section.obs-root", property: "color" },
    reference: { selector: "[data-ref=text]", property: "color" },
  },
  {
    part: "quiet text",
    variable: "--obs-color-text-quiet",
    library: { selector: ".obs-budget-list .obs-where", property: "color" },
    reference: { selector: "[data-ref=quiet]", property: "color" },
  },
  {
    part: "borders",
    variable: "--obs-color-border",
    library: { selector: ".obs-tile", property: "border-top-color" },
    reference: { selector: "[data-ref=card]", property: "border-top-color" },
  },
  {
    part: "links",
    variable: "--obs-color-link",
    library: { selector: ".obs-budget-list a.obs-row-link", property: "color" },
    reference: { selector: "[data-ref=link]", property: "color" },
  },
  {
    part: "focus ring",
    variable: "--obs-color-focus",
    library: { selector: ".obs-root .obs-hint-button", property: "outline-color" },
    reference: { selector: "[data-ref=focus]", property: "outline-color" },
    focus: true,
  },
  {
    part: "Worse",
    variable: "--obs-color-worse",
    library: { selector: ".obs-worse-badge .obs-glyph-worse", property: "color" },
    reference: { selector: "[data-ref=worse]", property: "color" },
  },
  {
    part: "Worse marks",
    variable: "--obs-color-worse",
    library: { selector: ".obs-range-strip .obs-mark.obs-tone-worse", property: "fill" },
    reference: { selector: "[data-ref=worse]", property: "color" },
  },
  {
    part: "Better",
    variable: "--obs-color-better",
    library: { selector: ".obs-totals .obs-glyph-better", property: "color" },
    reference: { selector: "[data-ref=better]", property: "color" },
  },
  {
    part: "corner radius",
    variable: "--obs-radius",
    library: { selector: ".obs-tile", property: "border-top-left-radius" },
    reference: { selector: "[data-ref=card]", property: "border-top-left-radius" },
  },
  {
    part: "font",
    variable: "--obs-font-sans",
    library: { selector: "section.obs-root", property: "font-family" },
    reference: { selector: "[data-ref=text]", property: "font-family" },
  },
  {
    part: "monospace font",
    variable: "--obs-font-mono",
    library: { selector: ".obs-commit-sha", property: "font-family" },
    reference: { selector: "[data-ref=mono]", property: "font-family" },
  },
];

async function open(page: Page, theme: Theme) {
  await page.clock.install({ time: NOW });
  await page.goto(`${consumer.url}/look.html${theme === "dark" ? "?theme=dark" : ""}`);
  // Every part drawn: the list, the tree, the chart, the strip and the badge.
  for (const selector of [
    ".obs-budget-list a.obs-row-link",
    ".obs-tree-node",
    ".obs-history-chart svg",
    ".obs-range-strip",
    ".obs-worse-badge",
    ".obs-commit-sha",
  ]) {
    await expect(page.locator(selector).first()).toBeVisible();
  }
}

async function read(
  page: Page,
  selector: string,
  property: string,
  focus: boolean,
): Promise<string> {
  const element = page.locator(selector).first();
  if (focus) await element.focus();
  return element.evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property);
}

/** Every part whose library look differs from onepipeline-ui's in `theme`. */
async function mismatches(page: Page, theme: Theme) {
  const found: {
    variable: string;
    theme: Theme;
    part: string;
    library: string;
    reference: string;
  }[] = [];
  for (const part of PARTS) {
    const library = await read(
      page,
      part.library.selector,
      part.library.property,
      part.focus ?? false,
    );
    const reference = await read(
      page,
      part.reference.selector,
      part.reference.property,
      part.focus ?? false,
    );
    if (library !== reference)
      found.push({ variable: part.variable, theme, part: part.part, library, reference });
  }
  return found;
}

for (const theme of ["light", "dark"] as const) {
  test(`in ${theme}, the default look is onepipeline-ui's`, async ({ page }) => {
    await open(page, theme);
    // The reference itself is onepipeline-ui's palette, not an unstyled page.
    const card = await read(page, "[data-ref=card]", "background-color", false);
    expect(card).toBe(theme === "light" ? "rgb(255, 255, 255)" : "rgb(24, 30, 44)");
    expect(await mismatches(page, theme)).toEqual([]);
  });
}

test("changing one default colour fails the check and names the variable and theme", async ({
  page,
}) => {
  await page.route(/\/assets\/[^/]+\.css$/, async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    const changed = text.replace(/(--obs-color-worse:\s*)#a93c45/, "$1#a93c46");
    expect(changed).not.toBe(text);
    await route.fulfill({ response, body: changed });
  });
  await open(page, "light");
  expect(
    (await mismatches(page, "light")).map(({ variable, theme }) => ({ variable, theme })),
  ).toEqual([
    { variable: "--obs-color-worse", theme: "light" },
    { variable: "--obs-color-worse", theme: "light" },
  ]);
  // Dark keeps its own default, so nothing there differs.
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  expect(await mismatches(page, "dark")).toEqual([]);
});
