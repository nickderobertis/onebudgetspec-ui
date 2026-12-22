// The sort, imported from its entry point alone, gives the order `onebudgetspec history list`
// gives: its rank by default and `--sort name` alphabetically, over rows that arrive in neither
// order and hold one name in two units; and a consumer's own row type orders the same way.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { compareBudgets, DEFAULT_SORT, sortBudgets } from "../src/sort/index";
import { FixtureHistory, SHOP, SITE } from "./fixtures/history";

setDefaultTimeout(60_000);

interface Row {
  unit: string;
  file: string;
  id: string;
  change?: { noise_ratio: number } | null;
}

let history: FixtureHistory;
let ranked: Row[];
let named: Row[];

beforeAll(() => {
  history = new FixtureHistory();
  const window = [
    "--since",
    "2025-11-10T06:00:00Z",
    "--until",
    "2026-01-09T06:00:00Z",
    "--limit",
    "1000",
  ];
  ranked = history.json<{ rows: Row[] }>(["history", "list", ...window]).rows;
  named = history.json<{ rows: Row[] }>(["history", "list", "--sort", "name", ...window]).rows;
});
afterAll(() => history.dispose());

/** `rows` in an order that is neither the rank nor alphabetical, the same on every run. */
function shuffled<T>(rows: readonly T[]): T[] {
  const out = [...rows];
  let seed = 7;
  for (let at = out.length - 1; at > 0; at--) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    const other = seed % (at + 1);
    [out[at], out[other]] = [out[other] as T, out[at] as T];
  }
  return out;
}

const key = (row: Row) => `${row.unit} ${row.file} ${row.id}`;

test("the fixture's rows hold one name in two units", () => {
  const lcp = ranked.filter((row) => row.id === "lcp-ms").map((row) => row.unit);
  expect(lcp.sort()).toEqual([SHOP, SITE].sort());
});

test("the default sort is onebudgetspec's rank, and gives the order of history list", () => {
  expect(DEFAULT_SORT).toBe("change");
  const arrived = shuffled(ranked);
  expect(arrived.map(key)).not.toEqual(ranked.map(key));
  expect(arrived.map(key)).not.toEqual(named.map(key));
  expect(sortBudgets(arrived).map(key)).toEqual(ranked.map(key));
  expect(sortBudgets(arrived, "change").map(key)).toEqual(ranked.map(key));
  // It returns a copy and leaves what it was given alone.
  expect(arrived.map(key)).toEqual(shuffled(ranked).map(key));
});

test('sortBudgets(rows, "name") gives the order of --sort name', () => {
  expect(sortBudgets(shuffled(ranked), "name").map(key)).toEqual(named.map(key));
});

test('a consumer\'s own list ordered with compareBudgets("name") gives the order of --sort name', () => {
  // A consumer's own shape: what it keeps of each budget, plus fields of its own.
  const own = shuffled(ranked).map((row) => ({
    unit: row.unit,
    file: row.file,
    id: row.id,
    page: row.file.split("/")[1] ?? "",
  }));
  own.sort(compareBudgets("name"));
  expect(own.map((row) => `${row.unit} ${row.file} ${row.id}`)).toEqual(named.map(key));
  const ownRanked = shuffled(ranked).map((row) => ({ ...row, mine: true }));
  ownRanked.sort(compareBudgets());
  expect(ownRanked.map(key)).toEqual(ranked.map(key));
});

test("a row with no change comes after every row with one, ties by unit, id and file", () => {
  const rows: Row[] = [
    { unit: "b", file: "f", id: "x" },
    { unit: "a", file: "g", id: "x" },
    { unit: "a", file: "f", id: "x" },
    { unit: "a", file: "f", id: "y", change: { noise_ratio: 1 } },
    { unit: "z", file: "f", id: "y", change: { noise_ratio: 3 } },
    { unit: "a", file: "f", id: "y", change: { noise_ratio: 3 } },
  ];
  expect(sortBudgets(rows).map(key)).toEqual([
    "a f y",
    "z f y",
    "a f y",
    "a f x",
    "a g x",
    "b f x",
  ]);
  // By name, ties go to the file before the unit.
  expect(sortBudgets(rows, "name").map(key)).toEqual([
    "a f x",
    "b f x",
    "a g x",
    "a f y",
    "a f y",
    "z f y",
  ]);
  // Case is ignored first, then decides.
  expect(
    sortBudgets(
      [
        { unit: "u", file: "f", id: "b" },
        { unit: "u", file: "f", id: "B" },
        { unit: "u", file: "f", id: "a" },
      ],
      "name",
    ).map((row) => row.id),
  ).toEqual(["a", "B", "b"]);
});
