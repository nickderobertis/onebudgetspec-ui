import type { ReactNode } from "react";
import type { BudgetSort } from "../data/types";
import { cx, type PartClassNames, part } from "../shared/ui";

/** Props of {@link SortControl}. */
export interface SortControlProps {
  value: BudgetSort;
  onChange: (sort: BudgetSort) => void;
  className?: string;
  classNames?: PartClassNames<"option">;
}

const OPTIONS: { sort: BudgetSort; label: string }[] = [
  { sort: "change", label: "Biggest change" },
  { sort: "name", label: "A–Z" },
];

/** A choice between onebudgetspec's rank and alphabetical order. */
export function SortControl({
  value,
  onChange,
  className,
  classNames,
}: SortControlProps): ReactNode {
  return (
    <fieldset className={cx("obs-sort", className)}>
      <legend className="obs-visually-hidden">Order</legend>
      {OPTIONS.map((option) => (
        <button
          key={option.sort}
          type="button"
          aria-pressed={value === option.sort}
          className={part("obs-sort-option", "option", classNames)}
          onClick={() => onChange(option.sort)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
