import type {
  HistoryChange,
  HistoryIndex,
  HistoryShifts,
  HistoryTree,
  IndexRow,
  BudgetRow as SdkBudgetRow,
  HistoryBudget as SdkHistoryBudget,
  HistoryList as SdkHistoryList,
} from "@onebudgetspec/sdk";

export type { HistoryChange, HistoryIndex, HistoryShifts, HistoryTree, IndexRow };

/** What a budget measures, as a reader knows it: budgets of one `id` compare across units. */
export interface Dimension {
  id: string;
  /** The name components show in place of the budget's id. */
  label: string;
}

/** One budget's row, with the dimension its consumer gave it, if any. */
export type BudgetRow = SdkBudgetRow & { dimension?: Dimension };
/** A page of budgets. */
export type HistoryList = Omit<SdkHistoryList, "rows"> & { rows: BudgetRow[] };
/** One budget's story. */
export type HistoryBudget = Omit<SdkHistoryBudget, "row"> & { row: BudgetRow };

/** A row's state, as onebudgetspec names it. */
export type BudgetState = BudgetRow["state"];
/** The order a list is in: onebudgetspec's rank (`"change"`) or alphabetical (`"name"`). */
export type BudgetSort = "change" | "name";
/** How many budgets are in each state. */
export type Totals = HistoryList["totals"];
/** A baseline step. */
export type Step = NonNullable<BudgetRow["baseline"]>;
/** A substantial change. */
export type Change = NonNullable<BudgetRow["change"]>;
/** A regression followed to its end. */
export type Regression = NonNullable<BudgetRow["regression"]>;
/** The commits a change is suspected of. */
export type Suspects = NonNullable<BudgetRow["suspects"]>;
/** A commit of the base branch. */
export type Commit = Suspects["commits"][number];
/** A link a budget or result carries. */
export type Link = NonNullable<BudgetRow["link"]>;
/** The settings a unit is judged by. */
export type Analysis = HistoryTree["analysis"];
/** One setting and the layer it came from. */
export type AnalysisSetting = Analysis["confidence"];
/** One unit a list answered for. */
export type ListedUnit = HistoryList["units"][number];
/** What a document says of a unit whose history cannot be given whole: one of the two is set, and
 * the document then holds nothing of that unit. Neither is set where its history is available. */
export type UnavailableCause = Pick<ListedUnit, "past_fold_limit" | "listing_incomplete">;
/** One measurement of a budget. */
export type BudgetPoint = HistoryBudget["points"][number];
/** One baseline step of a budget's story. */
export type BudgetStep = HistoryBudget["steps"][number];
/** One stretch of a budget's story. */
export type BudgetStretch = HistoryBudget["stretches"][number];
/** One substantial shift. */
export type Shift = HistoryShifts["shifts"][number];
/** A window `since` to `until`. */
export type Window = HistoryList["window"];

/** Every state, in the order onebudgetspec's own documents list them. */
export const STATES: readonly BudgetState[] = [
  "worse",
  "fixed",
  "accepted",
  "better",
  "normal",
  "learning",
  "unmeasured",
];

/** What `list` is asked: every filter `onebudgetspec history list` takes. */
export interface ListQuery {
  /** The units asked about; every unit when absent. */
  unit?: string[];
  /** A budgets file, or a folder whose files to keep. */
  path?: string;
  /** Keep budgets carrying at least one of these labels. */
  label?: string[];
  /** Keep budgets whose id, file or description holds this text, ignoring case. */
  search?: string;
  /** Narrow the rows, never the totals, to these states. */
  state?: BudgetState[];
  /** The order. */
  sort?: BudgetSort;
  /** The window's start, as RFC 3339 or a date. */
  since?: string;
  /** The window's end. */
  until?: string;
  /** Where the page starts: a `next_cursor` an earlier page gave. */
  cursor?: string;
  /** How many rows a page holds. */
  limit?: number;
}

/** What `tree` is asked: one level of one unit. */
export interface TreeQuery {
  unit: string;
  path?: string;
  label?: string[];
  search?: string;
  since?: string;
  until?: string;
}

/** What `budget` is asked: one budget's story. */
export interface BudgetQuery {
  unit: string;
  file: string;
  id: string;
  since?: string;
  until?: string;
}

/** What `shifts` is asked. */
export interface ShiftsQuery {
  units?: string[];
  since?: string;
  until?: string;
}

/** What `change` is asked: one change's result. */
export interface ChangeQuery {
  unit: string;
  /** What the change is known by, such as `pull/12`. */
  ref: string;
  /** Its head commit. */
  head?: string;
  /** The base commit it landed as. */
  commit?: string;
  search?: string;
  state?: BudgetState[];
  sort?: BudgetSort;
  cursor?: string;
  limit?: number;
}

/** What `refresh` is asked: the units to look at, every unit when absent. */
export interface RefreshQuery {
  units?: string[];
}

/** What `dimensions` is asked. */
export interface DimensionsQuery {
  /** The units ranked; every unit when absent. */
  unit?: string[];
  /** How many of the worst units each summary names; 3 when absent. */
  worst?: number;
  /** The days the window covers up to now; 7 when absent. A figure is a row's `current`, the
   * latest inside the window or else the latest, so over an export, whose window ends now,
   * `days` changes none. */
  days?: number;
}

/** One unit's figure in a dimension: its worst budget's there, where it has several. */
export interface DimensionUnit {
  unit: string;
  /** The unit's label. */
  label: string;
  file: string;
  id: string;
  /** The budget's `current` over the window, as a list shows it. */
  value: number;
  over_limit: boolean;
}

/** One dimension across units, over budgets of one measure unit and direction. */
export interface DimensionSummary {
  dimension: Dimension;
  measure_unit: string;
  direction: "max" | "min";
  /** How many units have a figure. */
  measured: number;
  /** The median of those figures. */
  median: number;
  /** The worst units first by the direction, ties by label. */
  worst: DimensionUnit[];
}

/** How a question is asked. */
export interface AskOptions {
  /** Aborted once no view waits for the answer any more, as when a person leaves the page that
   * asked: a source that can withdraw the question should, so the next page's is answered sooner. */
  signal?: AbortSignal;
}

/** Where budget history comes from: a live server, exported files or documents in memory. */
export interface BudgetDataSource {
  list(q: ListQuery, options?: AskOptions): Promise<HistoryList>;
  tree(q: TreeQuery, options?: AskOptions): Promise<HistoryTree>;
  budget(q: BudgetQuery, options?: AskOptions): Promise<HistoryBudget>;
  shifts(q: ShiftsQuery, options?: AskOptions): Promise<HistoryShifts>;
  change(q: ChangeQuery, options?: AskOptions): Promise<HistoryChange>;
  /** Each named dimension's median and worst units, in the order dimensions first appear;
   * absent where the source cannot summarise. */
  dimensions?(q: DimensionsQuery): Promise<DimensionSummary[]>;
  /** Look for newer results; absent when the data is static. */
  refresh?(q: RefreshQuery): Promise<{ changed: string[] }>;
}

/** How a consumer regroups rows: the unit a row belongs to, that unit's label, the row's
 * folder path inside it, and what the row measures, for a budget whose id does not say. */
export type GroupBy = (row: BudgetRow) => {
  unit: string;
  label: string;
  path: string[];
  dimension?: Dimension;
};

/** A question a data source could not answer, with the reason it was given. */
export class BudgetSourceError extends Error {
  /** The HTTP status, for a source that asked a server; absent otherwise. */
  readonly status: number | undefined;
  /** The machine-readable code a server gave, when it gave one. */
  readonly code: string | undefined;

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "BudgetSourceError";
    this.status = options.status;
    this.code = options.code;
  }
}

/** A static source was asked for a change its export does not hold. */
export class NotInExportError extends BudgetSourceError {
  constructor(query: ChangeQuery) {
    super(
      `${query.unit} ${query.ref}${query.head ? ` at ${query.head}` : ""} is not in this export`,
      { code: "not_in_export" },
    );
    this.name = "NotInExportError";
  }
}
