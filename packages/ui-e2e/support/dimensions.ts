// What the journeys of a consumer that names dimensions share: its page, what its source
// answers, and what every view of it must keep to.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import type { BudgetRow, DimensionSummary, DimensionsQuery } from "../../ui/src/data/types";
import { type Consumer, NOW } from "./serve";

/** Open `dimensions.html` with `query` at the journeys' time. */
export async function openDimensions(page: Page, consumer: Consumer, query: string) {
  await page.clock.install({ time: NOW });
  await page.goto(`${consumer.url}/dimensions.html?${query}`);
}

/** Each dimension's summary: an item of the list that itself holds a list, of its worst units. */
export const summaryItems = (page: Page): Locator =>
  page
    .getByRole("list", { name: "Dimensions" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("list") });

/** `shown`'s chart, by the accessible name that says whose history it is. */
export const historyImage = (shown: Locator): Locator =>
  shown.getByRole("img", { name: /^History of / });

export async function summariesOf(page: Page, query: DimensionsQuery): Promise<DimensionSummary[]> {
  return page.evaluate((asked) => window.dimensionsPage.source.dimensions(asked), query);
}

const labelOf = (text: string) => text.split("\n")[0]?.trim() ?? "";

/** The dimension each of `items` names, as they stand on screen: by row, then left to right. */
export async function labelsOnScreen(items: Locator): Promise<string[]> {
  const placed = await Promise.all(
    (await items.all()).map(async (item) => {
      const box = await item.boundingBox();
      if (!box) throw new Error("an item is not on screen");
      return { label: labelOf(await item.innerText()), x: box.x, y: box.y };
    }),
  );
  return placed.sort((left, right) => left.y - right.y || left.x - right.x).map((at) => at.label);
}

/** The dimension of each of `items` in the order Tab alone, from the page's top, reaches it or
 * something inside it. */
export async function visitedByTab(page: Page, items: Locator): Promise<string[]> {
  const labels = (await items.allInnerTexts()).map(labelOf);
  const visited: number[] = [];
  for (let tabs = 0; tabs < 60 && visited.length < labels.length; tabs++) {
    await page.keyboard.press("Tab");
    const at = await items.evaluateAll((all) =>
      all.findIndex((item) => item.contains(document.activeElement)),
    );
    if (at >= 0 && !visited.includes(at)) visited.push(at);
  }
  return visited.map((at) => labels[at] ?? "");
}

/** The reading pages' rows over the last `days` days, by the source the page reads. */
export async function readingRows(page: Page, days: number): Promise<BudgetRow[]> {
  const since = new Date(NOW.getTime() - days * 24 * 3_600_000).toISOString();
  return page.evaluate(async (from) => {
    const { source } = window.dimensionsPage;
    const query = { unit: ["page/reading"], since: from, limit: 1000 };
    return (await source.list(query)).rows;
  }, since);
}

export async function chooseWindow(page: Page, days: number) {
  await page.getByRole("combobox", { name: "Window" }).selectOption(String(days));
}

export async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map((node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`),
    })),
  ).toEqual([]);
}

/** The id `named`'s tooltip gives, opened by pointer and by keyboard alike. */
export async function idBehind(page: Page, within: Locator, label: string): Promise<string> {
  const button = within.getByRole("button", { name: `Id of ${label}`, exact: true });
  const tooltip = within.getByRole("tooltip");
  await button.hover();
  const byPointer = await tooltip.innerText();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await button.focus();
  await expect(tooltip).toHaveText(byPointer);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await button.blur();
  return byPointer;
}
