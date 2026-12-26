import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { RangeStrip } from "../charts/range-strip";
import { TrendSpark } from "../charts/trend-spark";
import { useBudgetPages } from "../data/provider";
import type { BudgetRow, ListQuery } from "../data/types";
import { formatTime, formatValue, linkOf, nameOf } from "../shared/format";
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
import { IdHint } from "./id-hint";
import {
  changeText,
  OwnLink,
  Reason,
  SavedSteps,
  StepGlyph,
  SuspectRef,
  SuspectsUnavailable,
  suspectsUnavailable,
  verdictText,
} from "./parts";
import { UnavailableMark } from "./unavailable";

/** The parts of a {@link BudgetList} a consumer can class. */
export type BudgetListPart =
  "list" | "row" | "name" | "values" | "change" | "suspect" | "phoneRow" | "more" | "empty";

/** Props of {@link BudgetList}. */
export interface BudgetListProps {
  /** What to read, a page at a time, through the nearest `BudgetDataProvider`. */
  query?: ListQuery | undefined;
  /** Rows to show as given, in place of a query. */
  rows?: readonly BudgetRow[] | undefined;
  /** The list's accessible name. */
  label?: string;
  /** Where one budget's page is: its name links there when given. */
  hrefFor?: ((row: BudgetRow) => string) | undefined;
  /** Each unit's label; the unit itself where none is given. */
  unitLabels?: Readonly<Record<string, string>> | undefined;
  /** Said where no row passes. */
  emptyText?: string;
  /** The most rows kept on the page at once; rows further away are dropped and read back
   * from what was loaded as the reader scrolls. */
  maxRendered?: number;
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  className?: string;
  classNames?: PartClassNames<BudgetListPart>;
}

/** Whether `element` stands inside the viewport now. */
function inView(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return (
    rect.bottom >= 0 && rect.top <= (window.innerHeight || document.documentElement.clientHeight)
  );
}

/** Calls `forward` as the `bottom` sentinel nears the view and `backward` as the `top` one does,
 * and again where one is in view still once the rows on the page move. */
function useReadOn({
  top,
  bottom,
  backward,
  forward,
  count,
  start,
  answer,
}: {
  top: RefObject<HTMLLIElement | null>;
  bottom: RefObject<HTMLLIElement | null>;
  backward: () => void;
  forward: () => void;
  /** How many rows are read, where those on the page start, and the answer they are from: a
   * change of any moves the rows. Newer results can replace as many rows as were there. */
  count: number;
  start: number;
  answer: unknown;
}): void {
  const move = useRef({ backward, forward });
  move.current = { backward, forward };
  const watch = useCallback(
    (once: boolean) => {
      if (typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          // A notification can arrive after the rows it was taken over have moved the sentinel
          // away, so it reads on only when the sentinel is in view still.
          if (!entry.isIntersecting || !inView(entry.target)) continue;
          if (entry.target === bottom.current) move.current.forward();
          if (entry.target === top.current) move.current.backward();
        }
        if (once) observer.disconnect();
      });
      if (bottom.current) observer.observe(bottom.current);
      if (top.current) observer.observe(top.current);
      return () => observer.disconnect();
    },
    [top, bottom],
  );
  useEffect(() => watch(false), [watch]);
  // A sentinel already in view when more arrives, or when the rows on the page move, reads on:
  // an observer only says when a sentinel enters or leaves the view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check whenever the rows move
  useEffect(() => watch(true), [watch, count, start, answer]);
}

/** The height a row is taken to have where it is not drawn. */
const ROW_ESTIMATE = 72;

/**
 * Budgets one row each, in the query's order, loading the next page only as the reader nears
 * the end. On a desktop a row shows its baseline and current values inline with its trend, then
 * where it stands, its change and the suspected commit; on a phone it collapses to its name and
 * change and opens on a tap.
 */
export function BudgetList(props: BudgetListProps): ReactNode {
  const {
    query,
    rows: given,
    label = "Budgets",
    emptyText = "No budget matches.",
    maxRendered = 120,
    className,
    classNames,
  } = props;
  const settings = useUiSettings(props);
  const pages = useBudgetPages(given ? undefined : query);
  const rows = given ?? pages.rows;
  const [start, setStart] = useState(0);
  const listKey = given ? "given" : JSON.stringify(query ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: listKey names the question whose change resets the window
  useEffect(() => setStart(0), [listKey]);
  const end = Math.min(rows.length, start + maxRendered);
  const shown = rows.slice(start, end);
  // A unit's label as the list's own answer names it, where the consumer gave none.
  const listedLabels = useMemo(
    () => new Map((pages.data?.units ?? []).map((unit) => [unit.unit, unit.label])),
    [pages.data],
  );
  const missing = (given ? [] : (pages.data?.units ?? [])).flatMap((unit) => {
    const reason = unavailableReason(unit);
    const of = props.unitLabels?.[unit.unit] ?? unit.label;
    return reason === undefined ? [] : [{ unit: unit.unit, label: of, reason }];
  });
  const noneAvailable = missing.length > 0 && missing.length === pages.data?.units.length;
  const repeated = useMemo(() => {
    const units = new Map<string, Set<string>>();
    for (const row of rows) {
      const seen = units.get(nameOf(row)) ?? new Set<string>();
      seen.add(row.unit);
      units.set(nameOf(row), seen);
    }
    return new Set([...units].filter(([, seen]) => seen.size > 1).map(([name]) => name));
  }, [rows]);

  const top = useRef<HTMLLIElement>(null);
  const bottom = useRef<HTMLLIElement>(null);
  const forward = () => {
    if (end < rows.length)
      setStart(
        Math.min(rows.length - Math.floor(maxRendered / 2), start + Math.floor(maxRendered / 2)),
      );
    else if (!given && pages.hasMore) pages.more();
  };
  const backward = () => {
    const spacer = top.current;
    if (start === 0 || !spacer) return;
    // Back to the rows the reader has scrolled to: as many above the viewport's top as the
    // spacer's top has gone past it, and a margin above those.
    const passed = Math.floor(-spacer.getBoundingClientRect().top / ROW_ESTIMATE);
    const quarter = Math.max(1, Math.floor(maxRendered / 4));
    setStart(Math.max(0, Math.min(start - quarter, passed - quarter)));
  };
  useReadOn({ top, bottom, backward, forward, count: rows.length, start, answer: pages.data });

  const moreLeft = end < rows.length || (!given && pages.hasMore);
  return (
    <div
      className={cx("obs-budget-list", className)}
      data-rows={rows.length}
      data-rendered={shown.length}
    >
      {pages.error ? (
        <p role="alert" className="obs-error">
          {pages.error.message}
        </p>
      ) : null}
      <ul
        className={part("obs-list", "list", classNames)}
        aria-label={label}
        aria-busy={pages.loading || undefined}
      >
        <li
          ref={top}
          className="obs-sentinel"
          aria-hidden="true"
          style={{ height: start * ROW_ESTIMATE }}
        />
        {shown.map((row) => (
          <BudgetListRow
            key={`${row.unit}\n${row.file}\n${row.id}`}
            row={row}
            showUnit={repeated.has(nameOf(row))}
            unitLabel={props.unitLabels?.[row.unit] ?? listedLabels.get(row.unit) ?? row.unit}
            href={props.hrefFor?.(row)}
            renderLink={settings.renderLink}
            renderCommitExtra={settings.renderCommitExtra}
            classNames={classNames}
          />
        ))}
        <li
          ref={bottom}
          className="obs-sentinel"
          aria-hidden="true"
          style={{ height: Math.max(1, (rows.length - end) * ROW_ESTIMATE) }}
        />
      </ul>
      {missing.map(({ unit, label: of, reason }) => (
        <p key={unit} className="obs-unavailable-unit">
          {of} <UnavailableMark reason={reason} of={of} />
        </p>
      ))}
      {!pages.loading && rows.length === 0 && !noneAvailable ? (
        <p className={part("obs-empty", "empty", classNames)}>{emptyText}</p>
      ) : null}
      {pages.loading ? <p className="obs-quiet obs-loading">Loading…</p> : null}
      {moreLeft ? (
        <button
          type="button"
          className={part("obs-button obs-more", "more", classNames)}
          onClick={forward}
        >
          Show more
        </button>
      ) : null}
    </div>
  );
}

/** One budget's row, drawn for a desktop and for a phone; the stylesheet shows one. */
function BudgetListRow({
  row,
  showUnit,
  unitLabel,
  href,
  renderLink,
  renderCommitExtra,
  classNames,
}: {
  row: BudgetRow;
  showUnit: boolean;
  unitLabel: string;
  href: string | undefined;
  renderLink: RenderLink;
  renderCommitExtra: RenderCommitExtra | undefined;
  classNames: PartClassNames<BudgetListPart> | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const detail = useId();
  const change = changeText(row);
  const where = [unitLabel, row.path.join("/")].filter(Boolean).join(" / ");
  const called = nameOf(row);
  const name = href ? renderLink({ href, children: called, className: "obs-row-link" }) : called;
  const unit = row.measure_unit;
  const current =
    row.current === undefined || row.current === null ? undefined : formatValue(row.current, unit);
  const time = row.measured_at ? formatTime(row.measured_at) : undefined;
  const link = linkOf(row);
  const suspects = row.commit_related ? (row.suspects ?? undefined) : undefined;
  return (
    <li
      className={part("obs-row", "row", classNames)}
      data-state={row.state}
      data-id={row.id}
      data-unit={row.unit}
      data-file={row.file}
    >
      <div className="obs-row-desktop">
        <div className={part("obs-row-name", "name", classNames)}>
          <span className="obs-name">
            {name}
            <IdHint row={row} />
          </span>
          <span className="obs-quiet obs-where">{where}</span>
        </div>
        <div className={part("obs-row-values", "values", classNames)}>
          <span className="obs-value obs-baseline-value" title="Baseline">
            {row.baseline ? formatValue(row.baseline.mean) : ""}
          </span>
          <TrendSpark trend={row.trend} baseline={row.baseline} unit={unit} />
          <span className="obs-value obs-current-value">
            {current ?? "No result"}
            {time ? <span className="obs-quiet obs-time">{time}</span> : null}
          </span>
        </div>
        <div className="obs-row-strip">
          <RangeStrip row={row} />
        </div>
        <div className={part("obs-row-change", "change", classNames)}>
          {change ? (
            <span className="obs-change">
              {change}
              {row.change?.from_zero ? <FromZero /> : null}
            </span>
          ) : null}
          <span className="obs-verdict">
            {verdictText(row)}
            <Reason row={row} name={called} />
          </span>
          <SavedSteps row={row} />
        </div>
        <div className={part("obs-row-suspect", "suspect", classNames)}>
          {suspects ? (
            <SuspectRef
              suspects={suspects}
              renderLink={renderLink}
              renderCommitExtra={renderCommitExtra}
            />
          ) : suspectsUnavailable(row) ? (
            <SuspectsUnavailable row={row} name={called} />
          ) : null}
          <OwnLink link={link} renderLink={renderLink} />
        </div>
      </div>
      <div className={part("obs-row-phone", "phoneRow", classNames)}>
        <button
          type="button"
          className="obs-row-toggle"
          aria-expanded={open}
          aria-controls={detail}
          onClick={() => setOpen((was) => !was)}
        >
          <StepGlyph state={row.state} direction={row.direction} />
          <span className="obs-row-heading">
            <span className="obs-name">
              {called}
              {showUnit ? <span className="obs-quiet"> · {unitLabel}</span> : null}
            </span>
            <span className="obs-row-summary">
              {change ? `${change} ` : ""}
              <span className="obs-quiet">
                {row.change
                  ? `${verdictText(row).toLowerCase().replace(" · ", " · ")}`
                  : verdictText(row).toLowerCase()}
              </span>
            </span>
          </span>
        </button>
        <IdHint row={row} />
        <div id={detail} className="obs-row-detail" hidden={!open}>
          <p className="obs-row-values-phone">
            {row.baseline ? formatValue(row.baseline.mean) : "No baseline"} →{" "}
            {current ?? "no result"}
            {time ? <span className="obs-quiet obs-time"> {time}</span> : null}
          </p>
          <TrendSpark
            trend={row.trend}
            baseline={row.baseline}
            unit={unit}
            width={300}
            height={56}
          />
          <dl className="obs-facts">
            <div>
              <dt>Where</dt>
              <dd>{where}</dd>
            </div>
            {suspects ? (
              <div>
                <dt>Suspected</dt>
                <dd>
                  <SuspectRef
                    suspects={suspects}
                    renderLink={renderLink}
                    renderCommitExtra={renderCommitExtra}
                  />
                </dd>
              </div>
            ) : suspectsUnavailable(row) ? (
              <div>
                <dt>Suspected</dt>
                <dd>
                  <SuspectsUnavailable row={row} name={called} />
                </dd>
              </div>
            ) : null}
            {link ? (
              <div>
                <dt>Link</dt>
                <dd>
                  <OwnLink link={link} renderLink={renderLink} />
                </dd>
              </div>
            ) : null}
          </dl>
          {href
            ? renderLink({
                href,
                children: "Open history",
                className: "obs-button obs-open-history",
              })
            : null}
        </div>
      </div>
    </li>
  );
}

/** The tooltip of a change from 0. */
export function FromZero(): ReactNode {
  return (
    <Hint label="About a change from 0">
      It was 0 at every measurement before, with no spread, so it has no relative change.
    </Hint>
  );
}
