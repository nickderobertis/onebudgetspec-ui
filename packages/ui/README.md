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
// …or from what `onebudgetspec history export --out site` wrote, read with GET alone.
<BudgetExplorer source={createStaticSource({ baseUrl: "./site" })} />;
```

Over a source with `refresh`, newer results are looked for when a page opens, when a person
returns more than ten minutes after the last look, and when they ask; never on a timer.
`autoRefresh={false}` leaves only the person's request and your own `useBudgetRefresh().refresh`.

A source of your own implements `BudgetDataSource`. Each question's last argument may carry a
`signal`, aborted once nobody waits for the answer; honouring it answers the next page sooner.

## Entry points

| Import              | Exports                                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@onebudgetspec/ui` | everything below                                                                                                                                                                    |
| `/data`             | `createHttpSource`, `createStaticSource`, `BudgetDataProvider` and its hooks                                                                                                        |
| `/sort`             | `compareBudgets`, `sortBudgets`, `DEFAULT_SORT`, `SortControl`                                                                                                                      |
| `/charts`           | `RangeStrip`, `TrendSpark`, `HistoryChart`, `ShiftTimeline`                                                                                                                         |
| `/lists`            | `BudgetList`, `BudgetTree`, `BudgetTotals`, `CommitList`, `StepList`, `ChangeSummary`, `ChangeBudgets`, `WorseBadge`, `WindowPicker`, `AnalysisSettings`, `UnavailableMark`, `Hint` |
| `/explorer`         | `BudgetExplorer`                                                                                                                                                                    |

`sortBudgets(rows)` gives `onebudgetspec history list`'s rank, the biggest change against its
own noise first; `sortBudgets(rows, "name")` gives `--sort name`. `compareBudgets(sort)` orders
any rows of your own that carry `unit`, `file`, `id` and `change`.

## Your grouping and your look

`createStaticSource(input, { groupBy })` regroups an export, so pages, nodes or anything else
can be the unit: `groupBy(row) => { unit, label, path }`. Components say "unit"; name it with
`unitNoun`.

Every colour, radius, font and spacing is an `--obs-` custom property whose default is
onepipeline-ui's design system; set any on an ancestor, and `.dark` on an ancestor selects the
dark palette. Every component takes `className` and per-part `classNames`; `renderLink` draws
every link with your own component and `renderCommitExtra(commit)` adds to each commit's row.
Without the stylesheet, components render on a server and in your own styles alone.
