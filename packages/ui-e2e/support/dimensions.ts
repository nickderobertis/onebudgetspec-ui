// What the journeys of a consumer that names dimensions share: its page, what its source
// answers, and what every view of it must keep to.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import type { BudgetRow, DimensionSummary, DimensionsQuery } from "../../ui/src/data/types";
import { scrollsSideways } from "./gallery";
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

/** The rows of `unit`, the reading pages' by default, over the last `days` days, by the source
 * the page reads. */
export async function listedRows(
  page: Page,
  days: number,
  unit = ["page/reading"],
): Promise<BudgetRow[]> {
  const since = new Date(NOW.getTime() - days * 24 * 3_600_000).toISOString();
  return page.evaluate(async (query) => (await window.dimensionsPage.source.list(query)).rows, {
    unit,
    since,
    limit: 1000,
  });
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

/** The space the library leaves between cards. */
const GAP = 12;

/** Hold `view`'s cards, `least` pixels wide or more, to the fewest rows their container's width
 * allows, spread evenly: 1 to 8 of them, from a phone's width to a wide desktop's. */
export async function holdsEvenRows(
  page: Page,
  consumer: Consumer,
  view: "summaries" | "cards",
  least: number,
  cards: () => Locator,
) {
  const layouts = new Set<string>();
  for (let count = 1; count <= 8; count++) {
    await openDimensions(page, consumer, `view=${view}&names=each&count=${count}`);
    await expect(cards()).toHaveCount(count);
    for (const width of [240, 320, 390, 560, 720, 900, 1100, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      const main = await page.getByRole("main").boundingBox();
      const room = main?.width ?? 0;
      const fit = Math.max(1, Math.floor((room + GAP) / (least + GAP)));
      const columns = Math.ceil(count / Math.ceil(count / fit));
      const laid = async () => {
        const boxes = await cards().evaluateAll((all) =>
          all.map((card) => {
            const { left, right, top } = card.getBoundingClientRect();
            return { left, right, top, cut: card.scrollWidth > card.clientWidth };
          }),
        );
        return {
          columns: new Set(boxes.map(({ left }) => Math.round(left))).size,
          rows: new Set(boxes.map(({ top }) => Math.round(top))).size,
          cut: boxes.some(({ left, right, cut }) => cut || left < 0 || right > width),
        };
      };
      const expected = { columns, rows: Math.ceil(count / columns), cut: false };
      await expect.poll(laid, { message: `${count} cards in ${room} pixels` }).toEqual(expected);
      expect(await scrollsSideways(page)).toBe(false);
      if (count === 6) layouts.add(`${expected.columns} by ${expected.rows}`);
    }
  }
  // Six were seen in a row, in halves and one to a row, and never five and one.
  for (const each of ["6 by 1", "3 by 2", "1 by 6"]) expect([...layouts]).toContain(each);
}
