import { Group } from "@visx/group";
import { scaleLinear } from "@visx/scale";
import { Line } from "@visx/shape";
import type { ReactNode } from "react";
import type { BudgetRow } from "../data/types";
import { rangeOf, useChosenConfidence } from "../shared/confidence";
import { formatTime, formatValue, toneOf, worseBy } from "../shared/format";
import { cx, type PartClassNames, part } from "../shared/ui";

/** Props of {@link RangeStrip}. */
export interface RangeStripProps {
  /** The row to draw: its baseline, current value, samples and position. */
  row: Pick<
    BudgetRow,
    | "baseline"
    | "current"
    | "samples"
    | "position"
    | "direction"
    | "measure_unit"
    | "state"
    | "measured_at"
  >;
  width?: number;
  height?: number;
  className?: string;
  classNames?: PartClassNames<"expected" | "baseline" | "samples" | "value">;
}

/**
 * Where a value stands against its baseline, right always worse: the baseline's tick, its
 * "Expected range" as a band, the measurement's "Sample range" as a line where it has samples,
 * and the value as a dot as far from the baseline as its `position` says, in multiples of the
 * baseline's noise. Only the dot carries the verdict's colour.
 */
export function RangeStrip({
  row,
  width = 160,
  height = 24,
  className,
  classNames,
}: RangeStripProps): ReactNode {
  const confidence = useChosenConfidence();
  const baseline = row.baseline ?? undefined;
  const unit = row.measure_unit;
  if (!baseline || row.current === undefined || row.current === null) {
    return (
      <svg
        className={cx("obs-range-strip", className)}
        width={width}
        height={height}
        role="img"
        aria-label={
          row.current === undefined || row.current === null ? "Not measured" : "No baseline yet"
        }
        data-empty="true"
      >
        <Line
          from={{ x: 4, y: height / 2 }}
          to={{ x: width - 4, y: height / 2 }}
          className="obs-range-track"
        />
      </svg>
    );
  }
  // Every number is placed in multiples of the baseline's noise from its mean, worse to the
  // right whatever the direction.
  const noise = baseline.sd > 0 ? baseline.sd : Math.abs(baseline.mean) * 0.01 || 1;
  const units = (value: number) => worseBy(row.direction, value - baseline.mean) / noise;
  const position = row.position ?? units(row.current);
  const samples = row.samples ?? undefined;
  const marks = [position, units(baseline.low), units(baseline.high)];
  if (samples) marks.push(units(samples.low), units(samples.high));
  const reach = Math.max(3, ...marks.map((mark) => Math.abs(mark))) * 1.15;
  const x = scaleLinear<number>({ domain: [-reach, reach], range: [6, width - 6] });
  const middle = height / 2;
  // Scaled to the recorded range, so a wider one is cut at the edge and no mark moves.
  const range = rangeOf(baseline, confidence);
  const within = (value: number) => Math.min(reach, Math.max(-reach, units(value)));
  const ends = [x(within(range.low)), x(within(range.high))];
  const left = Math.min(...ends);
  const right = Math.max(...ends);
  const tone = toneOf(row.state);
  const label = [
    `${formatValue(row.current, unit)}${row.measured_at ? ` at ${formatTime(row.measured_at)}` : ""}`,
    `${Math.abs(position).toFixed(1)}σ ${position >= 0 ? "toward worse" : "toward better"} from its baseline ${formatValue(baseline.mean, unit)}`,
    `Expected range ${formatValue(range.low, unit)} to ${formatValue(range.high, unit)}`,
    samples
      ? `Sample range ${formatValue(samples.low, unit)} to ${formatValue(samples.high, unit)}`
      : undefined,
  ]
    .filter(Boolean)
    .join("; ");
  return (
    <svg
      className={cx("obs-range-strip", className)}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      data-reach={reach}
      data-noise={noise}
      data-direction={row.direction}
    >
      <title>{label}</title>
      <Group>
        <Line
          from={{ x: 2, y: middle }}
          to={{ x: width - 2, y: middle }}
          className="obs-range-track"
        />
        <rect
          className={part("obs-range-expected", "expected", classNames)}
          data-part="expected"
          data-low={range.low}
          data-high={range.high}
          x={left}
          width={Math.max(1, right - left)}
          y={middle - 5}
          height={10}
          rx={2}
        />
        <Line
          className={part("obs-range-baseline", "baseline", classNames)}
          data-part="baseline"
          data-value={baseline.mean}
          from={{ x: x(0), y: middle - 7 }}
          to={{ x: x(0), y: middle + 7 }}
        />
        {samples ? (
          <Line
            className={part(`obs-range-samples obs-tone-${tone}`, "samples", classNames)}
            data-part="samples"
            data-low={samples.low}
            data-high={samples.high}
            from={{ x: x(units(samples.low)), y: middle }}
            to={{ x: x(units(samples.high)), y: middle }}
          />
        ) : null}
        <circle
          className={part(`obs-range-value obs-mark obs-tone-${tone}`, "value", classNames)}
          data-part="value"
          data-position={position}
          data-value={row.current}
          cx={x(position)}
          cy={middle}
          r={4}
        />
      </Group>
    </svg>
  );
}
