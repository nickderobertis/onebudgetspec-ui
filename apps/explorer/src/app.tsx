import { BudgetUiRoot } from "@onebudgetspec/ui";
import type { ReactNode } from "react";

/** The explorer's whole page: the views later land inside the root region. */
export function App(): ReactNode {
  return (
    <BudgetUiRoot label="onebudgetspec explorer">
      <h1>onebudgetspec explorer</h1>
      <p>No budgets to show yet.</p>
    </BudgetUiRoot>
  );
}
