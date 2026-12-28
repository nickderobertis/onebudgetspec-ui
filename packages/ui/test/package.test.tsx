// Every component renders on a server, with no document, no stylesheet and no design system:
// `react-dom/server` over documents onebudgetspec's own export wrote of the fixture history. A
// host's percentage for the expected ranges is held in a document of its own.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expectedRange } from "@onebudgetspec/sdk/range";
import { act, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import {
  AnalysisSettings,
  type BudgetConfidence,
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
  hrefOf,
  RangeStrip,
  ShiftTimeline,
  SortControl,
  StepList,
  TrendSpark,
  useBudgetConfidence,
  WindowPicker,
  WorseBadge,
} from "../src/index";
import { registerDocument } from "./dom";
import { documentsOf, FixtureHistory, PULL, SITE, UNTIL } from "./fixtures/history";
import { cleanup, render } from "./render";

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

/** Run `drawing` in a document, as a browser has one, which the tests of a server go without. */
async function inDocument(drawing: () => Promise<void>) {
  registerDocument();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await drawing();
  } finally {
    cleanup();
    await GlobalRegistrator.unregister();
  }
}

const percentage = (page: Element) => {
  const select = page.querySelector<HTMLSelectElement>("figure select");
  if (!select) throw new Error("the chart offers no percentage");
  return select;
};
const choose = async (select: HTMLSelectElement, confidence: number) =>
  act(async () => {
    select.value = String(confidence);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
const bands = (page: Element) =>
  [...page.querySelectorAll("figure [data-part=band]")].map((band) => ({
    low: Number(band.getAttribute("data-low")),
    high: Number(band.getAttribute("data-high")),
  }));
const recorded = () => budget.steps.map(({ low, high }) => ({ low, high }));
const at = (confidence: number) => budget.steps.map((step) => expectedRange(step, confidence));

function HostControl(): ReactNode {
  const { confidence, setConfidence } = useBudgetConfidence();
  return (
    <>
      <output>{String(confidence)}</output>
      <button type="button" onClick={() => setConfidence(0.9)}>
        Ninety
      </button>
      <button type="button" onClick={() => setConfidence(undefined)}>
        Own
      </button>
    </>
  );
}

test("a host's percentage is the first choice, and its hook reads and sets it", () =>
  inDocument(async () => {
    const source = createStaticSource({ documents });
    const page = render(
      <BudgetDataProvider source={source} confidence={0.95} autoRefresh={false}>
        <HostControl />
        <HistoryChart budget={budget} />
      </BudgetDataProvider>,
    );
    const said = () => page.querySelector("output")?.textContent;
    const press = (name: string) =>
      act(async () =>
        [...page.querySelectorAll("button")].find((each) => each.textContent === name)?.click(),
      );
    expect([said(), percentage(page).value]).toEqual(["0.95", "0.95"]);
    expect(bands(page)).toEqual(at(0.95));
    await choose(percentage(page), 0.8);
    expect(said()).toBe("0.8");
    await press("Ninety");
    expect(percentage(page).value).toBe("0.9");
    expect(bands(page)).toEqual(at(0.9));
    await press("Own");
    expect(percentage(page).value).toBe(String(budget.analysis.confidence.value));
    expect(bands(page)).toEqual(recorded());
  }));

test("the explorer takes a host's percentage too", () =>
  inDocument(async () => {
    window.location.hash = hrefOf({
      page: "budget",
      unit: SITE,
      file: "pages/home/budgets.yaml",
      id: "lcp-ms",
    });
    const page = render(
      <BudgetExplorer source={createStaticSource({ documents })} confidence={0.9} days={3650}>
        <HostControl />
      </BudgetExplorer>,
    );
    for (let tries = 0; tries < 400 && !page.querySelector("figure select"); tries++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(percentage(page).value).toBe("0.9");
    expect(page.querySelector("output")?.textContent).toBe("0.9");
  }));

test("a chart outside a provider works its own select, and the hook says it needs one", () =>
  inDocument(async () => {
    const page = render(<HistoryChart budget={budget} />);
    expect(bands(page)).toEqual(recorded());
    await choose(percentage(page), 0.8);
    expect(percentage(page).value).toBe("0.8");
    expect(bands(page)).toEqual(at(0.8));
    expect(() => renderToString(<HostControl />)).toThrow("BudgetDataProvider");
  }));

/** Hands what the hook answers to a caller outside the page. */
function Handing({ take }: { take: (given: BudgetConfidence) => void }): ReactNode {
  take(useBudgetConfidence());
  return null;
}

test("a percentage that is no fraction is refused by name, given or set", () => {
  const source = createStaticSource({ documents });
  let setConfidence: BudgetConfidence["setConfidence"] = () => {};
  renderToString(
    <BudgetDataProvider source={source}>
      <Handing
        take={(given) => {
          setConfidence = given.setConfidence;
        }}
      />
    </BudgetDataProvider>,
  );
  expect(() => setConfidence(95)).toThrow("such as 0.95, not 95");
  for (const wrong of [95, 0, 1, Number.NaN])
    expect(() => renderToString(<BudgetDataProvider source={source} confidence={wrong} />)).toThrow(
      `confidence must be a fraction between 0 and 1, such as 0.95, not ${wrong}`,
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
