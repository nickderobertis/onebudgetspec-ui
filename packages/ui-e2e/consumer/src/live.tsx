// The whole experience over live data: BudgetExplorer asking the API under /api, with no
// refresh code of the consumer's own; with `?manual`, `autoRefresh={false}` and the consumer's
// own button asking through `useBudgetRefresh()`.
import "@onebudgetspec/ui/styles.css";
import { createHttpSource, useBudgetRefresh } from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ConsumerLink, commitExtra } from "./consumer";

const manual = new URLSearchParams(window.location.search).has("manual");

function ConsumerRefresh(): ReactNode {
  const { refresh } = useBudgetRefresh();
  return (
    <button
      type="button"
      className="consumer-refresh"
      onClick={() => refresh().catch(() => undefined)}
    >
      Consumer refresh
    </button>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <BudgetExplorer
      source={createHttpSource({ baseUrl: "/api" })}
      autoRefresh={!manual}
      title="Live budgets"
      renderLink={ConsumerLink}
      renderCommitExtra={commitExtra}
    >
      {manual ? <ConsumerRefresh /> : null}
    </BudgetExplorer>,
  );
}
