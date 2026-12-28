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
import { HistoryChart } from "../charts/history-chart";
import { RangeStrip } from "../charts/range-strip";
import { ShiftTimeline } from "../charts/shift-timeline";
import {
  BudgetDataProvider,
  isHistoryUnavailable,
  useBudgetList,
  useBudgetPages,
  useBudgetRefresh,
  useBudgetShifts,
  useBudgetSource,
  useBudgetStory,
  useBudgetWindow,
  useLookOnOpen,
} from "../data/provider";
import type {
  Analysis,
  BudgetDataSource,
  BudgetRow,
  BudgetSort,
  HistoryBudget,
  ListedUnit,
  Regression,
} from "../data/types";
import { AnalysisSettings } from "../lists/analysis-settings";
import { BudgetList } from "../lists/budget-list";
import { BudgetTotals } from "../lists/budget-totals";
import { BudgetTree } from "../lists/budget-tree";
import { ChangeBudgets, ChangeSummary } from "../lists/change";
import { CommitList } from "../lists/commit-list";
import { Hint } from "../lists/hint";
import {
  CommitRef,
  changeText,
  OwnLink,
  SavedSteps,
  StepGlyph,
  SuspectRef,
  SuspectsUnavailable,
  suspectsUnavailable,
  verdictText,
} from "../lists/parts";
import { StepList } from "../lists/step-list";
import { UnavailableMark } from "../lists/unavailable";
import { WindowPicker } from "../lists/window-picker";
import { WorseBadge } from "../lists/worse-badge";
import {
  counted,
  formatAmount,
  formatSigma,
  formatTime,
  formatValue,
  linkOf,
} from "../shared/format";
import {
  type BudgetIcons,
  cx,
  type PartClassNames,
  part,
  type RenderCommitExtra,
  type RenderLink,
  useUiSettings,
} from "../shared/ui";
import { unavailableReason } from "../shared/unavailable";
import { SortControl } from "../sort/sort-control";
import { hrefOf, type Route, routeOf } from "./route";

/** The parts of a {@link BudgetExplorer} a consumer can class. */
export type ExplorerPart = "header" | "nav" | "main" | "section" | "heading";

/** Props of {@link BudgetExplorer}. */
export interface BudgetExplorerProps {
  /** Where the budgets come from: all the explorer needs. */
  source: BudgetDataSource;
  /** Whether to look for newer results on its own; a person can always ask. On by default. */
  autoRefresh?: boolean;
  /** The days the window covers at first; 7 by default. */
  days?: number;
  /** The percentage every expected range is drawn at to begin with, as a fraction such as 0.95;
   * each repository's own setting by default. */
  confidence?: number;
  /** What a unit is called, such as "repository" or "page". */
  unitNoun?: string;
  /** The plural of `unitNoun`. */
  unitNounPlural?: string;
  /** The explorer's name, its region's accessible name. */
  title?: string;
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  /** Your own icons in place of the library's arrows, steps and link mark. */
  icons?: BudgetIcons;
  /** The consumer's own controls, drawn in the header inside the explorer's data provider, so
   * they can use its hooks, such as `useBudgetRefresh()`. */
  children?: ReactNode;
  className?: string;
  classNames?: PartClassNames<ExplorerPart>;
}

/**
 * The whole experience over one data source: an overview of every unit, one unit's top changes
 * beside its folders, and one budget's story, with search, labels, order and the window, all
 * addressed by the page's hash so the browser's back returns to where a person was.
 */
export function BudgetExplorer(props: BudgetExplorerProps): ReactNode {
  const {
    source,
    autoRefresh = true,
    days,
    confidence,
    unitNoun = "repository",
    renderLink,
    renderCommitExtra,
    icons,
  } = props;
  return (
    <BudgetDataProvider
      source={source}
      autoRefresh={autoRefresh}
      {...(days === undefined ? {} : { days })}
      {...(confidence === undefined ? {} : { confidence })}
      {...(renderLink ? { renderLink } : {})}
      {...(renderCommitExtra ? { renderCommitExtra } : {})}
      {...(icons ? { icons } : {})}
      unitNoun={unitNoun}
    >
      <Explorer {...props} />
    </BudgetDataProvider>
  );
}

function useHashRoute(): Route {
  const [hash, setHash] = useState(() =>
    typeof window === "undefined" ? "" : window.location.hash,
  );
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return useMemo(() => routeOf(hash), [hash]);
}

interface Filters {
  search: string;
  label: string[];
  sort: BudgetSort;
}

function Explorer(props: BudgetExplorerProps): ReactNode {
  const {
    title = "Budget history",
    unitNoun = "repository",
    unitNounPlural = `${unitNoun === "repository" ? "repositories" : `${unitNoun}s`}`,
    className,
    classNames,
  } = props;
  const route = useHashRoute();
  const [filters, setFilters] = useState<Filters>({ search: "", label: [], sort: "change" });
  const [menu, setMenu] = useState(false);
  const { days, setDays } = useBudgetWindow();
  const filter = {
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.label.length ? { label: filters.label } : {}),
  };
  // The first page of the open regressions names every unit and its totals too, so one question
  // serves the navigation on every page and the overview's totals and list.
  const overview = useBudgetPages(worseQueryOf(filter, filters.sort));
  const units = overview.data?.units ?? [];
  const labels = useMemo(() => new Map(units.map((unit) => [unit.unit, unit.label])), [units]);
  const labelsSeen = useKnownLabels();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new route is what closes the phone menu
  useEffect(() => setMenu(false), [hrefOf(route)]);
  const routeUnit = route.page === "overview" ? undefined : route.unit;
  const heading =
    route.page === "overview"
      ? `All ${unitNounPlural}`
      : route.page === "unit"
        ? (labels.get(route.unit) ?? route.unit)
        : route.page === "budget"
          ? route.id
          : `${route.ref}`;
  const navId = useId();
  return (
    <div className={cx("obs-root obs-explorer", className)}>
      <header className={part("obs-explorer-header", "header", classNames)}>
        <button
          type="button"
          className="obs-button obs-menu-button"
          aria-expanded={menu}
          aria-controls={navId}
          onClick={() => setMenu((was) => !was)}
        >
          Menu
        </button>
        <h1 className={part("obs-explorer-title", "heading", classNames)}>{heading}</h1>
        <div className="obs-explorer-tools">
          <RefreshControl units={routeUnit ? [routeUnit] : units.map((unit) => unit.unit)} />
          <WindowPicker days={days} onChange={setDays} />
          {props.children}
        </div>
      </header>
      <div className="obs-explorer-body">
        <nav
          id={navId}
          className={cx(part("obs-explorer-nav", "nav", classNames), menu && "obs-open")}
          aria-label={`${title} navigation`}
        >
          <p className="obs-explorer-name">{title}</p>
          <Filtering
            filters={filters}
            setFilters={setFilters}
            labels={labelsSeen.labels}
            wantLabels={labelsSeen.want}
          />
          <a
            className={cx("obs-nav-item", route.page === "overview" && "obs-current")}
            href={hrefOf({ page: "overview" })}
            aria-current={route.page === "overview" ? "page" : undefined}
          >
            <span>All {unitNounPlural}</span>
            <span className="obs-count">
              {(overview.data?.totals.budgets ?? 0).toLocaleString("en-US")}
            </span>
          </a>
          <h2 className="obs-nav-heading">{capitalize(unitNounPlural)}</h2>
          <ul className="obs-nav-units">
            {units.map((unit) => (
              <li key={unit.unit}>
                <a
                  className={cx("obs-nav-item", routeUnit === unit.unit && "obs-current")}
                  href={hrefOf({ page: "unit", unit: unit.unit })}
                  aria-current={
                    route.page === "unit" && route.unit === unit.unit && !route.path
                      ? "page"
                      : undefined
                  }
                >
                  <span>{unit.label}</span>
                  <WorseBadge count={unit.totals.worse} />
                  {unavailableReason(unit) ? (
                    <span className="obs-count" title={unavailableReason(unit)}>
                      Unavailable
                    </span>
                  ) : (
                    <span className="obs-count">{unit.totals.budgets.toLocaleString("en-US")}</span>
                  )}
                </a>
                {routeUnit === unit.unit ? (
                  <AfterMain>
                    <BudgetTree
                      unit={unit.unit}
                      label={filters.label}
                      search={filters.search || undefined}
                      selected={route.page === "unit" ? route.path : undefined}
                      hrefFor={(path) => hrefOf({ page: "unit", unit: unit.unit, path })}
                      title={`Folders of ${unit.label}`}
                    />
                  </AfterMain>
                ) : null}
              </li>
            ))}
          </ul>
        </nav>
        <main className={part("obs-explorer-main", "main", classNames)}>
          {overview.error ? (
            <p role="alert" className="obs-error">
              {overview.error.message}
            </p>
          ) : null}
          {route.page === "overview" ? (
            <OverviewPage
              filters={filters}
              setFilters={setFilters}
              units={units}
              labels={labels}
              unitNoun={unitNoun}
              classNames={classNames}
            />
          ) : route.page === "unit" ? (
            <UnitPage
              route={route}
              filters={filters}
              setFilters={setFilters}
              unit={units.find((unit) => unit.unit === route.unit)}
              labels={labels}
              classNames={classNames}
            />
          ) : route.page === "budget" ? (
            <BudgetPage route={route} labels={labels} classNames={classNames} />
          ) : (
            <ChangePage route={route} />
          )}
        </main>
      </div>
    </div>
  );
}

/** `children`, from the turn after the main area asked for what it shows. The navigation stands
 * before it on the page, so its own question would otherwise be asked, and answered, first. */
function AfterMain({ children }: { children: ReactNode }): ReactNode {
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(true), []);
  return asked ? children : null;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The labels of every budget, read once a person reaches for the label filter: `want()` asks
 * for them, so a page opened never pays for a read of every row it does not show. */
function useKnownLabels(): { labels: string[]; want: () => void } {
  const [known, setKnown] = useState<string[]>([]);
  const [wanted, setWanted] = useState(false);
  const source = useBudgetSource();
  const { since } = useBudgetWindow();
  useEffect(() => {
    if (!wanted) return;
    const reading = new AbortController();
    // Every row's labels, in pages of the largest size, offered as each page is read.
    const read = async () => {
      const found = new Set<string>();
      let cursor: string | null | undefined;
      do {
        const page = await source.list(
          { since, limit: 1000, sort: "name", ...(cursor ? { cursor } : {}) },
          { signal: reading.signal },
        );
        if (reading.signal.aborted) return;
        for (const label of page.rows.flatMap((row) => row.labels)) found.add(label);
        setKnown([...found].sort());
        cursor = page.next_cursor;
      } while (cursor);
    };
    // A page refused leaves the labels read before it to choose from.
    read().catch(() => undefined);
    return () => reading.abort();
  }, [source, since, wanted]);
  const want = useCallback(() => setWanted(true), []);
  return { labels: known, want };
}

function Filtering({
  filters,
  setFilters,
  labels,
  wantLabels,
}: {
  filters: Filters;
  setFilters: (next: Filters) => void;
  labels: string[];
  wantLabels: () => void;
}): ReactNode {
  const searchId = useId();
  const labelId = useId();
  const [text, setText] = useState(filters.search);
  return (
    <search className="obs-filters">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setFilters({ ...filters, search: text.trim() });
        }}
      >
        <label htmlFor={searchId} className="obs-visually-hidden">
          Search budgets
        </label>
        <input
          id={searchId}
          type="search"
          className="obs-input"
          placeholder="Find a budget, file or description"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (event.target.value === "") setFilters({ ...filters, search: "" });
          }}
        />
      </form>
      <label htmlFor={labelId} className="obs-visually-hidden">
        Label
      </label>
      <select
        id={labelId}
        className="obs-select"
        value={filters.label[0] ?? ""}
        onFocus={wantLabels}
        onPointerDown={wantLabels}
        onChange={(event) =>
          setFilters({ ...filters, label: event.target.value ? [event.target.value] : [] })
        }
      >
        <option value="">All labels</option>
        {labels.map((label) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </select>
    </search>
  );
}

function RefreshControl({ units }: { units: string[] }): ReactNode {
  const { refresh, lastLook, looking, error, available } = useBudgetRefresh();
  if (!available) return null;
  return (
    <span className="obs-refresh">
      <button
        type="button"
        className="obs-button"
        disabled={looking}
        onClick={() => refresh(units.length ? { units } : {}).catch(() => undefined)}
      >
        {looking ? "Looking…" : "Look for newer results"}
      </button>
      <span className="obs-quiet obs-last-look" role="status">
        {lastLook ? `Last looked ${formatTime(lastLook.toISOString())}` : "Not looked yet"}
      </span>
      {error ? (
        <span role="alert" className="obs-error">
          {error.message}
        </span>
      ) : null}
    </span>
  );
}

function Section({
  title,
  hint,
  children,
  count,
  classNames,
  actions,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  count?: string | undefined;
  classNames?: PartClassNames<ExplorerPart> | undefined;
  actions?: ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <section className={part("obs-card obs-section", "section", classNames)} aria-labelledby={id}>
      <div className="obs-section-head">
        <h2 id={id} className="obs-section-title">
          {title}
          {count ? <span className="obs-quiet obs-section-count"> {count}</span> : null}
        </h2>
        {hint ? <Hint label={`About ${title}`}>{hint}</Hint> : null}
        {actions ? <div className="obs-section-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

const budgetHref = (row: BudgetRow) =>
  hrefOf({ page: "budget", unit: row.unit, file: row.file, id: row.id });

function OverviewPage({
  filters,
  setFilters,
  units,
  labels,
  unitNoun,
  classNames,
}: {
  filters: Filters;
  setFilters: (next: Filters) => void;
  units: ListedUnit[];
  labels: Map<string, string>;
  unitNoun: string;
  classNames: PartClassNames<ExplorerPart> | undefined;
}): ReactNode {
  const filter = {
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.label.length ? { label: filters.label } : {}),
  };
  const worseQuery = worseQueryOf(filter, filters.sort);
  // The navigation and the list below ask the same, so this reads their answer rather than
  // asking again. What is below it waits until it is drawn, so only what the first screen shows
  // is asked first, and newer results are looked for once the cached ones are shown.
  const totals = useBudgetPages(worseQuery);
  const drawn = totals.data !== undefined;
  useLookOnOpen(
    units.map((unit) => unit.unit),
    "overview",
    drawn,
  );
  const unitLabels = Object.fromEntries(labels);
  const worse = totals.data?.totals.worse;
  return (
    <>
      {totals.data ? (
        <BudgetTotals totals={totals.data.totals} label="Totals of every budget" />
      ) : null}
      <Section
        title="Open regressions"
        count={worse === undefined ? undefined : worse.toLocaleString("en-US")}
        hint={`Every open regression across every ${unitNoun}, however long ago it opened, the biggest against its own noise first.`}
        classNames={classNames}
        actions={
          <SortControl value={filters.sort} onChange={(sort) => setFilters({ ...filters, sort })} />
        }
      >
        <BudgetList
          query={worseQuery}
          hrefFor={budgetHref}
          unitLabels={unitLabels}
          label="Open regressions"
          emptyText="No budget is worse."
        />
      </Section>
      <WhenReached after={drawn}>
        <Section
          title="Top changes"
          count={totals.data ? `of ${counted(totals.data.totals.budgets, "budget")}` : undefined}
          hint={`Every other change in the window, fixes and improvements among them, the biggest against its own noise first, across every ${unitNoun}.`}
          classNames={classNames}
        >
          <BudgetList
            query={{ ...filter, state: [...OTHER_CHANGES], sort: filters.sort, limit: 25 }}
            hrefFor={budgetHref}
            unitLabels={unitLabels}
            label="Top changes"
            emptyText="Nothing else changed in the window."
          />
        </Section>
      </WhenReached>
      <WhenReached after={drawn}>
        <Shifts unitLabels={unitLabels} classNames={classNames} />
      </WhenReached>
      <WhenReached after={drawn}>
        <NotMeasured filter={filter} unitLabels={unitLabels} classNames={classNames} />
      </WhenReached>
    </>
  );
}

/** The rows a page of the overview's open regressions holds: what a desktop's first screen shows
 * and a little more, so that no row past it is drawn before that screen is. The rest is read as
 * the reader nears its end. */
const FIRST_SCREEN_ROWS = 12;

/** The first screen's question: every open regression passing `filter`, in `sort`'s order. */
function worseQueryOf(filter: { search?: string; label?: string[] }, sort: BudgetSort) {
  return { ...filter, state: ["worse" as const], sort, limit: FIRST_SCREEN_ROWS };
}

/** The states of a change other than an open regression. */
const OTHER_CHANGES = ["fixed", "accepted", "better"] as const;

function Shifts({
  unitLabels,
  classNames,
}: {
  unitLabels: Record<string, string>;
  classNames: PartClassNames<ExplorerPart> | undefined;
}): ReactNode {
  const shifts = useBudgetShifts({});
  if (!shifts.data) return null;
  return (
    <Section
      title="When budgets shifted"
      hint="Each dot is one lasting shift, larger the further it moved against its noise."
      classNames={classNames}
    >
      <ShiftTimeline shifts={shifts.data} labels={unitLabels} />
    </Section>
  );
}

/** Whether the reader has neared `marker`'s element since `after` held: at once where nothing can
 * tell, as in a document with no layout. */
function useReached(marker: RefObject<HTMLElement | null>, after: boolean): boolean {
  const [reached, setReached] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = marker.current;
    if (reached || !after || !element) return;
    // A marker with no height stands in a document with no layout, which cannot say.
    if (element.getBoundingClientRect().height === 0) {
      setReached(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setReached(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [marker, reached, after]);
  return reached;
}

/** Its children once the reader nears them, so a page first asks only for what it shows; `after`
 * holds them back until what stands above them is drawn, so that it is where it will stay. */
function WhenReached({
  children,
  after = true,
}: {
  children: ReactNode;
  after?: boolean;
}): ReactNode {
  const marker = useRef<HTMLDivElement>(null);
  if (useReached(marker, after)) return children;
  return <div ref={marker} className="obs-not-reached" aria-hidden="true" />;
}

function NotMeasured({
  filter,
  unitLabels,
  unit,
  classNames,
}: {
  filter: object;
  unitLabels: Record<string, string>;
  unit?: string;
  classNames: PartClassNames<ExplorerPart> | undefined;
}): ReactNode {
  const query = {
    ...filter,
    ...(unit ? { unit: [unit] } : {}),
    state: ["unmeasured" as const],
    limit: 25,
  };
  const list = useBudgetList(query);
  const count = list.data?.rows.length ?? 0;
  if (count === 0) return null;
  return (
    <Section
      title="Not measured"
      count={list.data ? String(list.data.totals.unmeasured) : undefined}
      hint="Budgets with no result in the analysed history; each says why."
      classNames={classNames}
    >
      <BudgetList query={query} hrefFor={budgetHref} unitLabels={unitLabels} label="Not measured" />
    </Section>
  );
}

function UnitPage({
  route,
  filters,
  setFilters,
  unit,
  labels,
  classNames,
}: {
  route: Extract<Route, { page: "unit" }>;
  filters: Filters;
  setFilters: (next: Filters) => void;
  unit: ListedUnit | undefined;
  labels: Map<string, string>;
  classNames: PartClassNames<ExplorerPart> | undefined;
}): ReactNode {
  const filter = {
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.label.length ? { label: filters.label } : {}),
  };
  const topQuery = { ...filter, unit: [route.unit], sort: filters.sort, limit: 10 };
  // The top changes' first page carries the unit's totals, so the list below answers both.
  const whole = useBudgetPages(topQuery);
  useLookOnOpen([route.unit], `unit ${route.unit}`, whole.data !== undefined);
  const unitLabels = Object.fromEntries(labels);
  const analyses = useAnalyses(route.unit, unit?.analysis);
  const listed = whole.data?.units[0] ?? unit;
  const reason = listed && unavailableReason(listed);
  if (reason) {
    return (
      <div className="obs-unit-facts">
        <UnavailableMark reason={reason} of={listed.label} />
        {listed.refreshed_at ? (
          <span className="obs-quiet">refreshed {formatTime(listed.refreshed_at)}</span>
        ) : null}
      </div>
    );
  }
  return (
    <>
      <div className="obs-unit-facts">
        <span>{counted(whole.data?.totals.budgets ?? unit?.totals.budgets ?? 0, "budget")}</span>
        {unit?.limited ? (
          <span className="obs-tag">
            20 commits
            <Hint label="About 20 commits">
              Only this {unit.label}'s newest 20-commit results could be read, so it is judged on
              fewer commits than a full history.
            </Hint>
          </span>
        ) : null}
        {analyses.length > 0 ? (
          <AnalysisSettings analysis={analyses} of={unit?.label ?? route.unit} />
        ) : null}
        {unit?.refreshed_at ? (
          <span className="obs-quiet">refreshed {formatTime(unit.refreshed_at)}</span>
        ) : null}
      </div>
      {whole.data ? (
        <BudgetTotals totals={whole.data.totals} label={`Totals of ${unit?.label ?? route.unit}`} />
      ) : null}
      <Section
        title="Top changes"
        count={whole.data ? `of ${counted(whole.data.totals.budgets, "budget")}` : undefined}
        hint="The whole group's budgets, the biggest change against its own noise first, whichever folder is open."
        classNames={classNames}
        actions={
          <SortControl value={filters.sort} onChange={(sort) => setFilters({ ...filters, sort })} />
        }
      >
        <BudgetList
          query={topQuery}
          hrefFor={budgetHref}
          unitLabels={unitLabels}
          label={`Top changes of ${unit?.label ?? route.unit}`}
        />
      </Section>
      {route.path ? (
        <Section
          title={`In ${route.path}`}
          classNames={classNames}
          hint="Every budget under this folder, in the chosen order."
        >
          <BudgetList
            query={{
              ...filter,
              unit: [route.unit],
              path: route.path,
              sort: filters.sort,
              limit: 50,
            }}
            hrefFor={budgetHref}
            unitLabels={unitLabels}
            label={`Budgets in ${route.path}`}
          />
        </Section>
      ) : null}
      <WhenReached after={whole.data !== undefined}>
        <NotMeasured
          filter={filter}
          unit={route.unit}
          unitLabels={unitLabels}
          classNames={classNames}
        />
      </WhenReached>
    </>
  );
}

/** Each distinct set of settings a unit is judged by: one for a repository, possibly several
 * for a unit a static source's `groupBy` made. */
function useAnalyses(unit: string, fallback: Analysis | undefined): Analysis[] {
  // A static source answers a unit's settings too; any other source is read as it is.
  const source = useBudgetSource() as BudgetDataSource & {
    analyses?: (unit: string) => Promise<Analysis[]>;
  };
  const [sets, setSets] = useState<Analysis[] | undefined>(undefined);
  useEffect(() => {
    let current = true;
    if (typeof source.analyses === "function") {
      source.analyses(unit).then(
        (found) => current && setSets(found),
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [source, unit]);
  return sets ?? (fallback ? [fallback] : []);
}

function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(min-width: 720px)");
    const read = () => setWide(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return wide;
}

function BudgetPage({
  route,
  labels,
  classNames,
}: {
  route: Extract<Route, { page: "budget" }>;
  labels: Map<string, string>;
  classNames: PartClassNames<ExplorerPart> | undefined;
}): ReactNode {
  const story = useBudgetStory({ unit: route.unit, file: route.file, id: route.id });
  useLookOnOpen(
    [route.unit],
    `budget ${route.unit} ${route.file} ${route.id}`,
    story.data !== undefined || story.error !== undefined,
  );
  const settings = useUiSettings();
  const wide = useWide();
  if (story.error)
    return isHistoryUnavailable(story.error) ? (
      <UnavailableMark reason={story.error.message} of={labels.get(route.unit) ?? route.unit} />
    ) : (
      <p role="alert" className="obs-error">
        {story.error.message}
      </p>
    );
  if (!story.data) return <p className="obs-quiet">Loading…</p>;
  const budget = story.data;
  const row = budget.row;
  const unitLabel = labels.get(route.unit) ?? route.unit;
  const change = changeText(row);
  const link = linkOf(row);
  const suspects = row.commit_related ? (row.suspects ?? undefined) : undefined;
  const regressions = [...budget.regressions].reverse();
  const commitCount = new Set(
    regressions.flatMap(
      (regression) => regression.suspects?.commits.map((commit) => commit.sha) ?? [],
    ),
  ).size;
  return (
    <article className="obs-budget-page" data-state={row.state}>
      <p className="obs-quiet obs-breadcrumb">
        <a href={hrefOf({ page: "unit", unit: route.unit })}>{unitLabel}</a>
        {/* A budgets file at the top of its unit is in no folder. */}
        {row.path.length > 0 ? ` / ${row.path.join("/")}` : ""} / {row.file.split("/").pop()}
      </p>
      {row.removed ? (
        <p className="obs-removed">
          <strong>No longer declared</strong> since {formatTime(row.removed.at)}
          {row.removed.commits.commits.length > 0 ? (
            <>
              {" "}
              by{" "}
              <SuspectRef
                suspects={row.removed.commits}
                renderLink={settings.renderLink}
                renderCommitExtra={settings.renderCommitExtra}
              />
            </>
          ) : null}
        </p>
      ) : null}
      <div className="obs-budget-headline">
        <StepGlyph state={row.state} direction={row.direction} />
        <span className="obs-budget-change">
          {change ??
            (row.current === undefined || row.current === null
              ? "No result"
              : formatValue(row.current, row.measure_unit))}
        </span>
      </div>
      <p className="obs-budget-facts">
        <span>{row.removed ? "No longer declared" : verdictText(row)}</span>
        {row.baseline && row.current !== undefined && row.current !== null ? (
          <span>
            {" · "}
            {formatValue(row.baseline.mean)} → {formatValue(row.current, row.measure_unit)}
          </span>
        ) : null}
        {row.measured_at ? (
          <span className="obs-quiet"> · {formatTime(row.measured_at)}</span>
        ) : null}
        <SavedSteps row={row} />
        {budget.left_out ? <Shortened budget={budget} /> : null}
        {link ? <span className="obs-quiet"> · </span> : null}
        <OwnLink link={link} renderLink={settings.renderLink} />
      </p>
      <div className="obs-budget-strip">
        <RangeStrip row={row} width={280} />
        <span className="obs-quiet">
          Limit {row.direction === "max" ? "at most" : "at least"}{" "}
          {formatValue(row.limit, row.measure_unit)}
        </span>
      </div>
      <Section
        title="History"
        classNames={classNames}
        hint="Each dot is one measurement; each step's line is its baseline inside its expected range; the dashed line is the limit."
      >
        <HistoryChart budget={budget} />
      </Section>
      {suspects ? (
        <div className="obs-card obs-suspected-row">
          {/* A gradual move names no commit: its span stands without the word. */}
          {suspects.span ? null : <span className="obs-suspected-tag">◆ Suspected</span>}
          <SuspectRef
            suspects={suspects}
            renderLink={settings.renderLink}
            renderCommitExtra={settings.renderCommitExtra}
          />
        </div>
      ) : suspectsUnavailable(row) ? (
        <div className="obs-card obs-suspected-row">
          <SuspectsUnavailable row={row} />
        </div>
      ) : null}
      <Fold title="Commits" count={String(commitCount)} open={wide}>
        <ul className="obs-regressions" aria-label="Regressions">
          {regressions.map((regression) => (
            <RegressionItem key={regression.opened_at} regression={regression} budget={budget} />
          ))}
        </ul>
        {regressions.length === 0 ? (
          <p className="obs-quiet">No regression in its history.</p>
        ) : null}
      </Fold>
      <Fold title="Baseline history" count={counted(budget.steps.length, "step")} open={wide}>
        <StepList budget={budget} />
      </Fold>
      <Fold title="Measurements" count={String(budget.points.length)} open={wide}>
        <CommitList budget={budget} limit={100} />
      </Fold>
      <Fold title="Settings" count="5" open={wide}>
        <AnalysisSettings analysis={budget.analysis} of={row.id} />
        <p className="obs-quiet">
          Smallest shift {formatSigma(budget.analysis.min_noise_ratio.value)}
        </p>
      </Fold>
    </article>
  );
}

function Fold({
  title,
  count,
  open,
  children,
}: {
  title: string;
  count: string;
  open: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <details className="obs-card obs-fold" open={open}>
      <summary>
        <span className="obs-fold-title">{title}</span>{" "}
        <span className="obs-quiet obs-count">{count}</span>
      </summary>
      {children}
    </details>
  );
}

function Shortened({ budget }: { budget: HistoryBudget }): ReactNode {
  const left = budget.left_out;
  if (!left) return null;
  const parts = [
    left.links > 0 ? `${counted(left.links, "result link")} of its repository` : undefined,
    left.steps > 0 ? counted(left.steps, "older step") : undefined,
    left.limits > 0 ? counted(left.limits, "limit change") : undefined,
    left.remeasured > 0
      ? counted(left.remeasured, "change of what is measured", "changes of what is measured")
      : undefined,
    left.history ? "its whole earlier history" : undefined,
  ].filter(Boolean);
  return (
    <span className="obs-tag">
      Shortened
      <Hint label="About Shortened">
        Its compact history left out for size: {parts.join(", ") || "nothing it shows"}.
      </Hint>
    </span>
  );
}

const CHANGED: Record<string, string> = {
  unit: "its unit",
  direction: "its direction",
  measure: "its way of measuring",
  command: "its command",
};

function RegressionItem({
  regression,
  budget,
}: {
  regression: Regression;
  budget: HistoryBudget;
}): ReactNode {
  const settings = useUiSettings();
  const unit = budget.row.measure_unit;
  const stretch = budget.stretches.find(
    (each) => each.remeasured?.regression?.opened_at === regression.opened_at,
  );
  const amount = `${formatAmount(regression.amount, unit)}${regression.percent === undefined || regression.percent === null ? "" : ""}`;
  return (
    <li className="obs-regression" data-state={regression.state}>
      <span className="obs-regression-state">
        {regression.state === "open"
          ? "Open"
          : regression.state === "fixed"
            ? "Fixed"
            : regression.state === "accepted"
              ? "Accepted"
              : "Measured differently"}
      </span>{" "}
      <span>
        {amount} worse, {formatSigma(regression.noise_ratio)}
        {regression.gradual ? ", a gradual move" : ""} from {formatTime(regression.opened_at)}
      </span>
      {regression.closed_at ? (
        <span className="obs-quiet"> to {formatTime(regression.closed_at)}</span>
      ) : null}
      {regression.state === "accepted" && regression.limit ? (
        <span>
          {" "}
          · limit {formatValue(regression.limit.from, unit)} →{" "}
          {formatValue(regression.limit.to, unit)}
        </span>
      ) : null}
      {regression.state === "measured_differently" ? (
        <span>
          {" "}
          ·{" "}
          {stretch?.remeasured
            ? `changed ${stretch.remeasured.changed.map((what) => CHANGED[what] ?? what).join(" and ")}`
            : "what is measured changed"}
          , while it was worse
        </span>
      ) : null}
      {budget.row.commit_related && regression.suspects ? (
        <span className="obs-regression-commits">
          {" "}
          Began:{" "}
          <SuspectRef
            suspects={regression.suspects}
            renderLink={settings.renderLink}
            renderCommitExtra={settings.renderCommitExtra}
          />
        </span>
      ) : null}
      {regression.closed_by && regression.closed_by.commits.length > 0 ? (
        <span className="obs-regression-commits">
          {" "}
          Ended:{" "}
          {/* closed_by holds at least one commit here: the condition above checked its length. */}
          <CommitRef
            commit={
              regression.closed_by.commits[regression.closed_by.commits.length - 1] as NonNullable<
                Regression["closed_by"]
              >["commits"][number]
            }
            renderLink={settings.renderLink}
            renderCommitExtra={settings.renderCommitExtra}
          />
        </span>
      ) : null}
      <SavedSteps row={{ regression }} />
    </li>
  );
}

function ChangePage({ route }: { route: Extract<Route, { page: "change" }> }): ReactNode {
  const query = { unit: route.unit, ref: route.ref, ...(route.head ? { head: route.head } : {}) };
  return (
    <>
      <ChangeSummary query={query} />
      <ChangeBudgets query={query} />
    </>
  );
}
