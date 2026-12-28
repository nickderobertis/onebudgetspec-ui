// A unit's cards and the dimension summaries over the fixture's exported documents: a card opens
// its own budget's history, one at a time, and what a source cannot answer is marked with the
// reason, whether that is the whole view or one budget's history.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { act, type ReactNode, useState } from "react";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetDataSource, GroupBy } from "../src/data/types";
import { BudgetCards } from "../src/lists/budget-cards";
import { BudgetList } from "../src/lists/budget-list";
import { DimensionSummaries } from "../src/lists/dimension-summaries";
import { documentsOf, FixtureHistory, indexOf, predating, SITE } from "./fixtures/history";
import { render } from "./render";

setDefaultTimeout(60_000);

const DIMENSIONS: Record<string, string> = {
  "ttfb-ms": "Wait",
  "gap-up-ms": "Delay",
  cls: "Shift",
};
const byPage: GroupBy = ({ id, path }) => ({
  unit: `page/${path[1]}`,
  label: `Page ${path[1]}`,
  path,
  ...(DIMENSIONS[id] ? { dimension: { id, label: DIMENSIONS[id] } } : {}),
});

let documents: Record<string, unknown>;
let source: BudgetDataSource;
beforeAll(() => {
  const history = new FixtureHistory();
  documents = documentsOf(history.export());
  history.dispose();
  source = createStaticSource({ documents }, { groupBy: byPage });
});

const refused = () => Promise.reject(new Error("The budget host is down."));

async function shown(given: BudgetDataSource, part: ReactNode, selector: string) {
  const container = render(
    <BudgetDataProvider source={given} days={3650} autoRefresh={false}>
      {part}
    </BudgetDataProvider>,
  );
  await until(() => container.querySelector(selector));
  return container;
}

async function until(found: () => unknown) {
  for (let tries = 0; tries < 400 && !found(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(found()).toBeTruthy();
}

const card = (container: HTMLElement, label: string) => {
  const found = [...container.querySelectorAll<HTMLElement>("button.obs-budget-card")].find(
    (each) => each.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no card of ${label}`);
  return found;
};
const titles = (container: HTMLElement) =>
  [...container.querySelectorAll("figure svg > title")].map(
    (title) => title.textContent?.split(":")[0],
  );

test("a card opens its own budget's history, another replaces it, and choosing it again closes it", async () => {
  const container = await shown(source, <BudgetCards unit="page/blog" />, "button.obs-budget-card");
  expect(container.querySelector("fieldset")?.getAttribute("aria-label")).toBe("Page blog");
  // An accepted change is worse still, and says what became of it.
  expect(card(container, "Shift").textContent).toContain("Worse, accepted");

  await act(async () => card(container, "Delay").click());
  await until(() => titles(container)[0] === "History of Delay");
  await act(async () => card(container, "Shift").click());
  await until(() => titles(container)[0] === "History of Shift");
  expect(titles(container)).toEqual(["History of Shift"]);
  expect(card(container, "Delay").getAttribute("aria-expanded")).toBe("false");
  await act(async () => card(container, "Shift").click());
  expect(titles(container)).toEqual([]);
});

/** A reader moving from the blog to the docs. */
function Pages() {
  const [unit, setUnit] = useState("page/blog");
  return (
    <>
      <button type="button" className="next" onClick={() => setUnit("page/docs")}>
        Next
      </button>
      <BudgetCards unit={unit} />
    </>
  );
}

test("a regression that was fixed is a change for the worse, marked fixed", async () => {
  const groupBy: GroupBy = (row) => ({
    ...byPage(row),
    ...(row.state === "fixed" ? { dimension: { id: "delay", label: "Delay" } } : {}),
  });
  const fixed = createStaticSource({ documents }, { groupBy });
  const container = await shown(fixed, <BudgetCards unit="page/home" />, "button.obs-budget-card");
  expect(card(container, "Delay").textContent).toContain("Worse, fixed");
});

test("on a phone, every row of a list holding several units names its unit, and none of a list of one unit does", async () => {
  const groupBy: GroupBy = (row) => ({
    ...byPage(row),
    ...(row.id === "ttfb-ms" || row.id === "checkout-ms"
      ? { dimension: { id: "wait", label: "Wait" } }
      : {}),
  });
  const { rows } = await createStaticSource({ documents }, { groupBy }).list({ limit: 1000 });
  const names = (given: typeof rows) =>
    [...render(<BudgetList rows={given} />).querySelectorAll(".obs-row-phone .obs-name")].map(
      (name) => name.textContent,
    );
  // Budgets of different ids: the dimension is what they share.
  const waits = rows.filter((row) => row.dimension?.id === "wait");
  expect(new Set(waits.map(({ id }) => id)).size).toBeGreaterThan(1);
  for (const name of names(waits)) expect(name).toMatch(/^Wait · page\//);
  expect(names(waits.slice(0, 1))).toEqual(["Wait"]);

  // Names no two units share need their unit as much; one unit's rows never do.
  const called = (row: (typeof rows)[number]) => row.dimension?.label ?? row.id;
  const blog = rows.filter((row) => row.unit === "page/blog");
  const other = rows.find(
    (row) => row.unit !== "page/blog" && !blog.some((each) => called(each) === called(row)),
  );
  if (!other) throw new Error("the fixture holds no name the blog does not");
  expect(blog.length).toBeGreaterThan(1);
  expect(names(blog)).toEqual(blog.map(called));
  expect(names([...blog, other])).toEqual(
    [...blog, other].map((row) => `${called(row)} · ${row.unit}`),
  );
});

test("another unit starts over: none of the last one's figures or history while it loads, then its own", async () => {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const slow: BudgetDataSource = {
    ...source,
    list: async (query, options) => {
      if (query.unit?.includes("page/docs")) await asked;
      return source.list(query, options);
    },
  };
  const container = await shown(slow, <Pages />, "button.obs-budget-card");
  await act(async () => card(container, "Delay").click());
  await until(() => titles(container).length > 0);
  await act(async () => container.querySelector<HTMLElement>("button.next")?.click());
  expect(container.textContent).toBe("NextLoading…");
  await act(async () => answer());
  await until(() => container.querySelector('fieldset[aria-label="Page docs"]'));
  expect(titles(container)).toEqual([]);
  expect(container.querySelectorAll("button.obs-budget-card")).toHaveLength(1);
  expect(card(container, "Wait").getAttribute("aria-expanded")).toBe("false");
});

/** The blog's budgets, its named ones listed after 450 others: on the third page of 200. */
function pagedSource(): BudgetDataSource {
  const index = indexOf(documents);
  const blog = index.rows.filter((row) => row.path[1] === "blog");
  const [plain] = blog.filter(({ id }) => !DIMENSIONS[id]);
  if (!plain) throw new Error("the fixture's blog holds no budget without a dimension");
  const others = Array.from({ length: 450 }, (_, at) => ({
    ...plain,
    file: "a/budgets.yaml",
    id: `other-${String(at).padStart(3, "0")}`,
  }));
  const rows = [...others, ...blog.filter(({ id }) => DIMENSIONS[id])];
  return createStaticSource(
    { documents: { ...documents, "index.json": { ...index, rows } } },
    { groupBy: byPage },
  );
}

test("a unit of more budgets than a page holds has every card, or says why a later page cannot be read", async () => {
  const paged = pagedSource();
  const cursors: (string | undefined)[] = [];
  const counted: BudgetDataSource = {
    ...paged,
    list: (query, options) => {
      cursors.push(query.cursor);
      return paged.list(query, options);
    },
  };
  const container = await shown(
    counted,
    <BudgetCards unit="page/blog" />,
    "button.obs-budget-card",
  );
  expect(container.querySelectorAll("button.obs-budget-card")).toHaveLength(2);
  expect(cursors).toHaveLength(3);
  expect(new Set(cursors).size).toBe(3);

  const why = '[aria-label^="Why the history of"]';
  const failing: BudgetDataSource = {
    ...paged,
    list: (query, options) => (query.cursor ? refused() : paged.list(query, options)),
  };
  const marked = await shown(failing, <BudgetCards unit="page/blog" />, why);
  expect(marked.querySelector("button.obs-budget-card")).toBeNull();
});

test("a history that cannot be read is marked with the reason, and its card stays", async () => {
  const container = await shown(
    { ...source, budget: refused },
    <BudgetCards unit="page/blog" />,
    "button.obs-budget-card",
  );
  await act(async () => card(container, "Delay").click());
  await until(() => container.querySelector('[aria-label^="Why the history of Delay"]'));
  expect(titles(container)).toEqual([]);
  expect(card(container, "Delay").getAttribute("aria-expanded")).toBe("true");
});

test.each([
  ["cards", <BudgetCards key="cards" unit="page/blog" label="Blog" />, "Blog"],
  ["summaries", <DimensionSummaries key="summaries" />, "these dimensions"],
])("the %s are marked unavailable where the source refuses", async (_, part, of) => {
  const why = `[aria-label^="Why the history of ${of}"]`;
  const container = await shown({ ...source, list: refused, dimensions: refused }, part, why);
  await act(async () => container.querySelector<HTMLElement>(why)?.focus());
  expect(container.querySelector('[role="tooltip"]')?.textContent).toBe("The budget host is down.");
  expect(container.querySelector("button.obs-budget-card, li.obs-dimension")).toBeNull();
});

/** The fixture's export where the site's history is past its fold limit, so it has no rows. */
function siteUnavailable(): BudgetDataSource {
  const index = indexOf(documents);
  const past_fold_limit = { after_checkpoint: 21, fold_limit: 20 };
  return createStaticSource(
    {
      documents: {
        "index.json": {
          ...index,
          units: index.units.map((unit) =>
            unit.unit === SITE ? { ...unit, past_fold_limit } : unit,
          ),
          rows: index.rows.filter(({ unit }) => unit !== SITE),
        },
      },
    },
    {
      groupBy: (row) => ({
        unit: `page/${row.path[1]}`,
        label: `Page ${row.path[1]}`,
        path: row.path,
        dimension: { id: "all", label: "All" },
      }),
    },
  );
}

test("a unit whose history cannot be given whole is marked so, and the others are ranked without it", async () => {
  const given = siteUnavailable();
  const why = `[aria-label^="Why the history of acme/site"]`;
  const marked = await shown(given, <BudgetCards unit={SITE} />, why);
  await act(async () => marked.querySelector<HTMLElement>(why)?.focus());
  expect(marked.querySelector('[role="tooltip"]')?.textContent).toContain(
    "21 base pushes were saved with no full history before them",
  );

  const ranked = await given.dimensions?.({});
  expect(ranked?.length).toBeGreaterThan(0);
  expect(await given.dimensions?.({ unit: ["page/cart", SITE] })).toEqual(
    await given.dimensions?.({ unit: ["page/cart"] }),
  );
  await expect(given.dimensions?.({ unit: [SITE] })).rejects.toThrow("21 base pushes");
});

test("where an older export names no suspects, a row says so by its dimension", async () => {
  const groupBy: GroupBy = (row) => ({
    ...byPage(row),
    ...(row.id === "image-kib" ? { dimension: { id: "size", label: "Size" } } : {}),
  });
  const older = createStaticSource({ documents: predating(documents) }, { groupBy });
  // Over this day it shows an earlier change than over the whole history, whose suspects alone
  // such an export keeps.
  const { rows } = await older.list({
    search: "image-kib",
    since: "2025-12-31T09:30:00Z",
    until: "2026-01-01T09:30:00Z",
  });
  const container = render(<BudgetList rows={rows} />);
  for (const layout of [".obs-row-desktop", ".obs-row-phone"]) {
    const hint = container.querySelector(`${layout} .obs-suspects-unavailable button`);
    expect(hint?.getAttribute("aria-label")).toBe("About the suspects of Size");
  }
});

test("a unit over its limit says so beside its name, which links only where the consumer says", async () => {
  const index = indexOf(documents);
  const over = createStaticSource(
    {
      documents: {
        "index.json": {
          ...index,
          rows: index.rows
            .filter(({ id }) => id === "gap-up-ms")
            .map((row) => ({ ...row, current: 300, over_limit: true })),
        },
      },
    },
    { groupBy: byPage },
  );
  const plain = await shown(over, <DimensionSummaries />, "li.obs-dimension");
  expect(plain.querySelector("ol li")?.textContent).toContain("Page blog Over limit");
  expect(plain.querySelector("a")).toBeNull();
  const linked = await shown(
    over,
    <DimensionSummaries hrefFor={({ unit }) => `#/${unit}`} />,
    "li.obs-dimension a",
  );
  expect(linked.querySelector("a")?.getAttribute("href")).toBe("#/page/blog");
});

const NAMED: Record<string, string> = {
  "gap-up-ms": "delay",
  "gap-down-ms": "delay",
  "image-kib": "size",
  "first-contentful-paint-ms": "paint",
  "broken-ms": "script",
  cls: "shift",
};
/** The blog and the docs as one page of several dimensions, one of them, "script", with no
 * result anywhere, so that it has a card and no summary. */
const byReading: GroupBy = ({ id, path }) => {
  const page = path[1] === "blog" || path[1] === "docs" ? "reading" : path[1];
  const named = NAMED[id];
  return {
    unit: `page/${page}`,
    label: `Page ${page}`,
    path,
    ...(named ? { dimension: { id: named, label: named } } : {}),
  };
};

/** The dimensions each component draws under `dimensionOrder`, in the document's order. */
async function drawnIn(given: BudgetDataSource, dimensionOrder?: string[]) {
  const container = render(
    <BudgetDataProvider
      source={given}
      days={3650}
      autoRefresh={false}
      dimensionOrder={dimensionOrder}
    >
      <DimensionSummaries />
      <BudgetCards unit="page/reading" />
    </BudgetDataProvider>,
  );
  await until(() => !container.textContent?.includes("Loading…"));
  const texts = (selector: string) =>
    [...container.querySelectorAll(selector)].map((each) => each.textContent);
  return { summaries: texts(".obs-dimension-name"), cards: texts(".obs-budget-card-name") };
}

test("a consumer's order puts the dimensions it names first in the summaries and the cards, the rest following as they first appear", async () => {
  const given = createStaticSource({ documents }, { groupBy: byReading });
  const unordered = {
    summaries: ["shift", "delay", "size", "paint"],
    cards: ["shift", "delay", "delay", "size", "paint", "script"],
  };
  expect(await drawnIn(given)).toEqual(unordered);
  expect(await drawnIn(given, [])).toEqual(unordered);
  expect(await drawnIn(given, ["no-such-dimension"])).toEqual(unordered);
  const ordered = {
    summaries: ["size", "delay", "shift", "paint"],
    cards: ["script", "size", "delay", "delay", "shift", "paint"],
  };
  expect(await drawnIn(given, ["script", "size", "delay"])).toEqual(ordered);
  expect(await drawnIn(given, ["script", "no-such-dimension", "size", "delay"])).toEqual(ordered);

  // A source that cannot summarise dimensions still has its cards in the consumer's order.
  const { dimensions: _, ...without } = given;
  expect((await drawnIn(without, ["script", "size", "delay"])).cards.slice(0, 4)).toEqual(
    ordered.cards.slice(0, 4),
  );
});

test("cards stand in even rows for the width their grid is given", async () => {
  const labels = ["lcp-ms", "ttfb-ms", "gap-up-ms", "render-ms"];
  const source = createStaticSource(
    { documents },
    {
      groupBy: (row) => ({
        unit: "all",
        label: "All",
        path: [],
        ...(row.unit === SITE && labels.includes(row.id)
          ? { dimension: { id: row.id, label: row.id } }
          : {}),
      }),
    },
  );
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  // This document lays nothing out, so the width a browser would measure is given: room for three.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 520 });
  try {
    const page = render(
      <BudgetDataProvider source={source} days={3650} autoRefresh={false}>
        <BudgetCards unit="all" />
      </BudgetDataProvider>,
    );
    const grid = () => page.querySelector<HTMLElement>(".obs-budget-cards-row");
    await until(grid);
    const cards = page.querySelectorAll("button.obs-budget-card").length;
    expect(cards).toBeGreaterThan(3);
    const columns = Math.ceil(cards / Math.ceil(cards / 3));
    expect(grid()?.style.gridTemplateColumns).toBe(`repeat(${columns}, minmax(0, 1fr))`);
  } finally {
    if (own) Object.defineProperty(HTMLElement.prototype, "clientWidth", own);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  }
});
