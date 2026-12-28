import { AxisBottom, AxisLeft } from "@visx/axis";
import { Group } from "@visx/group";
import { scaleLinear, scaleUtc } from "@visx/scale";
import { Line, LinePath } from "@visx/shape";
import { memo, type ReactNode, useCallback, useMemo, useRef } from "react";
import type { BudgetPoint, BudgetStep, Commit, HistoryBudget, Suspects } from "../data/types";
import { IdHint } from "../lists/id-hint";
import { rangeOf, useSharedOrOwnConfidence } from "../shared/confidence";
import { formatTime, formatValue, nameOf, safeUrl, shortSha, toneOf } from "../shared/format";
import { cx, type PartClassNames, part } from "../shared/ui";
import { CommitPopover } from "./commit-popover";
import { ConfidenceLegend } from "./confidence-legend";
import { CursorLabels, CursorLines, type Spot, useChartCursor, useClearLabels } from "./cursor";
import {
  extent,
  formatTick,
  padded,
  type TextProps,
  timeOf,
  timeTick,
  timeTicks,
  useWidth,
} from "./measure";

type ChartClassNames = PartClassNames<
  | "part"
  | "point"
  | "samples"
  | "step"
  | "band"
  | "limit"
  | "suspect"
  | "span"
  | "divider"
  | "cursor"
  | "popover"
  | "legend"
>;

/** Props of {@link HistoryChart}. */
export interface HistoryChartProps {
  /** One budget's story: `history-budget`. */
  budget: HistoryBudget;
  height?: number;
  className?: string;
  classNames?: ChartClassNames;
}

const MARGIN = { top: 26, right: 12, bottom: 28 };
/** Room for a value and its unit beside the axis, which a long unit widens up to a point. */
const VALUES = { least: 52, most: 110, perCharacter: 6.4, edges: 14 };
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

/** The commit a mark opens: the one suspected, or the last of an unmeasured range. A gradual
 * move names none. */
const commitOf = (mark: Mark): Commit | undefined =>
  mark.kind === "gradual" ? undefined : mark.suspects.commits.at(-1);

/** Where everything the chart draws stands, in its own pixels. */
function layOut(budget: HistoryBudget, width: number, height: number) {
  const parts = partsOf(budget);
  const marks = marksOf(budget);
  const innerHeight = height - MARGIN.top - MARGIN.bottom;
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
    const unit = budget.stretches[each.stretch]?.measure_unit ?? budget.row.measure_unit;
    const longest = each.points.reduce(
      (most, point) => Math.max(most, formatValue(point.value, unit).length),
      0,
    );
    const values = Math.min(
      VALUES.most,
      Math.max(VALUES.least, Math.ceil(longest * VALUES.perCharacter) + VALUES.edges),
    );
    const plotWidth = Math.max(40, partWidth - values - MARGIN.right);
    const x = scaleUtc<number>({
      domain:
        each.from === each.to
          ? [new Date(each.from - 3_600_000), new Date(each.to + 3_600_000)]
          : [new Date(each.from), new Date(each.to)],
      range: [0, plotWidth],
    });
    // Fitted to the recorded ranges, whatever percentage is drawn, so a choice moves no point.
    const y = scaleLinear<number>({
      domain: padded(
        extent([
          ...each.points.flatMap((point) => [point.value, point.low, point.high, point.limit]),
          ...each.steps.flatMap(({ step }) => [step.low, step.high]),
        ]) ?? [0, 1],
      ),
      range: [innerHeight, 0],
      nice: true,
    });
    const clampX = (time: number) => Math.min(plotWidth, Math.max(0, x(new Date(time))));
    return {
      ...each,
      unit,
      plotWidth,
      axis: at + values,
      values,
      x,
      y,
      clampX,
      marks: marks
        .filter(
          (mark) =>
            stretchOfTime(budget, mark.at) === each.stretch ||
            (mark.until !== undefined && stretchOfTime(budget, mark.until) === each.stretch),
        )
        .map((mark) => ({
          ...mark,
          key: `${each.stretch} ${mark.kind} ${mark.at} ${mark.until ?? ""}`,
          from: clampX(mark.at),
          to: clampX(mark.until ?? mark.at),
        })),
      spots: each.points.map(
        (point): Spot => ({
          key: keyOf(point),
          point,
          unit,
          x: at + values + x(new Date(timeOf(point.measured_at))),
          y: MARGIN.top + y(point.value),
          part: { left: at, axis: at + values, right: at + values + plotWidth },
        }),
      ),
    };
  });
  return {
    placed,
    spots: placed.flatMap((each) => each.spots).sort((a, b) => a.x - b.x),
    heights: { top: MARGIN.top, bottom: MARGIN.top + innerHeight },
  };
}

type Layout = ReturnType<typeof layOut>;

const keyOf = (point: BudgetPoint) => `${point.measured_at} ${point.commit?.sha ?? ""}`;

/**
 * One budget's story drawn: each measurement at its time and height with its sample range,
 * every baseline step as its mean over its own measurements inside its expected range, the
 * limit as it stood at each measurement, and the commits suspected of each change. A budget
 * that came to measure something else is drawn in one part per stretch, each on its own scale
 * with its own unit, "Measured differently" and the commit between them; nothing crosses from
 * one part to the next. The newest step and its measurements carry the verdict's colour.
 *
 * A cursor reads the nearest measurement off both axes, and choosing a measurement or a
 * suspected commit's mark opens the commit behind it.
 */
export function HistoryChart({
  budget,
  height = 280,
  className,
  classNames,
}: HistoryChartProps): ReactNode {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const layout = useMemo(() => layOut(budget, width, height), [budget, width, height]);
  const { placed, spots, heights } = layout;
  const { confidence, setConfidence } = useSharedOrOwnConfidence();
  const cursor = useChartCursor(spots, heights, width);
  const drawing = useRef<HTMLDivElement>(null);
  useClearLabels(drawing);
  const openMark = useRef(cursor.open);
  openMark.current = cursor.open;
  // Stable, so the drawing is not drawn again each time the cursor moves.
  const onMark = useCallback(
    (key: string, opener: Element) => openMark.current({ of: "mark", key, opener }),
    [],
  );
  const spot = spots[cursor.at];
  const hasSamples = budget.points.some((point) => point.low !== undefined && point.low !== null);

  if (!spot) {
    return (
      <div ref={ref} className={cx("obs-history-chart", className)}>
        <ChartName budget={budget} />
        <p className="obs-quiet">No measurement in this window.</p>
      </div>
    );
  }

  const { opened } = cursor;
  const shown = opened && anchorOf(layout, opened.of, opened.key);
  const name = nameOf(budget.row);
  const { point } = spot;
  return (
    <figure ref={ref} className={cx("obs-history-chart", className)} data-stretches={placed.length}>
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
        <ConfidenceLegend
          recorded={budget.analysis.confidence.value}
          confidence={confidence}
          setConfidence={setConfidence}
        />
        <span className="obs-legend-item">
          <span className="obs-legend-swatch obs-legend-baseline" aria-hidden="true" /> Baseline
        </span>
        <span className="obs-legend-item">
          {/* Three of the chart's own dashes and the gaps between them. */}
          <svg className="obs-legend-limit" width="26" height="10" aria-hidden="true">
            <line
              className={part("obs-chart-limit", "limit", classNames)}
              x1="0"
              x2="26"
              y1="5"
              y2="5"
            />
          </svg>{" "}
          Limit
        </span>
      </div>
      <div
        ref={drawing}
        className="obs-chart-drawing"
        style={{ position: "relative" }}
        {...cursor.around}
      >
        <div
          ref={cursor.slider}
          role="slider"
          tabIndex={0}
          className="obs-chart-slider"
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
          aria-label={`Measurements of ${name}`}
          aria-valuemin={1}
          aria-valuemax={spots.length}
          aria-valuenow={cursor.at + 1}
          aria-valuetext={`${formatValue(point.value, spot.unit)}, measured ${formatTime(point.measured_at)}${point.commit ? `, commit ${shortSha(point.commit.sha)}` : ""}${point.replayed ? ", replayed from the commit before" : ""}`}
          onKeyDown={cursor.onKeyDown}
        />
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} {...cursor.drawing}>
          <title>{`History of ${name}: ${budget.points.length} measurements, ${budget.steps.length} baseline steps`}</title>
          <Story
            budget={budget}
            placed={placed}
            innerHeight={heights.bottom - heights.top}
            confidence={confidence}
            classNames={classNames}
            onMark={onMark}
          />
          <CursorLines spot={spot} heights={heights} classNames={classNames} />
        </svg>
        <CursorLabels
          spot={spot}
          heights={heights}
          width={width}
          onOpen={(opener) => cursor.open({ of: "spot", key: spot.key, opener })}
        />
        {opened && shown ? (
          <CommitPopover
            key={`${opened.of} ${opened.key}`}
            commit={shown.commit}
            measuredAt={shown.measuredAt}
            opener={opened.opener}
            onClose={cursor.close}
            className={part("obs-chart-popover", "popover", classNames)}
            style={{
              position: "absolute",
              left: shown.x,
              // On the side of its mark with more room, and never past the chart's sides.
              ...(shown.y < height / 2 ? { top: shown.y + 12 } : { bottom: height - shown.y + 12 }),
              transform: `translateX(max(${-shown.x}px, min(-50%, calc(${width - shown.x}px - 100%))))`,
            }}
          />
        ) : null}
      </div>
      {placed.length > 1 ? (
        <figcaption className="obs-visually-hidden">
          {placed.length} parts, one per way of measuring:{" "}
          {placed.map((each) => each.unit).join(", then ")}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** Where a popover points and what it is of; nothing once its measurement or mark is gone, as
 * when the window changes. */
function anchorOf(
  { placed, spots }: Layout,
  of: "spot" | "mark",
  key: string,
):
  | { x: number; y: number; commit: Commit | undefined; measuredAt: string | undefined }
  | undefined {
  if (of === "spot") {
    const spot = spots.find((each) => each.key === key);
    return (
      spot && {
        x: spot.x,
        y: spot.y,
        commit: spot.point.commit ?? undefined,
        measuredAt: spot.point.measured_at,
      }
    );
  }
  for (const { axis, marks } of placed) {
    const mark = marks.find((each) => each.key === key);
    if (mark)
      return {
        x: axis + (mark.from + mark.to) / 2,
        y: MARGIN.top - 9,
        commit: commitOf(mark),
        measuredAt: undefined,
      };
  }
  return undefined;
}

/** Everything the chart draws but its cursor. */
const Story = memo(function Story({
  budget,
  placed,
  innerHeight,
  confidence,
  classNames,
  onMark,
}: {
  budget: HistoryBudget;
  placed: Layout["placed"];
  innerHeight: number;
  /** What the expected ranges are drawn at; as recorded when absent. */
  confidence: number | undefined;
  classNames: ChartClassNames | undefined;
  onMark: (key: string, opener: Element) => void;
}): ReactNode {
  const newestStretch = budget.stretches.length - 1;
  const newestStep = budget.steps.reduce(
    (found, step, index) => (step.stretch === newestStretch ? index : found),
    -1,
  );
  const tone = toneOf(budget.row.state);
  return (
    <>
      {placed.map((each, index) => {
        const { unit, plotWidth, x, y, clampX, marks } = each;
        const limits = each.points.filter(
          (point) => point.limit !== undefined && point.limit !== null,
        );
        const next = placed[index + 1];
        const nextStretch = next ? budget.stretches[next.stretch] : undefined;
        return (
          <Group key={each.stretch} left={each.axis} top={MARGIN.top}>
            <g
              className={part("obs-chart-part", "part", classNames)}
              data-part="stretch"
              data-stretch={each.stretch}
              data-unit={unit}
            >
              <text className="obs-chart-label obs-chart-unit" x={4 - each.values} y={-12}>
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
                tickFormat={formatTick}
                tickLabelProps={(value) => timeTick(value, "obs-chart-label obs-tick-x")}
              />
              {each.steps.map(({ step, index: stepIndex }) => {
                const from = clampX(timeOf(step.from));
                const to = clampX(timeOf(step.to));
                const range = rangeOf(step, confidence);
                // A range wider than the scale was fitted to is cut at the plot's edge.
                const top = Math.max(0, y(range.high));
                const bottom = Math.min(innerHeight, y(range.low));
                const stepTone = stepIndex === newestStep ? tone : "neutral";
                return (
                  <g key={stepIndex} data-step={stepIndex}>
                    <rect
                      className={part(`obs-chart-band obs-tone-${stepTone}`, "band", classNames)}
                      data-part="band"
                      data-step={stepIndex}
                      data-low={range.low}
                      data-high={range.high}
                      x={from}
                      width={Math.max(1, to - from)}
                      y={top}
                      height={Math.max(1, bottom - top)}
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
                      <title>{`Baseline ${formatValue(step.mean, unit)} from ${formatTime(step.from)} to ${formatTime(step.to)}; expected range ${formatValue(range.low, unit)} to ${formatValue(range.high, unit)}`}</title>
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
                    const end = nextPoint ? x(new Date(timeOf(nextPoint.measured_at))) : plotWidth;
                    return [
                      { x: start, y: y(limit) },
                      { x: end, y: y(limit) },
                    ];
                  })}
                  x={(point) => point.x}
                  y={(point) => point.y}
                />
              ) : null}
              {marks.map((mark) => {
                const commit = commitOf(mark);
                const { from, to, key } = mark;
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
                return commit ? (
                  <MarkButton key={key} label={mark.label} onOpen={(opener) => onMark(key, opener)}>
                    {drawn}
                  </MarkButton>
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
                  <g
                    key={keyOf(point)}
                    className={part("obs-chart-point", "point", classNames)}
                    data-part="point"
                    data-at={point.measured_at}
                    data-value={point.value}
                    data-sha={point.commit?.sha}
                    data-replayed={point.replayed ? "true" : undefined}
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
                transform={`translate(${plotWidth + MARGIN.right + DIVIDER / 2 - VALUES.least / 2}, 0)`}
              >
                <Line
                  from={{ x: 0, y: -6 }}
                  to={{ x: 0, y: innerHeight }}
                  className="obs-chart-divider-line"
                />
                <text className="obs-chart-label" x={0} y={innerHeight / 2 - 8} textAnchor="middle">
                  Measured
                </text>
                <text className="obs-chart-label" x={0} y={innerHeight / 2 + 6} textAnchor="middle">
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
    </>
  );
});

/** A mark that opens the commit it is suspected of. */
function MarkButton({
  label,
  onOpen,
  children,
}: {
  label: string;
  onOpen: (opener: Element) => void;
  children: ReactNode;
}): ReactNode {
  return (
    // biome-ignore lint/a11y/useSemanticElements: SVG has no button element
    <g
      role="button"
      tabIndex={0}
      className="obs-chart-mark"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={(event) => onOpen(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen(event.currentTarget);
      }}
    >
      {children}
    </g>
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
