// The history chart's cursor and popover by keyboard, touch and pointer, over the fixture's
// exported documents. Where labels land on a screen is the browser suite's; the document here
// has no layout.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { HistoryChart } from "../src/charts/history-chart";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetPoint, HistoryBudget } from "../src/data/types";
import { formatTime } from "../src/shared/format";
import { documentsOf, FixtureHistory, indexOf, SITE } from "./fixtures/history";
import { render } from "./render";

let history: FixtureHistory;
let documents: Record<string, unknown>;

beforeAll(() => {
  history = new FixtureHistory();
  documents = documentsOf(history.export());
});
afterAll(() => history.dispose());

function story(id: string): HistoryBudget {
  const row = indexOf(documents).rows.find((each) => each.id === id && each.unit === SITE);
  // The released command line wrote this document, whose kind its path under the export names.
  return documents[`budgets/${row?.key}.json`] as HistoryBudget;
}

const send = (target: EventTarget | null | undefined, event: Event) =>
  act(async () => {
    if (!target) throw new Error(`nothing to send ${event.type} to`);
    target.dispatchEvent(event);
  });
const press = (target: EventTarget | null, key: string, held: KeyboardEventInit = {}) =>
  send(target, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }));

const sliderOf = (chart: HTMLElement) => chart.querySelector<HTMLElement>("[role=slider]");
const popoverOf = (chart: HTMLElement) => chart.querySelector<HTMLElement>("[role=dialog]");
/** The measurement the cursor stands on, by its time. */
const at = (chart: HTMLElement) =>
  chart.querySelector("[data-part=cursor]")?.getAttribute("data-at");

/** Points at the `index`th measurement's own dot as a mouse or a finger does. */
async function choose(chart: HTMLElement, index: number, pointerType: "mouse" | "touch") {
  const dot = chart.querySelectorAll("[data-part=point] circle")[index];
  let [clientX, clientY] = [Number(dot?.getAttribute("cx")), Number(dot?.getAttribute("cy"))];
  // The document has no layout, so a dot's place is its own and that of each group round it.
  for (let group = dot?.parentElement; group; group = group.parentElement) {
    const [, x, y] =
      /translate\(([\d.]+), ([\d.]+)\)/.exec(group.getAttribute("transform") ?? "") ?? [];
    clientX += Number(x ?? 0);
    clientY += Number(y ?? 0);
  }
  const place = { bubbles: true, clientX, clientY, pointerType };
  if (pointerType === "mouse") await send(dot, new PointerEvent("pointermove", place));
  await send(dot, new PointerEvent("pointerdown", place));
  await send(dot, new MouseEvent("click", { bubbles: true, clientX, clientY, detail: 1 }));
}

test("the keyboard walks the cursor along the measurements, opens one's commit and gets its focus back", async () => {
  const budget = story("lcp-ms");
  const times = budget.points.map((point) => point.measured_at);
  const chart = render(<HistoryChart budget={budget} />);
  const slider = sliderOf(chart);
  await act(async () => slider?.focus());
  expect(at(chart)).toBe(times.at(-1));

  await press(slider, "ArrowLeft");
  expect(at(chart)).toBe(times.at(-2));
  await press(slider, "ArrowRight");
  await press(slider, "ArrowRight");
  expect(at(chart)).toBe(times.at(-1));
  await press(slider, "Home");
  expect(at(chart)).toBe(times[0]);
  // A browser's own shortcut, and a key the chart has no use for, are left alone.
  await press(slider, "ArrowRight", { altKey: true });
  await press(slider, "a");
  expect(at(chart)).toBe(times[0]);

  await press(slider, "Enter");
  expect(popoverOf(chart)?.textContent).toContain(budget.points[0]?.commit?.summary ?? "none");
  expect(document.activeElement).toBe(popoverOf(chart));
  await press(document, "Escape");
  expect(popoverOf(chart)).toBeNull();
  expect(document.activeElement).toBe(slider);
  expect(at(chart)).toBe(times[0]);
  await press(slider, " ");
  expect(popoverOf(chart)?.textContent).toContain(budget.points[0]?.commit?.summary ?? "none");
  await press(document, "Escape");

  // Leaving the chart rests the cursor on the latest again.
  await act(async () => slider?.blur());
  expect(at(chart)).toBe(times.at(-1));
});

test("a tap keeps the cursor after its popover closes, and a mouse gives it back on leaving", async () => {
  const budget = story("lcp-ms");
  const times = budget.points.map((point) => point.measured_at);
  const chart = render(<HistoryChart budget={budget} />);
  const leave = (pointerType: string) =>
    // React hears a pointer leave as one going out to somewhere else.
    send(
      chart.querySelector(".obs-chart-drawing"),
      new PointerEvent("pointerout", { bubbles: true, pointerType, relatedTarget: document.body }),
    );

  await choose(chart, 3, "touch");
  expect(at(chart)).toBe(times[3]);
  // A press inside the popover is a reader's own; one outside closes it.
  await send(popoverOf(chart), new PointerEvent("pointerdown", { bubbles: true }));
  expect(popoverOf(chart)).not.toBeNull();
  await send(document.body, new PointerEvent("pointerdown", { bubbles: true }));
  expect(popoverOf(chart)).toBeNull();
  await leave("touch");
  expect(at(chart)).toBe(times[3]);

  await choose(chart, 8, "mouse");
  expect(popoverOf(chart)?.textContent).toContain(budget.points[8]?.commit?.summary ?? "none");
  await send(document.body, new PointerEvent("pointerdown", { bubbles: true }));
  expect(at(chart)).toBe(times[8]);
  await leave("mouse");
  expect(at(chart)).toBe(times.at(-1));
});

test("the hash on the time axis opens and closes its commit, with what the consumer adds", async () => {
  const budget = story("lcp-ms");
  const chart = render(
    <BudgetDataProvider
      source={createStaticSource({ documents })}
      autoRefresh={false}
      renderCommitExtra={(commit) => `Also ${commit.sha}`}
    >
      <HistoryChart budget={budget} />
    </BudgetDataProvider>,
  );
  const hash = chart.querySelector<HTMLElement>("[data-cursor-label=time] button");
  await act(async () => hash?.click());
  expect(popoverOf(chart)?.textContent).toContain(`Also ${budget.points.at(-1)?.commit?.sha}`);
  await act(async () => hash?.click());
  expect(popoverOf(chart)).toBeNull();
});

test("a measurement with no commit opens its own time alone, and one with no address or title shows its hash", async () => {
  const budget = story("lcp-ms");
  const [first, second, third] = budget.points;
  if (!first?.commit || !second?.commit || !third?.commit)
    throw new Error("the fixture's first points lost theirs");
  const { url: _, ...unaddressed } = second.commit;
  const points: BudgetPoint[] = [
    { ...first, commit: null },
    { ...second, commit: unaddressed },
    { ...third, commit: { ...third.commit, summary: "" } },
    ...budget.points.slice(3),
  ];
  const chart = render(<HistoryChart budget={{ ...budget, points }} />);
  await choose(chart, 0, "touch");
  expect(popoverOf(chart)?.textContent).toBe(`Measured ${formatTime(first.measured_at)}`);
  await choose(chart, 1, "touch");
  expect(popoverOf(chart)?.textContent).toContain(second.commit.summary);
  expect(popoverOf(chart)?.querySelector("a, svg")).toBeNull();
  await choose(chart, 2, "touch");
  expect(popoverOf(chart)?.querySelector("a")?.textContent).toBe(third.commit.sha.slice(0, 7));
});

test("a suspected commit's mark opens by keyboard, and closes with the window that held it", async () => {
  const budget = story("gap-up-ms");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HistoryChart budget={budget} />));
    const mark = container.querySelector("[data-part=range]")?.closest("[role=button]") ?? null;
    await press(mark, "a");
    expect(popoverOf(container)).toBeNull();
    const suspect = budget.row.suspects?.commits.at(-1);
    for (const key of ["Enter", " "]) {
      await press(mark, key);
      expect(popoverOf(container)?.textContent).toContain(suspect?.summary ?? "no suspect");
      if (key === "Enter") await press(document, "Escape");
    }
    await act(async () => root.render(<HistoryChart budget={story("lcp-ms")} />));
    expect(popoverOf(container)).toBeNull();
    expect(at(container)).toBe(story("lcp-ms").points.at(-1)?.measured_at);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
