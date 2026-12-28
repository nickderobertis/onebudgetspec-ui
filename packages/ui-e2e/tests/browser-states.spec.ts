// Every state a reader has to understand, in words: a gradual move's span, a budget commits do
// not cause, the time of every value, a result's own link, a change from 0, a unit judged on 20
// commits, what a compact file left out, unmeasured budgets, a result later base results did not
// confirm, a regression found under saved steps, and a group judged by several settings.
//
// The fixture holds no result marked `unconfirmed` or `saved_steps`, no unit read from 20 commits
// alone, nor a compact file that left anything out; those journeys add the one field to a real
// exported document as the page reads it.
import { expect, test } from "@playwright/test";
import type {
  BudgetRow,
  HistoryBudget,
  HistoryChange,
  HistoryIndex,
} from "../../ui/src/data/types";
import {
  exported,
  exportedIndex,
  handDocuments,
  keyOf,
  openGallery,
  reachEverything,
  SITE_PART,
  serveChanged,
} from "../support/gallery";
import { type Consumer, SITE, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

const budgetHash = (file: string, id: string) =>
  `#/budget/${SITE_PART}/${encodeURIComponent(file)}/${encodeURIComponent(id)}`;
const TIME = /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/;

test("a gradual regression shows its span and no suspected commit", async ({ page }) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  const row = page.locator("li.obs-row[data-id=js-kib] .obs-row-desktop .obs-row-suspect");
  await expect(row).toContainText("Gradual, no single commit");
  await expect(row).toContainText(/0353930…276c5c3/);
  await expect(row.getByRole("link")).toHaveCount(0);

  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash("pages/blog/post/budgets.yaml", "js-kib")}`,
  );
  const suspected = page.locator(".obs-suspected-row");
  await expect(suspected).toContainText("Gradual, no single commit");
  await expect(suspected).not.toContainText("Suspected");
  await expect(suspected.getByRole("link")).toHaveCount(0);
  await expect(page.locator("li.obs-regression")).toContainText("a gradual move");
  await expect(page.locator("[data-suspected=true]")).toHaveCount(0);
  await expect(page.locator(".obs-history-chart [data-part=gradual]")).toHaveCount(1);
  await expect(page.locator(".obs-history-chart [data-part=suspect]")).toHaveCount(0);
});

test("a budget commits do not cause shows times and no commit, and still the commit that loosened its limit", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  const row = page.locator("li.obs-row[data-id=heap-mib] .obs-row-desktop");
  await expect(row.locator(".obs-current-value")).toContainText(TIME);
  await expect(row.locator(".obs-row-suspect")).toHaveText("");

  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash("shared/budgets.yaml", "heap-mib")}`,
  );
  await page.locator("ol.obs-commit-list > li").first().waitFor();
  await expect(page.locator(".obs-suspected-row")).toHaveCount(0);
  const items = page.locator("ol.obs-commit-list > li");
  expect(await items.count()).toBeGreaterThanOrEqual(100);
  await expect(items.locator(".obs-commit-sha")).toHaveCount(0);
  await expect(items.getByRole("link")).toHaveCount(0);
  await expect(items.first()).toContainText(TIME);
  await expect(page.locator(".obs-history-chart [data-part=point][data-sha]")).toHaveCount(0);
  await expect(
    page.locator(".obs-history-chart [data-part=suspect], .obs-history-chart [data-part=range]"),
  ).toHaveCount(0);

  // Its limit loosened by a commit: the story names that commit, though no measurement names one.
  const key = keyOf(consumer, "heap-mib");
  const story = exported<HistoryBudget>(consumer, `budgets/${key}.json`);
  const loosening = exported<HistoryBudget>(
    consumer,
    `budgets/${keyOf(consumer, "lcp-ms")}.json`,
  ).points.at(-1)?.commit;
  if (!loosening) throw new Error("lcp-ms names its commits");
  const first = story.limits[0];
  if (!first) throw new Error("a story holds its first limit");
  await handDocuments(page, {
    budget: {
      ...story,
      limits: [
        first,
        {
          from: first.to,
          to: first.to * 1.5,
          at: loosening.committed_at,
          commits: { commits: [loosening], total: 1 },
        },
      ],
    },
  });
  await page.goto(`${consumer.url}/gallery.html?view=documents`);
  const limits = page.getByRole("list", { name: "Limits" });
  await expect(limits.locator("li").first()).toContainText("Limit 600 mib → 900 mib");
  await expect(
    limits.getByRole("link", { name: new RegExp(`^Commit ${loosening.sha.slice(0, 7)}`) }),
  ).toHaveAttribute("href", loosening.url ?? "");
  await expect(page.locator("ol.obs-commit-list .obs-commit-sha")).toHaveCount(0);
});

test("every component that shows a value shows the date and time it was measured", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  await reachEverything(page);
  // The open regressions, then every other change once reached; an unmeasured budget, listed
  // apart, has no value, and says so without a time.
  const notMeasured = page.getByRole("img", { name: "Not measured" });
  const unmeasured = page
    .getByRole("list", { name: "Not measured" })
    .getByRole("listitem")
    .filter({ has: notMeasured });
  await expect(unmeasured).toHaveCount(1);
  await expect(unmeasured.getByText("No result").filter({ visible: true })).toHaveCount(1);
  await expect(unmeasured.getByText(TIME)).toHaveCount(0);
  const rows = page
    .getByRole("list", { name: /^(Open regressions|Top changes)$/ })
    .getByRole("listitem");
  await rows.last().scrollIntoViewIfNeeded();
  const measured = await rows.filter({ hasNot: notMeasured }).all();
  expect(measured.length).toBeGreaterThanOrEqual(8);
  for (const row of measured.slice(0, 15)) {
    await expect(row.getByText(TIME).filter({ visible: true }).first()).toBeVisible();
    // Its trend and its range strip, each named with the time; a strip with no baseline yet
    // places nothing.
    const charts = row.getByRole("img");
    await expect(charts).toHaveCount(2);
    for (const chart of await charts.all())
      if ((await chart.getAttribute("aria-label")) !== "No baseline yet")
        await expect(chart).toHaveAccessibleName(TIME);
  }
  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash("pages/home/budgets.yaml", "lcp-ms")}`,
  );
  await expect(page.locator(".obs-budget-facts")).toContainText(TIME);
  await expect(page.getByRole("figure").getByText(/^Measured \d{4}-/)).toHaveText(TIME);
  const items = page
    .getByRole("list", { name: "Measurements", includeHidden: true })
    .getByRole("listitem", { includeHidden: true });
  await expect(items.nth(9)).toBeAttached();
  for (const item of (await items.all()).slice(0, 10)) {
    await expect(item.locator(".obs-commit-value")).toContainText(
      /measured \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/,
    );
  }
  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
  );
  const changed = page.getByRole("list", { name: "Budgets of pull/12" }).getByRole("listitem");
  await expect(changed.nth(9)).toBeAttached();
  for (const row of (await changed.all()).slice(0, 10)) {
    if ((await row.getAttribute("data-state")) === "unmeasured") continue;
    await expect(row.locator(".obs-value")).toContainText(TIME);
  }
});

test("a result's own link stands in place of its budget's, only an http address is a link, and none leaves nothing", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  const trace = page.locator(
    "li.obs-row[data-id=lcp-ms][data-unit='example.test/acme/site'] .obs-row-desktop .obs-own-link",
  );
  await expect(trace).toHaveText("trace");
  await expect(trace).toHaveAttribute("href", /^https:\/\/example\.test\/.*\/trace\//);

  const list = await (
    await fetch(
      `${consumer.url}/api/list?limit=200&since=2026-01-02T06:00:00Z&until=2026-01-09T06:00:00Z`,
    )
  ).json();
  const ttfb = (list.rows as BudgetRow[]).find((row) => row.id === "ttfb-ms") as BudgetRow;
  const own = { label: "dashboard", url: "https://example.test/dashboards/ttfb" };
  const rows: BudgetRow[] = [
    {
      ...ttfb,
      id: "both",
      link: own,
      result_link: { label: "trace", url: "https://example.test/traces/1" },
    },
    { ...ttfb, id: "own-only", link: own },
    {
      ...ttfb,
      id: "other-scheme",
      result_link: { label: "trace", url: "ftp://example.test/traces/1" },
    },
    { ...ttfb, id: "script", link: { label: "dashboard", url: "javascript:alert(1)" } },
    { ...ttfb, id: "none" },
  ];
  await handDocuments(page, { rows });
  await page.goto(`${consumer.url}/gallery.html?view=documents`);
  const cell = (id: string) =>
    page.locator(`li.obs-row[data-id=${id}] .obs-row-desktop .obs-row-suspect`);
  await expect(cell("both").getByRole("link", { name: "trace" })).toHaveAttribute(
    "href",
    "https://example.test/traces/1",
  );
  await expect(cell("both")).not.toContainText("dashboard");
  await expect(cell("own-only").getByRole("link", { name: "dashboard" })).toHaveAttribute(
    "href",
    own.url,
  );
  await expect(cell("other-scheme").locator(".obs-own-link")).toHaveText("trace");
  await expect(cell("other-scheme").locator("a.obs-own-link")).toHaveCount(0);
  await expect(cell("script").locator("a.obs-own-link")).toHaveCount(0);
  await expect(page.locator("a[href^='javascript:'], a[href^='ftp:']")).toHaveCount(0);
  await expect(cell("none").locator(".obs-own-link")).toHaveCount(0);
});

test("a budget that was always 0 reads From 0 to, explained in its hint", async ({ page }) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  const change = page.locator("li.obs-row[data-id=requests] .obs-row-desktop .obs-change");
  await expect(change).toContainText("From 0 to 3 requests");
  await change.getByRole("button", { name: "About a change from 0" }).focus();
  await expect(page.getByRole("tooltip")).toContainText("It was 0 at every measurement before");
  await expect(change).not.toContainText("%");
});

test("a unit judged on 20 commits says so, explained in its hint", async ({ page }) => {
  await serveChanged<HistoryIndex>(page, consumer, "index.json", (index) => ({
    ...index,
    units: index.units.map((unit) =>
      unit.unit === "example.test/acme/shop" ? { ...unit, limited: true } : unit,
    ),
  }));
  await openGallery(
    page,
    consumer,
    "view=explorer&source=static",
    `#/unit/${encodeURIComponent("example.test/acme/shop")}`,
  );
  const label = page.locator(".obs-unit-facts .obs-tag", { hasText: "20 commits" });
  await expect(label).toBeVisible();
  await label.getByRole("button", { name: "About 20 commits" }).focus();
  await expect(page.getByRole("tooltip")).toContainText("newest 20-commit results");
  await page.goto(`${consumer.url}/gallery.html?view=explorer&source=static#/unit/${SITE_PART}`);
  await page.locator(".obs-unit-facts").waitFor();
  await expect(page.locator(".obs-unit-facts")).not.toContainText("20 commits");
});

test("a budget whose compact file left links, older steps and limit changes out reads Shortened, with the numbers", async ({
  page,
}) => {
  await serveChanged<HistoryBudget>(
    page,
    consumer,
    `budgets/${keyOf(consumer, "lcp-ms")}.json`,
    (story) => ({
      ...story,
      left_out: { links: 3, steps: 2, limits: 1, remeasured: 0, history: false },
    }),
  );
  await openGallery(
    page,
    consumer,
    "view=explorer&source=static",
    budgetHash("pages/home/budgets.yaml", "lcp-ms"),
  );
  const label = page.locator(".obs-budget-facts .obs-tag", { hasText: "Shortened" });
  await expect(label).toBeVisible();
  await label.getByRole("button", { name: "About Shortened" }).focus();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Its compact history left out for size: 3 result links of its repository, 2 older steps, 1 limit change.",
  );
  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash("pages/docs/budgets.yaml", "ttfb-ms")}`,
  );
  await page.locator(".obs-budget-facts").waitFor();
  await expect(page.locator(".obs-budget-facts")).not.toContainText("Shortened");
});

test("unmeasured budgets are counted and listed, each with its reason in a tooltip", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  await reachEverything(page);
  await expect(page.locator("[data-total=unmeasured] .obs-tile-count")).toHaveText("1");
  const section = page.getByRole("region", { name: /^Not measured/ });
  await expect(section.locator("li.obs-row")).toHaveCount(1);
  const row = section.locator("li.obs-row[data-id=broken-ms] .obs-row-desktop");
  await expect(row.locator(".obs-verdict")).toContainText("Not measured");
  // Bringing the row into view brings the end of the top changes above it into view too, which
  // reads their next page and moves the row from under the pointer, closing its hint as it
  // should; the pointer goes back until the page above has stopped growing.
  const why = row.getByRole("button", { name: "Why broken-ms is not measured" });
  await expect(async () => {
    await why.hover();
    await expect(page.getByRole("tooltip")).toHaveText("no result in the analysed history", {
      timeout: 1_000,
    });
  }).toPass();
});

test("a result later base results did not confirm reads Normal in ChangeBudgets, not counted, both figures in its tooltip", async ({
  page,
}) => {
  const key = exportedIndex(consumer).exported_changes[0]?.key;
  if (!key) throw new Error("the export holds the pull request");
  let worse = 0;
  await serveChanged<HistoryChange>(page, consumer, `changes/${key}.json`, (change) => {
    worse = change.totals.worse;
    return {
      ...change,
      rows: change.rows.map((row) =>
        row.id === "cache-hit-ms"
          ? {
              ...row,
              state: "normal" as const,
              unconfirmed: {
                value: 61.2,
                measured_at: "2026-01-09T05:12:35Z",
                later: { mean: 50.1, measurements: 4, noise: 0.9 },
              },
            }
          : row,
      ),
    };
  });
  await openGallery(
    page,
    consumer,
    "view=explorer&source=static",
    `#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
  );
  const row = page.locator("li.obs-change-row[data-id=cache-hit-ms]");
  await expect(row.locator(".obs-verdict")).toHaveText(/^Normal/);
  await row.getByRole("button", { name: "Why cache-hit-ms reads normal" }).hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("It read worse at first: 61.2 ms at 2026-01-09 05:12 UTC");
  await expect(tooltip).toContainText("their level is 50.1 ms over 4 measurements");
  await expect(page.locator(".obs-change-summary")).toContainText(`${worse} worse`);
  expect(worse).toBe(1);
});

test("a regression found under saved steps carries their label, explained in its hint", async ({
  page,
}) => {
  await serveChanged<HistoryIndex>(page, consumer, "index.json", (index) => ({
    ...index,
    rows: index.rows.map((row) =>
      row.id === "lcp-ms" && row.unit === SITE && row.regression
        ? { ...row, regression: { ...row.regression, saved_steps: true } }
        : row,
    ),
  }));
  await openGallery(page, consumer, "view=explorer&source=static");
  const label = page.locator(
    "li.obs-row[data-id=lcp-ms][data-unit='example.test/acme/site'] .obs-row-desktop .obs-tag",
    { hasText: "Saved steps" },
  );
  await expect(label).toBeVisible();
  await label.getByRole("button", { name: "About saved steps" }).focus();
  await expect(page.getByRole("tooltip")).toContainText("began before the saved results");
  await expect(
    page.locator("li.obs-row[data-id=frame-rate] .obs-tag", { hasText: "Saved steps" }),
  ).toHaveCount(0);
});

test("a group groupBy made of two repositories shows each distinct set of settings", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static&group=page", "#/unit/site-wide");
  const facts = page.locator(".obs-unit-facts");
  await expect(facts.getByText("2 sets of settings")).toBeVisible();
  await facts.getByRole("button", { name: "Settings of Site-wide" }).focus();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("Settings 1 of 2");
  await expect(tooltip).toContainText("Settings 2 of 2");
  await expect(tooltip).toContainText("3.5σ (project");
  await expect(tooltip).toContainText("3σ (default)");
  // One repository's page holds one set.
  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static&group=page#/unit/${encodeURIComponent("page/docs")}`,
  );
  await page.locator(".obs-unit-facts").waitFor();
  await expect(page.locator(".obs-unit-facts")).not.toContainText("sets of settings");
});

test("over the export an older change lists its suspected commits, and an earlier result its position and own link, as the live source gives them", async ({
  browser,
}) => {
  /** The site's page of the explorer over the export, its last day up to `now`, and the live
   * source's list of that day; each row of the page is found by a search for its id. */
  const atDay = async (now: string) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.install({ time: new Date(now) });
    await page.goto(`${consumer.url}/gallery.html?view=explorer&source=static#/unit/${SITE_PART}`);
    await page.getByRole("combobox", { name: "Window" }).selectOption("1");
    const since = new Date(Date.parse(now) - 24 * 3_600_000).toISOString();
    const live = (await (
      await fetch(`${consumer.url}/api/list?limit=200&since=${since}&until=${now}`)
    ).json()) as { rows: BudgetRow[] };
    const row = async (id: string) => {
      const search = page.getByRole("searchbox", { name: "Search budgets" });
      await search.fill(id);
      await search.press("Enter");
      const shown = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: id, exact: true }) });
      await expect(shown).toHaveCount(1);
      const answered = live.rows.find((each) => each.unit === SITE && each.id === id);
      if (!answered) throw new Error(`the live source answers no ${id} up to ${now}`);
      return { shown, answered };
    };
    return { row, close: () => context.close() };
  };

  // A day around tbt-ms's fix, not the change its budget shows over the whole history: its
  // suspected commit, linked to the commit.
  const fixDay = await atDay("2026-01-06T06:00:00Z");
  const fix = await fixDay.row("tbt-ms");
  expect(fix.answered.regression?.state).toBe("fixed");
  const commit = fix.answered.suspects?.commits.at(-1);
  expect(commit?.summary).toBe("commit 120");
  await expect(fix.shown.getByText("Suspects not available")).toHaveCount(0);
  await expect(
    fix.shown.getByRole("link", { name: `Commit ${commit?.sha.slice(0, 7)}: commit 120` }),
  ).toHaveAttribute("href", commit?.url ?? "");
  await fixDay.close();

  // A day ending before the site's latest results: each row shows an earlier result, placed
  // against its baseline as the live source places it, with its result's own link (lcp-ms),
  // one byte-identical to its budget's (dashboard-ms), or no link at all (ttfb-ms).
  const earlier = await atDay("2026-01-09T04:30:30Z");
  for (const [id, own] of [
    ["lcp-ms", "trace"],
    ["dashboard-ms", "dashboard"],
    ["ttfb-ms", undefined],
  ] as const) {
    const { shown, answered } = await earlier.row(id);
    const at = answered.measured_at ?? "";
    expect(at.startsWith("2026-01-09T04:")).toBe(true);
    const position = answered.position ?? Number.NaN;
    const placed = `${Math.abs(position).toFixed(1)}σ ${position >= 0 ? "toward worse" : "toward better"}`;
    await expect(
      shown.getByRole("img", {
        name: new RegExp(` at ${at.slice(0, 10)} ${at.slice(11, 16)} UTC; ${placed} from `),
      }),
    ).toHaveCount(1);
    expect(answered.result_link?.label).toBe(own);
    for (const label of ["trace", "dashboard"]) {
      const link = shown.getByRole("link", { name: label, exact: true });
      if (label === own)
        await expect(link).toHaveAttribute("href", answered.result_link?.url ?? "");
      else await expect(link).toHaveCount(0);
    }
  }
  await earlier.close();
  // dashboard-ms's own link is its result's, though byte-identical to its budget's.
  const dashboard = (await (
    await fetch(
      `${consumer.url}/api/list?limit=200&since=2026-01-08T04:30:30Z&until=2026-01-09T04:30:30Z&search=dashboard-ms`,
    )
  ).json()) as { rows: BudgetRow[] };
  expect(dashboard.rows[0]?.result_link).toEqual(dashboard.rows[0]?.link);
});
