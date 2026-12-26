// A static export of a large history: 2,870 budgets over 380 pages in six dimensions, each
// measured by 200 hourly commits, its index about 5.6 MB. A row is what onebudgetspec writes
// of a budget whose measuring command changed part-way through: its trend holds the newest
// stretch alone. The index is the only file, since a page of summaries reads no other.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HistoryIndex, IndexRow } from "../../ui/src/data/types";

export const PAGES = 380;
export const BUDGETS = 2870;
const COMMITS = 200;
/** The measurements since each budget's command changed. */
const STRETCH = 16;
const HOUR = 3_600_000;
/** When the newest commit was measured. */
const NEWEST = Date.parse("2026-01-09T05:00:00Z");
const UNIT = "example.test/acme/large";

type Measure = Pick<IndexRow, "id" | "measure_unit" | "direction"> & {
  /** The figure of the page numbered `page`, higher for each later page. */
  figure: (page: number) => number;
};

/** One measure of each dimension on every page, then a second of the first on some. */
const MEASURES: readonly [Measure, ...Measure[]] = [
  { id: "lcp-ms", measure_unit: "ms", direction: "max", figure: (page) => 1200 + page * 5 },
  { id: "tbt-ms", measure_unit: "ms", direction: "max", figure: (page) => 40 + page },
  { id: "frame-rate", measure_unit: "fps", direction: "min", figure: (page) => 20 + page / 10 },
  { id: "bundle-kib", measure_unit: "kib", direction: "max", figure: (page) => 90 + page * 2 },
  { id: "requests", measure_unit: "requests", direction: "max", figure: (page) => 10 + page },
  { id: "dashboard-ms", measure_unit: "ms", direction: "max", figure: (page) => 300 + page * 3 },
  { id: "checkout-ms", measure_unit: "ms", direction: "max", figure: (page) => 30 + page / 2 },
  {
    id: "first-contentful-paint-ms",
    measure_unit: "ms",
    direction: "max",
    figure: (page) => 600 + page,
  },
];

const time = (commit: number, minutes = 0) =>
  new Date(NEWEST - (COMMITS - 1 - commit) * HOUR + minutes * 60_000)
    .toISOString()
    .replace(".000Z", "Z");

function commit(at: number) {
  const sha = (at + 1).toString(16).padStart(4, "0").repeat(10);
  return {
    sha,
    summary: `commit ${at}`,
    author: "Generated Author",
    committed_at: time(at),
    url: `https://${UNIT}/commit/${sha}`,
  };
}

function row(measure: Measure, page: number, at: number): IndexRow {
  const { figure, ...measured } = measure;
  const current = figure(page);
  const noise = current / 100;
  const first = COMMITS - STRETCH;
  const limit = measure.direction === "max" ? figure(PAGES - 10) : figure(10);
  const name = `p-${String(page).padStart(3, "0")}`;
  return {
    ...measured,
    unit: UNIT,
    file: `pages/${name}/budgets.yaml`,
    path: ["pages", name],
    labels: [],
    limit,
    state: "normal",
    commit_related: true,
    current,
    measured_at: time(COMMITS - 1, 12),
    over_limit: measure.direction === "max" ? current > limit : current < limit,
    position: 0,
    baseline: {
      first: commit(first),
      last: commit(COMMITS - 1),
      from: time(first, 12),
      to: time(COMMITS - 1, 12),
      mean: current,
      low: current - 3 * noise,
      high: current + 3 * noise,
      sd: noise,
      noise: "measured",
      measurements: STRETCH,
    },
    trend: Array.from({ length: STRETCH }, (_, point) => ({
      at: time(first + point, 12),
      // The last figure is the current one, the others about it.
      value: current + (((STRETCH - 1 - point) * 7) % 5) * (noise / 5),
      step: 0,
    })),
    changes: [],
    remeasured: {
      at: time(first),
      changed: ["command"],
      from: { direction: measured.direction, measure_unit: measured.measure_unit },
    },
    key: at.toString(16).padStart(20, "0"),
  };
}

/** Write the export's index into `directory`. */
export function writeScaleExport(directory: string): void {
  const rows = Array.from({ length: BUDGETS }, (_, at) => {
    const measure = MEASURES[Math.floor(at / PAGES)] ?? MEASURES[0];
    return row(measure, (at % PAGES) + 1, at);
  });
  const totals = {
    budgets: BUDGETS,
    worse: 0,
    fixed: 0,
    accepted: 0,
    better: 0,
    normal: BUDGETS,
    learning: 0,
    unmeasured: 0,
    over_limit: rows.filter((each) => each.over_limit).length,
  };
  const setting = (value: number) => ({ value, layer: "default" as const });
  const index: HistoryIndex = {
    schema_version: 1,
    observed_at: time(COMMITS - 1, 30),
    window: { since: time(0), until: time(COMMITS - 1, 30) },
    units: [
      {
        unit: UNIT,
        label: "acme/large",
        refreshed_at: time(COMMITS - 1, 30),
        runs: COMMITS,
        limited: false,
        analysis: {
          min_noise_ratio: setting(3),
          confidence: setting(0.997),
          min_measurements: setting(5),
          min_measurements_after: setting(3),
          noise_floor_percent: setting(1),
        },
        totals,
      },
    ],
    totals,
    notes: [],
    removed: [],
    exported_changes: [],
    rows,
  };
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "index.json"), JSON.stringify(index));
}
