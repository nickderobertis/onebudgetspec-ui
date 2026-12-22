// The library's default look, with the shipped stylesheet and nothing overridden, beside
// reference elements drawn with onepipeline-ui's own tokens and fonts, so a journey can hold
// the two equal in dark and in light.
import "@onebudgetspec/ui/styles.css";
import { BudgetUiRoot } from "@onebudgetspec/ui";
import { HistoryChart, RangeStrip } from "@onebudgetspec/ui/charts";
import {
  BudgetDataProvider,
  type BudgetRow,
  createStaticSource,
  useBudgetList,
  useBudgetStory,
} from "@onebudgetspec/ui/data";
import {
  BudgetList,
  BudgetTotals,
  BudgetTree,
  CommitList,
  Hint,
  StepList,
  WorseBadge,
} from "@onebudgetspec/ui/lists";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

const SITE = "example.test/acme/site";
const source = createStaticSource({ baseUrl: "./export" });
const hrefFor = (row: BudgetRow) => `#${row.unit}/${row.file}/${row.id}`;

/** onepipeline-ui's dag-ui font stacks, which it sets over the design system's. */
const SANS =
  'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

function Reference(): ReactNode {
  return (
    <div data-reference="" style={{ background: "var(--background)", padding: 8 }}>
      <div data-ref="page" style={{ background: "var(--background)" }} />
      <div
        data-ref="card"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius)",
          color: "var(--card-foreground)",
          padding: 8,
        }}
      >
        <span data-ref="text" style={{ color: "var(--foreground)", fontFamily: SANS }}>
          Reference text
        </span>{" "}
        <span data-ref="quiet" style={{ color: "var(--muted-foreground)" }}>
          Reference quiet text
        </span>{" "}
        <a data-ref="link" href="#reference" style={{ color: "var(--primary)" }}>
          Reference link
        </a>{" "}
        <button data-ref="focus" type="button">
          Reference focus
        </button>{" "}
        <span data-ref="worse" style={{ color: "var(--destructive)" }}>
          ▲
        </span>{" "}
        <span data-ref="better" style={{ color: "var(--success)" }}>
          ▼
        </span>{" "}
        <span data-ref="mono" style={{ fontFamily: MONO }}>
          abc1234
        </span>
      </div>
    </div>
  );
}

function Library(): ReactNode {
  const list = useBudgetList({ limit: 1 });
  const worse = useBudgetList({ state: ["worse"], limit: 1 });
  const story = useBudgetStory({ unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" });
  const worstRow = worse.data?.rows[0];
  return (
    <BudgetUiRoot label="Default look">
      {list.data ? <BudgetTotals totals={list.data.totals} /> : null}
      <p>
        Worse now <WorseBadge count={list.data?.totals.worse ?? 0} />{" "}
        <Hint label="About the default look">The library with nothing overridden.</Hint>
      </p>
      {worstRow ? <RangeStrip row={worstRow} /> : null}
      <BudgetList query={{ limit: 10 }} hrefFor={hrefFor} label="Budgets" />
      <BudgetTree unit={SITE} title="Folders" />
      {story.data ? (
        <>
          <HistoryChart budget={story.data} />
          <StepList budget={story.data} />
          <CommitList budget={story.data} limit={5} />
        </>
      ) : null}
    </BudgetUiRoot>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <main>
        <h1>Default look</h1>
        <Reference />
        <Library />
      </main>
    </BudgetDataProvider>,
  );
}
