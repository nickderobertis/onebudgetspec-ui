// Lists that stay quick and agree with each other: 5,000 budgets read a page at a time with the
// rows on the page bounded, each measurement and each step as its document holds it, and the
// worse badge, the Worse total and a list of the worse in agreement over both sources.
import { expect, type Page, test } from "@playwright/test";
import type { HistoryBudget } from "../../ui/src/data/types";
import { formatTime, formatValue, shortSha } from "../../ui/src/shared/format";
import { handDocuments, openGallery, SITE_PART } from "../support/gallery";
import { type Consumer, SITE, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

type Call = { method: string; query: { cursor?: string; search?: string; path?: string } };
const calls = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { galleryCalls: Call[] }).galleryCalls.map((call) => ({ ...call })),
  );

test("a list of 5,000 budgets reads one page first, more only as the reader scrolls, searches or opens a folder, and keeps its rows bounded", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=big");
  const list = page.locator(".obs-budget-list");
  await expect(list.locator("li.obs-row")).toHaveCount(50);
  await expect(list).toHaveAttribute("data-rows", "50");
  const first = await list.locator("li.obs-row").first().getAttribute("data-id");
  await page.waitForTimeout(1000);
  let asked = await calls(page);
  expect(asked.filter((call) => call.method === "list")).toHaveLength(1);
  expect(asked.filter((call) => call.method === "list")[0]?.query.cursor).toBeUndefined();
  expect(asked.filter((call) => call.method === "tree")).toHaveLength(1);

  // Nothing more is asked while the reader stays put.
  await page.waitForTimeout(1000);
  expect(await calls(page)).toHaveLength(asked.length);

  // Scrolling to the end reads the next page; scrolling on keeps the rows on the page bounded.
  let seen = 50;
  for (let scroll = 0; scroll < 12; scroll++) {
    await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    seen = Number(await list.getAttribute("data-rows"));
    expect(await list.locator("li.obs-row").count()).toBeLessThanOrEqual(100);
  }
  expect(seen).toBeGreaterThan(200);
  // The last scroll's page may still be on its way; once every page asked for is drawn, each was
  // asked for once.
  await expect(async () => {
    asked = await calls(page);
    seen = Number(await list.getAttribute("data-rows"));
    expect(asked.filter((call) => call.method === "list")).toHaveLength(seen / 50);
  }).toPass({ timeout: 10_000 });
  const pages = asked.filter((call) => call.method === "list");
  expect(pages.slice(1).map((call) => call.query.cursor)).toEqual(
    pages.slice(1).map((_, at) => String((at + 1) * 50)),
  );
  expect(Number(await list.getAttribute("data-rendered"))).toBeLessThanOrEqual(100);
  // Scrolling back up shows the first rows again from what was read, asking nothing.
  for (let scroll = 0; scroll < 40; scroll++) {
    if ((await list.locator("li.obs-row").first().getAttribute("data-id")) === first) break;
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);
    await page.mouse.wheel(0, -50);
    await page.waitForTimeout(100);
  }
  await expect(list.locator("li.obs-row").first()).toHaveAttribute("data-id", first ?? "");
  expect(await list.locator("li.obs-row").count()).toBeLessThanOrEqual(100);
  expect((await calls(page)).length).toBe(asked.length);

  // A search asks again, with the search.
  await page.getByLabel("Search").fill("budget-01");
  await expect(list.locator("li.obs-row").first()).toHaveAttribute("data-id", /^budget-01/);
  const searched = (await calls(page)).slice(asked.length);
  expect(searched.some((call) => call.method === "list" && call.query.search === "budget-01")).toBe(
    true,
  );
  await page.getByLabel("Search").fill("");

  // Opening a folder asks for that folder alone.
  const before = (await calls(page)).length;
  await page.getByRole("button", { name: "Open area-03" }).click();
  await expect(page.locator("li.obs-tree-node[data-path='area-03/part-3']")).toBeVisible();
  const opened = (await calls(page)).slice(before);
  expect(opened.filter((call) => call.method === "tree").map((call) => call.query.path)).toEqual([
    "area-03",
  ]);
  await page
    .locator("li.obs-tree-node[data-path='area-03'] > .obs-tree-row .obs-tree-link")
    .click();
  await expect(list.locator("li.obs-row").first()).toHaveAttribute("data-id", /^budget-/);
  expect(
    (await calls(page))
      .slice(before)
      .some((call) => call.method === "list" && call.query.path === "area-03"),
  ).toBe(true);
  for (const row of await list.locator("li.obs-row").all()) {
    expect(Number((await row.getAttribute("data-id"))?.slice(-4)) % 20).toBe(3);
  }
});

test("CommitList gives each measured commit its value, time and link, the suspected one marked; StepList each step as the document holds it", async ({
  page,
}) => {
  const budget = consumer.history.json<HistoryBudget>([
    "history",
    "budget",
    "--unit",
    SITE,
    "lcp-ms",
    "--since",
    "2026-01-06T00:00:00Z",
    "--until",
    "2026-01-09T06:00:00Z",
  ]);
  await handDocuments(page, { budget });
  await openGallery(page, consumer, "view=documents");
  const items = page.locator("ol.obs-commit-list > li");
  await expect(items).toHaveCount(budget.points.length);
  const newestFirst = [...budget.points].reverse();
  const suspect = budget.row.suspects?.commits[0]?.sha;
  expect(suspect).toBeDefined();
  for (const [at, point] of newestFirst.entries()) {
    const item = items.nth(at);
    const commit = point.commit;
    if (!commit) throw new Error("a commit related budget's measurement names its commit");
    await expect(item).toHaveAttribute("data-sha", commit.sha);
    await expect(item.locator(".obs-commit-value")).toContainText(formatValue(point.value, "ms"));
    await expect(item.locator(".obs-commit-value")).toContainText(
      `measured ${formatTime(point.measured_at)}`,
    );
    const link = item.getByRole("link", { name: new RegExp(`^Commit ${shortSha(commit.sha)}`) });
    await expect(link).toHaveAttribute("href", commit.url ?? "");
    if (commit.sha === suspect) {
      await expect(item).toHaveAttribute("data-suspected", "true");
      await expect(item).toContainText("◆ Suspected");
    } else {
      await expect(item).not.toHaveAttribute("data-suspected", "true");
    }
  }
  expect(await page.locator("ol.obs-commit-list > li[data-suspected=true]").count()).toBe(1);

  const steps = page.locator("ol.obs-steps > li");
  await expect(steps).toHaveCount(budget.steps.length);
  for (const [at, step] of [...budget.steps].reverse().entries()) {
    await expect(steps.nth(at).locator(".obs-step-dates")).toHaveText(
      `${formatTime(step.from)} to ${formatTime(step.to)}`,
    );
    await expect(steps.nth(at).locator(".obs-step-level")).toContainText(
      formatValue(step.mean, "ms"),
    );
    await expect(steps.nth(at).locator(".obs-step-range")).toHaveText(
      `Expected range ${formatValue(step.low, "ms")} to ${formatValue(step.high, "ms")}`,
    );
  }
});

/** The badge, the Worse total and the rows of the list of the worse, on the list view. */
async function worseFigures(page: Page) {
  const list = page.getByRole("list", { name: "Worse budgets" });
  await list.locator("li.obs-row").first().waitFor();
  await page.waitForTimeout(200);
  const badge = await page
    .locator(".gallery-all-badge .obs-worse-badge")
    .getAttribute("aria-label");
  return {
    badge: Number(
      badge?.match(/^(\d+) budgets? (is|are) worse and not yet fixed, whenever that began$/)?.[1],
    ),
    badgeCount: Number(
      await page.locator(".gallery-all-badge .obs-worse-badge .obs-count").innerText(),
    ),
    total: Number(await page.locator("[data-total=worse] .obs-tile-count").innerText()),
    rows: await list.locator("li.obs-row").count(),
    ids: (
      await list
        .locator("li.obs-row")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id")))
    ).sort(),
  };
}

test("the worse badge, the Worse total and the list of the worse agree, over both sources and every window", async ({
  page,
}) => {
  const seen: Record<string, unknown> = {};
  for (const source of ["static", "live"]) {
    await openGallery(page, consumer, `view=list&source=${source}`);
    // By default the window is the last 7 days.
    await expect(page.getByRole("combobox", { name: "Window" })).toHaveValue("7");
    for (const days of ["7", "1", "60"]) {
      await page.getByRole("combobox", { name: "Window" }).selectOption(days);
      const figures = await worseFigures(page);
      expect(figures.badge).toBe(figures.total);
      expect(figures.badgeCount).toBe(figures.total);
      expect(figures.rows).toBe(figures.total);
      expect(figures.ids).not.toContain("tbt-ms");
      expect(figures.ids).not.toContain("cls");
      if (seen[days]) expect(figures, `${source} over ${days} days`).toEqual(seen[days]);
      seen[days] = figures;
    }
  }
  expect((seen["7"] as { total: number }).total).toBe(7);
  // The live list asked for the window the page shows, the last 7 days by default, and for the
  // last day once it was chosen, each up to the page's now (a few seconds pass while it runs).
  const asked = (since: string) =>
    consumer.served.log.some(
      (entry) => entry.route === "list" && entry.params.since?.[0]?.startsWith(since),
    );
  expect(asked("2026-01-02T06:00:0")).toBe(true);
  expect(asked("2026-01-08T06:0")).toBe(true);
});

test("the badge says what it counts, is not drawn at 0, and a budget with no result inside the window shows its latest with its date", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=list&source=static");
  const units = page.getByRole("list", { name: "Units" });
  await expect(
    units.locator("li[data-unit='example.test/acme/shop'] .obs-worse-badge"),
  ).toHaveAttribute("aria-label", "1 budget is worse and not yet fixed, whenever that began");
  await expect(
    units.locator("li[data-unit='example.test/acme/site'] .obs-worse-badge"),
  ).toHaveAttribute("aria-label", "6 budgets are worse and not yet fixed, whenever that began");
  // A folder with nothing worse draws no badge.
  const tree = page.getByRole("navigation", { name: "Folders of the site" });
  await tree.getByRole("button", { name: "Open pages" }).click();
  await tree.getByRole("button", { name: "Open home" }).click();
  const footer = tree.locator("li.obs-tree-node[data-path='pages/home/footer']");
  await expect(footer).toBeVisible();
  await expect(footer.locator(".obs-worse-badge")).toHaveCount(0);
  await expect(
    tree.locator("li.obs-tree-node[data-path='pages/home/budgets.yaml'] .obs-worse-badge").first(),
  ).toBeVisible();

  // The shop's newest result is days before this window: its rows show it, dated.
  await page.getByRole("combobox", { name: "Window" }).selectOption("1");
  const shop = page
    .getByRole("list", { name: "Every budget" })
    .locator(
      "li.obs-row[data-unit='example.test/acme/shop'][data-id=checkout-ms] .obs-current-value",
    );
  await expect(shop).toContainText("602 ms");
  await expect(shop).toContainText("2026-01-03 11:10 UTC");
});

test("a fixed and an accepted budget count nowhere as worse, and their pages show what ended them", async ({
  page,
}) => {
  await openGallery(
    page,
    consumer,
    "view=explorer&source=static",
    `#/budget/${SITE_PART}/${encodeURIComponent("pages/home/hero/budgets.yaml")}/tbt-ms`,
  );
  const fixed = page.locator("li.obs-regression[data-state=fixed]");
  await expect(fixed).toContainText("Fixed");
  await expect(
    fixed
      .locator(".obs-regression-commits")
      .filter({ hasText: "Ended:" })
      .getByRole("link", { name: /^Commit / }),
  ).toHaveAttribute("href", /\/commit\//);
  await expect(page.locator(".obs-budget-facts")).toContainText(/^Fixed/);

  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static#/budget/${SITE_PART}/${encodeURIComponent("pages/blog/budgets.yaml")}/cls`,
  );
  const accepted = page.locator("li.obs-regression[data-state=accepted]");
  await expect(accepted).toContainText("Accepted");
  await expect(accepted).toContainText("limit 12.0 score → 30.0 score");
  await expect(
    accepted
      .locator(".obs-regression-commits")
      .filter({ hasText: "Ended:" })
      .getByRole("link", { name: /^Commit / }),
  ).toBeVisible();
});
