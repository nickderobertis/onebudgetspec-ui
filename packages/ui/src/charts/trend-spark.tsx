import { Group } from "@visx/group";
import { scaleLinear } from "@visx/scale";
import { LinePath } from "@visx/shape";
import type { ReactNode } from "react";
import type { BudgetRow, Step } from "../data/types";
import { rangeOf, useChosenConfidence } from "../shared/confidence";
import { formatTime, formatValue } from "../shared/format";
import { cx, type PartClassNames, part } from "../shared/ui";
import { extent, padded, timeOf } from "./measure";

/** Props of {@link TrendSpark}. */
export interface TrendSparkProps {
  /** The figures to draw, oldest first: a row's `trend`. */
  trend: BudgetRow["trend"];
  /** The newest step, drawn as its expected range behind the points of its stretch. */
  baseline?: Step | null | undefined;
  /** The unit of the figures, read in its accessible name. */
  unit?: string;
  width?: number;
  height?: number;
  className?: string;
  classNames?: PartClassNames<"band" | "line" | "point">;
}

/** Every point of a trend in order over time, with the newest step's expected range behind
 * them. Plain: the verdict's colour belongs to the chart of one budget. */
export function TrendSpark({
  trend,
  baseline,
  unit,
  width = 120,
  height = 28,
  className,
  classNames,
}: TrendSparkProps): ReactNode {
  const confidence = useChosenConfidence();
  const first = trend[0];
  const last = trend[trend.length - 1];
  const label =
    first && last
      ? `Trend of ${trend.length} ${trend.length === 1 ? "measurement" : "measurements"} from ${formatValue(first.value, unit)} at ${formatTime(first.at)} to ${formatValue(last.value, unit)} at ${formatTime(last.at)}`
      : "No measurement in this window";
  const times = extent(trend.map((point) => timeOf(point.at)));
  const values = extent([...trend.map((point) => point.value), baseline?.low, baseline?.high]);
  if (!times || !values) {
    return (
      <svg
        className={cx("obs-trend", className)}
        width={width}
        height={height}
        role="img"
        aria-label={label}
      />
    );
  }
  const x = scaleLinear<number>({
    domain: times[0] === times[1] ? [times[0] - 1, times[1] + 1] : times,
    range: [3, width - 3],
  });
  const y = scaleLinear<number>({ domain: padded(values), range: [height - 3, 3] });
  // Scaled to the recorded range, so a wider one is cut at the edge and no point moves.
  const range = baseline ? rangeOf(baseline, confidence) : undefined;
  const top = range ? Math.max(3, y(range.high)) : 0;
  const bottom = range ? Math.min(height - 3, y(range.low)) : 0;
  const stepped = baseline
    ? trend.filter((point) => timeOf(point.at) >= timeOf(baseline.from))
    : [];
  return (
    <svg
      className={cx("obs-trend", className)}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
    >
      <Group>
        {baseline && stepped.length > 0 ? (
          <rect
            className={part("obs-trend-band", "band", classNames)}
            data-part="band"
            data-low={range?.low}
            data-high={range?.high}
            x={x(Math.max(timeOf(baseline.from), times[0]))}
            width={Math.max(1, x(times[1]) - x(Math.max(timeOf(baseline.from), times[0])))}
            y={top}
            height={Math.max(1, bottom - top)}
          />
        ) : null}
        <LinePath
          className={part("obs-trend-line", "line", classNames)}
          data={trend}
          x={(point) => x(timeOf(point.at))}
          y={(point) => y(point.value)}
        />
        {trend.map((point, index) => (
          <circle
            // A trend may repeat a time, so its order is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: points are drawn in the trend's order and never reorder
            key={index}
            className={part("obs-trend-point", "point", classNames)}
            data-part="point"
            data-at={point.at}
            data-value={point.value}
            cx={x(timeOf(point.at))}
            cy={y(point.value)}
            r={1.6}
          />
        ))}
      </Group>
    </svg>
  );
}
