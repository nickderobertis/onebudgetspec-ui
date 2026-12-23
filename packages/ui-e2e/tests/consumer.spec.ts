// The packed consumer journey: @onebudgetspec/ui installed from its packed tarball into a
// consumer with its own design tokens, reading only what the released `onebudgetspec history
// export` wrote of a fixture history, grouped by page; and the whole experience, BudgetExplorer,
// over the same export and over a live server answering with the released command line.

import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { createStaticSource } from "../../ui/src/data/static";
import { documentsOf } from "../../ui/test/fixtures/history";
import { type Consumer, NOW, PULL, SITE, serveConsumer } from "../support/serve";

/** The start of the window every page asks for at first: seven days before its clock. */
const SINCE = new Date(NOW.getTime() - 7 * 24 * 3_600_000).toISOString().replace(".000Z", "Z");
/** The export the consumer serves, read in this process by the same static source. */
const exported = () =>
  createStaticSource({ documents: documentsOf(join(consumer.history.root, "export")) });

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

/** Every commit link leads to the fixture's host, which answers here so a followed link loads. */
async function open(page: Page, path: string) {
  await page.clock.install({ time: NOW });
  await page
    .context()
    .route("https://example.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>commit</title>commit" }),
    );
  await page.goto(`${consumer.url}/${path}`);
}

interface ChangeRow {
  id: string;
  state: string;
  current?: number;
  measured_at?: string;
  change?: { amount: number; percent?: number; noise_ratio: number; from_zero: boolean };
  baseline?: { low: number; high: number; mean: number };
  measure_unit: string;
  path: string[];
}
interface ChangeDocument {
  rows: ChangeRow[];
  totals: Record<string, number>;
  state: string;
  ref: string;
  head?: string;
  removed: unknown[];
  analysis: unknown;
  unit: string;
}

test.describe("a consumer with its own tokens and no stylesheet, grouped by page", () => {
  test("shows a list, a tree, one budget's history and a change in its own look", async ({
    page,
  }) => {
    await open(page, "static.html");
    const list = page.getByRole("list", { name: "Every page's budgets" });
    await expect(list.locator("li.obs-row").first()).toBeVisible();
    // Named as pages: every row says which page it is of.
    const where = await list.locator(".obs-row-desktop .obs-where").allTextContents();
    expect(where.length).toBeGreaterThan(70);
    for (const text of where) expect(text).toMatch(/^(\w+ page|Site-wide)( \/ .*)?$/);
    // The consumer's colours on the parts it classed, from its own tokens.
    const row = list.locator("li.obs-row.consumer-row").first();
    await expect(row).toHaveCSS("background-color", "rgb(240, 232, 214)");
    await expect(row.locator(".consumer-name").first()).toHaveCSS("color", "rgb(24, 33, 77)");
    // Its link component draws every link, and its addition stands on every commit row.
    const named = row.locator(".obs-row-name a").first();
    await expect(named).toHaveAttribute("data-consumer-link", "");
    await expect(named).toHaveCSS("color", "rgb(122, 46, 143)");
    const commits = page.getByRole("list", { name: "Measurements" });
    await expect(commits.locator("li").first()).toBeVisible();
    const items = commits.locator("li.consumer-commit");
    // Every row read in one pass: one round trip each would take most of the test's time.
    const drawn = await items.evaluateAll((elements) =>
      elements.map((item) => ({
        sha: item.getAttribute("data-sha") ?? "",
        link: item.querySelector("a[data-consumer-link].obs-commit-sha")?.textContent ?? null,
        extra: item.querySelector(".consumer-commit-extra")?.textContent ?? null,
      })),
    );
    expect(drawn.length).toBeGreaterThan(20);
    for (const { sha, link, extra } of drawn) {
      expect(sha).toMatch(/^[0-9a-f]{40}$/);
      expect({ link, extra }).toEqual({
        link: sha.slice(0, 7),
        extra: `Build ${sha.slice(0, 7)}`,
      });
    }
    // The tree is the docs page's own folders.
    const tree = page.getByRole("navigation", { name: "Folders of the docs page" });
    await expect(tree.locator("li.obs-tree-node")).toHaveCount(2);
    await expect(tree.locator("li.obs-tree-node[data-kind=folder]")).toHaveAttribute(
      "data-path",
      "guide",
    );
    await expect(page.locator(".obs-history-chart [data-part=point]").first()).toBeAttached();
  });

  test("its change judges every budget as the live source does, and another change is not in the export", async ({
    page,
  }) => {
    await open(page, "static.html");
    const live = consumer.history.json<ChangeDocument>([
      "history",
      "change",
      "--unit",
      SITE,
      PULL.ref,
      "--head",
      PULL.head,
      "--limit",
      "200",
    ]);
    // The document the consumer was given is the command line's, regrouped by page.
    const given = await page.evaluate(
      async ({ unit, ref, head }) => {
        const { source } = (
          window as unknown as {
            consumer: { source: { change: (q: unknown) => Promise<unknown> } };
          }
        ).consumer;
        return source.change({ unit, ref, head, limit: 200 });
      },
      { unit: SITE, ...PULL },
    );
    const page_ = (path: string[]) =>
      path[0] === "pages" && path[1] ? `page/${path[1]}` : "site-wide";
    const regrouped = {
      ...live,
      rows: live.rows.map((row) => {
        const [first, name, ...rest] = row.path;
        return { ...row, unit: page_(row.path), path: first === "pages" && name ? rest : row.path };
      }),
    };
    expect(given).toEqual(regrouped);
    expect(live.state).toBe("measured");
    // What the page shows, row by row, is the document's: judgement, value, change and counts.
    const section = page.getByRole("region", { name: "The pull request" });
    await expect(section.locator(".obs-change-summary")).toContainText(
      `${live.totals.worse} worse, ${live.totals.better} better, ${live.totals.normal} normal`,
    );
    await expect(section.locator(".obs-change-summary")).toContainText(
      `of ${live.totals.budgets} budgets`,
    );
    const rows = section.locator("li.obs-change-row");
    await expect(rows).toHaveCount(live.rows.length);
    const states = await rows.evaluateAll((items) =>
      items.map((item) => [item.getAttribute("data-id"), item.getAttribute("data-state")]),
    );
    expect(states).toEqual(live.rows.map((row) => [row.id, row.state]));
    const worse = live.rows.find((row) => row.state === "worse");
    const better = live.rows.find((row) => row.state === "better");
    expect(worse?.id).toBe("tbt-ms");
    expect(better?.id).toBe("ttfb-ms");
    await expect(section.locator('li[data-id="tbt-ms"]')).toContainText(
      /\+57\.9 ms \(\+19%\)Worse · 12\.5σ/,
    );
    await expect(section.locator('li[data-id="ttfb-ms"]')).toContainText(
      /−36\.8 ms \(−25%\)Better · 8\.1σ/,
    );
    await expect(page.getByRole("region", { name: "Another change" })).toContainText(
      "This change is not in this export",
    );
  });
});

/** The explorer's navigation, the list of its main area named `name`, and a tree. */
const nav = (page: Page) => page.getByRole("navigation", { name: /navigation$/ });
const mainList = (page: Page, name: string | RegExp) =>
  page.getByRole("main").getByRole("list", { name });
const rowIds = (list: Locator) =>
  list
    .locator("li.obs-row")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-id") ?? ""));

async function treeCalls(
  page: Page,
): Promise<{ path?: string; search?: string; label?: string[] }[]> {
  return page.evaluate(() =>
    (
      window as unknown as { consumer: { calls: { method: string; query: { path?: string } }[] } }
    ).consumer.calls
      .filter((call) => call.method === "tree")
      .map((call) => call.query),
  );
}

test.describe("the whole experience from the published library, over the export", () => {
  test("from the overview down a page's folders to one budget, its commit, and back", async ({
    page,
  }) => {
    await open(page, "explorer.html");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("All pages");
    // The open regressions come first, the biggest change first, and can be put in
    // alphabetical order.
    const top = mainList(page, "Open regressions");
    await expect(top.locator("li.obs-row").first()).toBeVisible();
    const ranked = await rowIds(top);
    const worse = await page.evaluate(async () => {
      const { source } = (
        window as unknown as {
          consumer: { source: { list: (q: object) => Promise<{ rows: { id: string }[] }> } };
        }
      ).consumer;
      return (await source.list({ state: ["worse"], limit: 1000 })).rows.map((row) => row.id);
    });
    expect(ranked).toEqual(worse.slice(0, ranked.length));
    await page.getByRole("button", { name: "A–Z" }).click();
    await expect(page.getByRole("button", { name: "A–Z" })).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => (await rowIds(top))[0])
      .toBe([...worse].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))[0]);
    const named = await rowIds(top);
    expect(named).toEqual(
      [...named].sort((a, b) =>
        a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0,
      ),
    );
    await page.getByRole("button", { name: "Biggest change" }).click();

    // Open the docs page's group, then go down its nested folders.
    await nav(page)
      .getByRole("link", { name: /docs page/ })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("docs page");
    const tree = page.getByRole("navigation", { name: "Folders of docs page" });
    await expect(tree.locator("li.obs-tree-node[data-path=guide]")).toBeVisible();
    // Nothing below the root was asked for yet.
    expect((await treeCalls(page)).map((call) => call.path ?? "")).not.toContain("guide");
    await tree.getByRole("link", { name: /guide/ }).first().click();
    await tree.getByRole("button", { name: "Open guide" }).click();
    await expect(tree.locator("li.obs-tree-node[data-path='guide/deep']")).toBeVisible();
    expect((await treeCalls(page)).map((call) => call.path ?? "")).toContain("guide");
    expect((await treeCalls(page)).map((call) => call.path ?? "")).not.toContain("guide/deep");
    await tree.getByRole("link", { name: /deep/ }).click();
    await expect(page).toHaveURL(/#\/unit\/page%2Fdocs\/guide%2Fdeep$/);
    // The folder's count is its rows.
    const deep = page.getByRole("main").getByRole("list", { name: "Budgets in guide/deep" });
    await expect(deep.locator("li.obs-row").first()).toBeVisible();
    const count = await tree
      .locator("li.obs-tree-node[data-path='guide/deep'] > .obs-tree-row .obs-tree-count")
      .first()
      .innerText();
    expect(Number.parseInt(count, 10)).toBe(await deep.locator("li.obs-row").count());
    // The top changes beside the tree stay the whole page's, one from outside the folder among them.
    const whole = mainList(page, "Top changes of docs page");
    const wholeRows = whole.locator("li.obs-row");
    await expect(wholeRows.first()).toBeVisible();
    const outside = await whole.locator("li.obs-row .obs-row-desktop .obs-where").allTextContents();
    expect(outside.some((text) => !text.includes("guide/deep"))).toBe(true);
    expect(await rowIds(whole)).toContain("ttfb-ms");

    // One budget: its history, then its suspected commit's link, then back where it was.
    await deep.getByRole("link", { name: "requests" }).first().click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("requests");
    await expect(page.locator(".obs-history-chart [data-part=point]").first()).toBeAttached();
    const suspected = page.locator(".obs-suspected-row a.obs-commit-sha");
    await expect(suspected).toHaveText("c21b69b");
    const [popup] = await Promise.all([page.waitForEvent("popup"), suspected.click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe(
      "https://example.test/example.test/acme/site/commit/c21b69b03d62aa37426f4ea2b46f3b999ef16fa0",
    );
    await popup.close();
    await page.goBack();
    await expect(page).toHaveURL(/#\/unit\/page%2Fdocs\/guide%2Fdeep$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("docs page");
  });

  test("a search and a label each narrow the list and the tree, every folder's count its rows", async ({
    page,
  }) => {
    await open(page, "explorer.html#/unit/page%2Fdocs");
    const tree = page.getByRole("navigation", { name: "Folders of docs page" });
    await expect(tree.locator("li.obs-tree-node").first()).toBeVisible();
    for (const narrow of [
      async () => {
        await page.getByRole("searchbox", { name: "Search budgets" }).fill("metric");
        await page.getByRole("searchbox", { name: "Search budgets" }).press("Enter");
      },
      async () => {
        // The labels are read once a person reaches for the filter.
        await page.getByRole("combobox", { name: "Label" }).focus();
        await page.getByRole("combobox", { name: "Label" }).selectOption("field");
      },
    ]) {
      await narrow();
      const top = mainList(page, "Top changes of docs page");
      await expect
        .poll(async () =>
          (await treeCalls(page)).some(
            (call) => call.search === "metric" || call.label?.includes("field"),
          ),
        )
        .toBe(true);
      const filter = {
        search: await page.getByRole("searchbox", { name: "Search budgets" }).inputValue(),
        label: await page.getByRole("combobox", { name: "Label" }).inputValue(),
      };
      const expected = await page.evaluate(async (f) => {
        const { source } = (
          window as unknown as {
            consumer: {
              source: {
                list: (
                  q: unknown,
                ) => Promise<{ rows: { id: string; path: string[]; file: string }[] }>;
              };
            };
          }
        ).consumer;
        return source.list({
          unit: ["page/docs"],
          limit: 1000,
          ...(f.search ? { search: f.search } : {}),
          ...(f.label ? { label: [f.label] } : {}),
        });
      }, filter);
      await expect
        .poll(async () => (await rowIds(top)).length)
        .toBe(Math.min(10, expected.rows.length));
      for (const id of await rowIds(top)) expect(expected.rows.map((row) => row.id)).toContain(id);
      // Each folder's count equals the rows under it.
      for (const node of await tree.locator("li.obs-tree-node").all()) {
        const path = (await node.getAttribute("data-path")) ?? "";
        const shown = Number.parseInt(
          await node.locator("> .obs-tree-row .obs-tree-count").innerText(),
          10,
        );
        const under = expected.rows.filter((row) =>
          [...row.path, row.file.split("/").pop()].join("/").startsWith(path),
        ).length;
        expect(shown).toBe(under);
      }
    }
  });
});

test.describe("the whole experience over live data", () => {
  test("search and label narrow the tree, its counts, the totals and the badge alike, as the export shows them", async ({
    page,
  }) => {
    await open(page, `live.html#/unit/${encodeURIComponent(SITE)}`);
    const tree = page.getByRole("navigation", { name: /^Folders of / });
    await expect(tree.locator("li.obs-tree-node").first()).toBeVisible();
    for (const [search, label] of [
      ["MS", ""],
      ["", "lab"],
      ["metric", "field"],
    ] as const) {
      const before = consumer.served.log.length;
      const box = page.getByRole("searchbox", { name: "Search budgets" });
      await box.fill(search);
      await box.press("Enter");
      await page.getByRole("combobox", { name: "Label" }).focus();
      await page.getByRole("combobox", { name: "Label" }).selectOption(label);
      const filter = { ...(search ? { search } : {}), ...(label ? { label: [label] } : {}) };
      const args = [
        "history",
        "list",
        "--unit",
        SITE,
        "--since",
        SINCE,
        "--limit",
        "1000",
        ...(search ? ["--search", search] : []),
        ...(label ? ["--label", label] : []),
      ];
      const live = consumer.history.json<{
        rows: { file: string; id: string; state: string }[];
        totals: { budgets: number; worse: number };
      }>(args);
      // The exported files of the same history show the same rows and counts.
      const fromExport = await exported().list({
        unit: [SITE],
        since: SINCE,
        limit: 1000,
        ...filter,
      });
      expect(fromExport.totals).toEqual(live.totals);
      expect(fromExport.rows.map((row) => `${row.file} ${row.id} ${row.state}`)).toEqual(
        live.rows.map((row) => `${row.file} ${row.id} ${row.state}`),
      );
      // The totals and the badge agree with the rows.
      await expect(
        page.locator(".obs-explorer-main dl.obs-totals [data-total=budgets] dd").first(),
      ).toHaveText(String(live.totals.budgets));
      await expect(
        page.locator(".obs-explorer-main dl.obs-totals [data-total=worse] dd").first(),
      ).toHaveText(String(live.totals.worse));
      const badge = nav(page).locator(".obs-nav-item.obs-current .obs-worse-badge");
      if (live.totals.worse > 0)
        await expect(badge).toHaveAttribute(
          "aria-label",
          new RegExp(`^${live.totals.worse} budgets? (is|are) worse`),
        );
      else await expect(badge).toHaveCount(0);
      // The tree shows only what matches, each folder's count its rows.
      await expect
        .poll(
          async () =>
            (
              await tree
                .locator("li.obs-tree-node")
                .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-path")))
            ).length,
        )
        .toBeGreaterThan(0);
      for (const node of await tree.locator("li.obs-tree-node").all()) {
        const path = (await node.getAttribute("data-path")) ?? "";
        const shown = Number.parseInt(
          await node.locator("> .obs-tree-row .obs-tree-count").innerText(),
          10,
        );
        expect(shown).toBe(
          live.rows.filter((row) => row.file === path || row.file.startsWith(`${path}/`)).length,
        );
      }
      for (const node of await tree.locator("li.obs-tree-node").all()) {
        const path = (await node.getAttribute("data-path")) ?? "";
        const shown = Number.parseInt(
          await node.locator("> .obs-tree-row .obs-tree-count").innerText(),
          10,
        );
        const level = await exported().tree({
          unit: SITE,
          since: SINCE,
          ...filter,
          ...(path.includes("/") ? { path: path.slice(0, path.lastIndexOf("/")) } : {}),
        });
        expect(level.children.find((child) => child.path === path)?.totals.budgets).toBe(shown);
      }
      // A tree request carried the filter.
      await expect
        .poll(() =>
          consumer.served.log
            .slice(before)
            .some(
              (entry) =>
                entry.route === "tree" &&
                (search ? entry.params.search?.[0] === search : true) &&
                (label ? entry.params.label?.includes(label) : true),
            ),
        )
        .toBe(true);
    }
    // A folder's contents are asked for only when it is opened, with the filter in that request.
    const before = consumer.served.log.length;
    const folder = tree.locator("li.obs-tree-node[data-kind=folder]").first();
    const path = (await folder.getAttribute("data-path")) ?? "";
    expect(
      consumer.served.log.some(
        (entry) => entry.route === "tree" && entry.params.path?.[0] === path,
      ),
    ).toBe(false);
    await folder.getByRole("button", { name: /^Open / }).click();
    await expect
      .poll(
        () =>
          consumer.served.log
            .slice(before)
            .find((entry) => entry.route === "tree" && entry.params.path?.[0] === path)?.params,
      )
      .toEqual(expect.objectContaining({ path: [path], search: ["metric"], label: ["field"] }));
  });
});
