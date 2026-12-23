// Ten times today's data: 20 repositories holding 10,000 budgets, 5,000 of them in one in
// folders 6 deep, 200 measured commits each, and one change with results for 3,000 budgets, on
// a cache another program filled, read by a freshly started server. Each page first asks only
// for what it shows, and the folder tree and lists load the rest as they are opened or
// scrolled, filtered or not. The journey records each page's time to be ready, the server's
// share, the bytes received and the time to draw, and the server's memory after each page, to
// telemetry/explorer-scale.json, which the explorer's budgets read; it asserts no time.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, type Request, test } from "@playwright/test";
import { CORPORA, Explorer, facts } from "../support/journey";

const MONO = "scale/monorepo";
const part = encodeURIComponent;
const TELEMETRY = join(CORPORA, "..", "telemetry", "explorer-scale.json");

interface Asked {
  url: URL;
  started: number;
  ended?: number;
  bytes?: number;
}

/** Every API request `page` sends, with when it started and ended and its body's size. */
function watch(page: Page): Asked[] {
  const asked: Asked[] = [];
  const byRequest = new Map<Request, Asked>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    const entry = { url, started: performance.now() };
    byRequest.set(request, entry);
    asked.push(entry);
  });
  page.on("requestfinished", async (request) => {
    const entry = byRequest.get(request);
    if (!entry) return;
    entry.ended = performance.now();
    entry.bytes = (await request.sizes()).responseBodySize;
  });
  return asked;
}

const route = (asked: Asked) => asked.url.pathname.replace("/api/", "");
const param = (asked: Asked, name: string) => asked.url.searchParams.get(name);

/** What one page asked for until it was ready, and how long it took. */
interface Opened {
  page: string;
  ready_seconds: number;
  server_ms: number;
  bytes: number;
  draw_ms: number;
  rss_mib: number;
  asked: string[];
}

async function opened(
  name: string,
  explorer: Explorer,
  asked: Asked[],
  go: () => Promise<void>,
  ready: Locator,
): Promise<{ opened: Opened; first: Asked[] }> {
  const from = asked.length;
  const started = performance.now();
  await go();
  await expect(ready).toBeVisible({ timeout: 30_000 });
  const at = performance.now();
  const first = asked.slice(from).filter((each) => each.started <= at && route(each) !== "refresh");
  await expect.poll(() => first.every((each) => each.ended !== undefined)).toBe(true);
  const lastAnswer = Math.max(started, ...first.map((each) => each.ended ?? started));
  return {
    first,
    opened: {
      page: name,
      ready_seconds: Math.round(at - started) / 1000,
      server_ms: Math.round(
        first.reduce((sum, each) => sum + ((each.ended ?? each.started) - each.started), 0),
      ),
      bytes: first.reduce((sum, each) => sum + (each.bytes ?? 0), 0),
      draw_ms: Math.max(0, Math.round(at - lastAnswer)),
      rss_mib: Math.round(explorer.server.memory().now * 10) / 10,
      asked: first.map((each) => `${route(each)}${each.url.search}`),
    },
  };
}

test("every page at ten times today's data first asks only for what it shows, loads the rest as opened or scrolled, and its time and the server's memory are recorded", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const corpus = facts("scale");
  const change = corpus.changes[0];
  if (change?.results !== 3000) throw new Error("the scale corpus holds no change of 3,000");
  const explorer = await Explorer.start("scale");
  try {
    const afterStart = explorer.server.memory().now;
    const asked = watch(page);
    await page.clock.setFixedTime(new Date(corpus.until));
    const pages: Opened[] = [];
    const main = page.getByRole("main");
    const firstRow = (name: string) =>
      main.getByRole("list", { name, exact: true }).locator("li.obs-row").first();

    // All repositories: the open regressions alone, the rest once reached.
    let { opened: all, first } = await opened(
      "all repositories",
      explorer,
      asked,
      () => page.goto(`${explorer.url}/#/`).then(() => undefined),
      firstRow("Open regressions"),
    );
    pages.push(all);
    expect(first.map(route)).toEqual(["list"]);
    expect(param(first[0] as Asked, "state")).toBe("worse");
    expect(Number(param(first[0] as Asked, "limit"))).toBeLessThanOrEqual(50);
    // Once its cached answer is shown it looks for newer results, and asks nothing below the
    // first screen until the reader scrolls there.
    await page.waitForResponse("**/api/refresh");
    expect(asked.filter((each) => route(each) !== "refresh").map(route)).toEqual(["list"]);
    const before = asked.length;
    await page.locator(".obs-not-reached").first().scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        asked
          .slice(before)
          .some((each) => route(each) === "list" && param(each, "state") !== "worse"),
      )
      .toBe(true);

    // One repository of 5,000 budgets: its top changes and its tree's root alone.
    ({ opened: all, first } = await opened(
      "one repository",
      explorer,
      asked,
      () => page.goto(`${explorer.url}/#/unit/${part(MONO)}`).then(() => undefined),
      firstRow(`Top changes of ${MONO}`),
    ));
    pages.push(all);
    const tree = page.getByRole("navigation", { name: `Folders of ${MONO}` });
    await expect(tree.locator("li.obs-tree-node").first()).toBeVisible();
    const trees = () => asked.filter((each) => route(each) === "tree");
    expect(trees().map((each) => param(each, "path"))).toEqual([null]);
    // Its lists ask a page at a time, only as many as fill the screen.
    const unitLists = first.filter((each) => route(each) === "list");
    expect(param(unitLists[0] as Asked, "cursor")).toBeNull();
    expect(
      unitLists.reduce((rows, each) => rows + Number(param(each, "limit")), 0),
    ).toBeLessThanOrEqual(60);

    // Opening a folder in the tree asks for that folder's level, and nothing deeper.
    await tree.getByRole("button", { name: "Open services" }).click();
    await expect(tree.locator('li.obs-tree-node[data-path="services/svc-1"]')).toBeVisible();
    expect(trees().map((each) => param(each, "path"))).toEqual([null, "services"]);

    // One folder: its own list, a page at a time.
    const folder = "services/svc-1/area-2";
    ({ opened: all, first } = await opened(
      "one folder",
      explorer,
      asked,
      () => page.goto(`${explorer.url}/#/unit/${part(MONO)}/${part(folder)}`).then(() => undefined),
      firstRow(`Budgets in ${folder}`),
    ));
    pages.push(all);
    const folderLists = () =>
      asked.filter((each) => route(each) === "list" && param(each, "path") === folder);
    expect(folderLists().map((each) => param(each, "cursor"))).toEqual([null]);
    const folderList = main.getByRole("list", { name: `Budgets in ${folder}`, exact: true });
    await folderList.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await expect
      .poll(() => folderLists().map((each) => param(each, "cursor")))
      .toEqual([null, "50"]);

    // A search narrows the list and the tree, each still a page and a level at a time.
    ({ opened: all, first } = await opened(
      "a search",
      explorer,
      asked,
      async () => {
        await page.goto(`${explorer.url}/#/unit/${part(MONO)}`);
        const box = page.getByRole("searchbox", { name: "Search budgets" });
        await box.fill("budget-012");
        await box.press("Enter");
      },
      main
        .getByRole("list", { name: `Top changes of ${MONO}`, exact: true })
        .locator("li.obs-row[data-id^='budget-012']")
        .first(),
    ));
    pages.push(all);
    const searched = asked.filter((each) => param(each, "search") === "budget-012");
    expect(
      searched.filter((each) => route(each) === "tree").map((each) => param(each, "path")),
    ).toEqual([null]);
    for (const each of searched.filter((each) => route(each) === "list")) {
      expect(Number(param(each, "limit"))).toBeLessThanOrEqual(50);
    }
    await tree.getByRole("button", { name: "Open services" }).click();
    await expect
      .poll(() =>
        asked
          .filter((each) => route(each) === "tree" && param(each, "search") === "budget-012")
          .map((each) => param(each, "path")),
      )
      .toEqual([null, "services"]);
    await page.getByRole("searchbox", { name: "Search budgets" }).fill("");

    // One budget, and one change of 3,000 results.
    const file = "services/svc-0/area-0/module-0/part-0/feature-0/budgets.yaml";
    ({ opened: all } = await opened(
      "one budget",
      explorer,
      asked,
      () =>
        page
          .goto(`${explorer.url}/#/budget/${part(MONO)}/${part(file)}/budget-00000`)
          .then(() => undefined),
      page.locator("[data-part=stretch]").first(),
    ));
    pages.push(all);
    ({ opened: all, first } = await opened(
      "one change",
      explorer,
      asked,
      () =>
        page
          .goto(`${explorer.url}/#/change/${part(MONO)}/${part(change.ref)}/${change.head}`)
          .then(() => undefined),
      main
        .getByRole("list", { name: `Budgets of ${change.ref}` })
        .locator("li")
        .first(),
    ));
    pages.push(all);
    for (const each of first.filter((each) => route(each) === "change")) {
      expect(Number(param(each, "limit") ?? 50)).toBeLessThanOrEqual(50);
    }

    const memory = explorer.server.memory();
    const cacheBytes = Number(
      execFileSync("du", ["-sb", explorer.cache], { encoding: "utf8" }).split("\t")[0],
    );
    mkdirSync(join(TELEMETRY, ".."), { recursive: true });
    writeFileSync(
      TELEMETRY,
      `${JSON.stringify(
        {
          measured_at: new Date().toISOString(),
          workload:
            "20 repositories, 10,000 budgets, 5,000 in one in folders 6 deep, 200 measured commits each, one change of 3,000 results; one browser tab on the same machine",
          page_ready_seconds: Math.max(...pages.map((each) => each.ready_seconds)),
          pages,
          memory: {
            peak_mib: Math.round(memory.peak * 10) / 10,
            after_start_mib: Math.round(afterStart * 10) / 10,
            after_pages_mib: pages.map((each) => ({ page: each.page, rss_mib: each.rss_mib })),
            cache_mib: Math.round((cacheBytes / 1024 / 1024) * 10) / 10,
          },
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await explorer.close();
  }
});
