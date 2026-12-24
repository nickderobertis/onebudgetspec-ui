import type { ReactNode } from "react";
import { isNotInExport, useBudgetChange } from "../data/provider";
import type { BudgetRow, ChangeQuery, HistoryChange } from "../data/types";
import {
  counted,
  formatAmount,
  formatTime,
  formatValue,
  shortSha,
  stateWord,
} from "../shared/format";
import {
  cx,
  type PartClassNames,
  part,
  type RenderCommitExtra,
  type RenderLink,
  useUiSettings,
} from "../shared/ui";
import { unavailableReason } from "../shared/unavailable";
import { Hint } from "./hint";
import { changeText, OwnLink, Reason, StepGlyph, SuspectRef, verdictText } from "./parts";
import { UnavailableMark } from "./unavailable";

/** What a change component shows: a change asked through the nearest provider, or its document. */
export type ChangeInput =
  { query: ChangeQuery; change?: undefined } | { change: HistoryChange; query?: undefined };

/** What every change component says when an export does not hold the change. */
export const NOT_IN_EXPORT = "This change is not in this export";

function useChange(input: ChangeInput) {
  const asked = useBudgetChange(input.change ? undefined : input.query);
  return input.change ? { data: input.change, error: undefined, loading: false } : asked;
}

function Failure({ error }: { error: Error }): ReactNode {
  return (
    <p role="status" className="obs-error">
      {isNotInExport(error) ? NOT_IN_EXPORT : error.message}
    </p>
  );
}

const STATE_SENTENCE: Record<HistoryChange["state"], string> = {
  measured: "measured",
  pending: "no result yet",
  unmeasured: "not measured",
  unavailable: "its result could not be read",
};

/** Props of {@link ChangeSummary}. */
export type ChangeSummaryProps = ChangeInput & { className?: string };

/** One change's result in a line: its state and how many of its budgets are in each state,
 * every count the whole change's. */
export function ChangeSummary(props: ChangeSummaryProps): ReactNode {
  const { data, error } = useChange(props);
  if (error) return <Failure error={error} />;
  if (!data) return <p className="obs-quiet">Loading…</p>;
  const totals = data.totals;
  const reason = unavailableReason(data);
  const parts = (
    ["worse", "fixed", "accepted", "better", "normal", "learning", "unmeasured"] as const
  )
    .filter((state) => totals[state] > 0)
    .map((state) => `${totals[state].toLocaleString("en-US")} ${stateWord(state).toLowerCase()}`);
  return (
    <p className={cx("obs-change-summary", props.className)} data-state={data.state}>
      <span className="obs-change-ref">{data.ref}</span>
      {data.head ? <span className="obs-quiet obs-mono"> {shortSha(data.head)}</span> : null}
      {reason ? (
        <span>
          : not judged <UnavailableMark reason={reason} of={data.unit} />
        </span>
      ) : (
        <span>: {STATE_SENTENCE[data.state]}</span>
      )}
      {data.state === "measured" ? (
        <span>
          ; {parts.join(", ")} of {counted(totals.budgets, "budget")}
        </span>
      ) : null}
      {totals.over_limit > 0 ? (
        <span>, {totals.over_limit.toLocaleString("en-US")} over their limit</span>
      ) : null}
      {data.reason && !reason ? <span className="obs-quiet"> ({data.reason})</span> : null}
    </p>
  );
}

/** Props of {@link ChangeBudgets}. */
export type ChangeBudgetsProps = ChangeInput & {
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  className?: string;
  classNames?: PartClassNames<"row" | "change" | "removed">;
};

/** The budgets of one change, each judged against its base: its value, its change and its
 * verdict. A result that read worse at first and that later base results did not confirm reads
 * Normal, both figures in its tooltip. */
export function ChangeBudgets(props: ChangeBudgetsProps): ReactNode {
  const { data, error } = useChange(props);
  const { renderLink, renderCommitExtra } = useUiSettings(props);
  if (error) return <Failure error={error} />;
  if (!data) return <p className="obs-quiet">Loading…</p>;
  // The summary says why; a list here would read as a change that measured nothing.
  if (unavailableReason(data)) return null;
  return (
    <div className={cx("obs-change-budgets", props.className)}>
      <ul className="obs-list" aria-label={`Budgets of ${data.ref}`}>
        {data.rows.map((row) => (
          <ChangeRow
            key={`${row.unit}\n${row.file}\n${row.id}`}
            row={row}
            renderLink={renderLink}
            renderCommitExtra={renderCommitExtra}
            classNames={props.classNames}
          />
        ))}
      </ul>
      {data.removed.length > 0 ? (
        <ul className="obs-list" aria-label="No longer declared">
          {data.removed.map((removed) => (
            <li
              key={`${removed.file}\n${removed.id}`}
              className={part("obs-row", "removed", props.classNames)}
            >
              <span className="obs-name">{removed.id}</span>{" "}
              <span className="obs-quiet">{removed.file}</span>{" "}
              <span>
                No longer declared, while{" "}
                {formatAmount(removed.regression.amount, removed.measure_unit)} worse
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ChangeRow({
  row,
  renderLink,
  renderCommitExtra,
  classNames,
}: {
  row: BudgetRow;
  renderLink: RenderLink;
  renderCommitExtra: RenderCommitExtra | undefined;
  classNames: PartClassNames<"row" | "change" | "removed"> | undefined;
}): ReactNode {
  const unit = row.measure_unit;
  const unconfirmed = row.unconfirmed ?? undefined;
  return (
    <li
      className={part("obs-row obs-change-row", "row", classNames)}
      data-state={row.state}
      data-id={row.id}
    >
      <StepGlyph state={row.state} direction={row.direction} />
      <span className="obs-name">{row.id}</span>
      <span className="obs-quiet obs-where">{row.path.join("/")}</span>
      <span className="obs-value">
        {row.current === undefined || row.current === null
          ? "No result"
          : formatValue(row.current, unit)}
        {row.measured_at ? (
          <span className="obs-quiet obs-time"> {formatTime(row.measured_at)}</span>
        ) : null}
      </span>
      <span className={part("obs-change", "change", classNames)}>{changeText(row) ?? ""}</span>
      <span className="obs-verdict">
        {verdictText(row)}
        <Reason row={row} />
        {unconfirmed ? (
          <Hint label={`Why ${row.id} reads normal`}>
            It read worse at first: {formatValue(unconfirmed.value, unit)} at{" "}
            {formatTime(unconfirmed.measured_at)}. Later base results did not confirm it: their
            level is {formatValue(unconfirmed.later.mean, unit)} over{" "}
            {unconfirmed.later.measurements} measurements.
          </Hint>
        ) : null}
      </span>
      {row.commit_related && row.suspects ? (
        <SuspectRef
          suspects={row.suspects}
          renderLink={renderLink}
          renderCommitExtra={renderCommitExtra}
        />
      ) : null}
      <OwnLink link={row.result_link ?? row.link} renderLink={renderLink} />
    </li>
  );
}
