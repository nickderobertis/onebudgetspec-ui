// A consumer that says what each of its generated budget ids measures sees that name wherever
// it embeds a budget: each dimension's median and worst pages, a list of rows in both layouts,
// and a budget's own history. Its source's own answers say what each should show.
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { DimensionsQuery } from "../../ui/src/data/types";
import { formatValue } from "../../ui/src/shared/format";
import {
  chooseWindow,
  expectAccessible,
  historyImage,
  holdsEvenRows,
  idBehind,
  labelsOnScreen,
  listedRows,
  openDimensions,
  summariesOf,
  summaryItems,
  visitedByTab,
} from "../support/dimensions";
import { scrollsSideways } from "../support/gallery";
import { type Consumer, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

const dimensions = (page: Page) => page.getByRole("list", { name: "Dimensions" });
/** Each summary's whole text, its white space made one. */
const texts = async (page: Page) => {
  return (await summaryItems(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
};
/** Everything a summary may say: nothing it holds beside these explains anything. */
const expected = async (page: Page, query: DimensionsQuery) =>
  (await summariesOf(page, query)).map((summary) =>
    [
      summary.dimension.label,
      `Median ${formatValue(summary.median, summary.measure_unit)}`,
      `of ${summary.measured} ${summary.measured === 1 ? "page" : "pages"}`,
      ...summary.worst.map(
        ({ label, value, over_limit }) =>
          `${label} ${over_limit ? "Over limit " : ""}${formatValue(value, summary.measure_unit)}`,
      ),
    ].join(" "),
  );

test("each dimension shows its median and worst pages as the source answers, linked where the consumer says", async ({
  page,
}) => {
  await openDimensions(page, consumer, "view=summaries");
  await expect(dimensions(page)).toBeVisible();
  const answered = await summariesOf(page, { days: 7 });
  expect(answered.map(({ direction }) => direction)).toContain("min");
  expect(await texts(page)).toEqual(await expected(page, { days: 7 }));
  for (const [at, summary] of answered.entries()) {
    const links = summaryItems(page).nth(at).getByRole("link");
    await expect(links).toHaveText(summary.worst.map(({ label }) => label));
    for (const [place, { unit }] of summary.worst.entries()) {
      await expect(links.nth(place)).toHaveAttribute("href", `#/${unit}`);
      // Drawn by the consumer's own link component.
      await expect(links.nth(place)).toHaveClass(/consumer-link/);
    }
  }

  await chooseWindow(page, 30);
  await expect.poll(() => texts(page)).toEqual(await expected(page, { days: 30 }));

  await openDimensions(
    page,
    consumer,
    "view=summaries&links=no&worst=1&unit=page/home&unit=page/cart",
  );
  await expect(dimensions(page)).toBeVisible();
  const narrowed = { worst: 1, unit: ["page/home", "page/cart"] };
  expect(await texts(page)).toEqual(await expected(page, narrowed));
  await expect(dimensions(page).getByRole("link")).toHaveCount(0);
});

test("in the consumer's order, the summaries and the cards show the dimensions it names first, and the keyboard visits them as they stand on screen", async ({
  page,
}) => {
  // The third names no dimension here; "Script time" has a card and no result to summarise.
  const order = "&order=size&order=script&order=no-such-dimension&order=paint";
  const first = ["Download size", "Script time", "Largest paint"];
  const summaries = () => summaryItems(page);
  const cards = () =>
    page
      .getByRole("group", { name: "Reading pages" })
      .getByRole("button", { name: /Trend of|No measurement in this window/ });
  for (const [view, items] of [
    ["summaries", summaries],
    ["cards", cards],
  ] as const) {
    await openDimensions(page, consumer, `view=${view}`);
    await expect(items().first()).toBeVisible();
    const unordered = await labelsOnScreen(items());

    await openDimensions(page, consumer, `view=${view}${order}`);
    await expect(items()).toHaveCount(unordered.length);
    const shown = await labelsOnScreen(items());
    expect(shown).not.toEqual(unordered);
    expect(shown).toEqual([
      ...first.flatMap((label) => unordered.filter((each) => each === label)),
      ...unordered.filter((label) => !first.includes(label)),
    ]);
    expect(await visitedByTab(page, items())).toEqual(shown);
  }
});

test("however many summaries and however wide the page, they fill the fewest rows evenly", async ({
  page,
}) => {
  await holdsEvenRows(page, consumer, "summaries", 240, () => summaryItems(page));
});

test("a source's own answer is drawn for the provider's window, and drawn again once it changes", async ({
  page,
}) => {
  await openDimensions(page, consumer, "view=summaries&source=own");
  await expect(dimensions(page)).toHaveText("Largest paintMedian 7 ms of 1 page");
  await chooseWindow(page, 30);
  await expect(dimensions(page)).toHaveText("Largest paintMedian 30 ms of 1 page");
});

for (const [source, reason] of [
  ["none", "This source does not summarise dimensions."],
  ["failing", "The budget host is down."],
] as const) {
  test(`where the source is ${source}, the summaries are marked unavailable, and why in a tooltip`, async ({
    page,
  }) => {
    await openDimensions(page, consumer, `view=summaries&source=${source}`);
    await expect(page.getByText("History unavailable")).toBeVisible();
    await expect(page.getByText(reason)).toHaveCount(0);
    await page.getByRole("button", { name: /^Why the history of/ }).focus();
    await expect(page.getByRole("tooltip")).toHaveText(reason);
    await expect(dimensions(page)).toHaveCount(0);
  });
}

test("the summaries take the consumer's own colour", async ({ page }) => {
  await openDimensions(page, consumer, "view=summaries&brand=yes");
  await expect(summaryItems(page).first()).toHaveCSS("background-color", "rgb(255, 243, 205)");
});

for (const theme of ["light", "dark"]) {
  test(`the summaries, a named list and a named chart pass the accessibility scan in ${theme}`, async ({
    page,
  }) => {
    await openDimensions(page, consumer, `view=summaries&theme=${theme}`);
    await expect(dimensions(page)).toBeVisible();
    await expectAccessible(page);
    await openDimensions(page, consumer, `view=list&theme=${theme}`);
    await expect(list(page).getByText("Download size").first()).toBeVisible();
    await expectAccessible(page);
    await openChart(page, "pages/blog/budgets.yaml", "gap-up-ms", `&theme=${theme}`);
    await expect(chart(page)).toBeVisible();
    await expectAccessible(page);
  });
}

const list = (page: Page) => page.getByRole("list", { name: "Reading budgets" });
const chart = (page: Page) => page.getByRole("figure");

async function openChart(page: Page, file: string, id: string, more = "") {
  const query = new URLSearchParams({ view: "chart", unit: "page/reading", file, id });
  await openDimensions(page, consumer, `${query}${more}`);
}

/** Every generated id of the reading pages that a dimension names. */
const GENERATED = [
  "gap-up-ms",
  "gap-down-ms",
  "image-kib",
  "first-contentful-paint-ms",
  "broken-ms",
];

/** The name shown within `shown` that is `label` and nothing more but the "i" of its id's hint. */
const named = (shown: Locator, label: string) =>
  shown.getByText(new RegExp(`^${label}i?$`)).filter({ visible: true });

/** That neither the text nor any accessible name within `shown` holds `ids`. */
async function expectUnseen(shown: Locator, ids: readonly string[]) {
  const said = `${await shown.innerText()}\n${await shown.ariaSnapshot()}`;
  for (const id of ids) expect(said).not.toContain(id);
}

for (const [layout, width] of [
  ["wide", 1440],
  ["phone", 390],
] as const) {
  test(`in its ${layout} layout a list names each budget by its dimension, its id in a tooltip, and any other by its id`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openDimensions(page, consumer, "view=list");
    await expect(named(list(page), "Calls")).toBeVisible();
    await expectUnseen(list(page), GENERATED);

    const rows = await listedRows(page, 7);
    const items = list(page).getByRole("listitem");
    await expect(items).toHaveCount(rows.length);
    for (const [at, { id, dimension }] of rows.entries()) {
      const item = items.nth(at);
      if (dimension) {
        await expect(named(item, dimension.label)).toBeVisible();
        expect(await idBehind(page, item, dimension.label)).toBe(id);
      } else {
        await expect(item.getByText(id, { exact: true }).filter({ visible: true })).toBeVisible();
        await expect(item.getByRole("button", { name: /^Id of/ })).toHaveCount(0);
      }
    }

    // The hints beside a row say its name too, one still learning included.
    const learning = items.filter({ hasText: /learning/i });
    await expect(learning).toHaveCount(1);
    if (layout === "wide") {
      await learning.getByRole("button", { name: "Why Largest paint is learning" }).focus();
      await expect(learning.getByRole("tooltip")).toBeVisible();
    } else {
      await learning.getByRole("button", { name: /^Largest paint/ }).click();
      await expect(learning.getByRole("img", { name: /^Trend of/ })).toBeVisible();
      await expectUnseen(list(page), GENERATED);
    }
  });
}

test("on a phone, a list of several units names each row's unit before any tap, and a list of one unit names none", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const labels: Record<string, string> = {
    "page/home": "home page",
    "page/reading": "Reading pages",
  };
  for (const units of [["page/home", "page/reading"], ["page/reading"]]) {
    await openDimensions(
      page,
      consumer,
      `view=list${units.map((unit) => `&unit=${unit}`).join("")}`,
    );
    const rows = await listedRows(page, 7, units);
    expect(new Set(rows.map(({ unit }) => unit)).size).toBe(units.length);
    const collapsed = page
      .getByRole("list", { name: "Budgets", exact: true })
      .getByRole("listitem")
      .getByRole("button", { name: /^(?!Id of )/, expanded: false });
    await expect(collapsed).toHaveCount(rows.length);
    const headings = (await collapsed.allInnerTexts()).map((text) => text.trim().split("\n")[0]);
    expect(headings).toEqual(
      rows.map(({ id, unit, dimension }) => {
        const name = dimension?.label ?? id;
        return units.length > 1 ? `${name} · ${labels[unit]}` : name;
      }),
    );
    expect(await scrollsSideways(page)).toBe(false);
  }
});

for (const width of [720, 960, 1280]) {
  test(`at ${width} pixels, a list in a card narrower than the page keeps every row inside the card, and what it cuts short in a tooltip`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const card of [85, 60]) {
      await openDimensions(
        page,
        consumer,
        `view=list&source=wordy&unit=page/home&unit=page/reading&card=${card}`,
      );
      const items = page.getByRole("list", { name: "Budgets", exact: true }).getByRole("listitem");
      await expect(items.first()).toBeVisible();
      // llmlint: ignore-block[e2e_uses_accessible_selectors] Whether anything drawn passes an edge is asked of every element, most of which have no role; the card and its rows are found by role.
      const { outside, spillingColumns, cut, untold } = await page
        .getByRole("region", { name: "Card" })
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          const { paddingLeft, paddingRight } = getComputedStyle(element);
          const left = box.left + Number.parseFloat(paddingLeft) - 1;
          const right = box.right - Number.parseFloat(paddingRight) + 1;
          const drawn = [...element.querySelectorAll<HTMLElement>("li, li *")].filter(
            (each) => each.getClientRects().length > 0,
          );
          const texts = drawn.filter(
            (each) =>
              getComputedStyle(each).textOverflow === "ellipsis" &&
              each.scrollWidth > each.clientWidth,
          );
          return {
            outside: drawn
              .filter((each) => {
                const at = each.getBoundingClientRect();
                return at.left < left || at.right > right;
              })
              .map((each) => `${each.getAttribute("class") ?? each.tagName}: ${each.textContent}`),
            cut: texts.length,
            spillingColumns: drawn
              .filter((each) => each.matches(".obs-row-desktop > *"))
              .filter((each) => each.scrollWidth > each.clientWidth)
              .map((each) => `${each.className}: ${each.textContent}`),
            untold: texts
              .filter((each) => each.title !== each.textContent)
              .map((each) => each.title),
          };
        });
      // llmlint: ignore-end[e2e_uses_accessible_selectors]
      expect(outside).toEqual([]);
      expect(spillingColumns).toEqual([]);
      expect(cut).toBeGreaterThan(0);
      expect(untold).toEqual([]);
      expect(await scrollsSideways(page)).toBe(false);
    }
  });
}

test("a budget's history is named by its dimension, its id in a tooltip, and one without by its id", async ({
  page,
}) => {
  await openChart(page, "pages/blog/budgets.yaml", "gap-up-ms");
  await expect(named(chart(page), "Interaction delay")).toBeVisible();
  const history = historyImage(chart(page));
  await expect(history).toHaveAccessibleName(/^History of Interaction delay: \d+ measurements, /);
  await expectUnseen(chart(page), ["gap-up-ms"]);
  expect(await idBehind(page, chart(page), "Interaction delay")).toBe("gap-up-ms");

  await openChart(page, "pages/docs/budgets.yaml", "ttfb-ms");
  await expect(history).toHaveAccessibleName(/^History of ttfb-ms: /);
  await expect(chart(page).getByRole("button", { name: /^Id of/ })).toHaveCount(0);
});

test("a consumer that names no dimension sees its budgets by their ids and nothing more", async ({
  page,
}) => {
  await openDimensions(page, consumer, "view=list&names=no");
  for (const id of GENERATED) {
    await expect(list(page).getByText(id, { exact: true }).filter({ visible: true })).toBeVisible();
  }
  await expect(list(page).getByRole("button", { name: /^Id of/ })).toHaveCount(0);
  await expect(
    list(page).getByRole("button", { name: /^Why first-contentful-paint-ms/ }),
  ).toHaveCount(1);
  for (const view of ["summaries", "cards"]) {
    await openDimensions(page, consumer, `view=${view}&names=no`);
    await expect(page.getByText("Loading…")).toHaveCount(0);
    await expect(page.getByRole("main")).toHaveText(
      /^Page performance(Window)?(Last (day|\d+ days))+$/,
    );
  }
});
