// The whole experience from the published library alone: BudgetExplorer over the files
// `onebudgetspec history export` wrote, grouped by page, with the shipped stylesheet and the
// consumer's own tokens over it.
import "@onebudgetspec/ui/styles.css";
import { createStaticSource } from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";
import { createRoot } from "react-dom/client";
import { byPage, ConsumerLink, commitExtra } from "./consumer";
import "./explorer.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <BudgetExplorer
      source={createStaticSource({ baseUrl: "./export" }, { groupBy: byPage })}
      unitNoun="page"
      unitNounPlural="pages"
      title="Page budgets"
      renderLink={ConsumerLink}
      renderCommitExtra={commitExtra}
    />,
  );
}
