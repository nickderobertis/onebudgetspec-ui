# @onebudgetspec/ui

React components for [onebudgetspec](https://github.com/nickderobertis/onebudgetspec) budget
history: take one component, the sort alone, or the whole experience, over live or exported
data. Every document type comes from `@onebudgetspec/sdk`.

```sh
npm install @onebudgetspec/ui react react-dom
```

## The whole experience

```tsx
import "@onebudgetspec/ui/styles.css";
import { createHttpSource, createStaticSource } from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";

// Live, from an onebudgetspec-ui server's API…
<BudgetExplorer source={createHttpSource({ baseUrl: "/api" })} />;
// …or from what `onebudgetspec-ui export --out site` wrote, read with GET alone.
<BudgetExplorer source={createStaticSource({ baseUrl: "./site" })} />;
```

Over a source with `refresh`, newer results are looked for when a page opens, when a person
returns more than ten minutes after the last look, and when they ask; never on a timer.
`autoRefresh={false}` leaves only the person's request and your own `useBudgetRefresh().refresh`.

A source of your own implements `BudgetDataSource`. Each question's last argument may carry a
`signal`, aborted once nobody waits for the answer; honouring it answers the next page sooner.

## Entry points

| Import              | Exports                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@onebudgetspec/ui` | everything below                                                                                                                                                                                                         |
| `/data`             | `createHttpSource`, `createStaticSource`, `BudgetDataProvider` and its hooks                                                                                                                                             |
| `/sort`             | `compareBudgets`, `sortBudgets`, `DEFAULT_SORT`, `SortControl`                                                                                                                                                           |
| `/charts`           | `RangeStrip`, `TrendSpark`, `HistoryChart`, `ShiftTimeline`                                                                                                                                                              |
| `/lists`            | `BudgetList`, `BudgetTree`, `BudgetTotals`, `CommitList`, `StepList`, `ChangeSummary`, `ChangeBudgets`, `WorseBadge`, `WindowPicker`, `DimensionSummaries`, `BudgetCards`, `AnalysisSettings`, `UnavailableMark`, `Hint` |
| `/explorer`         | `BudgetExplorer`                                                                                                                                                                                                         |

`sortBudgets(rows)` gives `onebudgetspec history list`'s rank, the biggest change against its
own noise first; `sortBudgets(rows, "name")` gives `--sort name`. `compareBudgets(sort)` orders
any rows of your own that carry `unit`, `file`, `id` and `change`.

## Your units and dimensions

`createStaticSource(input, { groupBy })` regroups an export, so pages, nodes or anything else
can be the unit: `groupBy(row) => { unit, label, path, dimension? }`. Components say "unit"; name
it with `unitNoun`. A `dimension` says what the budget measures, the same in every unit:

```tsx
import "@onebudgetspec/ui/styles.css";
import { BudgetDataProvider, createStaticSource, type GroupBy } from "@onebudgetspec/ui/data";
import { BudgetCards, DimensionSummaries } from "@onebudgetspec/ui/lists";

const MEASURES: Record<string, string> = { "lcp-ms": "Largest paint", "js-kib": "Script size" };

// pages/home/budgets.yaml becomes the page "home".
const groupBy: GroupBy = (row) => {
  const page = row.path[1] ?? "every page";
  const label = MEASURES[row.id];
  const dimension = label ? { id: row.id, label } : undefined;
  return { unit: page, label: page, path: [], ...(dimension ? { dimension } : {}) };
};
const source = createStaticSource({ baseUrl: "/history" }, { groupBy });

<BudgetDataProvider source={source} unitNoun="page">
  <DimensionSummaries worst={3} hrefFor={({ unit }) => `/pages/${unit}`} />
  <BudgetCards unit="home" />
</BudgetDataProvider>;
```

`DimensionSummaries` shows each dimension's median across units and its `worst` units, 3 unless
you say, over every unit or those `unit` names. Worst follows the budget's direction, and a unit
counts once, by its worst budget; figures of another measure unit or direction are summarised
apart. Without `hrefFor` the names are plain text. `BudgetCards` shows one unit's budgets that
name a dimension, a card each, which opens that budget's history below. `BudgetList` and
`HistoryChart` show the dimension's label in place of the id, which stays in a tooltip.

Dimensions stand in the order they first appear in the source. `dimensionOrder` on
`BudgetDataProvider`, a list of dimension ids such as `["lcp-ms", "js-kib"]`, puts those first in
both components and in `useBudgetDimensions`, and the rest after them. It moves the elements
themselves, so reading and keyboard order follow what is on screen.

`source.dimensions({ unit, worst, days })` and `useBudgetDimensions` give the same summaries as
data, from the export's `index.json` alone when no result is newer than the window's end. A
source of your own may implement `dimensions`; without it `DimensionSummaries` says it is
unavailable and everything else works.

## Your look

Every colour, radius, font and spacing is an `--obs-` custom property whose default is
onepipeline-ui's design system; set any on an ancestor, and `.dark` on an ancestor selects the
dark palette. Every component takes `className` and per-part `classNames`; `renderLink` draws
every link with your own component and `renderCommitExtra(commit)` adds to each commit's row.
`icons` draws the library's own marks with your icon components: `worse` and `better` in place of
the arrows, and `stepUp`, `stepDown` and `stepFlat` in place of the steps. A mark you leave out
stays the library's.

```tsx
<BudgetDataProvider source={source} icons={{ worse: ArrowUp, better: ArrowDown }}>
```

`BudgetExplorer` takes `icons` too. Each icon is given its `tone` (`worse`, `better` or `neutral`),
inherits that verdict's colour as `currentColor`, and is hidden from assistive technology, as the
words beside it say the same. Without the stylesheet, components render on a server and in your own styles alone.
