// Components over every state a reader must understand, from the fixture's exported documents:
// charts of each kind of change and of an empty window, a list paging and scrolling, rows given
// as they are, a change's unconfirmed and removed budgets, the formatter's edges, and a static
// source answering windows that pick another change, end before a budget's latest result or
// equal the export's own.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { expectedRange } from "@onebudgetspec/sdk/range";
import { act } from "react";
import { renderToString } from "react-dom/server";
import { HistoryChart } from "../src/charts/history-chart";
import { RangeStrip } from "../src/charts/range-strip";
import { ShiftTimeline } from "../src/charts/shift-timeline";
import { TrendSpark } from "../src/charts/trend-spark";
import { createHttpSource } from "../src/data/http";
import {
  BudgetDataProvider,
  useBudgetList,
  useBudgetRefresh,
  useLookOnOpen,
} from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type {
  BudgetDataSource,
  BudgetRow,
  HistoryBudget,
  HistoryChange,
  HistoryIndex,
} from "../src/data/types";
import { lastDays } from "../src/data/window";
import { BudgetList } from "../src/lists/budget-list";
import { BudgetTree } from "../src/lists/budget-tree";
import { ChangeBudgets, ChangeSummary } from "../src/lists/change";
import { Hint } from "../src/lists/hint";
import { SavedSteps } from "../src/lists/parts";
import { StepList } from "../src/lists/step-list";
import { formatChange, formatPercent, formatValue, safeUrl, verdictOf } from "../src/shared/format";
import { documentsOf, FixtureHistory, PULL, predating, SITE } from "./fixtures/history";
import { argumentsOf, type Served, serveHistory } from "./fixtures/server";
import { render } from "./render";

setDefaultTimeout(60_000);

let history: FixtureHistory;
let documents: Record<string, unknown>;
let served: Served;
const SINCE = "2025-11-10T06:00:00Z";
const UNTIL = "2026-01-09T06:00:00Z";

beforeAll(async () => {
  history = new FixtureHistory();
  documents = documentsOf(history.export());
  served = await serveHistory(history, {
    files: (path) =>
      path === "/hello" ? { body: Buffer.from("hi"), type: "text/plain" } : undefined,
  });
});
afterAll(async () => {
  await served.close();
  history.dispose();
});

const index = () => documents["index.json"] as HistoryIndex;
function story(id: string): HistoryBudget {
  const row = index().rows.find((each) => each.id === id && each.unit === SITE);
  return documents[`budgets/${row?.key}.json`] as HistoryBudget;
}

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(ready()).toBe(true);
}

test("a chart marks an unmeasured range, reads the point pointed at, and says when a window holds nothing", async () => {
  const gap = render(<HistoryChart budget={story("gap-up-ms")} />);
  const range = gap.querySelector("[data-part=range]");
  expect(range?.getAttribute("data-sha")).toBeTruthy();
  const suspect = story("gap-up-ms").row.suspects?.commits.at(-1);
  await act(async () => range?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const opened = gap.querySelector("[role=dialog]");
  expect(opened?.querySelector("a")?.getAttribute("href")).toBe(suspect?.url ?? "");
  expect(opened?.textContent).toContain(suspect?.summary ?? "no suspect");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(gap.querySelector("[role=dialog]")).toBeNull();
  const time = () => gap.querySelector("[data-cursor-label=time]")?.textContent;
  expect(time()).toContain("2026-01-09");
  const first = gap.querySelector("[data-part=point]");
  await act(async () => {
    const place = (at: "cx" | "cy") => Number(first?.querySelector("circle")?.getAttribute(at));
    const [clientX, clientY] = [place("cx"), place("cy")];
    first?.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX, clientY }),
    );
  });
  expect(time()).toContain("Measured 2026-01-01");
  const empty = render(<HistoryChart budget={{ ...story("lcp-ms"), points: [] }} />);
  expect(empty.textContent).toBe("No measurement in this window.");
  // One measurement in a window: its part still has a span of time to stand on.
  const one = story("lcp-ms");
  const single = render(<HistoryChart budget={{ ...one, points: one.points.slice(-1) }} />);
  expect(single.querySelectorAll("[data-part=point]")).toHaveLength(1);
  // A change of what is measured named by a commit with no address draws its hash alone.
  const flip = story("render-ms");
  const stretches = flip.stretches.map((stretch) =>
    stretch.remeasured?.commits
      ? {
          ...stretch,
          remeasured: {
            ...stretch.remeasured,
            commits: {
              ...stretch.remeasured.commits,
              commits: stretch.remeasured.commits.commits.map((commit) => ({
                ...commit,
                url: null,
              })),
            },
          },
        }
      : stretch,
  );
  const plain = render(<HistoryChart budget={{ ...flip, stretches }} />);
  expect(plain.querySelectorAll("[data-part=divider]").length).toBe(2);
  expect(plain.querySelectorAll("[data-part=divider] a")).toHaveLength(0);
});

test("a percentage chosen in one chart redraws the range in every part that shows one, and nothing else", async () => {
  const budget = story("lcp-ms");
  const { baseline } = budget.row;
  if (!baseline) throw new Error("lcp-ms has no baseline");
  const source = createStaticSource({ documents });
  const shifts = await source.shifts({ since: SINCE, until: UNTIL });
  const page = render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <HistoryChart budget={budget} />
      <RangeStrip row={budget.row} />
      <TrendSpark trend={budget.row.trend} baseline={baseline} />
      <ShiftTimeline shifts={shifts} />
      <StepList budget={budget} />
      <BudgetList rows={index().rows} />
    </BudgetDataProvider>,
  );
  const drawn = (selector: string) =>
    [...page.querySelectorAll(selector)].map((each) => ({
      low: Number(each.getAttribute("data-low")),
      high: Number(each.getAttribute("data-high")),
    }));
  type Ranged = Pick<typeof baseline, "mean" | "sd" | "measurements" | "low" | "high">;
  const holds = (range: (step: Ranged) => { low: number; high: number }) => {
    expect(drawn("figure [data-part=band]")).toEqual(budget.steps.map(range));
    const rows = index().rows.flatMap((row) => (row.baseline ? [range(row.baseline)] : []));
    // The strip alone, then each listed row's.
    expect(drawn("[data-part=expected]")[0]).toEqual(range(baseline));
    for (const each of drawn("[data-part=expected]").slice(1)) expect(rows).toContainEqual(each);
    expect(drawn(".obs-trend-band")[0]).toEqual(range(baseline));
    for (const each of drawn(".obs-trend-band").slice(1)) expect(rows).toContainEqual(each);
    const listed = [...page.querySelectorAll(".obs-step-range")].map((each) => each.textContent);
    expect(listed).toEqual(
      [...budget.steps]
        .reverse()
        .map(range)
        .map(
          ({ low, high }) =>
            `Expected range ${formatValue(low, "ms")} to ${formatValue(high, "ms")}`,
        ),
    );
  };
  // Verdicts, counts, order and change sizes, and every mark that is not a range.
  const rest = () => ({
    timeline: page.querySelector(".obs-shift-timeline")?.innerHTML,
    // A strip's own words give its range, which is what a choice changes.
    rows: [...page.querySelectorAll("li.obs-row")].map((row) =>
      row.textContent?.replaceAll(/Expected range \S+ \S+ to \S+ \w+/g, ""),
    ),
    marks: [...page.querySelectorAll("circle, figure path, .visx-axis-tick line")].map(
      (mark) => mark.outerHTML,
    ),
  });
  holds(({ low, high }) => ({ low, high }));
  const before = rest();
  expect(before.marks.length).toBeGreaterThan(100);
  const select = page.querySelector<HTMLSelectElement>("figure select");
  if (!select) throw new Error("the chart offers no percentage");
  for (const confidence of [0.8, 0.99]) {
    await act(async () => {
      select.value = String(confidence);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    holds((step) => expectedRange(step, confidence));
    expect(rest()).toEqual(before);
  }
});

test("a list pages on as its end comes into view, keeps the rows it draws bounded, and reads back as it scrolls up", async () => {
  // The platform's observer and layout, which the test document lacks: each sentinel is in view
  // where the test places it, and an observer says so when the test fires it.
  const observers: { callback: IntersectionObserverCallback; elements: Element[] }[] = [];
  class Observer {
    readonly elements: Element[] = [];
    constructor(readonly callback: IntersectionObserverCallback) {
      observers.push(this);
    }
    observe(element: Element) {
      this.elements.push(element);
    }
    disconnect() {
      this.elements.length = 0;
    }
  }
  const place = (element: Element | null, top: number) => {
    if (element)
      element.getBoundingClientRect = () => ({
        top,
        bottom: top + 1,
        left: 0,
        right: 0,
        width: 0,
        height: 1,
        x: 0,
        y: top,
        toJSON: () => ({}),
      });
  };
  const fire = async (element: Element | null) => {
    await act(async () => {
      for (const observer of observers) {
        if (element && observer.elements.includes(element)) {
          observer.callback(
            [{ isIntersecting: true, target: element } as IntersectionObserverEntry],
            observer as unknown as IntersectionObserver,
          );
        }
      }
    });
  };
  const was = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  try {
    const source = createStaticSource({ documents });
    const container = render(
      <BudgetDataProvider source={source} autoRefresh={false}>
        <BudgetList query={{ since: SINCE, until: UNTIL, limit: 10 }} maxRendered={20} />
      </BudgetDataProvider>,
    );
    const list = () => container.querySelector(".obs-budget-list");
    const sentinels = () => container.querySelectorAll(".obs-sentinel");
    await until(() => Number(list()?.getAttribute("data-rows")) === 10);
    // Scrolled to the end, again and again: more pages, the rows drawn never more than 20.
    for (let step = 0; step < 30 && Number(list()?.getAttribute("data-rows")) < 84; step++) {
      place(sentinels()[0] ?? null, -5000);
      place(sentinels()[1] ?? null, 10);
      await fire(sentinels()[1] ?? null);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
      expect(Number(list()?.getAttribute("data-rendered"))).toBeLessThanOrEqual(20);
    }
    expect(Number(list()?.getAttribute("data-rows"))).toBe(84);
    for (let step = 0; step < 6; step++) {
      place(sentinels()[1] ?? null, 10);
      await fire(sentinels()[1] ?? null);
    }
    const scrolled = container.querySelector("li.obs-row")?.getAttribute("data-id");
    // Scrolled back to the top: the first rows are drawn again.
    place(sentinels()[1] ?? null, 5000);
    place(sentinels()[0] ?? null, 0);
    await fire(sentinels()[0] ?? null);
    expect(container.querySelector("li.obs-row")?.getAttribute("data-id")).not.toBe(scrolled);
  } finally {
    globalThis.IntersectionObserver = was;
  }
});

test("a list of given rows draws them as given, and its button reads on where nothing observes", async () => {
  const rows = (
    await createStaticSource({ documents }).list({ since: SINCE, until: UNTIL, limit: 1000 })
  ).rows;
  const given = render(<BudgetList rows={rows} maxRendered={30} />);
  expect(given.querySelectorAll("li.obs-row")).toHaveLength(30);
  const more = given.querySelector<HTMLButtonElement>(".obs-more");
  await act(async () => more?.click());
  expect(Number(given.querySelector(".obs-budget-list")?.getAttribute("data-rendered"))).toBe(30);
  expect(given.querySelector("li.obs-row")?.getAttribute("data-id")).not.toBe(rows[0]?.id);
  // A row's phone toggle opens its details.
  const toggle = given.querySelector<HTMLButtonElement>(".obs-row-toggle");
  await act(async () => toggle?.click());
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  // Paged from a source with nothing observing: the button asks for the next page.
  const source = createStaticSource({ documents });
  const paged = render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <BudgetList query={{ since: SINCE, until: UNTIL, limit: 10 }} />
    </BudgetDataProvider>,
  );
  await until(() => paged.querySelectorAll("li.obs-row").length === 10);
  await act(async () => paged.querySelector<HTMLButtonElement>(".obs-more")?.click());
  await until(() => paged.querySelectorAll("li.obs-row").length === 20);
});

test("a list and a tree say what their source refused", async () => {
  const refusing: BudgetDataSource = {
    ...createStaticSource({ documents }),
    list: () => Promise.reject(new Error("the list was refused")),
    tree: (q) =>
      q.path
        ? Promise.reject(new Error("the folder was refused"))
        : createStaticSource({ documents }).tree(q),
  };
  const container = render(
    <BudgetDataProvider source={refusing} autoRefresh={false}>
      <BudgetList query={{}} />
      <BudgetTree unit={SITE} selected="pages/home" />
    </BudgetDataProvider>,
  );
  await until(
    () =>
      (container.textContent ?? "").includes("the list was refused") &&
      (container.textContent ?? "").includes("the folder was refused"),
  );
  const failing = render(
    <BudgetDataProvider
      source={{ ...refusing, tree: () => Promise.reject(new Error("no tree")) }}
      autoRefresh={false}
    >
      <BudgetTree unit={SITE} />
    </BudgetDataProvider>,
  );
  await until(() => failing.querySelector("[role=alert]")?.textContent === "no tree");
});

test("a change's unconfirmed result reads Normal with both figures, a removed budget says it was worse, and a pending change says so", async () => {
  const key = index().exported_changes[0]?.key;
  const change = documents[`changes/${key}.json`] as HistoryChange;
  const row = change.rows.find((each) => each.id === "metric-00-ms") as BudgetRow;
  // The fixture history holds no unconfirmed result, so one real exported row is given it.
  const crafted: HistoryChange = {
    ...change,
    rows: [
      {
        ...row,
        state: "normal",
        unconfirmed: {
          value: 140,
          measured_at: "2026-01-09T07:00:00Z",
          later: { mean: 104, noise: 1.5, measurements: 6 },
        },
      },
    ],
    removed: [
      {
        id: "gone-ms",
        file: "pages/home/budgets.yaml",
        direction: "max",
        measure_unit: "ms",
        regression: { ...(story("lcp-ms").regressions[0] as NonNullable<BudgetRow["regression"]>) },
      },
    ],
    totals: { ...change.totals, over_limit: 2 },
    reason: "two runs disagreed",
  };
  const container = render(
    <>
      <ChangeSummary change={crafted} />
      <ChangeBudgets change={crafted} />
      <ChangeSummary change={{ ...crafted, state: "pending" }} />
    </>,
  );
  const text = container.textContent ?? "";
  expect(text).toContain("2 over their limit");
  expect(text).toContain("(two runs disagreed)");
  expect(text).toContain("no result yet");
  expect(text).toContain("No longer declared, while +36.2 ms worse");
  const hint = container.querySelector<HTMLButtonElement>(
    '[aria-label="Why metric-00-ms reads normal"]',
  );
  await act(async () => hint?.focus());
  expect(container.querySelector("[role=tooltip]")?.textContent).toBe(
    "It read worse at first: 140 ms at 2026-01-09 07:00 UTC. Later base results did not confirm it: their level is 104 ms over 6 measurements.",
  );
});

test("a regression marked saved_steps says so, and a hint closes when the pointer leaves", async () => {
  const regression = {
    ...(story("lcp-ms").regressions[0] as NonNullable<BudgetRow["regression"]>),
    saved_steps: true,
  };
  const container = render(
    <>
      <SavedSteps row={{ regression }} />
      <Hint label="About it">Shown.</Hint>
    </>,
  );
  expect(container.textContent).toContain("Saved steps");
  const hint = container.querySelectorAll(".obs-hint")[1] as Element;
  await act(async () =>
    hint.querySelector("button")?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
  );
  expect(container.querySelectorAll("[role=tooltip]")).toHaveLength(1);
  await act(async () =>
    hint
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })),
  );
  expect(container.querySelectorAll("[role=tooltip]")).toHaveLength(0);
});

test("the formatter's edges: small relative changes, a change with no relative size, verdicts and addresses", () => {
  expect(formatPercent(0.5)).toBe("+0.5%");
  expect(formatPercent(-0.04)).toBe("\u22120.04%");
  expect(formatPercent(0)).toBe("0%");
  expect(formatPercent(-0.96)).toBe("\u22121.0%");
  expect(formatPercent(-1.4)).toBe("\u22121%");
  expect(formatChange({ amount: -2, percent: null, from_zero: false }, "s")).toBe("\u22122 s");
  expect(verdictOf("min", -1)).toBe("worse");
  expect(verdictOf("max", -1)).toBe("better");
  expect(safeUrl("not a url")).toBeUndefined();
  expect(safeUrl("javascript:alert(1)")).toBeUndefined();
  expect(safeUrl("https://example.test/x")).toBe("https://example.test/x");
  const days = lastDays(2, Date.parse("2026-01-09T00:00:00Z"));
  expect(days).toEqual({ since: "2026-01-07T00:00:00Z", until: "2026-01-09T00:00:00Z" });
});

test("the static source answers a window that picks another change, one ending before a budget's latest result, and the export's own", async () => {
  const source = createStaticSource({ documents });
  // Around the hero's first shift, long before its fix: that shift, and its commit.
  const early = await source.list({
    since: "2026-01-03T00:00:00Z",
    until: "2026-01-03T23:00:00Z",
    limit: 1000,
    search: "tbt",
  });
  const cli = history.json<{ rows: BudgetRow[] }>([
    "history",
    "list",
    "--since",
    "2026-01-03T00:00:00Z",
    "--until",
    "2026-01-03T23:00:00Z",
    "--limit",
    "1000",
    "--search",
    "tbt",
  ]);
  // A window ending before a budget's latest result shows the latest point of its exported
  // trend up to then, which the export thins to 60 points; its change, state and suspects are
  // the command line's.
  const said = (row: BudgetRow) => [
    row.id,
    row.state,
    row.change?.began_at,
    row.suspects?.commits.map((commit) => commit.sha),
  ];
  expect(early.rows.map(said)).toEqual(cli.rows.map(said));
  expect(early.rows[0]?.suspects?.commits[0]?.summary).toBe("commit 60");
  // Around the hero's fix alone: the fix is the window's change, its commit from the shifts.
  const fixArgs = [
    "--since",
    "2026-01-05T22:00:00Z",
    "--until",
    "2026-01-06T06:00:00Z",
    "--limit",
    "1000",
    "--search",
    "tbt",
  ];
  const fixed = await source.list({
    since: "2026-01-05T22:00:00Z",
    until: "2026-01-06T06:00:00Z",
    limit: 1000,
    search: "tbt",
  });
  const fixedCli = history.json<{ rows: BudgetRow[] }>(["history", "list", ...fixArgs]);
  // The fix is the window's change, not the row's own, and the export names its suspects too.
  expect(fixed.rows.map(said)).toEqual(fixedCli.rows.map(said));
  expect(fixed.rows.find((row) => row.id === "tbt-ms")?.suspects?.commits[0]?.summary).toBe(
    "commit 120",
  );
  // Ending before the latest result: the latest up to its end, placed against its baseline.
  const past = (
    await source.list({ since: "2026-01-02T00:00:00Z", until: "2026-01-05T00:00:00Z", limit: 1000 })
  ).rows.find((row) => row.id === "lcp-ms");
  expect(
    past?.measured_at && Date.parse(past.measured_at) <= Date.parse("2026-01-05T00:00:00Z"),
  ).toBe(true);
  expect(typeof past?.position).toBe("number");
  // The export's own window answers as the index holds it.
  const whole = await source.list({ ...index().window, limit: 1000 });
  expect(whole.rows.map((row) => row.id)).toEqual(index().rows.map((row) => row.id));
});

/** Views that read the provider, for asking outside it and showing a unit twice. */
function Bare() {
  useBudgetList({});
  return null;
}
function Refreshing() {
  useBudgetRefresh();
  return null;
}
function Twice() {
  useLookOnOpen([SITE], "a");
  return null;
}

test("the provider refuses hooks outside it, a source asks with the page's fetch, and one unit can be on screen twice", async () => {
  expect(() => renderToString(<Bare />)).toThrow(
    "a budget hook was used outside a BudgetDataProvider",
  );
  expect(() => renderToString(<Refreshing />)).toThrow(
    "a budget hook was used outside a BudgetDataProvider",
  );
  // With no fetch of its own, a source asks with the page's.
  await expect(createHttpSource({ baseUrl: "http://127.0.0.1:9" }).list({})).rejects.toThrow(
    "could not reach http://127.0.0.1:9/list",
  );
  const source = createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch });
  render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <Twice />
      <Twice />
    </BudgetDataProvider>,
  );
});

test("the stand-in server refuses what the API refuses, and serves files with GET and HEAD alone", async () => {
  const ask = (path: string, init?: RequestInit) => nativeFetch(`${served.url}${path}`, init);
  expect(argumentsOf("list", new URLSearchParams("color=red"))).toBe(
    "list takes no parameter color",
  );
  expect(argumentsOf("list", new URLSearchParams("search=a&search=b"))).toBe(
    "search is given more than once",
  );
  expect(argumentsOf("list", new URLSearchParams("state=great"))).toBe("no state great");
  expect(argumentsOf("list", new URLSearchParams("sort=size"))).toBe("no order size");
  expect(argumentsOf("budget", new URLSearchParams("unit=u"))).toBe(
    "budget takes a unit and an id",
  );
  expect(argumentsOf("change", new URLSearchParams("unit=u"))).toBe(
    "change takes a unit and a ref",
  );
  expect(argumentsOf("nothing", new URLSearchParams())).toBe("no route nothing");
  expect((await ask("/api/list?color=red")).status).toBe(400);
  expect((await ask("/api/list", { method: "POST" })).status).toBe(405);
  expect((await ask("/api/refresh")).status).toBe(405);
  expect((await ask("/api/refresh", { method: "POST", body: "{" })).status).toBe(400);
  expect((await ask(`/api/budget?unit=${encodeURIComponent(SITE)}&id=nothing`)).status).toBe(404);
  const units = (await (await ask("/api/units")).json()) as { rows: unknown[]; units: unknown[] };
  expect(units.rows).toEqual([]);
  expect(units.units).toHaveLength(2);
  expect((await ask("/hello")).status).toBe(200);
  expect((await ask("/hello", { method: "HEAD" })).status).toBe(200);
  expect((await ask("/hello", { method: "POST" })).status).toBe(405);
  expect((await ask("/missing")).status).toBe(404);
  expect(
    await (
      await ask(
        `/api/change?unit=${encodeURIComponent(SITE)}&ref=${encodeURIComponent(PULL.ref)}&head=${PULL.head}&limit=1`,
      )
    ).json(),
  ).toHaveProperty("rows");
  // A refresh of every unit, and one the host refuses, answered with its reason.
  expect(await (await ask("/api/refresh", { method: "POST" })).json()).toEqual({
    changed: [],
    requests: 0,
    charged: 0,
  });
  // A body that is not an object, or names units in any shape but a list of names, is refused
  // rather than read as a refresh of every unit.
  for (const body of [
    "null",
    "[]",
    JSON.stringify({ units: SITE }),
    JSON.stringify({ units: [1] }),
  ])
    expect((await ask("/api/refresh", { method: "POST", body })).status).toBe(400);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${history.host}/fails.json`, JSON.stringify([{ op: "entries" }]));
  expect(
    (await ask("/api/refresh", { method: "POST", body: JSON.stringify({ units: [SITE] }) })).status,
  ).toBe(502);
  // A refresh the command line cannot make is answered with its reason.
  const broken = new FixtureHistory();
  const brokenServer = await serveHistory(broken);
  try {
    const { rmSync } = await import("node:fs");
    rmSync(broken.host, { recursive: true, force: true });
    const refused = await nativeFetch(`${brokenServer.url}/api/refresh`, {
      method: "POST",
      body: JSON.stringify({ units: [SITE] }),
    });
    expect(refused.status).toBe(502);
  } finally {
    await brokenServer.close();
    broken.dispose();
  }
  const failed = await history.run(["history", "budget", "--unit", SITE, "nothing"]);
  expect(failed.code).toBe(2);
  expect(history.requests().some((request) => request.op === "entries")).toBe(true);
});

test("a change whose suspects an export before 0.3.4 does not hold says the export predates them, rather than showing none", async () => {
  // Over the day before the newest steps, image-kib shows its earlier gradual move: a later
  // export holds its suspects, its span, and one before 0.3.4 does not.
  const earlier = {
    since: "2025-12-31T09:30:00Z",
    until: "2026-01-01T09:30:00Z",
    limit: 1000,
    search: "image-kib",
  };
  const [held] = (await createStaticSource({ documents }).list(earlier)).rows;
  expect(held?.suspects?.span).toBeDefined();
  const shown = render(<BudgetList rows={held ? [held] : []} />);
  expect(shown.querySelector(".obs-suspects-unavailable")).toBeNull();
  expect(shown.querySelector(".obs-row-desktop .obs-row-suspect")?.textContent).toContain(
    "Gradual, no single commit",
  );

  const source = createStaticSource({ documents: predating(documents) });
  const { rows } = await source.list(earlier);
  const row = rows[0] as BudgetRow;
  expect(row.change?.kind).toBe("gradual");
  expect(row.suspects).toBeUndefined();
  const container = render(<BudgetList rows={rows} />);
  const said = container.querySelector(".obs-row-desktop .obs-suspects-unavailable");
  expect(said?.firstChild?.textContent).toBe("Suspects not available");
  const hint = said?.querySelector("button") as HTMLButtonElement;
  expect(hint.getAttribute("aria-label")).toBe("About the suspects of image-kib");
  await act(async () => hint.focus());
  expect(container.querySelector("[role=tooltip]")?.textContent).toContain(
    "This export predates suspects for every change",
  );
  expect(container.querySelector(".obs-row-phone .obs-suspects-unavailable")).not.toBeNull();
  // A budget commits do not cause names none, and says nothing of it.
  const free = render(<BudgetList rows={[{ ...row, commit_related: false }]} />);
  expect(free.querySelector(".obs-suspects-unavailable")).toBeNull();
});
