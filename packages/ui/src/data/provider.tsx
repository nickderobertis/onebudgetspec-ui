import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfidenceProvider } from "../shared/confidence";
import {
  type BudgetUiSettings,
  BudgetUiSettingsProvider,
  type RenderCommitExtra,
  type RenderLink,
  useUiSettings,
} from "../shared/ui";
import { inDimensionOrder } from "./dimensions";
import {
  type AskOptions,
  type BudgetDataSource,
  type BudgetQuery,
  BudgetSourceError,
  type ChangeQuery,
  type DimensionSummary,
  type DimensionsQuery,
  type HistoryBudget,
  type HistoryChange,
  type HistoryList,
  type HistoryShifts,
  type HistoryTree,
  type ListQuery,
  type ShiftsQuery,
  type TreeQuery,
} from "./types";
import { DEFAULT_WINDOW_DAYS, rfc3339 } from "./window";

/** How long after the last look a person's return looks again. */
export const LOOK_AGAIN_AFTER_MS = 10 * 60 * 1000;

const DAY = 24 * 60 * 60 * 1000;

interface Held {
  source: BudgetDataSource;
  /** The days every view shows and counts. */
  days: number;
  setDays: (days: number) => void;
  /** The window's start every question names; its end is the source's now. */
  since: string;
  /** Each unit's version: raised whenever a look finds it changed. */
  versions: Readonly<Record<string, number>>;
  /** When the source was last asked for newer results; absent before any look. */
  lastLook: number | undefined;
  looking: boolean;
  lookError: Error | undefined;
  refresh: (q?: { units?: string[] }) => Promise<{ changed: string[] }>;
  canRefresh: boolean;
  autoRefresh: boolean;
  /** The units on screen, each by how many views show it. */
  onScreen: Map<string, number>;
  cache: Answers;
}

/** The answers held and asked for, by question. */
type Answers = Map<string, Answer>;

interface Answer {
  promise: Promise<unknown>;
  /** How many views wait for it or show it. */
  views: number;
  /** Withdraws the question; absent once it is answered. */
  withdraw: (() => void) | undefined;
}

/** The answer to `key`, asked with `ask` unless it is held or on its way, and `leave`, which each
 * view calls once it no longer wants it: a question every view left before its answer came is
 * withdrawn, and asked anew when next wanted. */
function answerTo<T>(
  cache: Answers,
  key: string,
  ask: (options: AskOptions) => Promise<T>,
): { promise: Promise<T>; leave: () => void } {
  let answer = cache.get(key);
  if (!answer) {
    const controller = new AbortController();
    const asked: Answer = {
      promise: ask({ signal: controller.signal }),
      views: 0,
      withdraw: () => controller.abort(),
    };
    answer = asked;
    cache.set(key, asked);
    const forget = () => {
      if (cache.get(key) === asked) cache.delete(key);
    };
    asked.promise.then(() => {
      asked.withdraw = undefined;
    }, forget);
  }
  const held = answer;
  held.views += 1;
  let left = false;
  return {
    // A key names its kind, so what is held under it is this question's answer.
    promise: held.promise as Promise<T>,
    leave: () => {
      if (left) return;
      left = true;
      held.views -= 1;
      // Not until the views now drawing have asked: one of them may want the same answer.
      setTimeout(() => {
        if (held.views > 0 || !held.withdraw) return;
        if (cache.get(key) === held) cache.delete(key);
        held.withdraw();
      }, 0);
    },
  };
}

const DataContext = createContext<Held | undefined>(undefined);

/** Props of {@link BudgetDataProvider}. */
export interface BudgetDataProviderProps {
  source: BudgetDataSource;
  /** Whether to look for newer results on its own: when a page opens, and when a person
   * returns more than ten minutes after the last look. A person's request and
   * `useBudgetRefresh().refresh` look either way. On by default. */
  autoRefresh?: boolean;
  /** The days the window covers at first. */
  days?: number;
  /** The percentage every expected range is drawn at to begin with, as a fraction such as 0.95;
   * absent, each is drawn as recorded, at its repository's own setting. */
  confidence?: number;
  renderLink?: RenderLink;
  renderCommitExtra?: RenderCommitExtra;
  /** What a unit is called, such as "repository" or "page". */
  unitNoun?: string;
  /** The ids of the dimensions `DimensionSummaries`, `BudgetCards` and `useBudgetDimensions` give
   * first, in this order. Any it does not name follow in the order they first appear, as all do
   * without it; an id no budget names is ignored. */
  dimensionOrder?: BudgetUiSettings["dimensionOrder"];
  /** Your own icons in place of the library's arrows, steps and link mark, everywhere it draws them. */
  icons?: BudgetUiSettings["icons"];
  children?: ReactNode;
}

/**
 * Holds a data source for every hook and component below it. It shows what the source holds at
 * once and, over a source with `refresh`, looks for newer results of the units on screen when a
 * page opens, when a person comes back more than ten minutes after the last look, and when they
 * ask; never on a timer. A look re-reads only the units it found changed.
 */
export function BudgetDataProvider({
  source,
  autoRefresh = true,
  days: initialDays = DEFAULT_WINDOW_DAYS,
  confidence,
  renderLink,
  renderCommitExtra,
  unitNoun,
  dimensionOrder,
  icons,
  children,
}: BudgetDataProviderProps): ReactNode {
  const [days, setDaysState] = useState(initialDays);
  const [anchor, setAnchor] = useState(() => Date.now());
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [lastLook, setLastLook] = useState<number | undefined>(undefined);
  const [looking, setLooking] = useState(false);
  const [lookError, setLookError] = useState<Error | undefined>(undefined);
  const onScreen = useRef(new Map<string, number>()).current;
  const cache = useRef<Answers>(new Map()).current;
  const lastLookRef = useRef<number | undefined>(undefined);

  const refresh = useCallback(
    async (q: { units?: string[] } = {}) => {
      if (!source.refresh) return { changed: [] };
      setLooking(true);
      try {
        const answer = await source.refresh(q.units?.length ? { units: q.units } : {});
        const now = Date.now();
        lastLookRef.current = now;
        setLastLook(now);
        setLookError(undefined);
        if (answer.changed.length > 0) {
          // Every question names the versions of its units, so a changed unit's questions are
          // asked again and every other's answers stay.
          setVersions((was) => {
            const next = { ...was };
            for (const unit of answer.changed) next[unit] = (next[unit] ?? 0) + 1;
            return next;
          });
        }
        return answer;
      } catch (error) {
        setLookError(error instanceof Error ? error : new Error(String(error)));
        throw error;
      } finally {
        setLooking(false);
      }
    },
    [source],
  );

  const setDays = useCallback((next: number) => {
    setDaysState(next);
    setAnchor(Date.now());
  }, []);

  // A person returning after more than ten minutes looks again at what is on screen.
  useEffect(() => {
    if (!autoRefresh || !source.refresh) return;
    const onReturn = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const last = lastLookRef.current;
      if (last !== undefined && Date.now() - last <= LOOK_AGAIN_AFTER_MS) return;
      const units = [...onScreen.keys()];
      refresh(units.length ? { units } : {}).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [autoRefresh, source, refresh, onScreen]);

  const value = useMemo<Held>(
    () => ({
      source,
      days,
      setDays,
      since: rfc3339(anchor - days * DAY),
      versions,
      lastLook,
      looking,
      lookError,
      refresh,
      canRefresh: typeof source.refresh === "function",
      autoRefresh,
      onScreen,
      cache,
    }),
    [
      source,
      days,
      setDays,
      anchor,
      versions,
      lastLook,
      looking,
      lookError,
      refresh,
      autoRefresh,
      onScreen,
      cache,
    ],
  );
  return (
    <DataContext.Provider value={value}>
      <BudgetUiSettingsProvider
        renderLink={renderLink}
        renderCommitExtra={renderCommitExtra}
        unitNoun={unitNoun}
        dimensionOrder={dimensionOrder}
        icons={icons}
      >
        <ConfidenceProvider first={confidence}>{children}</ConfidenceProvider>
      </BudgetUiSettingsProvider>
    </DataContext.Provider>
  );
}

function useHeld(): Held {
  const held = useContext(DataContext);
  if (!held)
    throw new Error("a budget hook was used outside a BudgetDataProvider; wrap the view in one");
  return held;
}

/** What a hook reads to ask: the source, the window's start, the units' versions and the
 * answers held. */
type Asking = Pick<Held, "since" | "days" | "versions" | "cache"> & {
  source: BudgetDataSource | undefined;
};

/** What a hook that asks nothing reads where no provider stands, so a component given its
 * document directly renders alone. */
const IDLE: Asking = {
  source: undefined,
  since: "",
  days: DEFAULT_WINDOW_DAYS,
  versions: {},
  cache: new Map(),
};

/** The provider's holdings; where none stands, the idle ones, as long as nothing is asked. */
function useHeldFor(asking: boolean): Asking {
  const held = useContext(DataContext);
  if (held) return held;
  if (asking) {
    throw new Error("a budget hook was used outside a BudgetDataProvider; wrap the view in one");
  }
  return IDLE;
}

/** The data source the nearest {@link BudgetDataProvider} holds. */
export function useBudgetSource(): BudgetDataSource {
  return useHeld().source;
}

/** The window every view shows: its days, the start every question names, and its setter. */
export function useBudgetWindow(): {
  days: number;
  since: string;
  setDays: (days: number) => void;
} {
  const { days, since, setDays } = useHeld();
  return { days, since, setDays };
}

/** Look for newer results: `refresh({units?})`, when the source last looked and whether it is
 * looking now. Works whether or not the provider looks on its own. */
export function useBudgetRefresh(): {
  refresh: (q?: { units?: string[] }) => Promise<{ changed: string[] }>;
  lastLook: Date | undefined;
  looking: boolean;
  error: Error | undefined;
  available: boolean;
} {
  const { refresh, lastLook, looking, lookError, canRefresh } = useHeld();
  return {
    refresh,
    lastLook: lastLook === undefined ? undefined : new Date(lastLook),
    looking,
    error: lookError,
    available: canRefresh,
  };
}

/**
 * Marks `units` as on screen while the calling view is mounted, and, when the provider looks on
 * its own, looks for their newer results once as the view opens. `key` names the page, so a
 * new page looks again. `shown`, when given, holds the look back until it is true: a page that
 * passes whether its cached answer is drawn shows that first, then looks for newer.
 */
export function useLookOnOpen(units: readonly string[], key: string, shown = true): void {
  const { onScreen, autoRefresh, canRefresh, refresh } = useHeld();
  const joined = units.join("\n");
  useEffect(() => {
    const listed = joined ? joined.split("\n") : [];
    for (const unit of listed) onScreen.set(unit, (onScreen.get(unit) ?? 0) + 1);
    return () => {
      for (const unit of listed) {
        const count = (onScreen.get(unit) ?? 1) - 1;
        if (count <= 0) onScreen.delete(unit);
        else onScreen.set(unit, count);
      }
    };
  }, [joined, onScreen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` names the page, and a new page is what looks again
  useEffect(() => {
    if (!autoRefresh || !canRefresh || !shown) return;
    refresh(joined ? { units: joined.split("\n") } : {}).catch(() => undefined);
  }, [key, autoRefresh, canRefresh, refresh, joined, shown]);
}

/** What a hook answers: the document once read, the error a read gave, and whether it reads. */
export interface Loaded<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

/** Ask `ask` once per distinct question and per version of the units it names, sharing the
 * answer between every view asking the same. */
function useAsked<Q extends object, T>(
  kind: string,
  query: Q | undefined,
  units: readonly string[] | undefined,
  ask: (source: BudgetDataSource, query: Q, options: AskOptions) => Promise<T>,
): Loaded<T> {
  const { versions, source, cache } = useHeldFor(query !== undefined);
  const version = units?.length
    ? units.map((unit) => versions[unit] ?? 0).join(",")
    : String(Object.values(versions).reduce((sum, each) => sum + each, 0));
  const key = query === undefined ? undefined : `${kind} ${JSON.stringify(query)} v${version}`;
  const [state, setState] = useState<{
    key: string | undefined;
    data: T | undefined;
    error: Error | undefined;
  }>({
    key: undefined,
    data: undefined,
    error: undefined,
  });
  const question = useRef({ ask, query });
  question.current = { ask, query };
  useEffect(() => {
    // Without a provider nothing is asked, so a key always comes with a source.
    const { ask, query } = question.current;
    if (key === undefined || query === undefined || !source) return;
    let current = true;
    const { promise, leave } = answerTo(cache, key, (options) => ask(source, query, options));
    promise.then(
      (data) => current && setState({ key, data, error: undefined }),
      (error: unknown) =>
        current &&
        setState((was) => ({
          key,
          data: was.data,
          error: error instanceof Error ? error : new Error(String(error)),
        })),
    );
    return () => {
      current = false;
      leave();
    };
  }, [key, cache, source]);
  const fresh = state.key === key;
  return {
    data: state.data,
    error: fresh ? state.error : undefined,
    loading: key !== undefined && !fresh,
  };
}

/** One page of a list, over the provider's window. `undefined` asks nothing. */
export function useBudgetList(query: ListQuery | undefined): Loaded<HistoryList> {
  const { since } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  return useAsked("list", asked, query?.unit, (source, question, options) =>
    source.list(question, options),
  );
}

/** Every row of a list, all its pages read, over the provider's window. `undefined` asks
 * nothing. */
export function useEveryBudget(query: Omit<ListQuery, "cursor"> | undefined): Loaded<HistoryList> {
  const { since } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  return useAsked("every", asked, query?.unit, async (source, question, options) => {
    const first = await source.list(question, options);
    const rows = [...first.rows];
    let cursor = first.next_cursor ?? undefined;
    while (cursor !== undefined) {
      const page: HistoryList = await source.list({ ...question, cursor }, options);
      rows.push(...page.rows);
      cursor = page.next_cursor ?? undefined;
    }
    const { next_cursor: _, ...whole } = first;
    return { ...whole, rows };
  });
}

/** Each dimension's median and worst units, over the provider's window and in its
 * `dimensionOrder`; an error over a source that has no `dimensions`. `undefined` asks nothing. */
export function useBudgetDimensions(
  query: DimensionsQuery | undefined,
): Loaded<DimensionSummary[]> {
  const { days } = useHeldFor(query !== undefined);
  const { dimensionOrder } = useUiSettings();
  const asked = query && { days, ...query };
  const loaded = useAsked("dimensions", asked, query?.unit, async (source, question) => {
    if (!source.dimensions) {
      throw new BudgetSourceError("This source does not summarise dimensions.", {
        code: "no_dimensions",
      });
    }
    return source.dimensions(question);
  });
  const { data } = loaded;
  const ordered = useMemo(
    () => data && inDimensionOrder(data, dimensionOrder),
    [data, dimensionOrder],
  );
  return { ...loaded, data: ordered };
}

/** One level of a unit's tree, over the provider's window. */
export function useBudgetTree(query: TreeQuery | undefined): Loaded<HistoryTree> {
  const { since } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  return useAsked("tree", asked, query ? [query.unit] : undefined, (source, question, options) =>
    source.tree(question, options),
  );
}

/** One budget's story, over the provider's window. */
export function useBudgetStory(query: BudgetQuery | undefined): Loaded<HistoryBudget> {
  const { since } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  return useAsked("budget", asked, query ? [query.unit] : undefined, (source, question, options) =>
    source.budget(question, options),
  );
}

/** The shifts of the provider's window. */
export function useBudgetShifts(query: ShiftsQuery | undefined): Loaded<HistoryShifts> {
  const { since } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  return useAsked("shifts", asked, query?.units, (source, question, options) =>
    source.shifts(question, options),
  );
}

/** One change's result. */
export function useBudgetChange(query: ChangeQuery | undefined): Loaded<HistoryChange> {
  return useAsked("change", query, query ? [query.unit] : undefined, (source, question, options) =>
    source.change(question, options),
  );
}

/** Every page of a list read so far, and `more()` to read the next; a new question starts over.
 * The same question asked again, for newer results, keeps what it showed until it is answered. */
export function useBudgetPages(query: ListQuery | undefined): Loaded<HistoryList> & {
  rows: HistoryList["rows"];
  more: () => void;
  hasMore: boolean;
} {
  const { since, versions, source, cache } = useHeldFor(query !== undefined);
  const asked = query && { since, ...query };
  const version = query?.unit?.length
    ? query.unit.map((unit) => versions[unit] ?? 0).join(",")
    : String(Object.values(versions).reduce((sum, each) => sum + each, 0));
  const list = asked === undefined ? undefined : `pages ${JSON.stringify(asked)}`;
  const key = list === undefined ? undefined : `${list} v${version}`;
  const [pages, setPages] = useState<{
    key: string | undefined;
    /** The question `pages` answer, whatever versions of its units they were read at. */
    list: string | undefined;
    pages: HistoryList[];
    /** Whether `pages` were read before the versions `key` names. */
    earlier: boolean;
    error: Error | undefined;
    loading: boolean;
  }>({
    key: undefined,
    list: undefined,
    pages: [],
    earlier: false,
    error: undefined,
    loading: false,
  });
  const askedRef = useRef(asked);
  askedRef.current = asked;
  const leaving = useRef<(() => void)[]>([]);
  const read = useCallback(
    (cursor: string | undefined, forKey: string, forList: string) => {
      const question = askedRef.current;
      if (!question || !source) return;
      const pageKey = `${forKey} c${cursor ?? ""}`;
      const { promise, leave } = answerTo(cache, pageKey, (options) =>
        source.list(cursor === undefined ? question : { ...question, cursor }, options),
      );
      let current = true;
      leaving.current.push(() => {
        current = false;
        leave();
      });
      setPages((was) =>
        was.key === forKey
          ? { ...was, loading: true }
          : {
              key: forKey,
              list: forList,
              pages: was.list === forList ? was.pages : [],
              earlier: was.list === forList,
              error: undefined,
              loading: true,
            },
      );
      promise.then(
        (page) =>
          setPages((was) => {
            if (was.key !== forKey) return was;
            const read = was.earlier ? [] : was.pages;
            return {
              ...was,
              pages: read.includes(page) ? read : [...read, page],
              earlier: false,
              loading: false,
              error: undefined,
            };
          }),
        (error: unknown) =>
          current &&
          setPages((was) =>
            was.key === forKey
              ? {
                  ...was,
                  loading: false,
                  error: error instanceof Error ? error : new Error(String(error)),
                }
              : was,
          ),
      );
    },
    [cache, source],
  );
  useEffect(() => {
    if (key !== undefined && list !== undefined) read(undefined, key, list);
    return () => {
      for (const leave of leaving.current.splice(0)) leave();
    };
  }, [key, list, read]);
  const fresh = pages.key === key;
  const loaded = list !== undefined && pages.list === list ? pages.pages : [];
  const last = loaded[loaded.length - 1];
  // Earlier pages that stay once their re-read ended are of one that failed: reading on is
  // reading them again, whether or not they reached the list's end.
  const again = fresh && pages.earlier && !pages.loading;
  const cursor = last?.next_cursor ?? undefined;
  const hasMore = again || cursor !== undefined;
  const more = useCallback(() => {
    if (!key || !list || !fresh || pages.loading) return;
    if (again) read(undefined, key, list);
    else if (cursor !== undefined) read(cursor, key, list);
  }, [key, list, fresh, pages.loading, again, cursor, read]);
  return {
    data: loaded[0],
    rows: loaded.flatMap((page) => page.rows),
    error: fresh ? pages.error : undefined,
    loading: key !== undefined && (!fresh || pages.loading),
    more,
    hasMore,
  };
}

/** Whether `error` is a source's answer that the history of the unit asked about is unavailable;
 * its message says why. */
export function isHistoryUnavailable(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "history_unavailable";
}

/** Whether `error` is a static source's answer that a change is not in its export. */
export function isNotInExport(error: unknown): boolean {
  return (
    error instanceof Error &&
    // A source from another copy of this package is not an instance of this one's class; its
    // name and code say what it is.
    (error.name === "NotInExportError" || ("code" in error && error.code === "not_in_export"))
  );
}
