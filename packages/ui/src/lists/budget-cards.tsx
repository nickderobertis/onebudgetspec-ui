import { type ReactNode, useId, useMemo, useState } from "react";
import { HistoryChart } from "../charts/history-chart";
import { useEvenColumns } from "../charts/measure";
import { TrendSpark } from "../charts/trend-spark";
import { inDimensionOrder, summaryKey } from "../data/dimensions";
import { useBudgetDimensions, useBudgetStory, useEveryBudget } from "../data/provider";
import type { BudgetRow, Dimension, HistoryList } from "../data/types";
import { formatValue, stateWord, verdictOf } from "../shared/format";
import { cx, useUiSettings } from "../shared/ui";
import { unavailableReason } from "../shared/unavailable";
import { changeText, Reason, VerdictArrow } from "./parts";
import { UnavailableMark } from "./unavailable";

/** Props of {@link BudgetCards}. */
export interface BudgetCardsProps {
  /** The unit whose budgets to show. */
  unit: string;
  /** The group's accessible name; the unit's own label by default. */
  label?: string;
  className?: string;
}

type NamedRow = BudgetRow & { dimension: Dimension };

const isNamed = (row: BudgetRow): row is NamedRow => row.dimension !== undefined;
const keyOf = (row: BudgetRow) => JSON.stringify([row.file, row.id]);

/** `unit`'s budgets that name a dimension, in the order {@link DimensionSummaries} shows
 * dimensions, over the nearest provider's window. */
function useNamedBudgets(unit: string): {
  list: HistoryList | undefined;
  rows: NamedRow[];
  error: Error | undefined;
  loading: boolean;
} {
  // By name, so that budgets of one dimension keep their places as the window changes.
  const { data: list, error, loading } = useEveryBudget({ unit: [unit], sort: "name", limit: 200 });
  // Over every unit, as an overview ranks them; a source that cannot say leaves the list's order.
  const order = useBudgetDimensions({ worst: 0 });
  const { dimensionOrder } = useUiSettings();
  const rows = useMemo(() => {
    const places = new Map((order.data ?? []).map((each, at) => [summaryKey(each), at]));
    const place = (row: NamedRow) => places.get(summaryKey(row)) ?? places.size;
    const named = (list?.rows ?? []).filter(isNamed);
    named.sort((left, right) => place(left) - place(right));
    // Again by the consumer's own order: no summary places a dimension without a result.
    return inDimensionOrder(named, dimensionOrder);
  }, [list, order.data, dimensionOrder]);
  // Cards wait for their order rather than change places under a reader.
  const ordering = order.loading && !order.data;
  return { list: ordering ? undefined : list, rows, error, loading };
}

/**
 * One unit's figures: a compact card for each budget that names a dimension, with its current
 * figure, its change in the window and its trend. Choosing a card opens that budget's history
 * below the cards, one at a time. Nothing is drawn where no budget names a dimension.
 */
export function BudgetCards(props: BudgetCardsProps): ReactNode {
  // Another unit starts over: its cards never show under the last one's figures or open chart.
  return <UnitCards key={props.unit} {...props} />;
}

function UnitCards({ unit, label, className }: BudgetCardsProps): ReactNode {
  const { list, rows, error, loading } = useNamedBudgets(unit);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const panel = useId();
  const [grid, columns] = useEvenColumns<HTMLDivElement>(rows.length, 160);
  const listed = list?.units.find((each) => each.unit === unit);
  const name = label ?? listed?.label ?? unit;
  const reason = error?.message ?? (listed && unavailableReason(listed));
  if (reason !== undefined) {
    return (
      <p className={cx("obs-budget-cards-unavailable", className)}>
        <UnavailableMark reason={reason} of={name} />
      </p>
    );
  }
  if (!list) return <p className="obs-quiet obs-loading">Loading…</p>;
  if (rows.length === 0) return null;
  const open = rows.find((row) => keyOf(row) === chosen);
  return (
    <fieldset
      className={cx("obs-budget-cards", className)}
      aria-label={name}
      aria-busy={loading || undefined}
    >
      <div ref={grid} className="obs-budget-cards-row" style={columns}>
        {rows.map((row) => (
          <Card
            key={keyOf(row)}
            row={row}
            panel={panel}
            open={row === open}
            onChoose={() => setChosen(row === open ? undefined : keyOf(row))}
          />
        ))}
      </div>
      {open ? (
        <div id={panel} className="obs-card">
          <CardHistory key={keyOf(open)} row={open} />
        </div>
      ) : null}
    </fieldset>
  );
}

function Card({
  row,
  panel,
  open,
  onChoose,
}: {
  row: NamedRow;
  /** The id of where its history opens. */
  panel: string;
  open: boolean;
  onChoose: () => void;
}): ReactNode {
  const unit = row.measure_unit;
  const verdict = row.change ? verdictOf(row.direction, row.change.amount) : undefined;
  return (
    <div className="obs-budget-card-place" data-state={row.state}>
      <button
        type="button"
        className="obs-card obs-budget-card"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={onChoose}
      >
        <span className="obs-budget-card-name">{row.dimension.label}</span>{" "}
        <span className="obs-budget-card-value">
          {row.current === undefined || row.current === null
            ? "No result"
            : formatValue(row.current, unit)}
        </span>{" "}
        {verdict ? (
          <span className="obs-change">
            <VerdictArrow state={verdict} /> {changeText(row)}
          </span>
        ) : null}{" "}
        <span className="obs-verdict">{changeWord(row, verdict)}</span>{" "}
        <TrendSpark trend={row.trend} baseline={row.baseline} unit={unit} />
      </button>
      {/* Beside the button, which can hold no other. */}
      <Reason row={row} name={row.dimension.label} />
    </div>
  );
}

/** Whether a card's change is worse or better, and what became of it where its state says more. */
function changeWord(row: BudgetRow, verdict: "worse" | "better" | undefined): string {
  if (!verdict) return stateWord(row.state);
  const word = stateWord(verdict);
  return row.state === "fixed" || row.state === "accepted"
    ? `${word}, ${stateWord(row.state).toLowerCase()}`
    : word;
}

function CardHistory({ row }: { row: NamedRow }): ReactNode {
  const { data, error } = useBudgetStory({ unit: row.unit, file: row.file, id: row.id });
  if (error) return <UnavailableMark reason={error.message} of={row.dimension.label} />;
  if (!data) return <p className="obs-quiet obs-loading">Loading…</p>;
  // Named as its card, whether or not the source's story repeats the dimension.
  return <HistoryChart budget={{ ...data, row: { ...data.row, dimension: row.dimension } }} />;
}
