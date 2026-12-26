import type { BudgetRow, BudgetSort } from "./types";

/** The order every list starts in: onebudgetspec's rank, the biggest change against its own
 * noise first. */
export const DEFAULT_SORT: BudgetSort = "change";

type Ranked = Pick<BudgetRow, "unit" | "file" | "id"> & {
  change?: { noise_ratio: number } | null | undefined;
};

/** The text a string compares by, as Rust compares strings: by code point. */
export const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * A comparator giving `sort`'s order, the same as `onebudgetspec history list --sort`:
 * `"change"` ranks by the change's size in multiples of its own noise, largest first, rows with
 * no change last, ties by unit, id and file; `"name"` orders by id ignoring case, then id,
 * file and unit.
 */
export function compareBudgets<T extends Ranked>(
  sort: BudgetSort = DEFAULT_SORT,
): (left: T, right: T) => number {
  if (sort === "name") {
    return (left, right) =>
      byText(left.id.toLowerCase(), right.id.toLowerCase()) ||
      byText(left.id, right.id) ||
      byText(left.file, right.file) ||
      byText(left.unit, right.unit);
  }
  return (left, right) => {
    const a = left.change?.noise_ratio;
    const b = right.change?.noise_ratio;
    const ranked =
      a !== undefined && b !== undefined ? b - a : a !== undefined ? -1 : b !== undefined ? 1 : 0;
    return (
      (ranked > 0 ? 1 : ranked < 0 ? -1 : 0) ||
      byText(left.unit, right.unit) ||
      byText(left.id, right.id) ||
      byText(left.file, right.file)
    );
  };
}

/** A copy of `rows` in `sort`'s order. */
export function sortBudgets<T extends Ranked>(
  rows: readonly T[],
  sort: BudgetSort = DEFAULT_SORT,
): T[] {
  return [...rows].sort(compareBudgets<T>(sort));
}
