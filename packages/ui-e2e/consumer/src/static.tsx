// A consumer with its own design tokens and no stylesheet from the library, reading only the
// files `onebudgetspec history export` wrote, grouped by page and naming its units pages.

import { HistoryChart } from "@onebudgetspec/ui/charts";
import {
  BudgetDataProvider,
  type BudgetRow,
  createStaticSource,
  useBudgetStory,
} from "@onebudgetspec/ui/data";
import {
  BudgetList,
  BudgetTree,
  ChangeBudgets,
  ChangeSummary,
  CommitList,
  StepList,
} from "@onebudgetspec/ui/lists";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { byPage, ConsumerLink, commitExtra, PULL, SITE } from "./consumer";

const source = createStaticSource({ baseUrl: "./export" }, { groupBy: byPage });
// Journeys read the documents the page was given through the same source.
(window as unknown as { consumer: unknown }).consumer = { source };

const params = new URLSearchParams(window.location.search);
const story = {
  unit: params.get("unit") ?? "page/home",
  file: params.get("file") ?? "pages/home/budgets.yaml",
  id: params.get("id") ?? "lcp-ms",
};
const hrefFor = (row: BudgetRow) =>
  `?unit=${encodeURIComponent(row.unit)}&file=${encodeURIComponent(row.file)}&id=${encodeURIComponent(row.id)}`;

function Story(): ReactNode {
  const loaded = useBudgetStory(story);
  if (!loaded.data) return <p>{loaded.error?.message ?? "Loading"}</p>;
  return (
    <>
      <HistoryChart budget={loaded.data} classNames={{ point: "consumer-point" }} />
      <CommitList budget={loaded.data} classNames={{ item: "consumer-commit" }} />
      <StepList budget={loaded.data} />
    </>
  );
}

function App(): ReactNode {
  return (
    <BudgetDataProvider
      source={source}
      renderLink={ConsumerLink}
      renderCommitExtra={commitExtra}
      unitNoun="page"
      autoRefresh={false}
    >
      <h1>Page performance</h1>
      <section aria-label="Every page's budgets">
        <BudgetList
          query={{ limit: 100 }}
          hrefFor={hrefFor}
          className="consumer-list"
          classNames={{ row: "consumer-row", name: "consumer-name" }}
          label="Every page's budgets"
        />
      </section>
      <section aria-label="The docs page's folders">
        <BudgetTree
          unit="page/docs"
          title="Folders of the docs page"
          classNames={{ node: "consumer-node" }}
        />
      </section>
      <section aria-label="One budget">
        <Story />
      </section>
      <section aria-label="The pull request">
        <ChangeSummary query={{ unit: SITE, ...PULL }} />
        <ChangeBudgets
          query={{ unit: SITE, ...PULL, limit: 200 }}
          classNames={{ row: "consumer-row" }}
        />
      </section>
      <section aria-label="Another change">
        <ChangeSummary
          query={{ unit: SITE, ref: "pull/13", head: "1313131313131313131313131313131313131313" }}
        />
        <ChangeBudgets
          query={{ unit: SITE, ref: "pull/13", head: "1313131313131313131313131313131313131313" }}
        />
      </section>
    </BudgetDataProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
