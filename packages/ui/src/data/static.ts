import { unavailableReason } from "../shared/unavailable";
import { summarized } from "./dimensions";
import { type Fetch, isRecord } from "./http";
import { byText, compareBudgets } from "./order";
import {
  type Analysis,
  type BudgetDataSource,
  type BudgetPoint,
  type BudgetQuery,
  type BudgetRow,
  BudgetSourceError,
  type BudgetState,
  type Change,
  type ChangeQuery,
  type Dimension,
  type DimensionSummary,
  type DimensionsQuery,
  type GroupBy,
  type HistoryBudget,
  type HistoryChange,
  type HistoryIndex,
  type HistoryList,
  type HistoryShifts,
  type HistoryTree,
  type IndexRow,
  type Link,
  type ListedUnit,
  type ListQuery,
  NotInExportError,
  type Regression,
  type ShiftsQuery,
  type Step,
  type Suspects,
  type Totals,
  type TreeQuery,
  type UnavailableCause,
  type Window,
} from "./types";
import { DEFAULT_WINDOW_DAYS, lastDays, windowOf } from "./window";

/** Where a static source reads an export: files under `baseUrl`, asked with GET alone, or the
 * same files' documents in memory, by their path inside the export (`index.json`,
 * `shifts.json`, `budgets/<key>.json`, `changes/<key>.json`). */
export type StaticSourceInput =
  { baseUrl: string; fetch?: Fetch } | { documents: Readonly<Record<string, unknown>> };

/** Options of {@link createStaticSource}. */
export interface StaticSourceOptions {
  /** Regroups every row: the unit it belongs to, that unit's label, its folder path and,
   * where the consumer names one, its dimension. */
  groupBy?: GroupBy;
}

/** A static source, which also answers every distinct set of settings a unit holds: one for
 * a repository, possibly several for a unit `groupBy` made of rows from several. */
export interface StaticBudgetSource extends BudgetDataSource {
  dimensions(q: DimensionsQuery): Promise<DimensionSummary[]>;
  analyses(unit: string): Promise<Analysis[]>;
}

/** Rows a page holds when a query names no limit, as onebudgetspec's own. */
const PAGE_ROWS = 50;

/** How many of the worst units a summary names when a query says nothing. */
const WORST_UNITS = 3;

interface Held {
  /** The row as the index holds it, regrouped. */
  row: IndexRow & { dimension?: Dimension };
  /** The repository it came from. */
  origin: string;
}

interface Loaded {
  index: HistoryIndex;
  held: Held[];
  /** Each unit's listing, in the order units first appear. */
  units: ListedUnit[];
  /** Each unit's distinct settings. */
  analyses: Map<string, Analysis[]>;
  /** Each repository's unit, by repository, for a source with no `groupBy`. */
  byOrigin: Map<string, ListedUnit>;
  /** Whether the export carries every change's suspects, each point's position and own link,
   * as onebudgetspec 0.3.4 first wrote them. */
  carries: boolean;
}

/**
 * A data source over what `onebudgetspec history export` wrote, read with GET alone or held
 * in memory. It answers the same questions as the live source: for any window it picks each
 * row's change and state from the exported changes by onebudgetspec's own table and counts
 * them, and it answers the changes the export was told to hold with their exported document,
 * searched, narrowed, sorted and paged. It has no `refresh`.
 */
export function createStaticSource(
  input: StaticSourceInput,
  options: StaticSourceOptions = {},
): StaticBudgetSource {
  const files = new Map<string, Promise<unknown>>();
  const read = (path: string): Promise<unknown> => {
    let held = files.get(path);
    if (!held) {
      held = fetchFile(input, path);
      files.set(path, held);
      held.catch(() => files.delete(path));
    }
    return held;
  };
  let loading: Promise<Loaded> | undefined;
  const load = (): Promise<Loaded> => {
    loading ??= read("index.json").then((index) => {
      if (!isIndex(index)) {
        throw new BudgetSourceError("index.json is not a history-index document");
      }
      return arrange(index, options.groupBy);
    });
    loading.catch(() => {
      loading = undefined;
    });
    return loading;
  };
  const shiftsFile = async (): Promise<HistoryShifts> => {
    const shifts = await read("shifts.json");
    if (!isRecord(shifts) || !Array.isArray(shifts.shifts)) {
      throw new BudgetSourceError("shifts.json is not a history-shifts document");
    }
    // Its shape is checked above; the SDK's types name the rest of what onebudgetspec wrote.
    return shifts as unknown as HistoryShifts;
  };

  /** A held row's exported story, its budgets/<key>.json. */
  const storyOf = async (held: Held): Promise<HistoryBudget> => {
    const document = await read(`budgets/${held.row.key}.json`);
    if (!isRecord(document) || !isRecord(document.row) || !Array.isArray(document.points)) {
      throw new BudgetSourceError(`budgets/${held.row.key}.json is not a history-budget document`);
    }
    // Its shape is checked above; the SDK's types name the rest of what onebudgetspec wrote.
    return document as unknown as HistoryBudget;
  };

  /** The row of `held` over `window`, from its story when given. */
  const over = (loaded: Loaded, held: Held, window: Window, story?: HistoryBudget) =>
    rowOver(
      held.row,
      window,
      loaded.carries,
      story,
      loaded.byOrigin.get(held.origin)?.analysis.noise_floor_percent.value,
    );

  /**
   * Every held row over `window`, by the table. A row
   * whose latest result is later than the window's end shows an earlier one, which only its own
   * story holds; that story is read for it, since its value decides whether it is over its limit.
   */
  const rowsOver = async (
    loaded: Loaded,
    window: Window,
  ): Promise<{ held: Held; row: BudgetRow }[]> => {
    const until = Date.parse(window.until);
    return Promise.all(
      loaded.held.map(async (held) => {
        const later = held.row.measured_at && Date.parse(held.row.measured_at) > until;
        const story = later ? await storyOf(held) : undefined;
        return { held, row: over(loaded, held, window, story) };
      }),
    );
  };

  /** `rows` as a page shows them: each with its trend and shown value from its own story. */
  const shownRows = async (
    loaded: Loaded,
    window: Window,
    rows: { held: Held; row: BudgetRow }[],
  ) => {
    return Promise.all(
      rows.map(async ({ held }) => over(loaded, held, window, await storyOf(held))),
    );
  };

  return {
    async list(q: ListQuery): Promise<HistoryList> {
      const loaded = await load();
      const window = windowOf(q);
      const rows = await rowsOver(loaded, window);
      const kept = rows.filter(({ row }) => passes(row, q));
      const units = listedUnits(
        loaded,
        kept.map(({ row }) => row),
        q.unit,
      );
      const inUnits = q.unit?.length ? kept.filter(({ row }) => q.unit?.includes(row.unit)) : kept;
      const all = totalsOf(inUnits.map(({ row }) => row));
      const shown = q.state?.length
        ? inUnits.filter(({ row }) => q.state?.includes(row.state))
        : inUnits;
      const order = compareBudgets(q.sort ?? "change");
      shown.sort((left, right) => order(left.row, right.row));
      const paging = paged(shown, q.cursor, q.limit);
      const page = await shownRows(loaded, window, paging.page);
      const next = paging.next;
      return {
        schema_version: 1,
        observed_at: loaded.index.observed_at,
        window,
        units,
        totals: all,
        rows: page,
        ...(next === undefined ? {} : { next_cursor: next }),
        notes: loaded.index.notes,
      };
    },

    async tree(q: TreeQuery): Promise<HistoryTree> {
      const loaded = await load();
      const unit = unitOf(loaded, q.unit);
      const window = windowOf(q);
      const path = (q.path ?? "").replace(/\/+$/, "");
      const rows = (await rowsOver(loaded, window))
        .map(({ row }) => row)
        .filter((row) => row.unit === unit.unit && passes(row, { ...q, path }));
      const children = new Map<string, { kind: "folder" | "file"; rows: BudgetRow[] }>();
      for (const row of rows) {
        const segments = locationOf(row);
        const depth = path ? path.split("/").length : 0;
        const name = segments[depth];
        if (name === undefined) continue;
        const kind = depth + 1 < segments.length ? "folder" : "file";
        const child = children.get(name) ?? { kind, rows: [] };
        child.rows.push(row);
        children.set(name, child);
      }
      return {
        schema_version: 1,
        unit: unit.unit,
        path,
        window,
        analysis: unit.analysis,
        ...causeOf(unit),
        totals: totalsOf(rows),
        children: [...children.entries()]
          .sort(([left], [right]) => byText(left, right))
          .map(([name, child]) => ({
            name,
            path: path ? `${path}/${name}` : name,
            kind: child.kind,
            totals: totalsOf(child.rows),
          })),
      };
    },

    async budget(q: BudgetQuery): Promise<HistoryBudget> {
      const loaded = await load();
      const window = windowOf(q);
      const held = loaded.held.find(
        ({ row, origin }) =>
          (row.unit === q.unit || origin === q.unit) && row.file === q.file && row.id === q.id,
      );
      // A budget no longer declared is found by its repository, or by the unit `groupBy` puts
      // its own row in.
      let removed: HistoryIndex["removed"][number] | undefined;
      if (!held) {
        for (const entry of loaded.index.removed) {
          if (entry.file !== q.file || entry.id !== q.id) continue;
          if (entry.unit === q.unit) {
            removed = entry;
            break;
          }
          if (!options.groupBy) continue;
          const story = await read(`budgets/${entry.key}.json`).catch(() => undefined);
          if (isRecord(story) && isRecord(story.row)) {
            // A history-budget's row, as onebudgetspec wrote it beside the index.
            const row = story.row as unknown as BudgetRow;
            if (regroup(row, options.groupBy).row.unit === q.unit) {
              removed = entry;
              break;
            }
          }
        }
      }
      const key = held?.row.key ?? removed?.key;
      if (!key) {
        const listed = loaded.units.find((unit) => unit.unit === q.unit);
        const reason = listed && unavailableReason(listed);
        if (reason) throw new BudgetSourceError(reason, { code: "history_unavailable" });
        throw new BudgetSourceError(`${q.unit} holds no budget ${q.id} in ${q.file}`, {
          status: 404,
          code: "not_found",
        });
      }
      const document = await read(`budgets/${key}.json`);
      if (!isRecord(document) || !isRecord(document.row) || !Array.isArray(document.points)) {
        throw new BudgetSourceError(`budgets/${key}.json is not a history-budget document`);
      }
      // Its shape is checked above; the SDK's types name the rest of what onebudgetspec wrote.
      const story = document as unknown as HistoryBudget;
      const inside = (at: string) => within(at, window);
      // A budget no longer declared has no index row: its story's own row keeps its state as it
      // stood, and what it shows over this window comes from its story as any other's does.
      const row = held
        ? over(loaded, held, window, story)
        : regroup(
            {
              ...story.row,
              ...shownOf(
                story.row,
                story,
                window,
                loaded.carries,
                story.analysis.noise_floor_percent.value,
              ),
            },
            options.groupBy,
          ).row;
      return {
        ...story,
        window,
        row,
        points: story.points.filter((point) => inside(point.measured_at)),
        unmeasured_commits: story.unmeasured_commits.filter((commit) =>
          inside(commit.committed_at),
        ),
      };
    },

    async shifts(q: ShiftsQuery): Promise<HistoryShifts> {
      const loaded = await load();
      const file = await shiftsFile();
      const window = windowOf(q);
      const groupOf = new Map(
        loaded.held.map(({ row, origin }) => [`${origin}\n${row.file}\n${row.id}`, row.unit]),
      );
      const shifts = file.shifts
        .filter((shift) => within(shift.at, window))
        // Regrouped, a shift of a budget no longer declared belongs to no unit and is left out.
        .flatMap((shift) => {
          const unit = groupOf.get(`${shift.unit}\n${shift.file}\n${shift.id}`);
          if (unit === undefined) return options.groupBy ? [] : [shift];
          return [{ ...shift, unit }];
        })
        .filter((shift) => !q.units?.length || q.units.includes(shift.unit));
      const units = loaded.units
        .filter((unit) => !q.units?.length || q.units.includes(unit.unit))
        .map((unit) => ({ unit: unit.unit, analysis: unit.analysis, ...causeOf(unit) }));
      return { schema_version: 1, window, units, shifts };
    },

    async change(q: ChangeQuery): Promise<HistoryChange> {
      const loaded = await load();
      const exported = loaded.index.exported_changes.find(
        (change) =>
          change.unit === q.unit &&
          change.ref === q.ref &&
          (change.head ?? undefined) === (q.head ?? undefined),
      );
      if (!exported || q.commit !== undefined) throw new NotInExportError(q);
      const document = await read(`changes/${exported.key}.json`);
      if (!isRecord(document) || !Array.isArray(document.rows)) {
        throw new BudgetSourceError(
          `changes/${exported.key}.json is not a history-change document`,
        );
      }
      // Its shape is checked above; the SDK's types name the rest of what onebudgetspec wrote.
      const change = document as unknown as HistoryChange;
      const rows = change.rows
        .map((row) => {
          // A change's own views name a budget by its id, so its rows carry no dimension.
          const { dimension: _, ...regrouped } = regroup(row, options.groupBy).row;
          return regrouped;
        })
        .filter((row) => searched(row, q.search))
        .filter((row) => !q.state?.length || q.state.includes(row.state));
      // The document is in onebudgetspec's rank already, which a regrouped unit must not
      // reorder; alphabetical order is the one a reader can ask for in its place.
      if (q.sort === "name") rows.sort(compareBudgets("name"));
      const { page, next } = paged(rows, q.cursor, q.limit);
      const { next_cursor: _, ...rest } = change;
      return { ...rest, rows: page, ...(next === undefined ? {} : { next_cursor: next }) };
    },

    async dimensions(q: DimensionsQuery): Promise<DimensionSummary[]> {
      const { unit: asked, worst = WORST_UNITS, days = DEFAULT_WINDOW_DAYS } = q;
      if (!Number.isInteger(worst) || worst < 0) {
        throw new BudgetSourceError(`a summary names a whole number of units, not ${worst}`, {
          status: 400,
        });
      }
      if (!Number.isFinite(days) || days <= 0) {
        throw new BudgetSourceError(`a window covers more than 0 days, not ${days}`, {
          status: 400,
        });
      }
      const loaded = await load();
      const units = asked?.length ? asked.map((unit) => unitOf(loaded, unit)) : loaded.units;
      const reasons = units.map(unavailableReason);
      if (reasons[0] !== undefined && !reasons.includes(undefined)) {
        throw new BudgetSourceError(reasons[0], { code: "history_unavailable" });
      }
      const rows = await rowsOver(loaded, lastDays(days));
      return summarized(
        rows.map(({ row }) => row),
        new Map(units.map((unit) => [unit.unit, unit.label])),
        worst,
      );
    },

    async analyses(unit: string): Promise<Analysis[]> {
      const loaded = await load();
      return loaded.analyses.get(unit) ?? [];
    },
  };
}

async function fetchFile(input: StaticSourceInput, path: string): Promise<unknown> {
  if ("documents" in input) {
    if (!Object.hasOwn(input.documents, path)) {
      throw new BudgetSourceError(`this export holds no ${path}`, { status: 404 });
    }
    return input.documents[path];
  }
  const ask = input.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const url = `${input.baseUrl.replace(/\/+$/, "")}/${path}`;
  let response: Response;
  try {
    response = await ask(url, { method: "GET" });
  } catch (error) {
    throw new BudgetSourceError(
      `could not read ${url}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!response.ok) {
    throw new BudgetSourceError(`${url} answered ${response.status}`, { status: response.status });
  }
  try {
    return await response.json();
  } catch {
    throw new BudgetSourceError(`${url} is not JSON`);
  }
}

/** Whether what `unit` says of why its history is unavailable, where it says so, can be read. */
function hasReadableCause(unit: unknown): boolean {
  if (!isRecord(unit)) return false;
  const { past_fold_limit: past, listing_incomplete: incomplete } = unit;
  return (
    (past === undefined ||
      past === null ||
      (isRecord(past) &&
        isCount(past.after_checkpoint) &&
        isCount(past.fold_limit) &&
        isCheckpoint(past.checkpoint))) &&
    (incomplete === undefined ||
      incomplete === null ||
      (isRecord(incomplete) && isCheckpoint(incomplete.checkpoint)))
  );
}

const isCount = (value: unknown) => Number.isInteger(value) && Number(value) >= 0;

/** Whether `value` is the full history a cause counts from, which there may be none of. */
function isCheckpoint(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return (
    isRecord(value) &&
    typeof value.sha === "string" &&
    typeof value.committed_at === "string" &&
    !Number.isNaN(Date.parse(value.committed_at))
  );
}

function isIndex(value: unknown): value is HistoryIndex {
  return (
    isRecord(value) &&
    Array.isArray(value.rows) &&
    Array.isArray(value.units) &&
    value.units.every(hasReadableCause) &&
    Array.isArray(value.removed) &&
    Array.isArray(value.exported_changes) &&
    isRecord(value.window)
  );
}

/** The row regrouped by `groupBy`, with its dimension, and its group's label. */
function regroup<T extends BudgetRow>(
  row: T,
  groupBy: GroupBy | undefined,
): { row: T & { dimension?: Dimension }; label?: string } {
  if (!groupBy) return { row };
  const { unit, label, path, dimension } = groupBy(row);
  return {
    row: { ...row, unit, path: [...path], ...(dimension ? { dimension } : {}) },
    label,
  };
}

function arrange(index: HistoryIndex, groupBy: GroupBy | undefined): Loaded {
  const byOrigin = new Map(index.units.map((unit) => [unit.unit, unit]));
  const held: Held[] = [];
  const units = new Map<string, ListedUnit>();
  const analyses = new Map<string, Analysis[]>();
  for (const unit of index.units) {
    // A repository whose history is unavailable has no row to regroup, so it stands as itself.
    if (!groupBy || unavailableReason(unit) !== undefined) {
      units.set(unit.unit, unit);
      analyses.set(unit.unit, [unit.analysis]);
    }
  }
  for (const original of index.rows) {
    const { row, label } = regroup(original, groupBy);
    held.push({ row, origin: original.unit });
    if (!groupBy) continue;
    const from = byOrigin.get(original.unit);
    if (!from) continue;
    const known = units.get(row.unit);
    if (!known) {
      units.set(row.unit, { ...from, unit: row.unit, label: label ?? row.unit });
      analyses.set(row.unit, [from.analysis]);
    } else {
      const sets = analyses.get(row.unit) ?? [];
      if (!sets.some((set) => sameAnalysis(set, from.analysis))) sets.push(from.analysis);
      analyses.set(row.unit, sets);
      if (from.limited && !known.limited) units.set(row.unit, { ...known, limited: true });
    }
  }
  const ordered = [...units.values()];
  if (groupBy) ordered.sort((left, right) => byText(left.label, right.label));
  // An export written before onebudgetspec 0.3.4 leaves every change's `suspects` key out;
  // a later one writes it on each, `null` for a budget commits do not cause.
  const carries = index.rows.some((row) => row.changes.some((change) => "suspects" in change));
  return { index, held, units: ordered, analyses, byOrigin, carries };
}

/** The mark `unit` carries where its history is unavailable, for another document of it. */
function causeOf(unit: UnavailableCause): UnavailableCause {
  const { past_fold_limit, listing_incomplete } = unit;
  return {
    ...(past_fold_limit ? { past_fold_limit } : {}),
    ...(listing_incomplete ? { listing_incomplete } : {}),
  };
}

function sameAnalysis(left: Analysis, right: Analysis): boolean {
  // Object.keys types its keys as strings; an Analysis has exactly its five settings.
  return (Object.keys(left) as (keyof Analysis)[]).every(
    (key) =>
      left[key].value === right[key].value &&
      left[key].layer === right[key].layer &&
      (left[key].name ?? null) === (right[key].name ?? null),
  );
}

function unitOf(loaded: Loaded, unit: string): ListedUnit {
  const listed = loaded.units.find((each) => each.unit === unit);
  if (!listed) {
    throw new BudgetSourceError(`this export holds no unit ${unit}`, {
      status: 404,
      code: "not_found",
    });
  }
  return listed;
}

function listedUnits(loaded: Loaded, rows: BudgetRow[], asked: string[] | undefined): ListedUnit[] {
  const units = asked?.length ? asked.map((unit) => unitOf(loaded, unit)) : loaded.units;
  return units.map((unit) => ({
    ...unit,
    totals: totalsOf(rows.filter((row) => row.unit === unit.unit)),
  }));
}

/** Where a row stands in its unit's tree: its folders, then its budgets file's name. */
export function locationOf(row: BudgetRow): string[] {
  const name = row.file.split("/").pop() ?? row.file;
  return [...row.path, name];
}

function passes(row: BudgetRow, q: { path?: string; label?: string[]; search?: string }): boolean {
  const path = (q.path ?? "").replace(/\/+$/, "");
  if (path) {
    const at = locationOf(row).join("/");
    if (at !== path && !at.startsWith(`${path}/`)) return false;
  }
  if (q.label?.length && !row.labels.some((label) => q.label?.includes(label))) return false;
  return searched(row, q.search);
}

function searched(row: BudgetRow, search: string | undefined): boolean {
  if (!search) return true;
  const text = search.toLowerCase();
  return [row.id, row.file, row.description ?? undefined].some((field) =>
    field?.toLowerCase().includes(text),
  );
}

/** How many of `rows` are in each state, and over their limit. */
export function totalsOf(rows: readonly BudgetRow[]): Totals {
  const totals: Totals = {
    budgets: 0,
    worse: 0,
    fixed: 0,
    accepted: 0,
    better: 0,
    normal: 0,
    learning: 0,
    unmeasured: 0,
    over_limit: 0,
  };
  for (const row of rows) {
    totals.budgets += 1;
    totals[row.state] += 1;
    if (row.over_limit === true) totals.over_limit += 1;
  }
  return totals;
}

function paged<T>(rows: T[], cursor: string | undefined, limit: number | undefined) {
  const size = limit ?? PAGE_ROWS;
  if (!Number.isInteger(size) || size < 1) {
    throw new BudgetSourceError(`a page holds at least one row, not ${String(limit)}`, {
      status: 400,
    });
  }
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!/^\d+$/.test(cursor ?? "0") || start > rows.length) {
    throw new BudgetSourceError(
      `"${cursor}" is not a cursor this question gave; start again without one`,
      { status: 400 },
    );
  }
  const end = Math.min(start + size, rows.length);
  return { page: rows.slice(start, end), next: end < rows.length ? String(end) : undefined };
}

function within(at: string, window: Window): boolean {
  const time = Date.parse(at);
  return Date.parse(window.since) <= time && time <= Date.parse(window.until);
}

/** Positive where `amount` is worse under `direction`. */
function worse(direction: BudgetRow["direction"], amount: number): number {
  return direction === "max" ? amount : -amount;
}

/**
 * The row of `held` over `window`, by onebudgetspec's own table: its open regression's change,
 * else the largest substantial change that began inside the window, the newest on a tie; its
 * state the first of unmeasured, learning, worse, fixed, accepted, better and normal that
 * holds. What it shows of its measurements comes from its own exported story when given:
 * without one, the index's current value stands, which is right only for a window ending at or
 * after it, and the trend is empty.
 */
function rowOver(
  held: IndexRow,
  window: Window,
  carries: boolean,
  story?: HistoryBudget,
  noiseFloorPercent?: number,
): BudgetRow {
  const { changes, key: _key, ...row } = held;
  const regression: Regression | undefined = row.regression ?? undefined;
  const open = regression?.state === "open" ? regression : undefined;
  const closed =
    regression &&
    (regression.state === "fixed" || regression.state === "accepted") &&
    regression.closed_at &&
    within(regression.closed_at, window)
      ? regression
      : undefined;
  let change: Change | undefined;
  let suspects: Suspects | undefined;
  if (open) {
    change = row.change ?? undefined;
    suspects = row.suspects ?? undefined;
  } else {
    let best: (typeof changes)[number] | undefined;
    for (const found of changes) {
      if (!within(found.began_at, window)) continue;
      if (!best || found.noise_ratio >= best.noise_ratio) best = found;
    }
    if (best) {
      const { state: _state, suspects: own, ...picked } = best;
      change = picked;
      const same =
        row.change &&
        row.change.began_at === picked.began_at &&
        row.change.noise_ratio === picked.noise_ratio;
      // An export before 0.3.4 names a change's suspects only for the index row's own change;
      // any other shows none rather than a guess.
      if (carries) suspects = exportedField(own, isSuspects, "a change's suspects");
      else if (row.commit_related && same) suspects = row.suspects ?? undefined;
    }
  }
  let state: BudgetState;
  if (row.state === "unmeasured" || row.state === "learning") state = row.state;
  else if (open) state = "worse";
  else if (closed) state = closed.state === "fixed" ? "fixed" : "accepted";
  else if (change && worse(row.direction, change.amount) < 0) state = "better";
  else state = "normal";

  const shown = story ? shownOf(row, story, window, carries, noiseFloorPercent) : indexShown(row);
  const shownRegression = open ?? closed;
  const {
    change: _change,
    suspects: _suspects,
    regression: _regression,
    current: _current,
    measured_at: _measured,
    samples: _samples,
    result_link: _link,
    position: _position,
    over_limit: _over,
    ...rest
  } = row;
  return {
    ...rest,
    state,
    ...shown,
    ...(change === undefined ? {} : { change }),
    ...(shownRegression === undefined ? {} : { regression: shownRegression }),
    ...(suspects === undefined ? {} : { suspects }),
  };
}

/** What a row shows of its measurements: its trend, its shown value and that value's date,
 * samples, own link, limit and position. */
type Shown = Pick<
  BudgetRow,
  "trend" | "current" | "measured_at" | "samples" | "result_link" | "over_limit" | "position"
>;

/** The most points a row's trend holds, as onebudgetspec's `TREND_POINTS`. */
const TREND_POINTS = 60;

/** The index's own shown value, for a window ending at or after it. */
function indexShown(row: BudgetRow): Shown {
  const shown: Shown = { trend: [] };
  if (row.current !== undefined && row.current !== null) shown.current = row.current;
  if (row.measured_at) shown.measured_at = row.measured_at;
  if (row.samples) shown.samples = row.samples;
  if (row.result_link) shown.result_link = row.result_link;
  if (row.over_limit !== undefined && row.over_limit !== null) shown.over_limit = row.over_limit;
  if (row.position !== undefined && row.position !== null) shown.position = row.position;
  return shown;
}

/**
 * What a row shows over `window`, read from its budget's exported story as onebudgetspec's
 * `history::rows::budget_row` picks it: the measurements of the newest stretch; the latest
 * inside the window, else the latest up to its end, else the latest; and the trend, every one
 * inside the window evenly thinned to 60, the first and the newest kept. The point's position
 * and own link are its exported ones where the export `carries` them.
 */
function shownOf(
  row: BudgetRow,
  story: HistoryBudget,
  window: Window,
  carries: boolean,
  noiseFloorPercent: number | undefined,
): Shown {
  const newest = story.stretches.length - 1;
  const values = story.points.filter((point) => point.stretch === newest);
  const until = Date.parse(window.until);
  const inWindow = values.filter((point) => within(point.measured_at, window));
  const point =
    inWindow[inWindow.length - 1] ??
    values.filter((each) => Date.parse(each.measured_at) <= until).pop() ??
    values[values.length - 1];
  // A trend's step counts the newest stretch's own steps; a story's counts every step.
  const firstStep = story.steps.findIndex((step) => step.stretch === newest);
  const picked =
    inWindow.length <= TREND_POINTS
      ? inWindow
      : Array.from({ length: TREND_POINTS }, (_, at) =>
          Math.floor((at * (inWindow.length - 1)) / (TREND_POINTS - 1)),
        ).flatMap((index) => inWindow[index] ?? []);
  const trend = picked.map((each) => ({
    at: each.measured_at,
    value: each.value,
    ...(each.step === undefined || each.step === null ? {} : { step: each.step - firstStep }),
  }));
  if (!point) return { trend };
  const shown: Shown = { trend, current: point.value, measured_at: point.measured_at };
  const link = carries
    ? exportedField(point.result_link, isLink, "a point's result_link")
    : resultLinkOf(point, row.link ?? undefined);
  if (link) shown.result_link = link;
  if (
    point.samples &&
    point.low !== undefined &&
    point.low !== null &&
    point.high !== undefined &&
    point.high !== null
  ) {
    shown.samples = { count: point.samples.length, low: point.low, high: point.high };
  }
  shown.over_limit =
    row.direction === "max" ? row.limit - point.value < 0 : point.value - row.limit < 0;
  const baseline = row.baseline ?? undefined;
  if (carries) {
    const position = exportedField(point.position, Number.isFinite, "a point's position");
    if (position !== undefined) shown.position = position;
  } else if (baseline) {
    // The index's own position stands for the value it shows; any other is placed by the
    // one copy of onebudgetspec's rule.
    const same = point.measured_at === row.measured_at && point.value === row.current;
    const position =
      same && row.position !== undefined && row.position !== null
        ? row.position
        : positionOf(row.direction, point.value, baseline, noiseFloorPercent ?? 1);
    if (position !== undefined) shown.position = position;
  }
  return shown;
}

/** A field `history export` writes inside a document whose outer shape alone is checked, read
 * as none when absent or `null`, refused when it is not what `is` accepts. */
function exportedField<T>(
  value: T | null | undefined,
  is: (value: unknown) => boolean,
  what: string,
): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (!is(value)) throw new BudgetSourceError(`the export holds ${what} of another shape`);
  return value;
}

function isLink(value: unknown): boolean {
  return isRecord(value) && typeof value.url === "string" && typeof value.label === "string";
}

function isCommit(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["sha", "author", "summary", "committed_at"].every((key) => typeof value[key] === "string") &&
    (value.url === undefined || value.url === null || typeof value.url === "string")
  );
}

function isSuspects(value: unknown): boolean {
  if (!isRecord(value) || !Number.isInteger(value.total) || !Array.isArray(value.commits)) {
    return false;
  }
  const span = value.span;
  return (
    value.commits.every(isCommit) &&
    (span === undefined ||
      span === null ||
      (isRecord(span) && isCommit(span.first) && isCommit(span.last)))
  );
}

/**
 * A result's own link from a point of an export before onebudgetspec 0.3.4, whose `link` it
 * writes as "its result's own link, else its budget's": a point link equal to the budget's own
 * is read as none. It reads a result whose own link is byte-identical to its budget's as having
 * none, which shows the same link either way; a later export carries the point's own link.
 */
export function resultLinkOf(
  point: Pick<BudgetPoint, "link">,
  budgetLink: Link | undefined,
): Link | undefined {
  const link = point.link ?? undefined;
  if (!link) return undefined;
  if (budgetLink && budgetLink.url === link.url && budgetLink.label === link.label)
    return undefined;
  return link;
}

/** onebudgetspec's largest ratio, `history::LARGEST_RATIO`. */
const LARGEST_RATIO = 1e6;

/**
 * `value` from the baseline `step`, in signed multiples of its noise, positive meaning worse:
 * the one copy in onebudgetspec-ui of onebudgetspec 0.3.3's `history::rows::position_of`, with
 * `steps::moved_noise` and `steps::ratio`. The noise is the step's own, or,
 * for a step with none (`noise: "zero"`), `noise_floor_percent` of `value`; the size is capped at
 * 1,000,000. Only an export before 0.3.4, which holds no position for an earlier measurement,
 * needs it, for a window ending before a budget's latest result; a later export carries each.
 */
export function positionOf(
  direction: BudgetRow["direction"],
  value: number,
  step: Pick<Step, "mean" | "sd" | "noise">,
  noiseFloorPercent: number,
): number | undefined {
  const amount = worse(direction, value - step.mean);
  if (!Number.isFinite(amount)) return undefined;
  const noise = step.noise === "zero" ? (noiseFloorPercent / 100) * Math.abs(value) : step.sd;
  const ratio = amount === 0 ? 0 : Math.min(Math.abs(amount) / noise, LARGEST_RATIO);
  return amount < 0 ? -ratio : ratio;
}

export type { StaticBudgetSource as StaticSource };
