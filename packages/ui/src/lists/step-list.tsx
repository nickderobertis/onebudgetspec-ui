import type { ReactNode } from "react";
import type { HistoryBudget } from "../data/types";
import { rangeOf, useChosenConfidence } from "../shared/confidence";
import { formatAmount, formatTime, formatValue } from "../shared/format";
import {
  cx,
  type PartClassNames,
  part,
  type RenderCommitExtra,
  type RenderLink,
  useUiSettings,
} from "../shared/ui";
import { SuspectRef } from "./parts";

/** Props of {@link StepList}. */
export interface StepListProps {
  budget: HistoryBudget;
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  className?: string;
  classNames?: PartClassNames<"step" | "limit">;
}

/**
 * Each baseline step of a budget, newest first, with its dates, its level and noise and its
 * expected range, and each change of its limit with the commits that made it.
 */
export function StepList(props: StepListProps): ReactNode {
  const { budget, className, classNames } = props;
  const { renderLink, renderCommitExtra } = useUiSettings(props);
  const confidence = useChosenConfidence();
  const steps = budget.steps.map((step, index) => ({ step, index })).reverse();
  return (
    <div className={cx("obs-step-list", className)}>
      <ol className="obs-steps" aria-label="Baseline steps">
        {steps.map(({ step, index }) => {
          const unit = budget.stretches[step.stretch]?.measure_unit ?? budget.row.measure_unit;
          const range = rangeOf(step, confidence);
          const before = budget.steps[index - 1];
          const moved =
            before && before.stretch === step.stretch ? step.mean - before.mean : undefined;
          return (
            <li key={index} className={part("obs-step", "step", classNames)} data-step={index}>
              <span className="obs-step-dates">
                {formatTime(step.from)} to {formatTime(step.to)}
              </span>
              <span className="obs-step-level">
                {formatValue(step.mean, unit)}{" "}
                <span className="obs-quiet">± {formatValue(step.sd)}</span>
              </span>
              <span className="obs-quiet obs-step-range">
                Expected range {formatValue(range.low, unit)} to {formatValue(range.high, unit)}
              </span>
              <span className="obs-step-move">
                {moved === undefined ? "first measured" : formatAmount(moved, unit)}
              </span>
              <span className="obs-quiet">{step.measurements} measurements</span>
            </li>
          );
        })}
      </ol>
      {budget.limits.length > 0 ? (
        <ol className="obs-limits" aria-label="Limits">
          {[...budget.limits].reverse().map((limit) => {
            const unit = budget.row.measure_unit;
            return (
              <li key={limit.at} className={part("obs-limit", "limit", classNames)}>
                <span>
                  {limit.from === undefined || limit.from === null
                    ? `Limit ${formatValue(limit.to, unit)}`
                    : `Limit ${formatValue(limit.from, unit)} → ${formatValue(limit.to, unit)}`}
                </span>
                <span className="obs-quiet">from {formatTime(limit.at)}</span>
                {limit.from !== undefined &&
                limit.from !== null &&
                limit.commits.commits.length > 0 ? (
                  <SuspectRef
                    suspects={limit.commits}
                    renderLink={renderLink}
                    renderCommitExtra={renderCommitExtra}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
