import { AxisBottom } from "@visx/axis";
import { Group } from "@visx/group";
import { scaleLinear, scaleTime } from "@visx/scale";
import { Line } from "@visx/shape";
import type { ReactNode } from "react";
import type { HistoryShifts } from "../data/types";
import { formatDay, formatSigma, formatTime, shortSha, toneOf } from "../shared/format";
import { cx, type PartClassNames, part } from "../shared/ui";
import { unavailableReason } from "../shared/unavailable";
import { timeOf, timeTick, useWidth } from "./measure";

/** Props of {@link ShiftTimeline}. */
export interface ShiftTimelineProps {
  shifts: HistoryShifts;
  /** Each unit's label; the unit itself where none is given. */
  labels?: Readonly<Record<string, string>>;
  className?: string;
  classNames?: PartClassNames<"row" | "shift" | "axis">;
}

/** Room at each end for half a mark, and for half of a date under it. */
const MARGIN = 24;
/** A row: its unit's label, which may be any length, above its line. */
const ROW = 44;
const LINE = 12;

/** Each shift of a window at its time, in its unit's row, larger the further it moved. Worse
 * and better shifts carry their verdict's colour. */
export function ShiftTimeline({
  shifts,
  labels = {},
  className,
  classNames,
}: ShiftTimelineProps): ReactNode {
  const [ref, width] = useWidth<HTMLDivElement>(640);
  const units = shifts.units.map((unit) => unit.unit);
  for (const shift of shifts.shifts) if (!units.includes(shift.unit)) units.push(shift.unit);
  const reasons = new Map(
    shifts.units.flatMap((unit) => {
      const reason = unavailableReason(unit);
      return reason === undefined ? [] : [[unit.unit, reason] as const];
    }),
  );
  const height = units.length * ROW + 28;
  const x = scaleTime<number>({
    domain: [new Date(shifts.window.since), new Date(shifts.window.until)],
    range: [MARGIN, Math.max(MARGIN + 40, width - MARGIN)],
  });
  const largest = Math.max(1, ...shifts.shifts.map((shift) => Math.min(shift.noise_ratio, 50)));
  const radius = scaleLinear<number>({ domain: [0, largest], range: [3, 9] });
  return (
    <div ref={ref} className={cx("obs-shift-timeline", className)}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${shifts.shifts.length} ${shifts.shifts.length === 1 ? "shift" : "shifts"} from ${formatTime(shifts.window.since)} to ${formatTime(shifts.window.until)}${reasons.size > 0 ? `; history unavailable for ${[...reasons.keys()].map((unit) => labels[unit] ?? unit).join(", ")}` : ""}`}
      >
        {units.map((unit, row) => (
          <Group
            key={unit}
            top={row * ROW + ROW / 2}
            className={part("obs-shift-row", "row", classNames)}
            data-unit={unit}
          >
            <text className="obs-chart-label" x={0} y={-6}>
              {labels[unit] ?? unit}
            </text>
            {reasons.has(unit) ? (
              <text className="obs-chart-label" x={0} y={LINE + 4} data-part="unavailable">
                History unavailable
                <title>{reasons.get(unit)}</title>
              </text>
            ) : (
              <Line
                from={{ x: 0, y: LINE }}
                to={{ x: width, y: LINE }}
                className="obs-chart-grid"
              />
            )}
            {shifts.shifts
              .filter((shift) => shift.unit === unit)
              .map((shift) => (
                <circle
                  key={`${shift.file}\n${shift.id}\n${shift.at}`}
                  className={part(
                    `obs-shift obs-mark obs-tone-${toneOf(shift.state)}`,
                    "shift",
                    classNames,
                  )}
                  data-part="shift"
                  data-at={shift.at}
                  data-id={shift.id}
                  cx={x(new Date(timeOf(shift.at)))}
                  cy={LINE}
                  r={radius(Math.min(shift.noise_ratio, 50))}
                >
                  <title>
                    {`${shift.id} (${shift.file}): ${shift.state}, ${formatSigma(shift.noise_ratio)}${shift.gradual ? ", gradual" : ""} at ${formatTime(shift.at)}${shift.commit ? `, ${shortSha(shift.commit.sha)}` : ""}`}
                  </title>
                </circle>
              ))}
          </Group>
        ))}
        <AxisBottom
          top={units.length * ROW}
          scale={x}
          numTicks={Math.max(2, Math.floor((width - 2 * MARGIN) / 110))}
          tickFormat={(value) => formatDay(value instanceof Date ? value.getTime() : Number(value))}
          axisClassName={part("obs-axis", "axis", classNames)}
          tickLabelProps={(value) => timeTick(value, "obs-chart-label")}
        />
      </svg>
    </div>
  );
}
