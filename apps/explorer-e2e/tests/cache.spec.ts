// Cached first, then newer: the explorer shows what a cache another program filled holds with
// no remote request, then looks for newer results; a look that finds nothing is charged
// nothing, one new base commit costs one listing and one download and shows without a reload,
// an hour left open sends nothing, and with the network refused the cached pages still work.
// What GitHub would charge is counted where the stand-in behind the real `gh` receives it.
import { expect, test } from "@playwright/test";
import { Explorer, open } from "../support/journey";

const SITE_PAGE = "#/unit/acme%2Fsite";
const top = "Top changes of acme/site";

test("a filled cache shows with no remote request, a look with nothing new is charged nothing, and one new base commit is one listing and one download, shown without a reload", async ({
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
    await expect(list.locator("li.obs-row").first()).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Folders of acme/site" })).toBeVisible();
    expect(explorer.github.requests).toEqual([]);

    // Its look: one listing of the repository on screen, unchanged, and charged nothing.
    const looked = page.waitForResponse("**/api/refresh");
    release();
    expect(await (await looked).json()).toEqual({ changed: [], requests: 1, charged: 0 });
    expect(
      explorer.github.requests.map(({ path, status, charged }) => ({ path, status, charged })),
    ).toEqual([
      {
        path: "/repos/acme/site/actions/artifacts?name=budget-history&per_page=100",
        status: 304,
        charged: false,
      },
    ]);
    await page.unroute("**/api/refresh");

    // Opened again when nothing is new: charged nothing.
    let mark = explorer.github.requests.length;
    const again = page.waitForResponse("**/api/refresh");
    await page.reload();
    await again;
    expect(explorer.github.since(mark).filter((request) => request.charged)).toEqual([]);
    expect(explorer.github.since(mark).length).toBe(1);

    // One new base commit: one listing and one download, and the page shows it in place.
    const lcp = list.locator("li.obs-row[data-id=lcp-ms][data-file='pages/home/budgets.yaml']");
    await expect(lcp.locator(".obs-row-desktop .obs-time")).toHaveText("2026-01-09 07:10 UTC");
    const shown = navigations;
    explorer.github.advance(1);
    mark = explorer.github.requests.length;
    const found = page.waitForResponse("**/api/refresh");
    await page.getByRole("button", { name: "Look for newer results" }).click();
    expect(await (await found).json()).toEqual({ changed: ["acme/site"], requests: 2, charged: 2 });
    const charged = explorer.github.since(mark).filter((request) => request.charged);
    expect(charged.map(({ path, status }) => ({ path, status }))).toEqual([
      { path: "/repos/acme/site/actions/artifacts?name=budget-history&per_page=100", status: 200 },
      { path: "/repos/acme/site/actions/artifacts/1002/zip", status: 302 },
    ]);
    await expect(lcp.locator(".obs-row-desktop .obs-time")).toHaveText("2026-01-09 08:10 UTC");
    expect(navigations).toBe(shown);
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
        .locator("li.obs-row")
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
    await expect(regressions.locator("li.obs-row").first()).toBeVisible();
    await expect(page.locator(".obs-refresh .obs-error")).toContainText(/acme\/(site|shop|docs)/);
    await expect(regressions.locator("li.obs-row").first()).toBeVisible();

    await page.goto(`${explorer.url}/${SITE_PAGE}`);
    await expect(
      page
        .getByRole("main")
        .getByRole("list", { name: top, exact: true })
        .locator("li.obs-row")
        .first(),
    ).toBeVisible();
    await expect(page.locator(".obs-unit-facts")).toContainText(/refreshed \d{4}-\d{2}-\d{2}/);
    await expect(page.locator(".obs-refresh .obs-error")).toBeVisible();

    await page.goto(
      `${explorer.url}/#/budget/acme%2Fsite/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`,
    );
    await expect(page.locator("[data-part=point]").first()).toBeAttached();
    await expect(page.locator(".obs-suspected-row")).toContainText("Suspected");
  } finally {
    await explorer.close();
  }
});
