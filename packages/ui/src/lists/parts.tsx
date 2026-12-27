// Small pieces every list shares: a commit, a change's words, the step glyph and a link.
import type { ReactNode } from "react";
import type { BudgetRow, Commit, Link, Suspects } from "../data/types";
import {
  formatChange,
  formatSigma,
  formatTime,
  shortSha,
  stateWord,
  toneOf,
} from "../shared/format";
import { ExternalLink, type RenderCommitExtra, type RenderLink, useUiSettings } from "../shared/ui";
import { Hint } from "./hint";

/** A commit: its short hash as a link to its host where it has an http or https address, its
 * summary and its time, and what the consumer adds to it. */
export function CommitRef({
  commit,
  renderLink,
  renderCommitExtra,
  summary = true,
}: {
  commit: Commit;
  renderLink: RenderLink;
  renderCommitExtra?: RenderCommitExtra | undefined;
  summary?: boolean;
}): ReactNode {
  return (
    <span className="obs-commit">
      {summary && commit.summary ? (
        <span className="obs-commit-summary" title={commit.summary}>
          {commit.summary}
        </span>
      ) : null}
      <ExternalLink
        url={commit.url}
        className="obs-commit-sha obs-mono"
        label={`Commit ${shortSha(commit.sha)}${commit.summary ? `: ${commit.summary}` : ""}`}
        renderLink={renderLink}
      >
        {shortSha(commit.sha)}
      </ExternalLink>
      <span className="obs-quiet obs-commit-time">{formatTime(commit.committed_at)}</span>
      {renderCommitExtra ? (
        <span className="obs-commit-extra">{renderCommitExtra(commit)}</span>
      ) : null}
    </span>
  );
}

/** The commits a change is suspected of: one named commit, a range none of which was measured,
 * or a gradual move's span, which names none. */
export function SuspectRef({
  suspects,
  renderLink,
  renderCommitExtra,
}: {
  suspects: Suspects;
  renderLink: RenderLink;
  renderCommitExtra?: RenderCommitExtra | undefined;
}): ReactNode {
  if (suspects.span) {
    return (
      <span className="obs-suspect obs-suspect-gradual">
        <span>Gradual, no single commit</span>{" "}
        <span className="obs-quiet">
          {shortSha(suspects.span.first.sha)}…{shortSha(suspects.span.last.sha)} ·{" "}
          {formatTime(suspects.span.first.committed_at)} to{" "}
          {formatTime(suspects.span.last.committed_at)}
        </span>
      </span>
    );
  }
  const last = suspects.commits[suspects.commits.length - 1];
  if (!last) return null;
  if (suspects.total > 1) {
    return (
      <span className="obs-suspect obs-suspect-range">
        <span>{suspects.total} commits, none measured before the last</span>{" "}
        <CommitRef
          commit={last}
          renderLink={renderLink}
          renderCommitExtra={renderCommitExtra}
          summary={false}
        />
      </span>
    );
  }
  return (
    <span className="obs-suspect">
      <CommitRef commit={last} renderLink={renderLink} renderCommitExtra={renderCommitExtra} />
    </span>
  );
}

/** Whether a row's change has suspects its source could not supply: every change of a budget
 * commits cause names its suspects, so their absence there is the source's, not the change's. */
export function suspectsUnavailable(
  row: Pick<BudgetRow, "commit_related" | "change" | "suspects">,
): boolean {
  return row.commit_related && row.change !== undefined && row.change !== null && !row.suspects;
}

/** Said in place of the suspects a source could not supply for a change, so their absence does
 * not read as a change no commit is suspected of. */
export function SuspectsUnavailable({
  row,
  name = row.id,
}: {
  row: Pick<BudgetRow, "id">;
  /** What the view calls the budget. */
  name?: string;
}): ReactNode {
  return (
    <span className="obs-quiet obs-suspects-unavailable">
      Suspects not available
      <Hint label={`About the suspects of ${name}`}>
        This export predates suspects for every change: written before onebudgetspec 0.3.4, it names
        the commits suspected only of the change its budget shows over the whole history.
      </Hint>
    </span>
  );
}

/** A budget's or a result's own link, by its label; nothing where there is none. */
export function OwnLink({
  link,
  renderLink,
}: {
  link: Link | null | undefined;
  renderLink: RenderLink;
}): ReactNode {
  if (!link) return null;
  return (
    <ExternalLink
      url={link.url}
      className="obs-own-link"
      label={link.label}
      renderLink={renderLink}
    >
      {link.label}
    </ExternalLink>
  );
}

/** A row's change as absolute and relative, such as `+46.2 ms (+24%)`; absent with no change. */
export function changeText(row: Pick<BudgetRow, "change" | "measure_unit">): string | undefined {
  return row.change ? formatChange(row.change, row.measure_unit) : undefined;
}

/** The verdict and size of a row's change, such as `Worse · 4.4σ`. */
export function verdictText(row: Pick<BudgetRow, "change" | "state">): string {
  const word = stateWord(row.state);
  return row.change ? `${word} · ${formatSigma(row.change.noise_ratio)}` : word;
}

/** A small step in the verdict's colour, the consumer's own icon where it gives one: a rise
 * where the figure rose, a fall where it fell. */
export function StepGlyph({ state, direction }: Pick<BudgetRow, "state" | "direction">): ReactNode {
  const tone = toneOf(state);
  // The glyph rises where the figure rose: worse under max and better under min rise.
  const rises = (tone === "worse") === (direction === "max");
  const flat = tone === "neutral";
  const { icons } = useUiSettings();
  const Icon = flat ? icons?.stepFlat : rises ? icons?.stepUp : icons?.stepDown;
  if (Icon) {
    return (
      <span className={`obs-step-icon obs-glyph-${tone}`} aria-hidden="true">
        <Icon tone={tone} />
      </span>
    );
  }
  const d = flat ? "M1 9 H19" : rises ? "M1 13 H7 L10 4 H19" : "M1 4 H7 L10 13 H19";
  return (
    <svg
      className={`obs-step-glyph obs-mark obs-tone-${tone}`}
      width="20"
      height="16"
      viewBox="0 0 20 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

/** The arrow of a verdict, the consumer's own icon where it gives one: the one coloured mark
 * where no chart stands. */
export function VerdictArrow({ state }: Pick<BudgetRow, "state">): ReactNode {
  const tone = toneOf(state);
  const { icons } = useUiSettings();
  if (tone === "neutral") return null;
  const Icon = icons?.[tone];
  return (
    <span className={`obs-glyph obs-glyph-${tone}`} aria-hidden="true">
      {Icon ? <Icon tone={tone} /> : tone === "worse" ? "▲" : "▼"}
    </span>
  );
}

/** Why a budget is learning or unmeasured, behind a hint beside its word. */
export function Reason({
  row,
  name = row.id,
}: {
  row: Pick<BudgetRow, "reason" | "state" | "id">;
  /** What the view calls the budget. */
  name?: string;
}): ReactNode {
  if (!row.reason) return null;
  return <Hint label={`Why ${name} is ${stateWord(row.state).toLowerCase()}`}>{row.reason}</Hint>;
}

/** The short label of a regression whose steps were found under its repository's own settings
 * before the saved results began. */
export function SavedSteps({ row }: { row: Pick<BudgetRow, "regression"> }): ReactNode {
  if (!row.regression?.saved_steps) return null;
  return (
    <span className="obs-tag">
      Saved steps{" "}
      <Hint label="About saved steps">
        This regression began before the saved results, so its steps were found under the
        repository's own settings when they were saved, not under the settings shown here.
      </Hint>
    </span>
  );
}
