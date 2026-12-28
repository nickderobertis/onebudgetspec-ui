// A consumer's icons in place of the library's arrows and steps, in every component that draws
// them, over the fixture's exported documents; with none given, the marks are the library's own.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { act, type ReactNode } from "react";
import {
  BudgetCards,
  BudgetDataProvider,
  BudgetExplorer,
  type BudgetIconProps,
  type BudgetIcons,
  BudgetList,
  type BudgetRow,
  BudgetTotals,
  ChangeBudgets,
  createStaticSource,
  type HistoryChange,
  type HistoryList,
  hrefOf,
  type StaticBudgetSource,
  WorseBadge,
} from "../src/index";
import { documentsOf, FixtureHistory, PULL, SITE, UNTIL } from "./fixtures/history";
import { render } from "./render";

setDefaultTimeout(60_000);

let source: StaticBudgetSource;
let list: HistoryList;
let change: HistoryChange;
beforeAll(async () => {
  const history = new FixtureHistory();
  const documents = documentsOf(history.export());
  history.dispose();
  source = createStaticSource(
    { documents },
    {
      groupBy: ({ unit, path, id }) => ({
        unit,
        label: unit,
        path,
        dimension: { id, label: `The ${id}` },
      }),
    },
  );
  list = await source.list({ since: "2026-01-02T06:00:00Z", until: UNTIL, limit: 1000 });
  change = await source.change({ unit: SITE, ...PULL });
});

/** The marks drawn beside words; a chart's popover alone draws the one beside a link. */
type Mark = Exclude<keyof BudgetIcons, "external">;

const Icon = ({ mark, tone }: BudgetIconProps & { mark: Mark }): ReactNode => (
  <i data-icon={mark} data-tone={tone} />
);
const ICONS: Required<Omit<BudgetIcons, "external">> = {
  worse: (props) => <Icon mark="worse" {...props} />,
  better: (props) => <Icon mark="better" {...props} />,
  stepUp: (props) => <Icon mark="stepUp" {...props} />,
  stepDown: (props) => <Icon mark="stepDown" {...props} />,
  stepFlat: (props) => <Icon mark="stepFlat" {...props} />,
};

const arrow = (tone: string, character: string) =>
  `<span class="obs-glyph obs-glyph-${tone}" aria-hidden="true">${character}</span>`;
const step = (tone: string, d: string) =>
  `<svg class="obs-step-glyph obs-mark obs-tone-${tone}" width="20" height="16" viewBox="0 0 20 16" aria-hidden="true" focusable="false"><path d="${d}"></path></svg>`;
const [UP, DOWN, FLAT] = ["M1 13 H7 L10 4 H19", "M1 4 H7 L10 13 H19", "M1 9 H19"];
/** The library's own marks, whole, by what each means. */
const OWN: Record<string, { mark: Mark; tone: string }> = {
  [arrow("worse", "▲")]: { mark: "worse", tone: "worse" },
  [arrow("better", "▼")]: { mark: "better", tone: "better" },
  [step("worse", UP)]: { mark: "stepUp", tone: "worse" },
  [step("better", UP)]: { mark: "stepUp", tone: "better" },
  [step("worse", DOWN)]: { mark: "stepDown", tone: "worse" },
  [step("better", DOWN)]: { mark: "stepDown", tone: "better" },
  [step("neutral", FLAT)]: { mark: "stepFlat", tone: "neutral" },
};

/** The library's own marks in `container`, in order; one drawn any other way fails. */
function ownMarks(container: Element) {
  return [...container.querySelectorAll(".obs-glyph, .obs-step-glyph")].map((mark) => {
    const known = OWN[mark.outerHTML];
    if (!known) throw new Error(`not a mark the library draws: ${mark.outerHTML}`);
    return known;
  });
}

/** The consumer's icons in `container`, in order, each hidden from assistive technology. */
function icons(container: Element) {
  return [...container.querySelectorAll<HTMLElement>("[data-icon]")].map((each) => {
    expect(each.closest('[aria-hidden="true"]')).not.toBeNull();
    return { mark: each.dataset.icon, tone: each.dataset.tone };
  });
}

/** The words `container` shows and the names it gives, without the library's arrows. */
const words = (container: Element) => ({
  text: container.textContent?.replace(/[▲▼]/g, ""),
  names: [...container.querySelectorAll("[aria-label], [title]")].map((each) => [
    each.getAttribute("aria-label"),
    each.getAttribute("title"),
  ]),
});

async function until(ready: () => unknown, what: string) {
  for (let tries = 0; tries < 500 && !ready(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (!ready()) throw new Error(`never ${what}`);
}

const within = (part: ReactNode) => (given: BudgetIcons | undefined) => (
  <BudgetDataProvider source={source} days={3650} autoRefresh={false} icons={given}>
    {part}
  </BudgetDataProvider>
);
const explorer = (given: BudgetIcons | undefined) => (
  <BudgetExplorer source={source} autoRefresh={false} {...(given ? { icons: given } : {})} />
);

/** Draw the same view without icons and with them, holding the two to the same words and names
 * and to a mark of the same meaning in each place; answers the marks. */
async function replaced(draw: (given: BudgetIcons | undefined) => ReactNode, ready: string) {
  const shown = async (given: BudgetIcons | undefined) => {
    const container = render(draw(given));
    await until(
      () => container.querySelector(ready) && !container.textContent?.includes("Loading"),
      `drew ${ready}`,
    );
    return container;
  };
  const plain = await shown(undefined);
  const iconed = await shown(ICONS);
  const marks = ownMarks(plain);
  expect(icons(plain)).toEqual([]);
  expect(icons(iconed)).toEqual(marks);
  expect(iconed.querySelector(".obs-step-glyph")).toBeNull();
  expect(iconed.textContent).not.toMatch(/[▲▼]/);
  expect(words(iconed)).toEqual(words(plain));
  return marks.map(({ mark }) => mark);
}

test("the totals, the badge and the cards draw the consumer's arrows beside the same words", async () => {
  expect(await replaced(within(<BudgetTotals totals={list.totals} />), ".obs-tile")).toEqual([
    "worse",
    "better",
  ]);
  expect(await replaced(within(<WorseBadge count={3} />), ".obs-worse-badge")).toEqual(["worse"]);
  const cards = await replaced(within(<BudgetCards unit={SITE} />), ".obs-budget-card");
  expect(new Set(cards)).toEqual(new Set<Mark>(["worse", "better"]));
});

/** The step a row's figure took, told from its verdict and the side its limit is on. */
function stepOf({ state, direction }: Pick<BudgetRow, "state" | "direction">): Mark {
  if (state !== "worse" && state !== "better") return "stepFlat";
  return (state === "worse") === (direction === "max") ? "stepUp" : "stepDown";
}

test("a phone's rows and a change's rows draw the consumer's step for the way each figure went", async () => {
  const kindOf = (row: BudgetRow) => `${stepOf(row)} ${row.state}`;
  const kinds = new Map(list.rows.map((row) => [kindOf(row), row]));
  // No figure of the fixture rose for the better, so one that fell for the worse stands for it.
  const fell = kinds.get("stepDown worse");
  if (!fell) throw new Error("the fixture holds no figure that fell for the worse");
  const rows: BudgetRow[] = [...kinds.values(), { ...fell, state: "better", id: "rose" }];
  expect(rows.map(kindOf)).toEqual(
    expect.arrayContaining(["stepUp worse", "stepUp better", "stepDown better", "stepFlat normal"]),
  );
  const listed = await replaced(within(<BudgetList rows={rows} />), ".obs-row-phone");
  expect(listed).toEqual(rows.map(stepOf));

  const changed = await replaced(within(<ChangeBudgets change={change} />), ".obs-change-row");
  expect(new Set(changed)).toEqual(new Set(change.rows.map(stepOf)));
});

test.each([
  ["overview", { page: "overview" }, ".obs-row-phone", ["worse", "better", "stepUp"]],
  [
    "budget",
    { page: "budget", unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" },
    ".obs-budget-headline",
    ["worse", "stepUp"],
  ],
  ["change", { page: "change", unit: SITE, ...PULL }, ".obs-change-row", ["worse", "stepFlat"]],
] as const)("the explorer's %s page draws the consumer's icons", async (_, route, ready, some) => {
  window.location.hash = hrefOf(route);
  const marks = await replaced(explorer, ready);
  for (const mark of some) expect(marks).toContain(mark);
});

test("a mark the consumer gives no icon for stays the library's", () => {
  const container = render(
    within(
      <>
        <BudgetTotals totals={list.totals} />
        <BudgetList rows={list.rows} />
      </>,
    )({ worse: ICONS.worse }),
  );
  expect(icons(container)).toEqual([{ mark: "worse", tone: "worse" }]);
  expect(ownMarks(container.querySelector("[data-total=better]") ?? container)).toEqual([
    { mark: "better", tone: "better" },
  ]);
  expect(container.querySelectorAll(".obs-step-glyph")).toHaveLength(list.rows.length);
});
