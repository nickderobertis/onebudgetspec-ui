// A consumer whose budget ids are generated: it groups them into pages and says what each one
// measures, then embeds the library's views of that.
//
//   ?view=summaries[&worst=&unit=][&links=no]   each dimension's median and worst pages
//   ?view=list[&unit=]                           the reading pages' budgets as rows, or those of each unit
//     [&card=]                                   the same list in a card that percent of the page wide
//   ?view=chart&unit=&file=&id=                  one budget's history alone
//   ?view=cards[&label=]                         one unit's figures as cards
//   &source=own|none|failing|wordy   a source answering for itself, without summaries, refusing,
//                              or whose commits have summaries of a sentence
//   &order=                    a dimension's id, once for each the consumer puts first
//   &names=no|each             the same pages, no budget naming a dimension, or every one its own
//   &count=                    the first that many of the budgets and dimensions alone
//   &brand=yes                 the consumer's own card colour
//   &theme=dark                the dark palette
import "@onebudgetspec/ui/styles.css";
import { HistoryChart } from "@onebudgetspec/ui/charts";
import {
  BudgetDataProvider,
  type BudgetDataSource,
  createStaticSource,
  type Dimension,
  type GroupBy,
  type HistoryList,
  type StaticBudgetSource,
  useBudgetStory,
  useBudgetWindow,
} from "@onebudgetspec/ui/data";
import { BudgetCards, BudgetList, DimensionSummaries, WindowPicker } from "@onebudgetspec/ui/lists";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ConsumerLink } from "./consumer";

declare global {
  interface Window {
    /** This page's own source, for the journeys that drive it (support/dimensions.ts). */
    dimensionsPage: { source: StaticBudgetSource };
  }
}

const params = new URLSearchParams(window.location.search);
const VIEWS = ["summaries", "list", "chart", "cards"] as const;
const asked = params.get("view") ?? "summaries";
const view = VIEWS.find((each) => each === asked);
if (!view) throw new Error(`no view ${asked}: give one of ${VIEWS.join(", ")}`);
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");

const PAINT = { id: "paint", label: "Largest paint" };
const DELAY = { id: "delay", label: "Interaction delay" };
const SIZE = { id: "size", label: "Download size" };
const SCRIPT = { id: "script", label: "Script time" };

const MEASURES: Readonly<Record<string, Dimension>> = {
  "lcp-ms": PAINT,
  "first-contentful-paint-ms": PAINT,
  "gap-up-ms": DELAY,
  "gap-down-ms": DELAY,
  "tbt-ms": DELAY,
  "checkout-ms": DELAY,
  "frame-rate": { id: "smoothness", label: "Smoothness" },
  "image-kib": SIZE,
  "bundle-kib": SIZE,
  "heap-mib": SIZE,
  requests: { id: "calls", label: "Calls" },
  "broken-ms": SCRIPT,
  "dashboard-ms": SCRIPT,
};

function pageOf(path: readonly string[]): { unit: string; label: string } {
  const page = path[0] === "pages" ? path[1] : undefined;
  if (page === "blog" || page === "docs") return { unit: "page/reading", label: "Reading pages" };
  if (page) return { unit: `page/${page}`, label: `${page} page` };
  return { unit: "shared", label: "Every page" };
}

const byMeasure: GroupBy = (row) => {
  const names = params.get("names");
  const own = { id: row.id, label: `The ${row.id}` };
  const dimension = names === "no" ? undefined : names === "each" ? own : MEASURES[row.id];
  return { ...pageOf(row.path), path: row.path, ...(dimension ? { dimension } : {}) };
};

const exported = createStaticSource({ baseUrl: "./export" }, { groupBy: byMeasure });

/** `list`, each commit it suspects summarised in a sentence, where the export's say two words. */
function wordy(list: HistoryList): HistoryList {
  const rows = list.rows.map((row) => {
    if (!row.suspects) return row;
    const commits = row.suspects.commits.map((commit) => ({
      ...commit,
      summary: `${commit.summary}: load the account menu only once a reader opens it`,
    }));
    return { ...row, suspects: { ...row.suspects, commits } };
  });
  return { ...list, rows };
}

/** `exported`, answering with its first `count` rows and dimensions alone. */
function first(count: number): BudgetDataSource {
  return {
    ...exported,
    list: async (query, options) => {
      const { next_cursor: _, ...list } = await exported.list(query, options);
      return { ...list, rows: list.rows.slice(0, count) };
    },
    dimensions: async (query) => (await exported.dimensions(query)).slice(0, count),
  };
}

function sourceOf(): BudgetDataSource {
  const count = params.get("count");
  if (count !== null) {
    if (!/^[1-9]\d{0,2}$/.test(count)) throw new Error(`count is 1 to 999, not ${count}`);
    return first(Number(count));
  }
  const { dimensions: _, ...without } = exported;
  const refused = () => Promise.reject(new Error("The budget host is down."));
  switch (params.get("source")) {
    case "none":
      return without;
    case "failing":
      return { ...exported, list: refused, dimensions: refused };
    case "wordy":
      return {
        ...exported,
        list: async (query, options) => wordy(await exported.list(query, options)),
      };
    case "own":
      return {
        ...without,
        dimensions: async ({ days = 0 }) => [
          {
            dimension: PAINT,
            measure_unit: "ms",
            direction: "max",
            measured: 1,
            median: days,
            worst: [],
          },
        ],
      };
    default:
      return exported;
  }
}

// Journeys hold what is drawn to what the same source answers.
window.dimensionsPage = { source: exported };

function Chart(): ReactNode {
  const story = useBudgetStory({
    unit: params.get("unit") ?? "",
    file: params.get("file") ?? "",
    id: params.get("id") ?? "",
  });
  if (!story.data) return <p>{story.error?.message ?? "Loading"}</p>;
  return <HistoryChart budget={story.data} />;
}

/** The percent of the page `card` asks the list's card to take; none where it asks for no card. */
function cardWidth(): number | undefined {
  const asked = params.get("card");
  if (asked === null) return undefined;
  const percent = Number(asked);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new Error(`no card ${asked} percent wide: give a whole number from 1 to 100`);
  }
  return percent;
}
const card = cardWidth();

function Card({ children }: { children: ReactNode }): ReactNode {
  if (card === undefined) return children;
  return (
    <section className="obs-card" aria-label="Card" style={{ width: `${card}%` }}>
      {children}
    </section>
  );
}

function View(): ReactNode {
  const { days, setDays } = useBudgetWindow();
  const worst = params.get("worst");
  const unit = params.getAll("unit");
  const label = params.get("label");
  return (
    <main className="obs-root">
      <h1>Page performance</h1>
      <WindowPicker days={days} onChange={setDays} />
      {view === "summaries" ? (
        <DimensionSummaries
          {...(worst ? { worst: Number(worst) } : {})}
          unit={unit}
          hrefFor={params.get("links") === "no" ? undefined : (at) => `#/${at.unit}`}
        />
      ) : null}
      {view === "list" ? (
        <Card>
          <BudgetList
            query={{ unit: unit.length > 0 ? unit : ["page/reading"], limit: 200 }}
            label={unit.length > 0 ? "Budgets" : "Reading budgets"}
          />
        </Card>
      ) : null}
      {view === "chart" ? <Chart /> : null}
      {view === "cards" ? <BudgetCards unit="page/reading" {...(label ? { label } : {})} /> : null}
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  root.style.setProperty("--obs-color-page", "var(--brand-paper)");
  if (params.get("brand") === "yes") {
    root.style.setProperty("--obs-color-surface", "rgb(255, 243, 205)");
  }
  createRoot(root).render(
    <BudgetDataProvider
      source={sourceOf()}
      autoRefresh={false}
      unitNoun="page"
      dimensionOrder={params.has("order") ? params.getAll("order") : undefined}
      renderLink={ConsumerLink}
    >
      <View />
    </BudgetDataProvider>,
  );
}
