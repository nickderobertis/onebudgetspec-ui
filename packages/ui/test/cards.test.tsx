// A unit's cards and the dimension summaries over the fixture's exported documents: a card opens
// its own budget's history, one at a time, and what a source cannot answer is marked with the
// reason, whether that is the whole view or one budget's history.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { act, type ReactNode } from "react";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetDataSource, GroupBy, HistoryIndex } from "../src/data/types";
import { BudgetCards } from "../src/lists/budget-cards";
import { DimensionSummaries } from "../src/lists/dimension-summaries";
import { documentsOf, FixtureHistory } from "./fixtures/history";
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
  [...container.querySelectorAll("figure > svg > title")].map(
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

test("a unit over its limit says so beside its name, which links only where the consumer says", async () => {
  const index = documents["index.json"] as HistoryIndex;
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
