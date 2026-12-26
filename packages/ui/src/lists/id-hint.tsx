import type { ReactNode } from "react";
import type { BudgetRow } from "../data/types";
import { Hint } from "./hint";

/** The id of a budget shown by its dimension's label; nothing where the id is what is shown. */
export function IdHint({ row }: { row: Pick<BudgetRow, "id" | "dimension"> }): ReactNode {
  if (!row.dimension) return null;
  return (
    <Hint label={`Id of ${row.dimension.label}`} className="obs-id-hint">
      <span className="obs-mono">{row.id}</span>
    </Hint>
  );
}
