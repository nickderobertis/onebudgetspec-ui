// Ten times today's data: 20 repositories holding 10,000 budgets, 5,000 of them in one in
// folders 6 deep, 200 measured commits each, and one change with results for 3,000 budgets, on
// a cache another program filled, read by a freshly started server. Each page first asks only
// for what it shows, and the folder tree and lists load the rest as they are opened or
// scrolled, filtered or not. The journey records each page's time to be ready, the server's
// share, the bytes received and the time to draw, and the server's memory after each page and
// then through sustained use, to telemetry/explorer-scale.json, which the explorer's budgets
// read and hold to their limits; it asserts no time or size.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type Request, test } from "@playwright/test";
import { CORPORA, Explorer, facts, present } from "../support/journey";

// llmlint: ignore-file[e2e_uses_accessible_selectors] Each page is timed inside the browser, where a frame's own check reads the document with a selector and has no roles to ask; the marker and end-of-list scrolls reach what is hidden from assistive technology on purpose.
const MONO = "scale/monorepo";
const part = encodeURIComponent;
const TELEMETRY = join(CORPORA, "..", "telemetry", "explorer-scale.json");

/** How often the pages are reloaded after each was opened once, each time over another window:
 * a server that kept what each window left behind would pass its memory budget well before. */
const RELOADS = 16;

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

declare global {
  interface Window {
    /** When the page being timed was asked for, and when it was drawn, as `arm` notes them. */
    openedAt?: number;
    readyAt?: number | undefined;
  }
}

/** In the page: from now, check each frame whether `selector` is drawn, and note when. */
function arm(selector: string): void {
  window.openedAt = performance.now();
  window.readyAt = undefined;
  const check = () => {
    const element = document.querySelector(selector);
    if (element && element.getBoundingClientRect().height > 0) window.readyAt = performance.now();
    else requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}

/** Open a page with `go` and time it, in the page's own clock, until `selector` is drawn: the
 * whole load for the first page, which arms as the document starts, and from the moment it is
 * asked for each later one. Its API requests are read from the page's resource timings. */
async function opened(
  name: string,
  explorer: Explorer,
  asked: Asked[],
  page: Page,
  go: () => Promise<void>,
  selector: string,
  firstLoad = false,
): Promise<{ opened: Opened; first: Asked[] }> {
  const from = asked.length;
  if (firstLoad) {
    await page.addInitScript(
      `(${arm.toString()})(${JSON.stringify(selector)}); window.openedAt = 0;`,
    );
  } else {
    await page.evaluate(() => performance.clearResourceTimings());
    await page.evaluate(arm, selector);
  }
  await go();
  await page.waitForFunction(() => window.readyAt !== undefined, null, {
    timeout: 30_000,
  });
  const first = asked.slice(from).filter((each) => route(each) !== "refresh");
  const timed = await page.evaluate(() => {
    const { openedAt = 0, readyAt = 0 } = window;
    const api = performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          entry.name.includes("/api/") &&
          !entry.name.includes("/api/refresh") &&
          entry.startTime >= openedAt &&
          entry.startTime <= readyAt,
      );
    return {
      ready: readyAt - openedAt,
      server: api.reduce((sum, entry) => sum + (entry.responseStart - entry.requestStart), 0),
      bytes: api.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
      lastAnswer: Math.max(openedAt, ...api.map((entry) => entry.responseEnd)),
      readyAt,
    };
  });
  return {
    first,
    opened: {
      page: name,
      ready_seconds: Math.round(timed.ready) / 1000,
      server_ms: Math.round(timed.server),
      bytes: timed.bytes,
      draw_ms: Math.max(0, Math.round(timed.readyAt - timed.lastAnswer)),
      rss_mib: Math.round(explorer.server.memory().now * 10) / 10,
      asked: first.map((each) => `${route(each)}${each.url.search}`),
    },
  };
}

test("every page at ten times today's data first asks only for what it shows, loads the rest as opened or scrolled, and its time and the server's memory, then and through sustained use, are recorded", async ({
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
    // The page's dates stand at the corpus's end. Playwright's clock would stop the page's
    // resource timings, which the journey reads, so only `Date.now` is held.
    // The window's name outlives a reload: it says how many hours before that end to stand.
    await page.addInitScript(
      `Date.now = () => ${Date.parse(corpus.until)} - Number(window.name || 0) * 3_600_000;`,
    );
    const pages: Opened[] = [];
    const main = page.getByRole("main");
    // The first row of the list named `name`, drawn.
    const firstRow = (name: string) => `ul[aria-label="${name}"] li.obs-row`;

    // All repositories: the open regressions alone, the rest once reached.
    let { opened: all, first } = await opened(
      "all repositories",
      explorer,
      asked,
      page,
      () => page.goto(`${explorer.url}/#/`).then(() => undefined),
      firstRow("Open regressions"),
      true,
    );
    pages.push(all);
    expect(first.map(route)).toEqual(["list"]);
    const regressions = present(first[0], "question of the overview");
    expect(param(regressions, "state")).toBe("worse");
    expect(Number(param(regressions, "limit"))).toBeLessThanOrEqual(50);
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

    // One repository of 5,000 budgets: its top changes, asked for first, and its tree's root alone.
    ({ opened: all, first } = await opened(
      "one repository",
      explorer,
      asked,
      page,
      () => page.goto(`${explorer.url}/#/unit/${part(MONO)}`).then(() => undefined),
      firstRow(`Top changes of ${MONO}`),
    ));
    pages.push(all);
    const tree = page.getByRole("navigation", { name: `Folders of ${MONO}` });
    await expect(tree.locator("li.obs-tree-node").first()).toBeVisible();
    const trees = () => asked.filter((each) => route(each) === "tree");
    expect(trees().map((each) => param(each, "path"))).toEqual([null]);
    // Its lists ask from their start, a page at a time.
    expect(route(present(first[0], "question of the repository"))).toBe("list");
    const unitLists = first.filter((each) => route(each) === "list");
    expect(param(present(unitLists[0], "list of the repository"), "cursor")).toBeNull();
    for (const each of unitLists) expect(Number(param(each, "limit"))).toBeLessThanOrEqual(50);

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
      page,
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
    await page.goto(`${explorer.url}/#/unit/${part(MONO)}`);
    await expect(
      main
        .getByRole("list", { name: `Top changes of ${MONO}` })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
    const box = page.getByRole("searchbox", { name: "Search budgets" });
    await box.fill("budget-012");
    ({ opened: all, first } = await opened(
      "a search",
      explorer,
      asked,
      page,
      () => box.press("Enter"),
      // The list holding only what matches: the list before the search holds some of it too.
      `ul[aria-label="Top changes of ${MONO}"]:not(:has(li.obs-row:not([data-id^="budget-012"]))) li.obs-row`,
    ));
    pages.push(all);
    const searched = () => asked.filter((each) => param(each, "search") === "budget-012");
    await expect
      .poll(() =>
        searched()
          .filter((each) => route(each) === "tree")
          .map((each) => param(each, "path")),
      )
      .toEqual([null]);
    for (const each of searched().filter((each) => route(each) === "list")) {
      expect(Number(param(each, "limit"))).toBeLessThanOrEqual(50);
    }
    await tree.getByRole("button", { name: "Open services" }).click();
    await expect
      .poll(() =>
        searched()
          .filter((each) => route(each) === "tree")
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
      page,
      () =>
        page
          .goto(`${explorer.url}/#/budget/${part(MONO)}/${part(file)}/budget-00000`)
          .then(() => undefined),
      "[data-part=stretch] [data-part=point]",
    ));
    pages.push(all);
    ({ opened: all, first } = await opened(
      "one change",
      explorer,
      asked,
      page,
      () =>
        page
          .goto(`${explorer.url}/#/change/${part(MONO)}/${part(change.ref)}/${change.head}`)
          .then(() => undefined),
      `ul[aria-label="Budgets of ${change.ref}"] li`,
    ));
    pages.push(all);
    for (const each of first.filter((each) => route(each) === "change")) {
      expect(Number(param(each, "limit") ?? 50)).toBeLessThanOrEqual(50);
    }

    // Sustained use of the same server: the overview reloaded and scrolled, then the large
    // repository, and at times the change, each reload over a window no reload had before.
    const sustained: number[] = [];
    // As long as a timed page is given: a slow host's answers are waited for, not judged.
    const shown = expect.configure({ timeout: 30_000 });
    for (let reload = 1; reload <= RELOADS; reload += 1) {
      await page.evaluate((hours) => {
        window.name = String(hours);
        window.location.hash = "#/";
      }, reload);
      const from = asked.length;
      await page.reload();
      await shown(
        main.getByRole("list", { name: "Open regressions" }).getByRole("listitem").first(),
      ).toBeVisible();
      await page.locator(".obs-not-reached").first().scrollIntoViewIfNeeded();
      await shown(
        main.getByRole("list", { name: "Top changes", exact: true }).getByRole("listitem").first(),
      ).toBeVisible();
      await page.goto(`${explorer.url}/#/unit/${part(MONO)}`);
      await shown(
        main
          .getByRole("list", { name: `Top changes of ${MONO}` })
          .getByRole("listitem")
          .first(),
      ).toBeVisible();
      await shown(tree.locator("li.obs-tree-node").first()).toBeVisible();
      if (reload % 4 === 0) {
        await page.goto(
          `${explorer.url}/#/change/${part(MONO)}/${part(change.ref)}/${change.head}`,
        );
        await shown(
          main
            .getByRole("list", { name: `Budgets of ${change.ref}` })
            .getByRole("listitem")
            .first(),
        ).toBeVisible();
      }
      // The page left may still ask over its own window as it goes.
      const since = new Date(Date.parse(corpus.until) - (7 * 24 + reload) * 3_600_000);
      expect(asked.slice(from).map((each) => param(each, "since"))).toContain(
        since.toISOString().replace(".000Z", "Z"),
      );
      sustained.push(Math.round(explorer.server.memory().now * 10) / 10);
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
            sustained_mib: sustained,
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
