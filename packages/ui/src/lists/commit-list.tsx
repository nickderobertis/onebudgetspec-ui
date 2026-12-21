import type { ReactNode } from "react";
import type { HistoryBudget } from "../data/types";
import { formatTime, formatValue } from "../shared/format";
import {
  cx,
  type PartClassNames,
  part,
  type RenderCommitExtra,
  type RenderLink,
  useUiSettings,
} from "../shared/ui";
import { CommitRef, OwnLink } from "./parts";

/** Props of {@link CommitList}. */
export interface CommitListProps {
  budget: HistoryBudget;
  /** The most measurements listed, newest first; every one when absent. */
  limit?: number;
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  className?: string;
  classNames?: PartClassNames<"item" | "suspected" | "value">;
}

/** The commits suspected of any change a story holds. */
export function suspectedShas(budget: HistoryBudget): Set<string> {
  const shas = new Set<string>();
  const add = (commits: readonly { sha: string }[] | undefined) => {
    for (const commit of commits ?? []) shas.add(commit.sha);
  };
  if (budget.row.commit_related) {
    add(budget.row.suspects?.commits);
    for (const regression of budget.regressions) add(regression.suspects?.commits);
  }
  return shas;
}

/**
 * Each measurement of a budget, newest first: its value and time, its commit linked to its host,
 * the suspected ones marked, and a result's own link. A budget not caused by commits lists its
 * times alone.
 */
export function CommitList(props: CommitListProps): ReactNode {
  const { budget, limit, className, classNames } = props;
  const { renderLink, renderCommitExtra } = useUiSettings(props);
  const suspected = suspectedShas(budget);
  const newestFirst = [...budget.points].reverse();
  const listed = limit === undefined ? newestFirst : newestFirst.slice(0, limit);
  if (listed.length === 0) return <p className="obs-quiet">No measurement in this window.</p>;
  return (
    <ol className={cx("obs-commit-list", className)} aria-label="Measurements">
      {listed.map((point) => {
        const unit = budget.stretches[point.stretch]?.measure_unit ?? budget.row.measure_unit;
        const commit = budget.row.commit_related ? (point.commit ?? undefined) : undefined;
        const isSuspect = commit !== undefined && suspected.has(commit.sha);
        const link = point.link ?? undefined;
        return (
          <li
            key={`${point.measured_at} ${point.commit?.sha ?? ""}`}
            className={cx(
              part("obs-commit-item", "item", classNames),
              isSuspect && part("obs-suspected", "suspected", classNames),
            )}
            data-sha={commit?.sha}
            data-suspected={isSuspect ? "true" : undefined}
          >
            {commit ? (
              <CommitRef
                commit={commit}
                renderLink={renderLink}
                renderCommitExtra={renderCommitExtra}
              />
            ) : (
              <span className="obs-commit-time">{formatTime(point.measured_at)}</span>
            )}
            {isSuspect ? <span className="obs-tag obs-suspected-tag">◆ Suspected</span> : null}
            {point.replayed ? <span className="obs-tag">Replayed</span> : null}
            <span className={part("obs-commit-value", "value", classNames)}>
              {formatValue(point.value, unit)}
              <span className="obs-quiet obs-time">measured {formatTime(point.measured_at)}</span>
            </span>
            <OwnLink link={link} renderLink={renderLink} />
          </li>
        );
      })}
    </ol>
  );
}
