// What each source answers when it cannot: a server's refusal with its reason, an answer of
// another shape, an unreachable address, a missing or malformed file, a cursor or limit no
// question gave, a budget or unit nothing holds; and components given what they cannot show.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { act } from "react";
import { createHttpSource, encode } from "../src/data/http";
import { BudgetDataProvider, isNotInExport } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import { BudgetSourceError, NotInExportError } from "../src/data/types";
import { windowOf } from "../src/data/window";
import { BudgetTree } from "../src/lists/budget-tree";
import { ChangeBudgets, ChangeSummary } from "../src/lists/change";
import { Hint } from "../src/lists/hint";
import { WindowPicker } from "../src/lists/window-picker";
import { SortControl } from "../src/sort/sort-control";
import { documentsOf, FixtureHistory, PULL, SITE } from "./fixtures/history";
import { render } from "./render";

setDefaultTimeout(60_000);

let server: Server;
let base: string;
let documents: Record<string, unknown>;
let history: FixtureHistory;

beforeAll(async () => {
  history = new FixtureHistory();
  documents = documentsOf(history.export());
  // A server that answers each route as the test names it.
  server = createServer((request, response) => {
    const route = new URL(request.url ?? "/", "http://x").pathname;
    const answers: Record<string, [number, string]> = {
      "/refused/list": [
        404,
        JSON.stringify({ error: { code: "not_found", message: "no such unit" } }),
      ],
      "/plain/list": [500, JSON.stringify({ nothing: true })],
      "/text/list": [200, "<html>not json</html>"],
      "/shape/list": [200, JSON.stringify({ rows: "no" })],
      "/shape/refresh": [200, JSON.stringify({ changed: [1] })],
      "/fine/refresh": [200, JSON.stringify({ changed: ["a"], requests: 1, charged: 0 })],
      "/empty/index.json": [200, JSON.stringify({ rows: [] })],
      "/gone/index.json": [404, ""],
      "/broken/index.json": [200, "{"],
    };
    const [status, body] = answers[route] ?? [404, ""];
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  history.dispose();
});

async function refusal(promise: Promise<unknown>): Promise<BudgetSourceError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BudgetSourceError);
    return error as BudgetSourceError;
  }
  throw new Error("it answered where it should have refused");
}

test("the HTTP source refuses with the server's reason, and names a route that answered otherwise", async () => {
  const at = (path: string) =>
    createHttpSource({ baseUrl: `${base}/${path}/`, fetch: nativeFetch });
  const refused = await refusal(at("refused").list({}));
  expect(refused.message).toBe("no such unit");
  expect(refused.status).toBe(404);
  expect(refused.code).toBe("not_found");
  expect((await refusal(at("plain").list({}))).message).toBe(`${base}/plain/list answered 500`);
  expect((await refusal(at("text").list({}))).message).toContain("with no JSON");
  expect((await refusal(at("shape").list({}))).message).toContain("another shape");
  expect((await refusal(at("shape").refresh?.({}) ?? Promise.resolve())).message).toContain(
    "another shape",
  );
  expect(await at("fine").refresh?.({ units: ["a"] })).toEqual({ changed: ["a"] });
  const unreachable = createHttpSource({
    baseUrl: "http://127.0.0.1:9",
    fetch: () => Promise.reject(new Error("connection refused")),
  });
  expect((await refusal(unreachable.tree({ unit: "u" }))).message).toBe(
    "could not reach http://127.0.0.1:9/tree: connection refused",
  );
  for (const ask of [
    () => unreachable.budget({ unit: "u", file: "f", id: "i" }),
    () => unreachable.shifts({ units: ["a", "b"] }),
    () => unreachable.change({ unit: "u", ref: "r", state: ["worse"] }),
  ]) {
    expect((await refusal(ask())).message).toContain("connection refused");
  }
});

test("parameters are encoded as the routes take them, lists repeated and absent ones left out", () => {
  expect(
    encode({ unit: ["a", "b c"], search: "x&y", limit: 5, path: undefined, label: [], since: "" }),
  ).toBe("?unit=a&unit=b+c&search=x%26y&limit=5");
  expect(encode({})).toBe("");
});

test("the static source refuses what its export does not hold", async () => {
  const source = createStaticSource({ documents });
  expect((await refusal(source.list({ cursor: "x" }))).message).toContain(
    "is not a cursor this question gave",
  );
  expect((await refusal(source.list({ cursor: "100000" }))).message).toContain("is not a cursor");
  expect((await refusal(source.list({ limit: 0 }))).message).toContain("at least one row");
  expect((await refusal(source.tree({ unit: "nobody" }))).status).toBe(404);
  expect((await refusal(source.list({ unit: ["nobody"] }))).message).toContain("no unit nobody");
  expect((await refusal(source.budget({ unit: SITE, file: "x.yaml", id: "x" }))).code).toBe(
    "not_found",
  );
  const missing = await refusal(source.change({ unit: SITE, ref: "pull/13" }));
  expect(missing).toBeInstanceOf(NotInExportError);
  expect(isNotInExport(missing)).toBe(true);
  expect(isNotInExport(new Error("other"))).toBe(false);
  // A landed commit is a question the export cannot answer either.
  expect(await refusal(source.change({ unit: SITE, ...PULL, commit: "abc" }))).toBeInstanceOf(
    NotInExportError,
  );
  // Paging a change and naming its order.
  const first = await source.change({
    unit: SITE,
    ...PULL,
    limit: 5,
    sort: "name",
    state: ["normal"],
    search: "metric",
  });
  expect(first.rows).toHaveLength(5);
  expect(first.next_cursor).toBe("5");
  const rest = await source.change({
    unit: SITE,
    ...PULL,
    cursor: "5",
    limit: 1000,
    sort: "name",
    state: ["normal"],
    search: "metric",
  });
  expect(rest.next_cursor).toBeUndefined();
  // Without its documents, or with documents of another kind.
  const empty = createStaticSource({ documents: {} });
  expect((await refusal(empty.list({}))).status).toBe(404);
  for (const path of ["empty", "gone", "broken"]) {
    await refusal(createStaticSource({ baseUrl: `${base}/${path}`, fetch: nativeFetch }).list({}));
  }
  const unreachable = createStaticSource({
    baseUrl: "http://127.0.0.1:9",
    fetch: () => Promise.reject(new Error("offline")),
  });
  expect((await refusal(unreachable.list({}))).message).toBe(
    "could not read http://127.0.0.1:9/index.json: offline",
  );
  const odd = createStaticSource({ documents: { ...documents, "shifts.json": { nothing: true } } });
  expect((await refusal(odd.shifts({}))).message).toContain("not a history-shifts document");
  const key =
    (documents["index.json"] as { rows: { key: string; id: string }[] }).rows.find(
      (row) => row.id === "lcp-ms",
    )?.key ?? "";
  const brokenBudget = createStaticSource({
    documents: { ...documents, [`budgets/${key}.json`]: { row: 1 } },
  });
  expect(
    (
      await refusal(
        brokenBudget.budget({ unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" }),
      )
    ).message,
  ).toContain("not a history-budget document");
  const changeKey =
    (documents["index.json"] as { exported_changes: { key: string }[] }).exported_changes[0]?.key ??
    "";
  const brokenChange = createStaticSource({
    documents: { ...documents, [`changes/${changeKey}.json`]: {} },
  });
  expect((await refusal(brokenChange.change({ unit: SITE, ...PULL }))).message).toContain(
    "not a history-change document",
  );
  // Each field a 0.3.4 export adds inside a document, of another shape.
  type Exported = {
    rows: { id: string; changes: Record<string, unknown>[] }[];
    units: Record<string, unknown>[];
  };
  const index = documents["index.json"] as Exported;
  const story = documents[`budgets/${key}.json`] as { points: Record<string, unknown>[] };
  const whole = { since: "2025-12-01T00:00:00Z", until: "2026-01-10T00:00:00Z", limit: 1000 };
  const oddly = (path: string, document: unknown) =>
    createStaticSource({ documents: { ...documents, [path]: document } });
  const oddSuspects = (suspects: unknown) =>
    oddly("index.json", {
      ...index,
      rows: index.rows.map((row) => ({
        ...row,
        changes: row.changes.map((change) => ({ ...change, suspects })),
      })),
    });
  const commit = { sha: "a", author: "b", summary: "c", committed_at: "2026-01-01T00:00:00Z" };
  const oddPoints = (field: string, value: unknown) =>
    oddly(`budgets/${key}.json`, {
      ...story,
      points: story.points.map((point) => ({ ...point, [field]: value })),
    });
  for (const [source, what] of [
    [oddSuspects({ commits: "x", total: 1 }), "a change's suspects"],
    [oddSuspects({ commits: [{ sha: "a" }], total: 1 }), "a change's suspects"],
    [
      oddSuspects({ commits: [], total: 0, span: { first: commit, last: {} } }),
      "a change's suspects",
    ],
    [oddSuspects({ commits: [{ ...commit, url: 1 }], total: 1 }), "a change's suspects"],
    [oddPoints("result_link", { url: 1 }), "a point's result_link"],
    [oddPoints("position", "far"), "a point's position"],
  ] as const) {
    expect((await refusal(source.list(whole))).message).toBe(
      `the export holds ${what} of another shape`,
    );
  }
  // What a repository says of why its history is unavailable, of another shape.
  const checkpoint = { sha: "a", committed_at: "2026-01-01T00:00:00Z" };
  for (const cause of [
    { past_fold_limit: { after_checkpoint: "many", fold_limit: 20, checkpoint } },
    { past_fold_limit: { after_checkpoint: 21, fold_limit: -1, checkpoint } },
    { past_fold_limit: { after_checkpoint: 21, fold_limit: 20, checkpoint: { sha: "a" } } },
    { listing_incomplete: { checkpoint: { ...checkpoint, committed_at: "lately" } } },
    { listing_incomplete: true },
  ]) {
    const source = oddly("index.json", {
      ...index,
      units: index.units.map((unit) => ({ ...unit, ...cause })),
    });
    expect((await refusal(source.list(whole))).message).toBe(
      "index.json is not a history-index document",
    );
  }
});

test("a window is read as the command line reads it", () => {
  expect(windowOf({ since: "2026-01-02", until: "2026-01-03T12:00:00Z" })).toEqual({
    since: "2026-01-02T00:00:00Z",
    until: "2026-01-03T12:00:00Z",
  });
  expect(windowOf({}, Date.parse("2026-01-09T00:00:00Z"))).toEqual({
    since: "2026-01-02T00:00:00Z",
    until: "2026-01-09T00:00:00Z",
  });
  expect(() => windowOf({ since: "yesterday" })).toThrow('"yesterday" is no date or time');
});

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 300 && !ready(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(ready()).toBe(true);
}

test("a hint opens by hover, focus and tap, and closes on Escape, on leaving, outside and on a second tap", async () => {
  const container = render(<Hint label="About it">It explains.</Hint>);
  const root = container.querySelector(".obs-hint") as HTMLElement;
  const button = container.querySelector("button") as HTMLButtonElement;
  const open = () => container.querySelector("[role=tooltip]") !== null;
  expect(open()).toBe(false);
  await act(async () =>
    root.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
    ),
  );
  await act(async () => root.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false })));
  // React listens for mouseenter through mouseover/mouseout pairs.
  await act(async () => button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  await act(async () => button.focus());
  expect(open()).toBe(true);
  expect(button.getAttribute("aria-describedby")).toBe(
    container.querySelector("[role=tooltip]")?.id ?? "",
  );
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(open()).toBe(false);
  await act(async () => button.blur());
  // A tap pins it open; a second tap closes it.
  await act(async () => button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await act(async () => button.click());
  expect(open()).toBe(true);
  await act(async () => button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await act(async () => button.click());
  expect(open()).toBe(false);
  // Pinned, a press elsewhere closes it.
  await act(async () => button.click());
  expect(open()).toBe(true);
  await act(async () =>
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  await act(async () => button.blur());
  expect(open()).toBe(false);
});

test("the order and the window are chosen by their controls", async () => {
  const picked: string[] = [];
  const days: number[] = [];
  const container = render(
    <>
      <SortControl value="change" onChange={(sort) => picked.push(sort)} />
      <WindowPicker days={14} onChange={(value) => days.push(value)} />
    </>,
  );
  for (const button of container.querySelectorAll("button")) await act(async () => button.click());
  expect(picked).toEqual(["change", "name"]);
  const select = container.querySelector("select") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toContain("Last 14 days");
  await act(async () => {
    select.value = "1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(days).toEqual([1]);
});

test("a tree opens and closes its folders, and a change says what it is and what is not in the export", async () => {
  const source = createStaticSource({ documents });
  const chosen: string[] = [];
  const container = render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <BudgetTree unit={SITE} onSelect={(path) => chosen.push(path)} />
      <ChangeSummary query={{ unit: SITE, ...PULL }} />
      <ChangeBudgets query={{ unit: SITE, ref: "pull/99" }} />
    </BudgetDataProvider>,
  );
  await until(
    () =>
      container.querySelectorAll(".obs-tree-node").length > 0 &&
      container.textContent?.includes("This change is not in this export") === true,
  );
  const folder = [...container.querySelectorAll<HTMLButtonElement>(".obs-tree-link")].find(
    (button) => button.textContent?.startsWith("pages"),
  );
  await act(async () => folder?.click());
  expect(chosen).toEqual(["pages"]);
  await until(() => container.querySelector("[data-path='pages/home']") !== null);
  const toggle = container.querySelector<HTMLButtonElement>(
    "[data-path=pages] > .obs-tree-row .obs-tree-toggle",
  );
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  await act(async () => toggle?.click());
  expect(container.querySelector("[data-path='pages/home']")).toBeNull();
  expect(container.querySelector(".obs-change-summary")?.textContent).toContain(
    "pull/12 1212121: measured; 1 worse, 1 better",
  );
});
