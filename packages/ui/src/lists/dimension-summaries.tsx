import type { ReactNode } from "react";
import { useEvenColumns } from "../charts/measure";
import { summaryKey } from "../data/dimensions";
import { useBudgetDimensions } from "../data/provider";
import type { DimensionSummary, DimensionUnit } from "../data/types";
import { counted, formatValue } from "../shared/format";
import { cx, type PartClassNames, part, type RenderLink, useUiSettings } from "../shared/ui";
import { UnavailableMark } from "./unavailable";

/** The parts of {@link DimensionSummaries} a consumer can class. */
export type DimensionSummariesPart = "summary" | "name" | "median" | "worst";

/** Props of {@link DimensionSummaries}. */
export interface DimensionSummariesProps {
  /** How many of the worst units each dimension names; 3 by default. */
  worst?: number;
  /** The units ranked; every unit by default. */
  unit?: string[] | undefined;
  /** Where a unit's own page is: its name links there when given. */
  hrefFor?: ((unit: DimensionUnit) => string) | undefined;
  renderLink?: RenderLink;
  className?: string;
  classNames?: PartClassNames<DimensionSummariesPart>;
}

/**
 * Each dimension's median across units and its worst units, over the nearest provider's window.
 * Nothing is drawn where no budget names a dimension.
 */
export function DimensionSummaries(props: DimensionSummariesProps): ReactNode {
  const { worst, unit, hrefFor, className, classNames } = props;
  const { renderLink, unitNoun } = useUiSettings(props);
  const { data, error, loading } = useBudgetDimensions({
    ...(unit?.length ? { unit } : {}),
    ...(worst === undefined ? {} : { worst }),
  });
  const [grid, columns] = useEvenColumns<HTMLUListElement>(data?.length ?? 0, 240);
  if (error) {
    return (
      <p className={cx("obs-dimensions-unavailable", className)}>
        <UnavailableMark reason={error.message} of="these dimensions" />
      </p>
    );
  }
  if (!data) return <p className="obs-quiet obs-loading">Loading…</p>;
  if (data.length === 0) return null;
  return (
    <ul
      ref={grid}
      style={columns}
      className={cx("obs-dimensions", className)}
      aria-label="Dimensions"
      aria-busy={loading || undefined}
    >
      {data.map((summary) => (
        <Summary
          key={summaryKey(summary)}
          summary={summary}
          unitNoun={unitNoun}
          hrefFor={hrefFor}
          renderLink={renderLink}
          classNames={classNames}
        />
      ))}
    </ul>
  );
}

function Summary({
  summary,
  unitNoun,
  hrefFor,
  renderLink,
  classNames,
}: {
  summary: DimensionSummary;
  unitNoun: string;
  hrefFor: DimensionSummariesProps["hrefFor"];
  renderLink: RenderLink;
  classNames: DimensionSummariesProps["classNames"];
}): ReactNode {
  const { dimension, measure_unit } = summary;
  return (
    <li
      className={part("obs-card obs-dimension", "summary", classNames)}
      data-dimension={dimension.id}
    >
      <span className={part("obs-dimension-name", "name", classNames)}>{dimension.label}</span>
      <span className={part("obs-dimension-median", "median", classNames)}>
        <span className="obs-quiet">Median</span>{" "}
        <span className="obs-dimension-figure">{formatValue(summary.median, measure_unit)}</span>{" "}
        <span className="obs-quiet">of {counted(summary.measured, unitNoun)}</span>
      </span>
      {summary.worst.length > 0 ? (
        <ol className="obs-dimension-worst" aria-label={`Worst by ${dimension.label}`}>
          {summary.worst.map((unit) => (
            <li
              key={unit.unit}
              className={part("obs-dimension-unit", "worst", classNames)}
              data-unit={unit.unit}
            >
              <span className="obs-dimension-label">
                {hrefFor ? renderLink({ href: hrefFor(unit), children: unit.label }) : unit.label}{" "}
                {unit.over_limit ? <span className="obs-tag">Over limit</span> : null}
              </span>
              <span className="obs-value">{formatValue(unit.value, measure_unit)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}
