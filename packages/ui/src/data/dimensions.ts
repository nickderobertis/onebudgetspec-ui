import { worseBy } from "../shared/format";
import { byText } from "./order";
import type { BudgetRow, Dimension, DimensionSummary, DimensionUnit } from "./types";

interface Group {
  dimension: Dimension;
  measure_unit: string;
  direction: BudgetRow["direction"];
  /** Each unit's worst figure. */
  worst: Map<string, DimensionUnit>;
}

/**
 * What names the summary a row belongs to: figures of another measure unit or direction cannot
 * be ranked together, so each makes a summary of its own.
 */
export function summaryKey({
  dimension,
  measure_unit,
  direction,
}: Pick<DimensionSummary, "dimension" | "measure_unit" | "direction">): string {
  return JSON.stringify([dimension.id, measure_unit, direction]);
}

/**
 * Each dimension of `rows` over the units `labels` names, with its `count` worst units. The order
 * is taken from every row, so narrowing the units never reorders the dimensions.
 */
export function summarized(
  rows: readonly BudgetRow[],
  labels: ReadonlyMap<string, string>,
  count: number,
): DimensionSummary[] {
  const groups = new Map<string, Group>();
  const order = new Map<string, number>();
  for (const { dimension, ...row } of rows) {
    if (!dimension) continue;
    if (!order.has(dimension.id)) order.set(dimension.id, order.size);
    const { measure_unit, direction } = row;
    const key = summaryKey({ dimension, measure_unit, direction });
    let group = groups.get(key);
    if (!group) {
      group = { dimension, measure_unit, direction, worst: new Map() };
      groups.set(key, group);
    }
    const label = labels.get(row.unit);
    if (label === undefined || row.current === undefined || row.current === null) continue;
    const figure: DimensionUnit = {
      unit: row.unit,
      label,
      file: row.file,
      id: row.id,
      value: row.current,
      over_limit: row.over_limit === true,
    };
    const held = group.worst.get(row.unit);
    if (!held || worstFirst(direction)(figure, held) < 0) group.worst.set(row.unit, figure);
  }
  const place = (group: Group) => order.get(group.dimension.id) ?? 0;
  return [...groups.values()]
    .filter((group) => group.worst.size > 0)
    .sort((left, right) => place(left) - place(right))
    .map(({ worst, ...named }) => {
      const units = [...worst.values()].sort(worstFirst(named.direction));
      return {
        ...named,
        measured: units.length,
        median: medianOf(units),
        worst: units.slice(0, count),
      };
    });
}

/**
 * `items` with those of the dimensions `order` names first, in its order, and the others after
 * as they stood; an id nothing here has places nothing.
 */
export function inDimensionOrder<T extends { dimension: Dimension }>(
  items: readonly T[],
  order: readonly string[] = [],
): T[] {
  const place = ({ dimension }: T) => {
    const at = order.indexOf(dimension.id);
    return at < 0 ? order.length : at;
  };
  return [...items].sort((left, right) => place(left) - place(right));
}

/** Worst first under `direction`, ties by label, then by what names the budget. */
function worstFirst(direction: BudgetRow["direction"]) {
  return (left: DimensionUnit, right: DimensionUnit): number =>
    worseBy(direction, right.value - left.value) ||
    byText(left.label, right.label) ||
    byText(left.unit, right.unit) ||
    byText(left.file, right.file) ||
    byText(left.id, right.id);
}

/** The median of `ranked`, which holds at least one figure, in order either way. */
function medianOf(ranked: readonly DimensionUnit[]): number {
  const middle = ranked.slice(
    Math.floor((ranked.length - 1) / 2),
    Math.floor(ranked.length / 2) + 1,
  );
  return middle.reduce((sum, { value }) => sum + value, 0) / middle.length;
}
