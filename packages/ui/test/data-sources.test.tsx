// Both data sources against the released onebudgetspec over one fixture history: the static
// source reading what `history export` wrote gives, for any window and filter, the rows,
// states, suspects, positions, links and counts `history list` and `history tree` give, and
// over an export written before 0.3.4 what it gave before; and every document the fixture
// holds renders through the HTTP source (a real server running the command line) and the
// static source with the same rows in the same order.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { ShiftTimeline } from "../src/charts/shift-timeline";
import { createHttpSource } from "../src/data/http";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource, positionOf, resultLinkOf } from "../src/data/static";
import type {
  BudgetRow,
  HistoryBudget,
  HistoryChange,
  HistoryIndex,
  HistoryList,
  HistoryShifts,
  HistoryTree,
  IndexRow,
} from "../src/data/types";
import { BudgetList } from "../src/lists/budget-list";
import { BudgetTree } from "../src/lists/budget-tree";
import { ChangeBudgets } from "../src/lists/change";
import { CommitList } from "../src/lists/commit-list";
import {
  documentsOf,
  FixtureHistory,
  PULL,
  predating,
  SHOP,
  SITE,
  UNTIL,
} from "./fixtures/history";
import { type Served, serveHistory } from "./fixtures/server";
import { cleanup, render } from "./render";

setDefaultTimeout(60_000);

let history: FixtureHistory;
let documents: Record<string, unknown>;
let served: Served;

beforeAll(async () => {
  history = new FixtureHistory();
  documents = documentsOf(history.export());
  const out = join(history.root, "export");
  served = await serveHistory(history, {
    files: (path) => {
      if (!path.startsWith("/export/")) return undefined;
      try {
        return {
          body: readFileSync(join(out, path.slice("/export/".length))),
          type: "application/json",
        };
      } catch {
        return undefined;
      }
    },
  });
});

afterAll(async () => {
  await served.close();
  history.dispose();
});

const HOUR = 3_600_000;
const before = (until: string, days: number) =>
  new Date(Date.parse(until) - days * 24 * HOUR).toISOString().replace(".000Z", "Z");
const sinceOf = (days: number) => before(UNTIL, days);
/** Window ends before the site's latest result (2026-01-09 05:1x), which show earlier results:
 * at a result whose own link is its own trace (03:30), the budget's very address (04:30), two
 * days earlier, four, and before the zero-noise and capped budgets reached their newest steps. */
const PAST = "2026-01-07T12:00:00Z";
const EARLY = "2026-01-01T09:30:00Z";
const ENDS = [
  UNTIL,
  "2026-01-09T04:30:00Z",
  "2026-01-09T03:30:00Z",
  PAST,
  "2026-01-05T00:00:00Z",
  EARLY,
];
const windowOf = (until: string, count: number) => ({
  name: `${count} days to ${until}`,
  since: before(until, count),
  until,
});
const days = (until: string) => [1, 7, 60].map((count) => windowOf(until, count));
const ALL_WINDOWS = ENDS.flatMap(days);
/** The windows the rendering checks below use: 1, 7 and 60 days ending now and before. */
const WINDOWS = [...days(UNTIL), ...days(PAST)];
const FILTERS: { name: string; search?: string; label?: string[] }[] = [
  { name: "no filter" },
  { name: "a search", search: "MS" },
  { name: "a label", label: ["lab"] },
  { name: "a search and a label", search: "metric", label: ["field", "size"] },
];

/**
 * The only two differences from the command line the static source keeps over an export written
 * before onebudgetspec 0.3.4, each a field such an export does not hold. Over a later export
 * every document must equal the command line's whole.
 */
const PREDATING = {
  /** Such an export's point link is its result's own, else its budget's, so a
   * result whose own link is byte-identical to its budget's reads as having none. */
  resultLinkEqualToTheBudgets: (row: BudgetRow): BudgetRow => {
    if (!row.result_link || !row.link) return row;
    if (row.result_link.url !== row.link.url || row.result_link.label !== row.link.label)
      return row;
    const { result_link: _same, ...rest } = row;
    return rest;
  },
  /** Such an export names suspects only for the change the index row shows over
   * the whole history, so a change a window picks in its place shows none. */
  suspectsOfAnotherChange: (row: BudgetRow, indexed: IndexRow | undefined): BudgetRow => {
    if (!row.suspects || !row.change || row.regression?.state === "open") return row;
    const own = indexed?.change;
    if (own && own.began_at === row.change.began_at && own.noise_ratio === row.change.noise_ratio)
      return row;
    const { suspects: _absent, ...rest } = row;
    return rest;
  },
};

/** The command line's row as the static source gives it over an export before 0.3.4. */
function asPredating(row: BudgetRow): BudgetRow {
  const index = documents["index.json"] as HistoryIndex;
  const indexed = index.rows.find(
    (each) => each.unit === row.unit && each.file === row.file && each.id === row.id,
  );
  return PREDATING.suspectsOfAnotherChange(PREDATING.resultLinkEqualToTheBudgets(row), indexed);
}

/** A document without the moment it was answered or the cache last looked, which differ
 * between an export and a later question. */
function steady<T>(document: T): T {
  return JSON.parse(
    JSON.stringify(document, (key, value) =>
      key === "observed_at" || key === "refreshed_at" ? undefined : value,
    ),
  );
}

function filterArgs(filter: { search?: string; label?: string[] }): string[] {
  const args: string[] = [];
  if (filter.search) args.push("--search", filter.search);
  for (const label of filter.label ?? []) args.push("--label", label);
  return args;
}

describe("the static source answers every document as the released command line does", () => {
  for (const window of ALL_WINDOWS) {
    test(`history list over ${window.name}, with every filter`, async () => {
      const source = createStaticSource({ documents });
      for (const filter of FILTERS) {
        const cli = history.json<HistoryList>([
          "history",
          "list",
          "--since",
          window.since,
          "--until",
          window.until,
          "--limit",
          "1000",
          ...filterArgs(filter),
        ]);
        const mine = await source.list({
          since: window.since,
          until: window.until,
          limit: 1000,
          ...(filter.search ? { search: filter.search } : {}),
          ...(filter.label ? { label: filter.label } : {}),
        });
        expect(cli.rows.length).toBeGreaterThan(0);
        expect(steady(mine)).toEqual(steady(cli));
      }
    });
  }

  for (const window of [...days(UNTIL), ...days(PAST), ...days(EARLY)]) {
    test(`history tree at every folder over ${window.name}, with every filter`, async () => {
      const source = createStaticSource({ documents });
      for (const filter of FILTERS) {
        for (const unit of [SITE, SHOP]) {
          const walk = async (path: string) => {
            const args = [
              "history",
              "tree",
              "--unit",
              unit,
              "--since",
              window.since,
              "--until",
              window.until,
              ...filterArgs(filter),
            ];
            if (path) args.push("--path", path);
            const cli = history.json<HistoryTree>(args);
            const mine = await source.tree({
              unit,
              since: window.since,
              until: window.until,
              ...(path ? { path } : {}),
              ...(filter.search ? { search: filter.search } : {}),
              ...(filter.label ? { label: filter.label } : {}),
            });
            expect(steady(mine)).toEqual(steady(cli));
            for (const child of cli.children) if (child.kind === "folder") await walk(child.path);
          };
          await walk("");
        }
      }
    });
  }

  for (const window of [
    windowOf(UNTIL, 60),
    windowOf(PAST, 1),
    windowOf(PAST, 60),
    windowOf(EARLY, 1),
  ]) {
    test(`history budget of every budget, no longer declared ones too, over ${window.name}`, async () => {
      const source = createStaticSource({ documents });
      const index = documents["index.json"] as HistoryIndex;
      const budgets = [...index.rows, ...index.removed];
      expect(index.removed.length).toBeGreaterThan(0);
      for (const budget of budgets) {
        const cli = history.json<HistoryBudget>([
          "history",
          "budget",
          "--unit",
          budget.unit,
          "--file",
          budget.file,
          budget.id,
          "--since",
          window.since,
          "--until",
          window.until,
        ]);
        const mine = await source.budget({
          unit: budget.unit,
          file: budget.file,
          id: budget.id,
          since: window.since,
          until: window.until,
        });
        expect(steady(mine)).toEqual(steady(cli));
      }
    });
  }

  test("history shifts of every window, every unit and each alone", async () => {
    const source = createStaticSource({ documents });
    for (const window of ALL_WINDOWS) {
      for (const units of [undefined, [SITE], [SHOP]]) {
        const cli = history.json<HistoryShifts>([
          "history",
          "shifts",
          "--since",
          window.since,
          "--until",
          window.until,
          ...(units ?? []).flatMap((unit) => ["--unit", unit]),
        ]);
        const mine = await source.shifts({
          since: window.since,
          until: window.until,
          ...(units ? { units } : {}),
        });
        expect(steady(mine)).toEqual(steady(cli));
      }
    }
  });

  test("history change of the exported pull request, searched, narrowed, ordered and paged", async () => {
    const source = createStaticSource({ documents });
    for (const q of [
      {},
      { search: "E", sort: "name" as const, limit: 3, cursor: "3" },
      { state: ["worse", "better"] satisfies BudgetRow["state"][] },
      { sort: "name" as const },
    ]) {
      const args = [
        "history",
        "change",
        "--unit",
        SITE,
        PULL.ref,
        "--head",
        PULL.head,
        "--limit",
        String(q.limit ?? 1000),
      ];
      if (q.search) args.push("--search", q.search);
      if (q.sort) args.push("--sort", q.sort);
      if (q.cursor) args.push("--cursor", q.cursor);
      for (const state of q.state ?? []) args.push("--state", state);
      const cli = history.json<HistoryChange>(args);
      const mine = await source.change({ unit: SITE, ...PULL, limit: 1000, ...q });
      expect(steady(mine)).toEqual(steady(cli));
    }
  });

  test("the windows cover what the export holds only in each budget's own story", async () => {
    const index = documents["index.json"] as HistoryIndex;
    const cli = history.json<HistoryList>([
      "history",
      "list",
      "--since",
      before(PAST, 1),
      "--until",
      PAST,
      "--limit",
      "1000",
    ]);
    // A shown measurement the index's thinned trend left out.
    const omitted = cli.rows.filter((row) => {
      const indexed = index.rows.find(
        (each) => each.unit === row.unit && each.file === row.file && each.id === row.id,
      );
      return row.measured_at && !indexed?.trend.some((point) => point.at === row.measured_at);
    });
    expect(omitted.length).toBeGreaterThan(0);
    // Each case of a position the export holds no figure for, as the command line places it.
    const early = history.json<HistoryList>([
      "history",
      "list",
      "--since",
      before(EARLY, 1),
      "--until",
      EARLY,
      "--limit",
      "1000",
    ]);
    const at = (id: string) => early.rows.find((row) => row.unit === SITE && row.id === id);
    expect(at("errors")?.baseline?.noise).toBe("zero");
    expect(at("errors")?.position).toBe(100);
    expect(at("spike-kib")?.position).toBe(1_000_000);
    expect(at("dependency-count")?.position).toBe(0);
    expect(at("frame-rate")?.direction).toBe("min");
    expect(at("frame-rate")?.position).toBeLessThan(0);
    // Placed toward worse and toward better, under both directions.
    const placed = early.rows.filter((row) => typeof row.position === "number");
    for (const direction of ["max", "min"] as const) {
      expect(placed.some((row) => row.direction === direction && (row.position ?? 0) > 0)).toBe(
        true,
      );
      expect(placed.some((row) => row.direction === direction && (row.position ?? 0) < 0)).toBe(
        true,
      );
    }
    // And the fixture holds both fields an export before 0.3.4 lacked, which the documents
    // above hold to the command line's: a result whose own link is its budget's very address,
    // and an older change's suspects.
    const linked = history.json<HistoryList>([
      "history",
      "list",
      "--since",
      before("2026-01-09T04:30:00Z", 1),
      "--until",
      "2026-01-09T04:30:00Z",
      "--limit",
      "1000",
    ]);
    expect(linked.rows.some((row) => PREDATING.resultLinkEqualToTheBudgets(row) !== row)).toBe(
      true,
    );
    expect(early.rows.some((row) => asPredating(row) !== row)).toBe(true);
  });
});

describe("over an export written before onebudgetspec 0.3.4, the static source answers as before", () => {
  // Each window holds a case only such an export lacks: a result whose own link is its
  // budget's address, positions of earlier results, and an older change's suspects.
  for (const window of [
    windowOf("2026-01-09T04:30:00Z", 1),
    windowOf(PAST, 1),
    windowOf(EARLY, 1),
  ]) {
    test(`history list and every budget over ${window.name}`, async () => {
      const source = createStaticSource({ documents: predating(documents) });
      const asked = { since: window.since, until: window.until };
      const cli = history.json<HistoryList>([
        "history",
        "list",
        "--since",
        window.since,
        "--until",
        window.until,
        "--limit",
        "1000",
      ]);
      const mine = await source.list({ ...asked, limit: 1000 });
      expect(steady(mine)).toEqual(steady({ ...cli, rows: cli.rows.map(asPredating) }));
      const index = documents["index.json"] as HistoryIndex;
      for (const budget of index.rows) {
        const one = { unit: budget.unit, file: budget.file, id: budget.id };
        const cliBudget = history.json<HistoryBudget>([
          "history",
          "budget",
          "--unit",
          one.unit,
          "--file",
          one.file,
          one.id,
          "--since",
          window.since,
          "--until",
          window.until,
        ]);
        const points = cliBudget.points.map(
          ({ position: _position, result_link: _link, ...rest }) => rest,
        );
        expect(steady(await source.budget({ ...one, ...asked }))).toEqual(
          steady({ ...cliBudget, row: asPredating(cliBudget.row), points }),
        );
      }
    });
  }
});

test("positionOf places a value as onebudgetspec does, in both directions, at the floor and at the cap", () => {
  const step = { mean: 100, sd: 4, noise: "measured" as const };
  expect(positionOf("max", 112, step, 1)).toBe(3);
  expect(positionOf("max", 88, step, 1)).toBe(-3);
  expect(positionOf("min", 88, step, 1)).toBe(3);
  expect(positionOf("min", 100, step, 1)).toBe(0);
  // A step with no noise is held against the floor of the value it places.
  expect(positionOf("max", 4, { mean: 0, sd: 0, noise: "zero" }, 1)).toBe(100);
  expect(positionOf("max", 0, { mean: 0, sd: 0, noise: "zero" }, 1)).toBe(0);
  expect(positionOf("max", 20_000, { mean: 1, sd: 0.01, noise: "floor" }, 1)).toBe(1_000_000);
  expect(positionOf("max", Number.POSITIVE_INFINITY, step, 1)).toBeUndefined();
  expect(resultLinkOf({ link: null }, undefined)).toBeUndefined();
});

/** Render `node` and wait until `ready` says its rows are in. */
async function settle(_container: HTMLElement, ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(ready()).toBe(true);
}

function sources() {
  return [
    {
      name: "the HTTP source",
      source: createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch }),
    },
    {
      name: "the static source over GET",
      source: createStaticSource({ baseUrl: `${served.url}/export`, fetch: nativeFetch }),
    },
  ] as const;
}

const ids = (container: HTMLElement, selector: string, attribute: string) =>
  [...container.querySelectorAll(selector)].map((element) => element.getAttribute(attribute));

describe("every document renders through both sources with the same rows in the same order", () => {
  test("lists, in each window and order", async () => {
    // Drawing a list costs far more than asking for one, so each window and order is drawn
    // once, through each source in turn, and the other source's answer is held to the rows
    // drawn; every case is mounted at once, so their questions are asked together.
    const [http, stat] = sources();
    const cases = WINDOWS.flatMap((window, which) =>
      (["change", "name"] as const).map((sort, how) => {
        const [drawn, other] = (which + how) % 2 === 0 ? [http, stat] : [stat, http];
        return {
          query: { since: window.since, until: window.until, sort, limit: 200 },
          drawn,
          other,
        };
      }),
    );
    const asked = Promise.all(cases.map(({ query, other }) => other.source.list(query)));
    const container = render(
      cases.map(({ query, drawn }, at) => (
        <div key={`${query.since} ${query.until} ${query.sort}`} data-case={at}>
          <BudgetDataProvider source={drawn.source} autoRefresh={false}>
            <BudgetList query={query} maxRendered={500} />
          </BudgetDataProvider>
        </div>
      )),
    );
    const drawnRows = (at: number) => {
      const rows = [...container.querySelectorAll(`[data-case="${at}"] li.obs-row`)];
      return rows.map((row) => `${row.getAttribute("data-unit")} ${row.getAttribute("data-id")}`);
    };
    await settle(container, () => cases.every((_, at) => drawnRows(at).length > 0));
    const drawn = cases.map((_, at) => drawnRows(at));
    // Unmounted here: the preload's hook that would do it runs under a five-second limit.
    cleanup();
    const answers = await asked;
    cases.forEach(({ query }, at) => {
      const shown = drawn[at] ?? [];
      expect(shown.length).toBe(84);
      expect(answers[at]?.rows.map((row) => `${row.unit} ${row.id}`)).toEqual(shown);
      const cli = history.json<HistoryList>([
        "history",
        "list",
        "--since",
        query.since,
        "--until",
        query.until,
        "--sort",
        query.sort,
        "--limit",
        "1000",
      ]);
      expect(cli.rows.map((row) => `${row.unit} ${row.id}`)).toEqual(shown);
    });
    for (const sort of ["change", "name"])
      expect(
        new Set(cases.filter(({ query }) => query.sort === sort).map(({ drawn }) => drawn.name))
          .size,
      ).toBe(2);
  });

  test("each unit's tree", async () => {
    for (const unit of [SITE, SHOP]) {
      const levels: (string | null)[][] = [];
      for (const { source } of sources()) {
        const container = render(
          <BudgetDataProvider source={source} autoRefresh={false}>
            <BudgetTree unit={unit} />
          </BudgetDataProvider>,
        );
        await settle(container, () => container.querySelectorAll("li.obs-tree-node").length > 0);
        levels.push(ids(container, "li.obs-tree-node", "data-path"));
      }
      expect(levels[1]).toEqual(levels[0]);
    }
  });

  test("the pull request's change", async () => {
    const orders: (string | null)[][] = [];
    for (const { source } of sources()) {
      const container = render(
        <BudgetDataProvider source={source} autoRefresh={false}>
          <ChangeBudgets query={{ unit: SITE, ref: PULL.ref, head: PULL.head, limit: 200 }} />
        </BudgetDataProvider>,
      );
      await settle(container, () => container.querySelectorAll("li.obs-change-row").length > 0);
      orders.push(ids(container, "li.obs-change-row", "data-id"));
    }
    expect(orders[0]?.length).toBe(81);
    expect(orders[1]).toEqual(orders[0]);
  });

  test("the shifts of each window", async () => {
    for (const window of WINDOWS) {
      const orders: (string | null)[][] = [];
      for (const { source } of sources()) {
        const shifts = await source.shifts({ since: window.since, until: window.until });
        const container = render(<ShiftTimeline shifts={shifts} />);
        // A unit's name, of any length, stands above its line and never across it.
        for (const row of container.querySelectorAll(".obs-shift-row")) {
          const name = Number(row.querySelector("text")?.getAttribute("y"));
          expect(name).toBeLessThan(Number(row.querySelector("line")?.getAttribute("y1")) - 8);
        }
        orders.push(
          ids(container, "[data-part=shift]", "data-id").map(
            (id, at) => `${id} ${ids(container, "[data-part=shift]", "data-at")[at]}`,
          ),
        );
      }
      expect(orders[1]).toEqual(orders[0]);
    }
  });

  test("every budget's measurements, removed ones too", async () => {
    const index = documents["index.json"] as {
      rows: BudgetRow[];
      removed: { unit: string; file: string; id: string }[];
    };
    const budgets = [...index.rows, ...index.removed];
    expect(budgets.length).toBeGreaterThan(80);
    const [http, stat] = sources();
    const stories = await Promise.all(
      budgets.map((budget) => {
        const query = {
          unit: budget.unit,
          file: budget.file,
          id: budget.id,
          since: sinceOf(60),
          until: UNTIL,
        };
        return Promise.all([http.source.budget(query), stat.source.budget(query)]).then(
          ([fromHttp, fromStatic]) => ({ budget, fromHttp, fromStatic }),
        );
      }),
    );
    // Every budget's measurements through both sources in one mount: hundreds of small mounts
    // cost more than drawing them.
    const container = render(
      stories.map(({ budget, fromHttp, fromStatic }, at) => (
        <div key={`${budget.unit} ${budget.file} ${budget.id}`}>
          <div data-budget={at} data-from={0}>
            <CommitList budget={fromHttp} />
          </div>
          <div data-budget={at} data-from={1}>
            <CommitList budget={fromStatic} />
          </div>
        </div>
      )),
    );
    // Read in one pass: a selector per budget over this many lists costs more than drawing them.
    const shown = new Map<string, (string | null)[]>();
    for (const list of container.querySelectorAll("[data-budget]")) {
      const key = `${list.getAttribute("data-budget")} ${list.getAttribute("data-from")}`;
      shown.set(
        key,
        [...list.querySelectorAll("li.obs-commit-item")].map((item) => item.textContent),
      );
    }
    // Unmounted here: the preload's hook that would do it runs under a five-second limit.
    cleanup();
    expect(shown.size).toBe(budgets.length * 2);
    expect([...shown.values()].some((items) => items.length > 0)).toBe(true);
    budgets.forEach((_, at) => {
      expect(shown.get(`${at} 0`)).toBeDefined();
      expect(shown.get(`${at} 1`)).toEqual(shown.get(`${at} 0`));
    });
  });
});
