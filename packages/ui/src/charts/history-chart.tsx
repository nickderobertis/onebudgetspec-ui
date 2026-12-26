import { AxisBottom, AxisLeft } from "@visx/axis";
import { Group } from "@visx/group";
import { scaleLinear, scaleTime } from "@visx/scale";
import { Line, LinePath } from "@visx/shape";
import { type ReactNode, useState } from "react";
import type { BudgetPoint, BudgetStep, Commit, HistoryBudget, Suspects } from "../data/types";
import { IdHint } from "../lists/id-hint";
import {
  formatDay,
  formatTime,
  formatValue,
  nameOf,
  safeUrl,
  shortSha,
  toneOf,
} from "../shared/format";
import { cx, type PartClassNames, part } from "../shared/ui";
import { extent, padded, type TextProps, timeOf, timeTick, useWidth } from "./measure";

/** Props of {@link HistoryChart}. */
export interface HistoryChartProps {
  /** One budget's story: `history-budget`. */
  budget: HistoryBudget;
  height?: number;
  className?: string;
  classNames?: PartClassNames<
    | "part"
    | "point"
    | "samples"
    | "step"
    | "band"
    | "limit"
    | "suspect"
    | "span"
    | "divider"
    | "readout"
    | "legend"
  >;
}

const MARGIN = { top: 26, right: 12, bottom: 28, left: 52 };
const DIVIDER = 92;

/** A mark naming the commits a change or a regression is suspected of. */
interface Mark {
  kind: "commit" | "range" | "gradual";
  suspects: Suspects;
  at: number;
  until?: number;
  label: string;
}

/** One stretch of the story: a run of comparable measurements drawn on its own scale. */
interface Part {
  stretch: number;
  points: BudgetPoint[];
  steps: { step: BudgetStep; index: number }[];
  from: number;
  to: number;
}

function partsOf(budget: HistoryBudget): Part[] {
  const parts: Part[] = [];
  budget.stretches.forEach((_stretch, index) => {
    const points = budget.points.filter((point) => point.stretch === index);
    if (points.length === 0) return;
    // A stretch with a point has an extent.
    const times = extent(points.map((point) => timeOf(point.measured_at))) as [number, number];
    const steps = budget.steps
      .map((step, at) => ({ step, index: at }))
      .filter(
        ({ step }) =>
          step.stretch === index && timeOf(step.to) >= times[0] && timeOf(step.from) <= times[1],
      );
    parts.push({ stretch: index, points, steps, from: times[0], to: times[1] });
  });
  return parts;
}

/** The marks a story's regressions and its row's change name, each once. */
function marksOf(budget: HistoryBudget): Mark[] {
  const marks: Mark[] = [];
  const seen = new Set<string>();
  const add = (suspects: Suspects | null | undefined, gradual: boolean, what: string) => {
    if (!suspects) return;
    if (gradual || suspects.span) {
      const span = suspects.span;
      if (!span) return;
      const key = `gradual ${span.first.sha} ${span.last.sha}`;
      if (seen.has(key)) return;
      seen.add(key);
      marks.push({
        kind: "gradual",
        suspects,
        at: timeOf(span.first.committed_at),
        until: timeOf(span.last.committed_at),
        label: `Gradual ${what} from ${shortSha(span.first.sha)} to ${shortSha(span.last.sha)}`,
      });
      return;
    }
    const commits = suspects.commits;
    const last = commits[commits.length - 1];
    const first = commits[0];
    if (!first || !last) return;
    const key = `${first.sha} ${last.sha}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (commits.length === 1 && suspects.total <= 1) {
      marks.push({
        kind: "commit",
        suspects,
        at: timeOf(first.committed_at),
        label: `Suspected commit ${shortSha(first.sha)}: ${first.summary}`,
      });
    } else {
      // The commits since the last measurement, none measured, and the one that measured it.
      const before = budget.points
        .filter((point) => timeOf(point.measured_at) < timeOf(first.committed_at))
        .pop();
      const measured = budget.points.find((point) => point.commit?.sha === last.sha);
      marks.push({
        kind: "range",
        suspects,
        at: before ? timeOf(before.measured_at) : timeOf(first.committed_at),
        until: measured ? timeOf(measured.measured_at) : timeOf(last.committed_at),
        label: `${suspects.total} commits, none measured between ${shortSha(first.sha)} and ${shortSha(last.sha)}`,
      });
    }
  };
  for (const regression of budget.regressions) add(regression.suspects, regression.gradual, "move");
  const change = budget.row.change;
  if (change) add(budget.row.suspects, change.kind === "gradual", "move");
  return marks;
}

function stretchOfTime(budget: HistoryBudget, at: number): number {
  let found = 0;
  budget.stretches.forEach((stretch, index) => {
    if (timeOf(stretch.from) <= at) found = index;
  });
  return found;
}

/**
 * One budget's story drawn: each measurement at its time and height with its sample range,
 * every baseline step as its mean over its own measurements inside its expected range, the
 * limit as it stood at each measurement, and the commits suspected of each change. A budget
 * that came to measure something else is drawn in one part per stretch, each on its own scale
 * with its own unit, "Measured differently" and the commit between them; nothing crosses from
 * one part to the next. The newest step and its measurements carry the verdict's colour.
 */
export function HistoryChart({
  budget,
  height = 280,
  className,
  classNames,
}: HistoryChartProps): ReactNode {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const parts = partsOf(budget);
  const marks = marksOf(budget);
  const newestStretch = budget.stretches.length - 1;
  const newestStep = budget.steps.reduce(
    (found, step, index) => (step.stretch === newestStretch ? index : found),
    -1,
  );
  const tone = toneOf(budget.row.state);
  const latest = budget.points[budget.points.length - 1];
  const [selected, setSelected] = useState<BudgetPoint | undefined>(undefined);
  const shown = selected ?? latest;
  const hasSamples = budget.points.some((point) => point.low !== undefined && point.low !== null);

  if (parts.length === 0) {
    return (
      <div ref={ref} className={cx("obs-history-chart", className)}>
        <ChartName budget={budget} />
        <p className="obs-quiet">No measurement in this window.</p>
      </div>
    );
  }

  const available = Math.max(160, width - DIVIDER * (parts.length - 1));
  const spans = parts.map((each) => Math.max(each.to - each.from, 1));
  const total = spans.reduce((sum, span) => sum + span, 0);
  const minimum = Math.min(available / parts.length, 160);
  const widths = spans.map((span) => Math.max(minimum, (available * span) / total));
  const scale = available / widths.reduce((sum, each) => sum + each, 0);
  let left = 0;
  const placed = parts.map((each, index) => {
    const partWidth = (widths[index] ?? minimum) * scale;
    const at = left;
    left += partWidth + DIVIDER;
    return { ...each, left: at, width: partWidth };
  });
  const innerHeight = height - MARGIN.top - MARGIN.bottom;

  return (
    <figure ref={ref} className={cx("obs-history-chart", className)} data-stretches={parts.length}>
      <ChartName budget={budget} />
      <div className={part("obs-chart-legend", "legend", classNames)}>
        <span className="obs-legend-item">
          <span className="obs-legend-swatch obs-legend-measurement" aria-hidden="true" />{" "}
          Measurement
        </span>
        {hasSamples ? (
          <span className="obs-legend-item">
            <span className="obs-legend-swatch obs-legend-samples" aria-hidden="true" /> Sample
            range
          </span>
        ) : null}
        <span className="obs-legend-item">
          <span className="obs-legend-swatch obs-legend-expected" aria-hidden="true" /> Expected
          range
        </span>
        <span className="obs-legend-item">
          <span className="obs-legend-swatch obs-legend-baseline" aria-hidden="true" /> Baseline
        </span>
        <span className="obs-legend-item">
          <span className="obs-legend-swatch obs-legend-limit" aria-hidden="true" /> Limit
        </span>
      </div>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <title>{`History of ${nameOf(budget.row)}: ${budget.points.length} measurements, ${budget.steps.length} baseline steps`}</title>
        {placed.map((each, index) => {
          const stretch = budget.stretches[each.stretch];
          if (!stretch) return null;
          const unit = stretch.measure_unit;
          const plotWidth = Math.max(40, each.width - MARGIN.left - MARGIN.right);
          const x = scaleTime<number>({
            domain:
              each.from === each.to
                ? [new Date(each.from - 3_600_000), new Date(each.to + 3_600_000)]
                : [new Date(each.from), new Date(each.to)],
            range: [0, plotWidth],
          });
          const clampX = (at: number) => Math.min(plotWidth, Math.max(0, x(new Date(at))));
          const values = extent([
            ...each.points.flatMap((point) => [point.value, point.low, point.high, point.limit]),
            ...each.steps.flatMap(({ step }) => [step.low, step.high]),
          ]) ?? [0, 1];
          const y = scaleLinear<number>({
            domain: padded(values),
            range: [innerHeight, 0],
            nice: true,
          });
          const limits = each.points.filter(
            (point) => point.limit !== undefined && point.limit !== null,
          );
          const next = placed[index + 1];
          const nextStretch = next ? budget.stretches[next.stretch] : undefined;
          const partMarks = marks.filter(
            (mark) =>
              stretchOfTime(budget, mark.at) === each.stretch ||
              (mark.until !== undefined && stretchOfTime(budget, mark.until) === each.stretch),
          );
          return (
            <Group key={each.stretch} left={each.left + MARGIN.left} top={MARGIN.top}>
              <g
                className={part("obs-chart-part", "part", classNames)}
                data-part="stretch"
                data-stretch={each.stretch}
                data-unit={unit}
              >
                <text className="obs-chart-label obs-chart-unit" x={-MARGIN.left + 4} y={-12}>
                  {unit}
                </text>
                <AxisLeft
                  scale={y}
                  numTicks={4}
                  axisClassName="obs-axis obs-axis-y"
                  tickFormat={(value) => formatValue(Number(value))}
                  // visx types a tick label's props as text props alone; a data attribute is
                  // drawn on the <text> as any other attribute is.
                  tickLabelProps={(value) =>
                    ({
                      className: "obs-chart-label obs-tick-y",
                      textAnchor: "end",
                      dx: -4,
                      dy: 3,
                      "data-value": Number(value),
                    }) as TextProps
                  }
                />
                <AxisBottom
                  top={innerHeight}
                  scale={x}
                  tickValues={timeTicks(x, Math.max(2, Math.floor(plotWidth / 90)))}
                  axisClassName="obs-axis obs-axis-x"
                  tickFormat={(value) =>
                    formatDay(value instanceof Date ? value.getTime() : Number(value))
                  }
                  tickLabelProps={(value) => timeTick(value, "obs-chart-label obs-tick-x")}
                />
                {each.steps.map(({ step, index: stepIndex }) => {
                  const from = clampX(timeOf(step.from));
                  const to = clampX(timeOf(step.to));
                  const stepTone = stepIndex === newestStep ? tone : "neutral";
                  return (
                    <g key={stepIndex} data-step={stepIndex}>
                      <rect
                        className={part(`obs-chart-band obs-tone-${stepTone}`, "band", classNames)}
                        data-part="band"
                        data-step={stepIndex}
                        data-low={step.low}
                        data-high={step.high}
                        x={from}
                        width={Math.max(1, to - from)}
                        y={y(step.high)}
                        height={Math.max(1, y(step.low) - y(step.high))}
                      />
                      <Line
                        className={part(
                          `obs-chart-step obs-mark obs-tone-${stepTone}`,
                          "step",
                          classNames,
                        )}
                        data-part="step"
                        data-step={stepIndex}
                        data-mean={step.mean}
                        from={{ x: from, y: y(step.mean) }}
                        to={{ x: Math.max(from + 1, to), y: y(step.mean) }}
                      >
                        <title>{`Baseline ${formatValue(step.mean, unit)} from ${formatTime(step.from)} to ${formatTime(step.to)}; expected range ${formatValue(step.low, unit)} to ${formatValue(step.high, unit)}`}</title>
                      </Line>
                    </g>
                  );
                })}
                {limits.length > 0 ? (
                  <LinePath
                    className={part("obs-chart-limit", "limit", classNames)}
                    data-part="limit"
                    data={limits.flatMap((point, at) => {
                      const nextPoint = limits[at + 1];
                      const limit = point.limit ?? 0;
                      const start = at === 0 ? 0 : x(new Date(timeOf(point.measured_at)));
                      const end = nextPoint
                        ? x(new Date(timeOf(nextPoint.measured_at)))
                        : plotWidth;
                      return [
                        { x: start, y: y(limit) },
                        { x: end, y: y(limit) },
                      ];
                    })}
                    x={(point) => point.x}
                    y={(point) => point.y}
                  />
                ) : null}
                {partMarks.map((mark) => {
                  const commit = mark.suspects.commits[mark.suspects.commits.length - 1];
                  const href = mark.kind === "gradual" ? undefined : safeUrl(commit?.url);
                  const from = clampX(mark.at);
                  const to = mark.until !== undefined ? clampX(mark.until) : from;
                  const drawn =
                    mark.kind === "commit" ? (
                      <g
                        key="suspect"
                        className={part("obs-chart-suspect", "suspect", classNames)}
                        data-part="suspect"
                        data-sha={commit?.sha}
                        data-at={mark.at}
                      >
                        <Line
                          from={{ x: from, y: -6 }}
                          to={{ x: from, y: innerHeight }}
                          className="obs-chart-suspect-line"
                        />
                        <path
                          d={`M ${from} -14 l 5 5 l -5 5 l -5 -5 z`}
                          className="obs-chart-suspect-diamond"
                        />
                        <title>{mark.label}</title>
                      </g>
                    ) : (
                      <g
                        key="span"
                        className={part(
                          `obs-chart-span obs-chart-span-${mark.kind}`,
                          "span",
                          classNames,
                        )}
                        data-part={mark.kind === "gradual" ? "gradual" : "range"}
                        data-from={mark.at}
                        data-until={mark.until}
                        data-sha={mark.kind === "range" ? commit?.sha : undefined}
                      >
                        <rect
                          x={Math.min(from, to)}
                          width={Math.max(2, Math.abs(to - from))}
                          y={-6}
                          height={innerHeight + 6}
                        />
                        <title>{mark.label}</title>
                      </g>
                    );
                  const key = `${mark.kind} ${mark.at} ${mark.until ?? ""}`;
                  return href ? (
                    <a
                      key={key}
                      href={href}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={mark.label}
                    >
                      {drawn}
                    </a>
                  ) : (
                    <g key={key}>{drawn}</g>
                  );
                })}
                {each.points.map((point) => {
                  const px = x(new Date(timeOf(point.measured_at)));
                  const pointTone = point.step === newestStep ? tone : "neutral";
                  const hasRange =
                    point.low !== undefined &&
                    point.low !== null &&
                    point.high !== undefined &&
                    point.high !== null;
                  const label = `${formatValue(point.value, unit)} at ${formatTime(point.measured_at)}${point.commit ? `, ${shortSha(point.commit.sha)}` : ""}${point.replayed ? ", replayed from the commit before" : ""}`;
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: hovering a point only previews it in the readout below the chart; the same value, time and commit are every point's title, which keyboard and assistive technology reach
                    <g
                      key={`${point.measured_at} ${point.commit?.sha ?? ""}`}
                      className={part("obs-chart-point", "point", classNames)}
                      data-part="point"
                      data-at={point.measured_at}
                      data-value={point.value}
                      data-sha={point.commit?.sha}
                      data-replayed={point.replayed ? "true" : undefined}
                      onMouseEnter={() => setSelected(point)}
                    >
                      {hasRange ? (
                        <Line
                          className={part(
                            `obs-chart-samples obs-tone-${pointTone}`,
                            "samples",
                            classNames,
                          )}
                          data-part="samples"
                          data-low={point.low ?? undefined}
                          data-high={point.high ?? undefined}
                          from={{ x: px, y: y(point.low ?? point.value) }}
                          to={{ x: px, y: y(point.high ?? point.value) }}
                        />
                      ) : null}
                      <circle
                        className={cx(
                          `obs-chart-dot obs-mark obs-tone-${pointTone}`,
                          point.replayed && "obs-chart-replayed",
                        )}
                        cx={px}
                        cy={y(point.value)}
                        r={point.replayed ? 3.5 : 3}
                      >
                        <title>{label}</title>
                      </circle>
                    </g>
                  );
                })}
              </g>
              {next && nextStretch ? (
                <g
                  className={part("obs-chart-divider", "divider", classNames)}
                  data-part="divider"
                  transform={`translate(${plotWidth + MARGIN.right + DIVIDER / 2 - MARGIN.left / 2}, 0)`}
                >
                  <Line
                    from={{ x: 0, y: -6 }}
                    to={{ x: 0, y: innerHeight }}
                    className="obs-chart-divider-line"
                  />
                  <text
                    className="obs-chart-label"
                    x={0}
                    y={innerHeight / 2 - 8}
                    textAnchor="middle"
                  >
                    Measured
                  </text>
                  <text
                    className="obs-chart-label"
                    x={0}
                    y={innerHeight / 2 + 6}
                    textAnchor="middle"
                  >
                    differently
                  </text>
                  <DividerCommit
                    commits={nextStretch.remeasured?.commits?.commits}
                    y={innerHeight / 2 + 22}
                  />
                </g>
              ) : null}
            </Group>
          );
        })}
      </svg>
      {shown ? (
        <Readout
          budget={budget}
          point={shown}
          className={part("obs-chart-readout", "readout", classNames)}
        />
      ) : null}
      {parts.length > 1 ? (
        <figcaption className="obs-visually-hidden">
          {parts.length} parts, one per way of measuring:{" "}
          {parts.map((each) => budget.stretches[each.stretch]?.measure_unit).join(", then ")}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** The dimension a chart is of; a budget without one is named by the view around its chart. */
function ChartName({ budget }: { budget: HistoryBudget }): ReactNode {
  const { row } = budget;
  if (!row.dimension) return null;
  return (
    <p className="obs-chart-name">
      {row.dimension.label}
      <IdHint row={row} />
    </p>
  );
}

/** A time axis's ticks: the scale's own, or its two ends where it gives fewer than two, so
 * every part's times can be read off its axis. */
function timeTicks(x: ReturnType<typeof scaleTime<number>>, count: number): Date[] {
  const ticks = x.ticks(count);
  return ticks.length >= 2 ? ticks : x.domain();
}

function DividerCommit({
  commits,
  y,
}: {
  commits: readonly Commit[] | undefined;
  y: number;
}): ReactNode {
  const commit = commits?.[commits.length - 1];
  if (!commit) return null;
  const href = safeUrl(commit.url);
  const text = (
    <text className="obs-chart-label obs-mono" x={0} y={y} textAnchor="middle">
      {shortSha(commit.sha)}
    </text>
  );
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`Commit ${shortSha(commit.sha)} that changed what is measured`}
    >
      {text}
    </a>
  ) : (
    text
  );
}

/** The measurement a reader points at, else the latest: its value and time, its sample range
 * where it has one, and the expected range of its step. */
function Readout({
  budget,
  point,
  className,
}: {
  budget: HistoryBudget;
  point: BudgetPoint;
  className: string;
}): ReactNode {
  const unit = budget.stretches[point.stretch]?.measure_unit ?? budget.row.measure_unit;
  const step =
    point.step === undefined || point.step === null ? undefined : budget.steps[point.step];
  return (
    <p className={className} aria-live="polite">
      <span className="obs-readout-value">{formatValue(point.value, unit)}</span>{" "}
      <span className="obs-quiet">at {formatTime(point.measured_at)}</span>
      {point.commit ? (
        <span className="obs-quiet obs-mono"> · {shortSha(point.commit.sha)}</span>
      ) : null}
      {point.replayed ? <span className="obs-quiet"> · replayed</span> : null}
      {point.low !== undefined &&
      point.low !== null &&
      point.high !== undefined &&
      point.high !== null ? (
        <span className="obs-readout-range">
          {" "}
          · Sample range {formatValue(point.low, unit)} to {formatValue(point.high, unit)}
          {point.samples ? ` (${point.samples.length} samples)` : ""}
        </span>
      ) : null}
      {step ? (
        <span className="obs-readout-range">
          {" "}
          · Expected range {formatValue(step.low, unit)} to {formatValue(step.high, unit)}
        </span>
      ) : null}
    </p>
  );
}
