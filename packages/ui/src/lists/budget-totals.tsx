import type { ReactNode } from "react";
import type { Totals } from "../data/types";
import { cx, type PartClassNames, part } from "../shared/ui";
import { Hint } from "./hint";
import { VerdictArrow } from "./parts";

/** Props of {@link BudgetTotals}. */
export interface BudgetTotalsProps {
  totals: Totals;
  /** The totals' accessible name. */
  label?: string;
  className?: string;
  classNames?: PartClassNames<"tile" | "count" | "name">;
}

const TILES: { key: keyof Totals; name: string; state?: "worse" | "better"; hint: string }[] = [
  {
    key: "worse",
    name: "Worse",
    state: "worse",
    hint: "Budgets worse than their normal level and not yet fixed, whenever that began.",
  },
  {
    key: "better",
    name: "Better",
    state: "better",
    hint: "Budgets whose change inside the window is an improvement.",
  },
  { key: "fixed", name: "Fixed", hint: "Budgets whose regression was fixed inside the window." },
  {
    key: "accepted",
    name: "Accepted",
    hint: "Budgets whose regression was accepted inside the window by loosening the limit.",
  },
  {
    key: "over_limit",
    name: "Over limit",
    hint: "Budgets whose latest value is over their limit.",
  },
  {
    key: "unmeasured",
    name: "Not measured",
    hint: "Budgets with no result in the analysed history.",
  },
  {
    key: "learning",
    name: "Learning",
    hint: "Budgets with too few measurements for a baseline yet.",
  },
  { key: "normal", name: "Normal", hint: "Budgets within their normal level." },
];

/** How many budgets are in each state, every count plain, the arrows of Worse and Better
 * alone in their colours. */
export function BudgetTotals({
  totals,
  label = "Totals",
  className,
  classNames,
}: BudgetTotalsProps): ReactNode {
  return (
    <dl className={cx("obs-totals", className)} aria-label={label}>
      {TILES.map((tile) => (
        <div key={tile.key} className={part("obs-tile", "tile", classNames)} data-total={tile.key}>
          <dt className={part("obs-tile-name", "name", classNames)}>
            {tile.state ? <VerdictArrow state={tile.state} /> : null}
            {tile.name}
            <Hint label={`About ${tile.name}`}>{tile.hint}</Hint>
          </dt>
          <dd className={part("obs-tile-count obs-count", "count", classNames)}>
            {totals[tile.key].toLocaleString("en-US")}
          </dd>
        </div>
      ))}
      <div className={part("obs-tile obs-tile-all", "tile", classNames)} data-total="budgets">
        <dt className={part("obs-tile-name", "name", classNames)}>Budgets</dt>
        <dd className={part("obs-tile-count obs-count", "count", classNames)}>
          {totals.budgets.toLocaleString("en-US")}
        </dd>
      </div>
    </dl>
  );
}
