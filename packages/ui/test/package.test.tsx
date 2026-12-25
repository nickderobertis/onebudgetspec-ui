// Every component renders on a server, with no document, no stylesheet and no design system:
// `react-dom/server` over documents onebudgetspec's own export wrote of the fixture history.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import {
  AnalysisSettings,
  BudgetDataProvider,
  BudgetExplorer,
  BudgetList,
  BudgetTotals,
  BudgetTree,
  BudgetUiRoot,
  ChangeBudgets,
  ChangeSummary,
  CommitList,
  createStaticSource,
  Hint,
  type HistoryBudget,
  type HistoryChange,
  HistoryChart,
  type HistoryList,
  type HistoryShifts,
  RangeStrip,
  ShiftTimeline,
  SortControl,
  StepList,
  TrendSpark,
  WindowPicker,
  WorseBadge,
} from "../src/index";
import { registerDocument } from "./dom";
import { documentsOf, FixtureHistory, PULL, SITE, UNTIL } from "./fixtures/history";

setDefaultTimeout(60_000);

let list: HistoryList;
let budget: HistoryBudget;
let change: HistoryChange;
let shifts: HistoryShifts;
let documents: Record<string, unknown>;

beforeAll(async () => {
  const history = new FixtureHistory();
  documents = documentsOf(history.export());
  history.dispose();
  const source = createStaticSource({ documents });
  const since = "2026-01-02T06:00:00Z";
  list = await source.list({ since, until: UNTIL, limit: 1000 });
  budget = await source.budget({
    unit: SITE,
    file: "pages/home/budgets.yaml",
    id: "lcp-ms",
    since,
    until: UNTIL,
  });
  change = await source.change({ unit: SITE, ...PULL });
  shifts = await source.shifts({ since, until: UNTIL });
  // A server has no document: the DOM the other tests use is taken away while these render.
  await GlobalRegistrator.unregister();
});

afterAll(() => {
  registerDocument();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const noop = () => undefined;

function rendered(node: ReactNode): string {
  expect(typeof document).toBe("undefined");
  const html = renderToString(node);
  // Nothing a component draws asks for a stylesheet or a design system's markup.
  expect(html).not.toMatch(/<link|<style|@import/);
  return html;
}

test("the charts render on a server", () => {
  const worse = list.rows.find((row) => row.state === "worse" && row.baseline);
  if (!worse) throw new Error("the fixture holds no worse row with a baseline");
  expect(rendered(<RangeStrip row={worse} />)).toContain('data-part="value"');
  expect(rendered(<TrendSpark trend={worse.trend} baseline={worse.baseline} />)).toContain(
    'data-part="point"',
  );
  const chart = rendered(<HistoryChart budget={budget} />);
  expect(chart).toContain('data-part="step"');
  expect(chart).toContain("Expected range");
  expect(rendered(<ShiftTimeline shifts={shifts} />)).toContain('data-part="shift"');
});

test("the lists render on a server", () => {
  const html = rendered(<BudgetList rows={list.rows} />);
  for (const row of list.rows.slice(0, 20)) expect(html).toContain(`data-id="${row.id}"`);
  expect(rendered(<BudgetTotals totals={list.totals} />)).toContain("Worse");
  expect(rendered(<WorseBadge count={list.totals.worse} />)).toContain(
    "budgets are worse and not yet fixed",
  );
  expect(rendered(<CommitList budget={budget} />)).toContain("obs-commit-item");
  expect(rendered(<StepList budget={budget} />)).toContain("Expected range");
  expect(rendered(<ChangeSummary change={change} />)).toContain(PULL.ref);
  expect(rendered(<ChangeBudgets change={change} />)).toContain("obs-change-row");
  expect(rendered(<WindowPicker days={7} onChange={noop} />)).toContain("Last 7 days");
  expect(rendered(<AnalysisSettings analysis={budget.analysis} />)).toContain("Settings");
  expect(rendered(<Hint label="About this">Why</Hint>)).toContain('aria-label="About this"');
  expect(rendered(<SortControl value="change" onChange={noop} />)).toContain("Biggest change");
  expect(rendered(<BudgetUiRoot label="Budgets">x</BudgetUiRoot>)).toContain(
    'aria-label="Budgets"',
  );
});

test("the components that read a source render on a server before any answer", () => {
  const source = createStaticSource({ documents });
  expect(
    rendered(
      <BudgetDataProvider source={source}>
        <BudgetList query={{ limit: 10 }} />
        <BudgetTree unit={SITE} />
        <ChangeBudgets query={{ unit: SITE, ...PULL }} />
      </BudgetDataProvider>,
    ),
  ).toContain("Loading");
  const explorer = rendered(<BudgetExplorer source={source} title="Budget history" />);
  expect(explorer).toContain("Budget history");
  expect(explorer).toContain("All repositories");
});
