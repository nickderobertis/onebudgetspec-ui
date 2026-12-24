import {
  type AskOptions,
  type BudgetDataSource,
  type BudgetQuery,
  BudgetSourceError,
  type ChangeQuery,
  type HistoryBudget,
  type HistoryChange,
  type HistoryList,
  type HistoryShifts,
  type HistoryTree,
  type ListQuery,
  type RefreshQuery,
  type ShiftsQuery,
  type TreeQuery,
} from "./types";

/** Options of {@link createHttpSource}. */
export interface HttpSourceOptions {
  /** Where the routes `units`, `list`, `tree`, `budget`, `shifts`, `change` and `refresh`
   * are served, such as `/api` or `https://budgets.example.com/api`. */
  baseUrl: string;
  /** The `fetch` to ask with; the global one when absent. */
  fetch?: Fetch;
}

/** What a source asks a server with: `fetch`, or anything answering as it does. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

type Parameters = Record<string, string | number | readonly string[] | undefined>;

/** A data source asking a live onebudgetspec-ui server, each query as URL parameters. */
export function createHttpSource(options: HttpSourceOptions): BudgetDataSource {
  const base = options.baseUrl.replace(/\/+$/, "");
  const ask = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function read<T>(route: string, init: RequestInit, check: (value: unknown) => boolean) {
    let response: Response;
    try {
      response = await ask(`${base}/${route}`, init);
    } catch (error) {
      throw new BudgetSourceError(
        `could not reach ${base}/${route.split("?")[0]}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      throw new BudgetSourceError(
        `${base}/${route.split("?")[0]} answered ${response.status} with no JSON`,
        { status: response.status },
      );
    }
    if (!response.ok) {
      const failure = isRecord(body) && isRecord(body.error) ? body.error : undefined;
      throw new BudgetSourceError(
        typeof failure?.message === "string"
          ? failure.message
          : `${base}/${route.split("?")[0]} answered ${response.status}`,
        {
          status: response.status,
          ...(typeof failure?.code === "string" ? { code: failure.code } : {}),
        },
      );
    }
    if (!check(body)) {
      throw new BudgetSourceError(
        `${base}/${route.split("?")[0]} answered a document of another shape`,
        { status: response.status },
      );
    }
    // `check` held it to the route's document shape.
    return body as T;
  }

  const get = <T>(
    route: string,
    parameters: Parameters,
    { signal }: AskOptions,
    check: (value: unknown) => boolean,
  ) =>
    read<T>(
      `${route}${encode(parameters)}`,
      { method: "GET", ...(signal ? { signal } : {}) },
      check,
    );

  return {
    list: (q: ListQuery, options: AskOptions = {}) =>
      get<HistoryList>(
        "list",
        {
          unit: q.unit,
          path: q.path,
          label: q.label,
          search: q.search,
          state: q.state,
          sort: q.sort,
          since: q.since,
          until: q.until,
          cursor: q.cursor,
          limit: q.limit,
        },
        options,
        (value) => isRecord(value) && Array.isArray(value.rows) && isRecord(value.totals),
      ),
    tree: (q: TreeQuery, options: AskOptions = {}) =>
      get<HistoryTree>(
        "tree",
        {
          unit: q.unit,
          path: q.path,
          label: q.label,
          search: q.search,
          since: q.since,
          until: q.until,
        },
        options,
        (value) => isRecord(value) && Array.isArray(value.children),
      ),
    budget: (q: BudgetQuery, options: AskOptions = {}) =>
      get<HistoryBudget>(
        "budget",
        { unit: q.unit, file: q.file, id: q.id, since: q.since, until: q.until },
        options,
        (value) => isRecord(value) && isRecord(value.row) && Array.isArray(value.points),
      ),
    shifts: (q: ShiftsQuery, options: AskOptions = {}) =>
      get<HistoryShifts>(
        "shifts",
        { unit: q.units, since: q.since, until: q.until },
        options,
        (value) => isRecord(value) && Array.isArray(value.shifts),
      ),
    change: (q: ChangeQuery, options: AskOptions = {}) =>
      get<HistoryChange>(
        "change",
        {
          unit: q.unit,
          ref: q.ref,
          head: q.head,
          commit: q.commit,
          search: q.search,
          state: q.state,
          sort: q.sort,
          cursor: q.cursor,
          limit: q.limit,
        },
        options,
        (value) => isRecord(value) && Array.isArray(value.rows) && typeof value.state === "string",
      ),
    refresh: async (q: RefreshQuery) => {
      const answer = await read<{ changed: string[] }>(
        "refresh",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(q.units ? { units: q.units } : {}),
        },
        (value) =>
          isRecord(value) &&
          Array.isArray(value.changed) &&
          value.changed.every((unit) => typeof unit === "string"),
      );
      return { changed: answer.changed };
    },
  };
}

/** `parameters` as a query string, a list as the parameter repeated, absent ones left out. */
export function encode(parameters: Parameters): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(parameters)) {
    if (value === undefined || value === "") continue;
    if (typeof value === "string" || typeof value === "number") {
      search.append(name, String(value));
    } else {
      for (const item of value) search.append(name, item);
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
