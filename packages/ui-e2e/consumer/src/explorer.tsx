// The whole experience from the published library alone: BudgetExplorer over the files
// `onebudgetspec history export` wrote, grouped by page, with the shipped stylesheet and the
// consumer's own tokens over it.
import "@onebudgetspec/ui/styles.css";
import { type BudgetDataSource, createStaticSource } from "@onebudgetspec/ui/data";
import { BudgetExplorer } from "@onebudgetspec/ui/explorer";
import { createRoot } from "react-dom/client";
import { byPage, ConsumerLink, commitExtra } from "./consumer";
import "./explorer.css";

// The consumer keeps a log of what its views ask its source, which the journeys read.
const calls: { method: string; query: unknown }[] = [];
const exported = createStaticSource({ baseUrl: "./export" }, { groupBy: byPage });
function logged<Q, A>(method: string, ask: (query: Q) => Promise<A>): (query: Q) => Promise<A> {
  return (query) => {
    calls.push({ method, query });
    return ask(query);
  };
}
const source: BudgetDataSource & Pick<typeof exported, "analyses"> = {
  list: logged("list", exported.list),
  tree: logged("tree", exported.tree),
  budget: logged("budget", exported.budget),
  shifts: logged("shifts", exported.shifts),
  change: logged("change", exported.change),
  analyses: (unit) => exported.analyses(unit),
};
(window as unknown as { consumer: unknown }).consumer = { calls, source: exported };

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <BudgetExplorer
      source={source}
      unitNoun="page"
      unitNounPlural="pages"
      title="Page budgets"
      renderLink={ConsumerLink}
      renderCommitExtra={commitExtra}
    />,
  );
}
