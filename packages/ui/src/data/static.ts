import { type Fetch, isRecord } from "./http";
import { compareBudgets } from "./order";
import {
  type Analysis,
  type BudgetDataSource,
  type BudgetQuery,
  type BudgetRow,
  BudgetSourceError,
  type BudgetState,
  type Change,
  type ChangeQuery,
  type GroupBy,
  type HistoryBudget,
  type HistoryChange,
  type HistoryIndex,
  type HistoryList,
  type HistoryShifts,
  type HistoryTree,
  type IndexRow,
  type ListedUnit,
  type ListQuery,
  NotInExportError,
  type Regression,
  type ShiftsQuery,
  type Suspects,
  type Totals,
  type TreeQuery,
  type Window,
} from "./types";
import { windowOf } from "./window";

/** Where a static source reads an export: files under `baseUrl`, asked with GET alone, or the
 * same files' documents in memory, by their path inside the export (`index.json`,
 * `shifts.json`, `budgets/<key>.json`, `changes/<key>.json`). */
export type StaticSourceInput =
  { baseUrl: string; fetch?: Fetch } | { documents: Readonly<Record<string, unknown>> };

/** Options of {@link createStaticSource}. */
export interface StaticSourceOptions {
  /** Regroups every row: the unit it belongs to, that unit's label and its folder path. */
  groupBy?: GroupBy;
}

/** A static source, which also answers every distinct set of settings a unit holds: one for
 * a repository, possibly several for a unit `groupBy` made of rows from several. */
export interface StaticBudgetSource extends BudgetDataSource {
  analyses(unit: string): Promise<Analysis[]>;
}

/** Rows a page holds when a query names no limit, as onebudgetspec's own. */
const PAGE_ROWS = 50;

interface Held {
  /** The row as the index holds it, regrouped. */
  row: IndexRow;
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

  /** Every held row over `window`, by the table, and the suspects a picked change needs. */
  const rowsOver = async (loaded: Loaded, window: Window): Promise<BudgetRow[]> => {
    const whole = sameWindow(window, loaded.index.window);
    let shifts: HistoryShifts | undefined;
    if (!whole) {
      shifts = await shiftsFile().catch(() => undefined);
    }
    return loaded.held.map(({ row, origin }) => rowOver(row, origin, window, shifts));
  };

  return {
    async list(q: ListQuery): Promise<HistoryList> {
      const loaded = await load();
      const window = windowOf(q);
      const rows = await rowsOver(loaded, window);
      const kept = rows.filter((row) => passes(row, q));
      const units = listedUnits(loaded, kept, q.unit);
      const inUnits = q.unit?.length ? kept.filter((row) => q.unit?.includes(row.unit)) : kept;
      const all = totalsOf(inUnits);
      const shown = q.state?.length
        ? inUnits.filter((row) => q.state?.includes(row.state))
        : inUnits;
      shown.sort(compareBudgets(q.sort ?? "change"));
      const { page, next } = paged(shown, q.cursor, q.limit);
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
      const rows = (await rowsOver(loaded, window)).filter(
        (row) => row.unit === unit.unit && passes(row, { ...q, path }),
      );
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
      const shifts = held ? await shiftsFile().catch(() => undefined) : undefined;
      const row = held
        ? rowOver(held.row, held.origin, window, shifts)
        : regroup(story.row, options.groupBy).row;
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
        .map((unit) => ({ unit: unit.unit, analysis: unit.analysis }));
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
        .map((row) => regroup(row, options.groupBy).row)
        .filter((row) => searched(row, q.search))
        .filter((row) => !q.state?.length || q.state.includes(row.state));
      // The document is in onebudgetspec's rank already, which a regrouped unit must not
      // reorder; alphabetical order is the one a reader can ask for in its place.
      if (q.sort === "name") rows.sort(compareBudgets("name"));
      const { page, next } = paged(rows, q.cursor, q.limit);
      const { next_cursor: _, ...rest } = change;
      return { ...rest, rows: page, ...(next === undefined ? {} : { next_cursor: next }) };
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

function isIndex(value: unknown): value is HistoryIndex {
  return (
    isRecord(value) &&
    Array.isArray(value.rows) &&
    Array.isArray(value.units) &&
    Array.isArray(value.removed) &&
    Array.isArray(value.exported_changes) &&
    isRecord(value.window)
  );
}

/** The row regrouped by `groupBy`, and its group's label. */
function regroup<T extends BudgetRow>(
  row: T,
  groupBy: GroupBy | undefined,
): { row: T; label?: string } {
  if (!groupBy) return { row };
  const group = groupBy(row);
  return { row: { ...row, unit: group.unit, path: [...group.path] }, label: group.label };
}

function arrange(index: HistoryIndex, groupBy: GroupBy | undefined): Loaded {
  const byOrigin = new Map(index.units.map((unit) => [unit.unit, unit]));
  const held: Held[] = [];
  const units = new Map<string, ListedUnit>();
  const analyses = new Map<string, Analysis[]>();
  for (const unit of index.units) {
    if (!groupBy) {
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
  return { index, held, units: ordered, analyses, byOrigin };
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

/** The text a string compares by, as Rust compares strings: by code point. */
export function byText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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

function sameWindow(left: Window, right: Window): boolean {
  return (
    Date.parse(left.since) === Date.parse(right.since) &&
    Date.parse(left.until) === Date.parse(right.until)
  );
}

/** Positive where `amount` is worse under `direction`. */
function worse(direction: BudgetRow["direction"], amount: number): number {
  return direction === "max" ? amount : -amount;
}

/**
 * The row of `held` over `window`, by onebudgetspec's own table: its open regression's change,
 * else the largest substantial change that began inside the window, the newest on a tie; its
 * state the first of unmeasured, learning, worse, fixed, accepted, better and normal that
 * holds. Nothing is recomputed from measurements: every figure is one the export wrote.
 */
function rowOver(
  held: IndexRow,
  origin: string,
  window: Window,
  shifts: HistoryShifts | undefined,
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
      const { state: _state, ...picked } = best;
      change = picked;
      const same =
        row.change &&
        row.change.began_at === picked.began_at &&
        row.change.noise_ratio === picked.noise_ratio;
      if (!row.commit_related) suspects = undefined;
      else if (same) suspects = row.suspects ?? undefined;
      else {
        const shift = shifts?.shifts.find(
          (each) =>
            each.unit === origin &&
            each.file === row.file &&
            each.id === row.id &&
            each.noise_ratio === picked.noise_ratio &&
            Date.parse(each.at) <= Date.parse(picked.began_at),
        );
        suspects = shift?.commit ? { commits: [shift.commit], total: 1 } : undefined;
      }
    }
  }
  let state: BudgetState;
  if (row.state === "unmeasured" || row.state === "learning") state = row.state;
  else if (open) state = "worse";
  else if (closed) state = closed.state === "fixed" ? "fixed" : "accepted";
  else if (change && worse(row.direction, change.amount) < 0) state = "better";
  else state = "normal";

  const trend = row.trend.filter((point) => within(point.at, window));
  let current = row.current ?? undefined;
  let measuredAt = row.measured_at ?? undefined;
  let samples = row.samples ?? undefined;
  let resultLink = row.result_link ?? undefined;
  // A window ending before the latest result shows the latest point of the exported trend up to
  // its end: the index holds at most 60 points of each budget, so that is the nearest result it
  // has without reading every budget's own file.
  if (measuredAt && Date.parse(measuredAt) > Date.parse(window.until)) {
    const before = row.trend.filter((point) => Date.parse(point.at) <= Date.parse(window.until));
    const latest = before[before.length - 1];
    if (latest) {
      current = latest.value;
      measuredAt = latest.at;
      samples = undefined;
      resultLink = undefined;
    }
  }
  const moved = current !== (row.current ?? undefined);
  const baseline = row.baseline ?? undefined;
  const position = !moved
    ? (row.position ?? undefined)
    : current !== undefined && baseline && baseline.sd > 0
      ? worse(row.direction, current - baseline.mean) / baseline.sd
      : undefined;
  const overLimit =
    current === undefined
      ? undefined
      : row.direction === "max"
        ? current > row.limit
        : current < row.limit;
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
    trend,
    ...(current === undefined ? {} : { current }),
    ...(measuredAt === undefined ? {} : { measured_at: measuredAt }),
    ...(resultLink === undefined ? {} : { result_link: resultLink }),
    ...(samples === undefined ? {} : { samples }),
    ...(overLimit === undefined ? {} : { over_limit: overLimit }),
    ...(position === undefined ? {} : { position }),
    ...(change === undefined ? {} : { change }),
    ...(shownRegression === undefined ? {} : { regression: shownRegression }),
    ...(suspects === undefined ? {} : { suspects }),
  };
}

export type { StaticBudgetSource as StaticSource };
