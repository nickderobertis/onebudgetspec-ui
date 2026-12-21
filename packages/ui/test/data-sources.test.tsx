// Both data sources against the released onebudgetspec over one fixture history: the static
// source reading what `history export` wrote gives, for any window and filter, the rows,
// states and counts `history list` and `history tree` give; and every document the fixture
// holds renders through the HTTP source (a real server running the command line) and the
// static source with the same rows in the same order.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { ShiftTimeline } from "../src/charts/shift-timeline";
import { createHttpSource } from "../src/data/http";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetRow, HistoryList, HistoryTree } from "../src/data/types";
import { BudgetList } from "../src/lists/budget-list";
import { BudgetTree } from "../src/lists/budget-tree";
import { ChangeBudgets } from "../src/lists/change";
import { CommitList } from "../src/lists/commit-list";
import { documentsOf, FixtureHistory, PULL, SHOP, SITE, UNTIL } from "./fixtures/history";
import { type Served, serveHistory } from "./fixtures/server";
import { render } from "./render";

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
const sinceOf = (days: number) =>
  new Date(Date.parse(UNTIL) - days * 24 * HOUR).toISOString().replace(".000Z", "Z");
const WINDOWS = [
  { name: "one day", since: sinceOf(1) },
  { name: "7 days", since: sinceOf(7) },
  { name: "60 days", since: sinceOf(60) },
];
const FILTERS: { name: string; search?: string; label?: string[] }[] = [
  { name: "no filter" },
  { name: "a search", search: "MS" },
  { name: "a label", label: ["lab"] },
  { name: "a search and a label", search: "metric", label: ["field", "size"] },
];

/** What a row says, the trend aside: a static export holds each budget's trend over its whole
 * history, at most 60 points, so a window's trend is the points of that trend inside it. */
const said = (row: BudgetRow) => ({
  at: `${row.unit} ${row.file} ${row.id}`,
  state: row.state,
  change: row.change,
  suspects: row.suspects,
  regression: row.regression,
  current: row.current,
  measured_at: row.measured_at,
  position: row.position,
  over_limit: row.over_limit,
});

function filterArgs(filter: { search?: string; label?: string[] }): string[] {
  const args: string[] = [];
  if (filter.search) args.push("--search", filter.search);
  for (const label of filter.label ?? []) args.push("--label", label);
  return args;
}

describe("the static source gives the command line's rows, states and counts", () => {
  for (const window of WINDOWS) {
    for (const filter of FILTERS) {
      test(`history list over ${window.name} with ${filter.name}`, async () => {
        const source = createStaticSource({ documents });
        const cli = history.json<HistoryList>([
          "history",
          "list",
          "--since",
          window.since,
          "--until",
          UNTIL,
          "--limit",
          "1000",
          ...filterArgs(filter),
        ]);
        const mine = await source.list({
          since: window.since,
          until: UNTIL,
          limit: 1000,
          ...(filter.search ? { search: filter.search } : {}),
          ...(filter.label ? { label: filter.label } : {}),
        });
        expect(cli.rows.length).toBeGreaterThan(0);
        expect(mine.rows.map(said)).toEqual(cli.rows.map(said));
        expect(mine.totals).toEqual(cli.totals);
        expect(mine.units.map((unit) => [unit.unit, unit.totals])).toEqual(
          cli.units.map((unit) => [unit.unit, unit.totals]),
        );
        expect(mine.window).toEqual(cli.window);
        // Each row's trend is the exported trend's points inside the window.
        for (const row of mine.rows) {
          for (const point of row.trend) {
            expect(Date.parse(point.at)).toBeGreaterThanOrEqual(Date.parse(window.since));
            expect(Date.parse(point.at)).toBeLessThanOrEqual(Date.parse(UNTIL));
          }
        }
      });

      test(`history tree at every folder over ${window.name} with ${filter.name}`, async () => {
        const source = createStaticSource({ documents });
        for (const unit of [SITE, SHOP]) {
          const walk = async (path: string): Promise<number> => {
            const args = [
              "history",
              "tree",
              "--unit",
              unit,
              "--since",
              window.since,
              "--until",
              UNTIL,
              ...filterArgs(filter),
            ];
            if (path) args.push("--path", path);
            const cli = history.json<HistoryTree>(args);
            const mine = await source.tree({
              unit,
              since: window.since,
              until: UNTIL,
              ...(path ? { path } : {}),
              ...(filter.search ? { search: filter.search } : {}),
              ...(filter.label ? { label: filter.label } : {}),
            });
            expect({ path: mine.path, totals: mine.totals, children: mine.children }).toEqual({
              path: cli.path,
              totals: cli.totals,
              children: cli.children,
            });
            let folders = 1;
            for (const child of cli.children)
              if (child.kind === "folder") folders += await walk(child.path);
            return folders;
          };
          expect(await walk("")).toBeGreaterThan(unit === SITE && !filter.search ? 3 : 0);
        }
      });
    }
  }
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
    for (const window of WINDOWS) {
      for (const sort of ["change", "name"] as const) {
        const orders: (string | null)[][] = [];
        for (const { source } of sources()) {
          const container = render(
            <BudgetDataProvider source={source} autoRefresh={false}>
              <BudgetList
                query={{ since: window.since, until: UNTIL, sort, limit: 200 }}
                maxRendered={500}
              />
            </BudgetDataProvider>,
          );
          await settle(container, () => container.querySelectorAll("li.obs-row").length > 0);
          orders.push(
            ids(container, "li.obs-row", "data-id").map(
              (id, at) => `${ids(container, "li.obs-row", "data-unit")[at]} ${id}`,
            ),
          );
        }
        expect(orders[0]?.length).toBe(81);
        expect(orders[1]).toEqual(orders[0] as (string | null)[]);
        const cli = history.json<HistoryList>([
          "history",
          "list",
          "--since",
          window.since,
          "--until",
          UNTIL,
          "--sort",
          sort,
          "--limit",
          "1000",
        ]);
        expect(orders[0]).toEqual(cli.rows.map((row) => `${row.unit} ${row.id}`));
      }
    }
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
      expect(levels[1]).toEqual(levels[0] as (string | null)[]);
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
    expect(orders[0]?.length).toBe(78);
    expect(orders[1]).toEqual(orders[0] as (string | null)[]);
  });

  test("the shifts of each window", async () => {
    for (const window of WINDOWS) {
      const orders: (string | null)[][] = [];
      for (const { source } of sources()) {
        const shifts = await source.shifts({ since: window.since, until: UNTIL });
        const container = render(<ShiftTimeline shifts={shifts} />);
        orders.push(
          ids(container, "[data-part=shift]", "data-id").map(
            (id, at) => `${id} ${ids(container, "[data-part=shift]", "data-at")[at]}`,
          ),
        );
      }
      expect(orders[1]).toEqual(orders[0] as (string | null)[]);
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
    for (const budget of budgets) {
      const query = {
        unit: budget.unit,
        file: budget.file,
        id: budget.id,
        since: sinceOf(60),
        until: UNTIL,
      };
      const shown: (string | null)[][] = [];
      for (const source of [http.source, stat.source]) {
        const story = await source.budget(query);
        const container = render(<CommitList budget={story} />);
        shown.push(
          [...container.querySelectorAll("li.obs-commit-item")].map((item) => item.textContent),
        );
      }
      expect(shown[1]).toEqual(shown[0] as (string | null)[]);
    }
  });
});
