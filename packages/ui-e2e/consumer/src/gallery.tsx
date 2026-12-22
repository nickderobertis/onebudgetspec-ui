// The browser journeys' page: the packed library's components with its shipped stylesheet,
// over the live API, the export, or documents a journey hands the page before it loads
// (`window.galleryDocuments`), such as real exported documents with a field onebudgetspec
// 0.3.3 never writes yet added on.
//
//   ?view=explorer&source=live|static[&group=page]   the whole experience
//   ?view=list&source=live|static                    totals, badges, a list and a tree
//   ?view=documents                                   components over handed documents
//   ?view=big                                         5,000 budgets, every source call counted
//   &theme=dark                                       the dark palette
import "@onebudgetspec/ui/styles.css";
import { HistoryChart } from "@onebudgetspec/ui/charts";
import {
  type Analysis,
  BudgetDataProvider,
  type BudgetDataSource,
  type BudgetRow,
  createHttpSource,
  createStaticSource,
  type HistoryBudget,
  type HistoryChange,
  type HistoryIndex,
  useBudgetList,
  useBudgetWindow,
} from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";
import {
  AnalysisSettings,
  BudgetList,
  BudgetTotals,
  BudgetTree,
  ChangeBudgets,
  ChangeSummary,
  CommitList,
  StepList,
  WindowPicker,
  WorseBadge,
} from "@onebudgetspec/ui/lists";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { byPage } from "./consumer";

interface Handed {
  analyses?: Analysis[];
  budget?: HistoryBudget;
  change?: HistoryChange;
  rows?: BudgetRow[];
}

const globals = window as unknown as {
  galleryDocuments?: Handed;
  galleryCalls?: { method: string; query: unknown }[];
};
const params = new URLSearchParams(window.location.search);
const view = params.get("view") ?? "list";
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");

function sourceOf(): BudgetDataSource {
  if (params.get("source") === "live") return createHttpSource({ baseUrl: "/api" });
  return createStaticSource(
    { baseUrl: "./export" },
    params.get("group") === "page" ? { groupBy: byPage } : {},
  );
}

function UnitBadges(): ReactNode {
  const list = useBudgetList({ limit: 1 });
  if (!list.data) return null;
  return (
    <ul aria-label="Units" className="gallery-units">
      {list.data.units.map((unit) => (
        <li key={unit.unit} data-unit={unit.unit}>
          {unit.label} <WorseBadge count={unit.totals.worse} />
        </li>
      ))}
    </ul>
  );
}

function ListView(): ReactNode {
  const { days, setDays } = useBudgetWindow();
  const totals = useBudgetList({ limit: 1 });
  return (
    <section className="obs-root" aria-label="Gallery">
      <WindowPicker days={days} onChange={setDays} />
      {totals.data ? (
        <span className="gallery-all-badge">
          All <WorseBadge count={totals.data.totals.worse} />
        </span>
      ) : null}
      <UnitBadges />
      {totals.data ? <BudgetTotals totals={totals.data.totals} /> : null}
      <BudgetList query={{ limit: 200 }} label="Every budget" maxRendered={500} />
      <BudgetList query={{ state: ["worse"], limit: 200 }} label="Worse budgets" />
      <BudgetTree unit="example.test/acme/site" title="Folders of the site" />
    </section>
  );
}

function DocumentsView(): ReactNode {
  const handed = globals.galleryDocuments ?? {};
  return (
    <section className="obs-root" aria-label="Gallery">
      {handed.analyses?.map((analysis, at) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the handed sets never reorder
          key={at}
          data-analysis={at}
        >
          <AnalysisSettings analysis={analysis} of={`set ${at}`} />
        </div>
      ))}
      {handed.budget ? (
        <div className="gallery-budget">
          <HistoryChart budget={handed.budget} />
          <CommitList budget={handed.budget} />
          <StepList budget={handed.budget} />
        </div>
      ) : null}
      {handed.change ? (
        <div className="gallery-change">
          <ChangeSummary change={handed.change} />
          <ChangeBudgets change={handed.change} />
        </div>
      ) : null}
      {handed.rows ? <BudgetList rows={handed.rows} label="Handed budgets" /> : null}
    </section>
  );
}

/** 5,000 budgets: the export's index with every row repeated under new ids, held in memory,
 * and every question the components ask counted. */
function bigSource(index: HistoryIndex): BudgetDataSource {
  const template = index.rows.filter((row) => row.state !== "unmeasured");
  const rows = Array.from({ length: 5000 }, (_, at) => {
    const from = template[at % template.length] as (typeof template)[number];
    const folder = `area-${String(at % 20).padStart(2, "0")}/part-${String(at % 7)}`;
    return {
      ...from,
      id: `budget-${String(at).padStart(4, "0")}`,
      file: `${folder}/budgets.yaml`,
      path: folder.split("/"),
      unit: index.units[0]?.unit ?? from.unit,
    };
  });
  // The synthesized index in place of the export's; each row's story is still the export's own
  // file of the budget it repeats, read over the network as any page reads it.
  const synthesized = JSON.stringify({ ...index, rows, removed: [], exported_changes: [] });
  const inner = createStaticSource({
    baseUrl: "./export",
    fetch: (url, init) =>
      url.endsWith("/index.json")
        ? Promise.resolve(
            new Response(synthesized, { headers: { "content-type": "application/json" } }),
          )
        : fetch(url, init),
  });
  globals.galleryCalls = [];
  const counted =
    <K extends "list" | "tree">(method: K) =>
    (query: Parameters<BudgetDataSource[K]>[0]) => {
      globals.galleryCalls?.push({ method, query });
      return (inner[method] as (q: typeof query) => ReturnType<BudgetDataSource[K]>)(query);
    };
  return {
    list: counted("list"),
    tree: counted("tree"),
    budget: (q) => inner.budget(q),
    shifts: (q) => inner.shifts(q),
    change: (q) => inner.change(q),
  };
}

function BigView({ source, unit }: { source: BudgetDataSource; unit: string }): ReactNode {
  const [search, setSearch] = useState("");
  const [path, setPath] = useState<string | undefined>(undefined);
  return (
    <BudgetDataProvider source={source} autoRefresh={false}>
      <section className="obs-root" aria-label="Gallery">
        <label>
          Search <input value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <BudgetTree unit={unit} onSelect={setPath} title="Folders of 5,000 budgets" />
        <BudgetList
          query={{ limit: 50, ...(search ? { search } : {}), ...(path ? { path } : {}) }}
          label="5,000 budgets"
          maxRendered={100}
        />
      </section>
    </BudgetDataProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  const app = createRoot(root);
  if (view === "explorer") {
    app.render(
      <BudgetExplorer
        source={sourceOf()}
        unitNoun={params.get("group") === "page" ? "page" : "repository"}
        title="Gallery explorer"
      />,
    );
  } else if (view === "documents") {
    app.render(
      <BudgetDataProvider source={sourceOf()} autoRefresh={false}>
        <DocumentsView />
      </BudgetDataProvider>,
    );
  } else if (view === "big") {
    fetch("./export/index.json")
      .then((response) => response.json() as Promise<HistoryIndex>)
      .then((index) =>
        app.render(<BigView source={bigSource(index)} unit={index.units[0]?.unit ?? ""} />),
      );
  } else {
    app.render(
      <BudgetDataProvider source={sourceOf()} autoRefresh={false}>
        <ListView />
      </BudgetDataProvider>,
    );
  }
}
