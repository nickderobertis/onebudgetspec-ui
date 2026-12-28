// One unit's figures as cards: a card for each budget that names a dimension, two of one
// dimension among them, as the source holds them for the window; each opens its own history
// below, by pointer and by keyboard.
import { expect, type Page, test } from "@playwright/test";
import type { BudgetRow } from "../../ui/src/data/types";
import { formatChange, formatValue } from "../../ui/src/shared/format";
import {
  chooseWindow,
  expectAccessible,
  historyImage,
  holdsEvenRows,
  idBehind,
  listedRows,
  openDimensions,
  summaryItems,
} from "../support/dimensions";
import { type Consumer, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

const group = (page: Page, name = "Reading pages") =>
  page.getByRole("group", { name, exact: true });
const cards = (page: Page, name?: string) =>
  group(page, name).getByRole("button", { name: /Trend of|No measurement in this window/ });
const chart = (page: Page) => group(page).getByRole("figure");

/** What a card says: its dimension, figure, change marked worse or better, state and trend. */
function said(row: BudgetRow): { text: string; trend: string } {
  const worse = row.change && row.change.amount > 0 === (row.direction === "max");
  const change = row.change
    ? `${worse ? "▲" : "▼"} ${formatChange(row.change, row.measure_unit)} ${worse ? "Worse" : "Better"}`
    : new Map<string, string>([
        ["learning", "Learning"],
        ["unmeasured", "Not measured"],
        ["normal", "Normal"],
      ]).get(row.state);
  const figure =
    row.current === undefined || row.current === null
      ? "No result"
      : formatValue(row.current, row.measure_unit);
  const [first, last] = [row.trend[0], row.trend.at(-1)];
  return {
    text: `${row.dimension?.label} ${figure} ${change}`,
    trend:
      first && last
        ? `Trend of ${row.trend.length} measurements from ${formatValue(first.value, row.measure_unit)}`
        : "No measurement in this window",
  };
}

/** The cards as drawn, in order. */
async function drawn(page: Page) {
  const texts = await cards(page).allInnerTexts();
  const trends = await cards(page)
    .getByRole("img", { includeHidden: true })
    .evaluateAll((images) => images.map((image) => image.getAttribute("aria-label") ?? ""));
  return texts.map((text, at) => ({
    text: text.replace(/\s+/g, " ").trim(),
    trend: (trends[at] ?? "").replace(/ at \d{4}-.*$/, ""),
  }));
}

/** Each named row as its card should be drawn, in no order. */
async function held(page: Page, days: number) {
  const rows = (await listedRows(page, days)).filter((row) => row.dimension);
  return rows.map(said);
}

const sorted = (all: { text: string; trend: string }[]) =>
  [...all].sort((left, right) => (left.text < right.text ? -1 : 1));

test("each named budget has one card, as the source holds it for the window and again once that changes", async ({
  page,
}) => {
  await openDimensions(page, consumer, "view=summaries");
  const dimensions = page.getByRole("list", { name: "Dimensions" });
  await expect(dimensions).toBeVisible();
  const order = (await summaryItems(page).allInnerTexts()).map(
    (text) => text.split("\n")[0]?.trim() ?? "",
  );

  await openDimensions(page, consumer, "view=cards");
  await expect(cards(page)).toHaveCount(6);
  const seven = await drawn(page);
  expect(sorted(seven)).toEqual(sorted(await held(page, 7)));
  // Two share a dimension and nothing else; one has no result; every other budget has no card.
  const delays = seven.filter(({ text }) => text.startsWith("Interaction delay"));
  expect(delays).toHaveLength(2);
  expect(delays.map(({ text }) => /[▲▼].*(Worse|Better)$/.exec(text)?.[1]).sort()).toEqual([
    "Better",
    "Worse",
  ]);
  expect(delays[0]?.trend).not.toBe(delays[1]?.trend);
  expect(seven.map(({ text }) => text)).toContain("Script time No result Not measured");
  expect((await listedRows(page, 7)).filter((row) => !row.dimension).length).toBeGreaterThan(0);

  const labels = seven.map(({ text }) => order.findIndex((label) => text.startsWith(label)));
  expect(labels).not.toContain(-1);
  expect(labels).toEqual([...labels].sort((left, right) => left - right));

  await chooseWindow(page, 1);
  const one = sorted(await held(page, 1));
  expect(one).not.toEqual(sorted(seven));
  await expect.poll(async () => sorted(await drawn(page))).toEqual(one);
  // Whatever moved in the window, no card changed places.
  const places = async () =>
    (await drawn(page)).map(({ text }) => order.findIndex((label) => text.startsWith(label)));
  expect(await places()).toEqual(labels);

  await group(page).getByRole("button", { name: "Why Script time is not measured" }).focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
});

for (const way of ["pointer", "keyboard"] as const) {
  test(`by ${way}, a card opens its own budget's history below, another replaces it, and the same closes it`, async ({
    page,
  }) => {
    await openDimensions(page, consumer, "view=cards");
    await expect(cards(page)).toHaveCount(6);
    const count = await cards(page).count();
    const choose = async (at: number) => {
      if (way === "pointer") return cards(page).nth(at).click();
      // Reached by Tab alone from wherever the last card left the focus.
      const target = cards(page).nth(at);
      const focused = () => target.evaluate((card) => card === document.activeElement);
      for (let tabs = 0; tabs < 40 && !(await focused()); tabs++) await page.keyboard.press("Tab");
      await expect(target).toBeFocused();
      await page.keyboard.press(at % 2 === 0 ? "Enter" : "Space");
    };
    const opened: string[] = [];
    for (let at = 0; at < count; at++) {
      const label = (await cards(page).nth(at).innerText()).split("\n")[0]?.trim() ?? "";
      await choose(at);
      await expect(cards(page).nth(at)).toHaveAttribute("aria-expanded", "true");
      await expect(group(page).getByRole("button", { expanded: true })).toHaveCount(1);
      if (label === "Script time") {
        // The budget with no result has a history with no measurement.
        await expect(group(page).getByText("No measurement in this window.")).toBeVisible();
        opened.push(await idBehind(page, group(page), label));
        continue;
      }
      await expect(chart(page)).toHaveCount(1);
      await expect(historyImage(chart(page))).toHaveAccessibleName(
        new RegExp(`^History of ${label}: `),
      );
      const [below, above] = await Promise.all([
        chart(page).boundingBox(),
        cards(page)
          .nth(count - 1)
          .boundingBox(),
      ]);
      expect(below?.y).toBeGreaterThanOrEqual((above?.y ?? 0) + (above?.height ?? 0));
      if (way === "pointer") opened.push(await idBehind(page, chart(page), label));
    }
    if (way === "pointer") {
      const named = (await listedRows(page, 7)).filter((row) => row.dimension);
      expect([...opened].sort()).toEqual(named.map(({ id }) => id).sort());
      expect(new Set(opened).size).toBe(6);
    }
    const last = count - 1;
    if (way === "pointer") await cards(page).nth(last).click();
    else {
      await cards(page).nth(last).focus();
      await page.keyboard.press("Enter");
    }
    await expect(group(page).getByRole("button", { expanded: true })).toHaveCount(0);
    await expect(chart(page)).toHaveCount(0);
  });
}

test("the group is named as the consumer says, and six cards share a row at 1,100 pixels and wrap on a phone, none cut off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await openDimensions(page, consumer, "view=cards&label=Reading%20in%20figures");
  const all = cards(page, "Reading in figures");
  await expect(all).toHaveCount(6);
  const boxes = async () => {
    const found = await Promise.all((await all.all()).map((card) => card.boundingBox()));
    return found.map((box) => box ?? { x: 0, y: 0, width: 0, height: 0 });
  };
  expect(new Set((await boxes()).map(({ y }) => y)).size).toBe(1);
  // All as wide, whether or not a hint stands beside one.
  expect(new Set((await boxes()).map(({ width }) => Math.round(width))).size).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => new Set((await boxes()).map(({ y }) => y)).size).toBeGreaterThan(1);
  for (const { x, width } of await boxes()) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(390);
  }
  // Nor is anything inside one wider than it.
  const cut = await all.evaluateAll((each) =>
    each.filter((card) => card.scrollWidth > card.clientWidth).map((card) => card.textContent),
  );
  expect(cut).toEqual([]);
});

test("however many cards and however wide the page, they fill the fewest rows evenly", async ({
  page,
}) => {
  await holdsEvenRows(page, consumer, "cards", 160, () => cards(page));
});

test("the cards take the consumer's own colour, and are marked unavailable where the source cannot answer", async ({
  page,
}) => {
  await openDimensions(page, consumer, "view=cards&brand=yes");
  await expect(cards(page).first()).toHaveCSS("background-color", "rgb(255, 243, 205)");
  await openDimensions(page, consumer, "view=cards&source=failing");
  await expect(page.getByText("History unavailable")).toBeVisible();
  await page.getByRole("button", { name: /^Why the history of/ }).focus();
  await expect(page.getByRole("tooltip")).toHaveText("The budget host is down.");
  await expect(cards(page)).toHaveCount(0);
  // A source that cannot rank dimensions still has a unit's budgets to show.
  await openDimensions(page, consumer, "view=cards&source=none");
  await expect(cards(page)).toHaveCount(6);
});

for (const theme of ["light", "dark"]) {
  test(`the cards with a history open pass the accessibility scan in ${theme}`, async ({
    page,
  }) => {
    await openDimensions(page, consumer, `view=cards&theme=${theme}`);
    await cards(page).first().click();
    await expect(chart(page)).toBeVisible();
    await expectAccessible(page);
  });
}
