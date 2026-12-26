// Every figure a reader sees goes through one formatter: a whole number has no decimals, any
// other keeps three significant figures, in the list, the summaries and the cards alike.
import { expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { GroupBy, HistoryBudget } from "../src/data/types";
import { BudgetCards } from "../src/lists/budget-cards";
import { BudgetList } from "../src/lists/budget-list";
import { DimensionSummaries } from "../src/lists/dimension-summaries";
import { formatAmount, formatChange, formatValue } from "../src/shared/format";
import { documentsOf, FixtureHistory, indexOf } from "./fixtures/history";
import { render } from "./render";

test("a whole figure or change prints without decimals, and any other as it did", () => {
  expect(formatValue(85, "score")).toBe("85 score");
  expect(formatAmount(-4, "score")).toBe("\u22124 score");
  expect(formatAmount(12, "ms")).toBe("+12 ms");
  expect(formatValue(0)).toBe("0");
  expect(formatValue(1)).toBe("1");
  expect(formatValue(12_500)).toBe("12,500");
  expect(formatChange({ amount: 3, percent: null, from_zero: true }, "requests")).toBe(
    "From 0 to 3 requests",
  );
  expect(formatValue(85.04, "score")).toBe("85.0 score");
  expect(formatValue(53.8157, "fps")).toBe("53.8 fps");
  expect(formatAmount(-4.5599, "fps")).toBe("\u22124.56 fps");
  expect(formatValue(1234.5)).toBe("1,235");
  expect(formatValue(0.8536)).toBe("0.85");
});

const byDimension: GroupBy = (row) => ({
  unit: "page/all",
  label: "All pages",
  path: row.path,
  ...(row.id === "ttfb-ms" ? { dimension: { id: "wait", label: "Wait" } } : {}),
});

test.each([
  { current: 85, amount: -4, figure: "85 ms", change: "\u22124 ms (\u22124%)" },
  { current: 85.25, amount: -4.25, figure: "85.3 ms", change: "\u22124.25 ms (\u22124%)" },
])(
  "the list, the summaries and the cards all print $figure and $change",
  async (given) => {
    const history = new FixtureHistory();
    let documents: Record<string, unknown>;
    try {
      documents = documentsOf(history.export());
    } finally {
      history.dispose();
    }
    const index = indexOf(documents);
    const row = index.rows.find(({ id }) => id === "ttfb-ms");
    const change = row?.changes.at(-1);
    if (!row || !change) throw new Error("the fixture holds no change of ttfb-ms");
    const path = `budgets/${row.key}.json`;
    // Written by the released command line, whose schema names its shape.
    const story = documents[path] as HistoryBudget;
    // The budget's real history, its newest measurement and change being the figures given.
    const points = story.points.map((point, at) =>
      at === story.points.length - 1 ? { ...point, value: given.current } : point,
    );
    const changed = { ...change, amount: given.amount, percent: -4 };
    const source = createStaticSource(
      {
        documents: {
          ...documents,
          "index.json": {
            ...index,
            rows: [{ ...row, current: given.current, changes: [changed] }],
          },
          [path]: { ...story, points },
        },
      },
      { groupBy: byDimension },
    );
    const parts: [string, ReactNode, string[]][] = [
      ["li.obs-row", <BudgetList key="list" query={{}} />, [given.figure, given.change]],
      ["li.obs-dimension", <DimensionSummaries key="summaries" />, [given.figure]],
      [
        "button.obs-budget-card",
        <BudgetCards key="cards" unit="page/all" />,
        [given.figure, given.change],
      ],
    ];
    for (const [selector, part, texts] of parts) {
      const container = render(
        <BudgetDataProvider source={source} days={3650} autoRefresh={false}>
          {part}
        </BudgetDataProvider>,
      );
      for (let tries = 0; tries < 400 && !container.querySelector(selector); tries++) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
      const drawn = container.querySelector(selector)?.textContent;
      for (const text of texts) expect(drawn).toContain(text);
    }
  },
  60_000,
);
