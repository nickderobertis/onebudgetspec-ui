// A consumer whose design system draws every icon: its own set in place of the library's arrows
// and steps, in each component that draws them.
//
//   ?view=parts|explorer   the components one by one, or the whole experience
//   &icons=no              the same view with the library's own marks
import "@onebudgetspec/ui/styles.css";
import type { BudgetIconProps, BudgetIcons } from "@onebudgetspec/ui";
import {
  BudgetDataProvider,
  createStaticSource,
  type GroupBy,
  useBudgetList,
} from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";
import {
  BudgetCards,
  BudgetList,
  BudgetTotals,
  ChangeBudgets,
  ChangeSummary,
  WorseBadge,
} from "@onebudgetspec/ui/lists";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { PULL, SITE } from "./consumer";

const params = new URLSearchParams(window.location.search);

const PATHS: Record<keyof BudgetIcons, string> = {
  worse: "M12 19V5M5 12l7-7 7 7",
  better: "M12 5v14M5 12l7 7 7-7",
  stepUp: "M3 17l6-6 4 4 8-8",
  stepDown: "M3 7l6 6 4-4 8 8",
  stepFlat: "M5 12h14",
  external: "M7 17L17 7M8 7h9v9",
};

/** An icon of the consumer's set: one stroked path on its 24-unit grid. */
function Icon({ name, tone }: BudgetIconProps & { name: keyof BudgetIcons }): ReactNode {
  return (
    <svg
      data-icon={name}
      data-tone={tone}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
const ICONS: BudgetIcons = {
  worse: (props) => <Icon name="worse" {...props} />,
  better: (props) => <Icon name="better" {...props} />,
  stepUp: (props) => <Icon name="stepUp" {...props} />,
  stepDown: (props) => <Icon name="stepDown" {...props} />,
  stepFlat: (props) => <Icon name="stepFlat" {...props} />,
  external: <Icon name="external" tone="neutral" />,
};
const icons = params.get("icons") === "no" ? undefined : ICONS;

/** Every budget measures something of its own, so each has a card. */
const byId: GroupBy = ({ unit, path, id }) => ({
  unit,
  label: unit,
  path,
  dimension: { id, label: `The ${id}` },
});
const source = createStaticSource({ baseUrl: "./export" }, { groupBy: byId });

function Parts(): ReactNode {
  const list = useBudgetList({ limit: 1 });
  const change = { unit: SITE, ...PULL };
  if (!list.data) return <p>{list.error?.message ?? "Loading"}</p>;
  return (
    <main className="obs-root">
      <h1>Budgets in our own icons</h1>
      <section aria-label="Totals">
        <BudgetTotals totals={list.data.totals} />
      </section>
      <section aria-label="Badge">
        <WorseBadge count={list.data.totals.worse} />
      </section>
      <section aria-label="Cards">
        <BudgetCards unit={SITE} />
      </section>
      <section aria-label="Rows">
        <BudgetList query={{ limit: 200 }} label="Every budget" maxRendered={500} />
      </section>
      <section aria-label="Change">
        <ChangeSummary query={change} />
        <ChangeBudgets query={change} />
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    params.get("view") === "explorer" ? (
      <BudgetExplorer source={source} autoRefresh={false} {...(icons ? { icons } : {})} />
    ) : (
      <BudgetDataProvider source={source} autoRefresh={false} {...(icons ? { icons } : {})}>
        <Parts />
      </BudgetDataProvider>
    ),
  );
}
