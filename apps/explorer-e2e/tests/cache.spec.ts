// Cached first, then newer: the explorer shows what a cache another program filled holds with
// no remote request, then looks for newer results; a look that finds nothing is charged
// nothing, one new base commit is fetched once and shows without a reload whether its push saved
// a rolling entry or, as an earlier release of the action does, its results alone, a repository
// past the fold limit is unavailable, an hour left open sends nothing, and with the network
// refused the cached pages still work.
// What GitHub would charge is counted where the stand-in behind the real `gh` receives it.
import { expect, test } from "@playwright/test";
import { Explorer, open } from "../support/journey";

const SITE_PAGE = "#/unit/acme%2Fsite";
const top = "Top changes of acme/site";

/** The path GitHub is asked for `unit`'s listing of `artifact`. */
const listing = (unit: string, artifact: string) =>
  `/repos/${unit}/actions/artifacts?name=${artifact}&per_page=100`;

/** The requests GitHub charges among those received since `mark`. */
const charged = (explorer: Explorer, mark: number) =>
  explorer.github
    .since(mark)
    .filter((request) => request.charged)
    .map(({ path, status }) => ({ path, status }));

test("a filled cache shows with no remote request, a look with nothing new is charged nothing, and one new base commit is fetched once and shown without a reload", async ({
  page,
}) => {
  const explorer = await Explorer.start("known", { env: { ONEBUDGETSPEC_UI_QUIET_SECONDS: "0" } });
  try {
    // The page's look for newer results waits until what it showed first is checked.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/refresh", async (route) => {
      await held;
      await route.continue();
    });
    let navigations = 0;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations += 1;
    });
    await open(page, explorer, SITE_PAGE);
    const list = page.getByRole("main").getByRole("list", { name: top, exact: true });
    await expect(list.getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Folders of acme/site" })).toBeVisible();
    expect(explorer.github.requests).toEqual([]);

    // Its look: the repository on screen saves no rolling entry, so its three listings, each
    // unchanged and charged nothing.
    const looked = page.waitForResponse("**/api/refresh");
    release();
    expect(await (await looked).json()).toEqual({ changed: [], requests: 3, charged: 0 });
    expect(
      explorer.github.requests.map(({ path, status, charged }) => ({ path, status, charged })),
    ).toEqual([
      { path: listing("acme/site", "budget-history-rolling"), status: 304, charged: false },
      { path: listing("acme/site", "budget-history"), status: 304, charged: false },
      { path: listing("acme/site", "budget-results"), status: 304, charged: false },
    ]);
    await page.unroute("**/api/refresh");

    // Opened again when nothing is new: charged nothing.
    let mark = explorer.github.requests.length;
    const again = page.waitForResponse("**/api/refresh");
    await page.reload();
    await again;
    expect(explorer.github.since(mark).filter((request) => request.charged)).toEqual([]);
    expect(explorer.github.since(mark).length).toBe(3);

    // One new base commit, whose push saved its results alone: its listing, the commits it is
    // folded over (every page of them once, as none was held) and its one download, and the page
    // shows it in place.
    const lcp = list
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "lcp-ms", exact: true }) })
      .filter({ hasText: "pages/home" });
    await expect(lcp).toContainText("2026-01-09 07:10 UTC");
    const shown = navigations;
    explorer.github.advance(1);
    mark = explorer.github.requests.length;
    const found = page.waitForResponse("**/api/refresh");
    await page.getByRole("button", { name: "Look for newer results" }).click();
    expect((await (await found).json()).changed).toEqual(["acme/site"]);
    const commits = "/repos/acme/site/commits?sha=main&per_page=100";
    expect(charged(explorer, mark)).toEqual([
      { path: listing("acme/site", "budget-results"), status: 200 },
      { path: commits, status: 200 },
      { path: `${commits}&page=2`, status: 200 },
      { path: `${commits}&page=3`, status: 200 },
      { path: "/repos/acme/site/actions/artifacts/10400/zip", status: 302 },
    ]);
    await expect(lcp).toContainText("2026-01-09 08:10 UTC");
    expect(navigations).toBe(shown);

    // One whose pushes save rolling entries: one listing, and the newest entry's download.
    mark = explorer.github.requests.length;
    const rolled = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/refresh") &&
        (response.request().postData() ?? "").includes("acme/shop"),
    );
    await page.goto(`${explorer.url}/#/unit/acme%2Fshop`);
    expect(await (await rolled).json()).toEqual({
      changed: ["acme/shop"],
      requests: 2,
      charged: 2,
    });
    expect(charged(explorer, mark)).toEqual([
      { path: listing("acme/shop", "budget-history-rolling"), status: 200 },
      { path: "/repos/acme/shop/actions/artifacts/25201/zip", status: 302 },
    ]);
    await expect(
      page
        .getByRole("main")
        .getByRole("list", { name: "Top changes of acme/shop", exact: true })
        .getByRole("listitem")
        .first(),
    ).toContainText("2026-01-09 08:10 UTC");
  } finally {
    await explorer.close();
  }
});

test("a repository with more base pushes than the settings fold is unavailable, with why, whether they saved rolling entries or results alone, and another is shown as ever", async ({
  page,
}) => {
  const strict = ["--set", "checkpoints.every=1", "--set", "checkpoints.fold_limit=1"];
  const explorer = await Explorer.start("known", {
    args: strict,
    env: { ONEBUDGETSPEC_UI_QUIET_SECONDS: "0" },
  });
  try {
    explorer.github.advance(2);
    const looked = page.waitForResponse("**/api/refresh");
    await open(page, explorer);
    expect((await (await looked).json()).changed).toContain("acme/site");
    const nav = page.getByRole("navigation", { name: /navigation$/ });
    for (const past of [/^acme\/site/, /^acme\/shop/])
      await expect(nav.getByRole("link", { name: past })).toContainText("Unavailable");
    const regressions = page
      .getByRole("main")
      .getByRole("list", { name: "Open regressions", exact: true });
    await expect(regressions.getByText(/^acme\/docs/).first()).toBeVisible();
    await expect(regressions.getByText(/^acme\/site/)).toHaveCount(0);

    const why = { name: "Why the history of acme/site is unavailable" };
    await page.getByRole("main").getByRole("button", why).first().focus();
    const reason =
      /^5 base pushes were saved since its last full history, at [0-9a-f]{7} of .* UTC, more than the 1 read at most/;
    await expect(page.getByRole("tooltip")).toHaveText(reason);

    // Its own page and a budget of it say the same, and neither reads as empty.
    await nav.getByRole("link", { name: /^acme\/site/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme/site");
    await expect(page.getByRole("main").getByText("History unavailable")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/No budget|0 budgets/);
    await page.goto(
      `${explorer.url}/#/budget/acme%2Fsite/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`,
    );
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("lcp-ms");
    await page.getByRole("main").getByRole("button", why).focus();
    await expect(page.getByRole("tooltip")).toContainText("5 base commits");

    // Folded by the default settings, its newest push is shown.
    await explorer.restart({ args: [] });
    await open(page, explorer, SITE_PAGE);
    await expect(
      page.getByRole("main").getByRole("list", { name: top }).getByRole("listitem").first(),
    ).toBeVisible();
    await expect(page.getByRole("main").getByText("History unavailable")).toHaveCount(0);
  } finally {
    await explorer.close();
  }
});

test("a page left open for an hour sends nothing", async ({ page }) => {
  const explorer = await Explorer.start("known");
  try {
    await page.clock.install({ time: new Date(explorer.corpus.until) });
    const asked: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/")) asked.push(request.url());
    });
    const looked = page.waitForResponse("**/api/refresh");
    await page.goto(`${explorer.url}/`);
    await expect(
      page
        .getByRole("main")
        .getByRole("list", { name: "Open regressions" })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
    await looked;
    await expect(page.getByRole("button", { name: "Look for newer results" })).toBeEnabled();
    const before = { api: asked.length, github: explorer.github.requests.length };
    await page.clock.runFor(60 * 60 * 1000);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect({ api: asked.length, github: explorer.github.requests.length }).toEqual(before);
  } finally {
    await explorer.close();
  }
});

test("with the network refused the cached pages still work, and a failed look keeps them and says when they were last updated", async ({
  page,
}) => {
  const explorer = await Explorer.start("known");
  try {
    // A look on the first server fills in when each repository was last looked at.
    await fetch(`${explorer.url}/api/refresh`, { method: "POST", body: "{}" });
    const refused = explorer.github.url;
    await explorer.github.close();
    await explorer.restart({}, refused);

    await open(page, explorer);
    const regressions = page
      .getByRole("main")
      .getByRole("list", { name: "Open regressions", exact: true });
    await expect(regressions.getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(/acme\/(site|shop|docs)/);
    await expect(regressions.getByRole("listitem").first()).toBeVisible();

    await page.goto(`${explorer.url}/${SITE_PAGE}`);
    await expect(
      page
        .getByRole("main")
        .getByRole("list", { name: top, exact: true })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
    await expect(page.getByRole("main").getByText(/^refreshed \d{4}-\d{2}-\d{2}/)).toBeVisible();
    await expect(page.getByRole("alert")).toBeVisible();

    await page.goto(
      `${explorer.url}/#/budget/acme%2Fsite/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`,
    );
    // llmlint: ignore[e2e_uses_accessible_selectors] A drawn point has no role or name of its own; the library publishes this name for it.
    await expect(page.locator("[data-part=point]").first()).toBeAttached();
    await expect(page.getByText("◆ Suspected", { exact: true }).first()).toBeVisible();
  } finally {
    await explorer.close();
  }
});
