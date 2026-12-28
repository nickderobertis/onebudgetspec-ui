// The browser journeys over three repositories with known histories, saved by a GitHub stand-in
// behind the real `gh` and read by the built binary, as a person at a desktop uses them. Every
// expectation is the released `onebudgetspec`'s own answer over the same cache, or the API's.
import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { holdsChart, holdsWindow } from "../support/chart";
import { isChange, isStory, type Row } from "../support/documents";
import { Explorer, keys, open, present, scrolledRows, since } from "../support/journey";

// llmlint: ignore-file[e2e_uses_accessible_selectors] A person acts here by role and name; what stays a selector reads one figure out of a row, tile or folder that holds several, both layouts of a row being in the page at once, by the part names and budget keys the library publishes for it.
let explorer: Explorer;
test.beforeAll(async () => {
  explorer = await Explorer.start("known", { env: { ONEBUDGETSPEC_UI_QUIET_SECONDS: "0" } });
});
test.afterAll(async () => explorer.close());

const SITE = "acme/site";
const part = encodeURIComponent;

/** Answer every page on GitHub with a stand-in page, as following a commit's link reaches it. */
async function hostPages(context: BrowserContext): Promise<void> {
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>commit on GitHub</title>commit" }),
  );
}

/** Follow `link`, which opens its page on the host in a new tab; that page's address. */
async function follow(page: Page, link: Locator): Promise<string> {
  const [opened] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await opened.waitForLoadState();
  const url = opened.url();
  await opened.close();
  return url;
}

const nav = (page: Page) => page.getByRole("navigation", { name: /navigation$/ });
const main = (page: Page) => page.getByRole("main");

/** The command line's open regressions of the three repositories together, in its order. */
function openRegressions(from: string): Row[] {
  return explorer.listed([
    "history",
    "list",
    ...explorer.units(),
    "--state",
    "worse",
    "--since",
    from,
    "--limit",
    "1000",
  ]).rows;
}

test("the first screen shows every open regression of all three, ranked as the command line ranks them, and a suspected commit two clicks away", async ({
  page,
  context,
}) => {
  await hostPages(context);
  await open(page, explorer);
  const from = since(explorer.corpus.until);
  const expected = openRegressions(from);
  const list = main(page).getByRole("list", { name: "Open regressions", exact: true });
  await expect(list.getByRole("listitem").first()).toBeVisible();

  // Before any click: the count of Worse is the command line's count of open regressions.
  expect(new Set(expected.map((row) => row.unit))).toEqual(new Set(explorer.corpus.repositories));
  await expect(page.locator("[data-total=worse] .obs-tile-count")).toHaveText(
    String(expected.length),
  );
  await expect(
    main(page)
      .getByRole("region", { name: /^Open regressions/ })
      .locator(".obs-section-count"),
  ).toHaveText(String(expected.length));
  // More than one screen holds: those past it are counted already and come by scrolling.
  expect(expected.length).toBeGreaterThan(25);
  const firstScreen = await list.locator("li.obs-row").count();
  expect(firstScreen).toBeLessThan(expected.length);

  // Each row on the first screen names its repository and stands against its own normal range,
  // with its baseline and current values inline with its trend and its change in σ.
  for (const row of (await list.locator("li.obs-row").all()).slice(0, 8)) {
    const desktop = row.locator(".obs-row-desktop");
    await expect(desktop.locator(".obs-where")).toContainText(/^acme\/(site|shop|docs)/);
    await expect(desktop.locator(".obs-baseline-value")).toHaveText(/^\d/);
    await expect(desktop.locator(".obs-current-value")).toHaveText(/^\d/);
    await expect(desktop.locator(".obs-row-values").getByRole("img")).toHaveCount(1);
    await expect(desktop.locator(".obs-row-strip").getByRole("img")).toHaveCount(1);
    await expect(desktop.locator(".obs-change")).toHaveText(/^[+−][\d.,]+ \S+ \([+−][\d.]+%\)$/);
    await expect(desktop.locator(".obs-verdict")).toHaveText(/^Worse · \d+\.\dσ/);
  }

  // Scrolling reaches the rest: the rows reached are the command line's, in its order.
  const reached = await scrolledRows(page, "Open regressions");
  expect(keys(reached)).toEqual(keys(expected));

  // One opened before the dates shown is among them.
  const old = await Promise.all(
    expected.map(async (row) => {
      const story = await explorer.api(
        `budget?unit=${part(row.unit)}&file=${part(row.file)}&id=${part(row.id)}&since=${from}`,
        isStory,
      );
      const opened = story.regressions.find((each) => each.state === "open")?.opened_at ?? "";
      return { row, opened };
    }),
  );
  const before = old.filter(({ opened }) => opened < from);
  expect(before.map(({ row }) => row.id)).toContain("tbt-ms");

  // Improvements stand apart, in another list, and are counted nowhere as worse.
  const better = explorer.listed([
    "history",
    "list",
    ...explorer.units(),
    "--state",
    "better",
    "--since",
    from,
    "--limit",
    "1000",
  ]).rows;
  expect(better.length).toBeGreaterThan(0);
  for (const row of better) {
    expect(keys(reached)).not.toContain(keys([row])[0]);
  }

  // From the first screen, the largest regression's suspected commit opens on its host in a
  // click: its link is on the row.
  await page.evaluate(() => window.scrollTo(0, 0));
  const top = present(expected[0], "open regression");
  const commit = top.suspects?.commits[0];
  if (!commit?.url) throw new Error(`${top.id} has no suspected commit with a link`);
  const first = list.getByRole("listitem").first();
  await expect(first).toHaveAttribute("data-id", top.id);
  const url = await follow(
    page,
    first
      .locator(".obs-row-desktop .obs-row-suspect")
      .getByRole("link", { name: new RegExp(`^Commit ${commit.sha.slice(0, 7)}`) }),
  );
  expect(url).toBe(commit.url);
  expect(url).toMatch(/^https:\/\/github\.com\/acme\/\w+\/commit\/[0-9a-f]{40}$/);
});

/** Every folder the tree shows under its root, opened all the way down: each one's path and
 * count. */
async function wholeTree(page: Page, unitLabel: string): Promise<Map<string, number>> {
  const tree = page.getByRole("navigation", { name: `Folders of ${unitLabel}` });
  await expect(tree.locator("li.obs-tree-node").first()).toBeVisible();
  for (;;) {
    const closed = tree.getByRole("button", { name: /^Open / });
    if ((await closed.count()) === 0) break;
    const before = await tree.locator("li.obs-tree-node").count();
    await closed.first().click();
    await expect.poll(() => tree.locator("li.obs-tree-node").count()).toBeGreaterThan(before - 1);
    await expect(tree.getByText("Loading…")).toHaveCount(0);
  }
  const counts = new Map<string, number>();
  for (const node of await tree.locator("li.obs-tree-node[data-kind=folder]").all()) {
    const path = (await node.getAttribute("data-path")) ?? "";
    const count = await node.locator(":scope > .obs-tree-row .obs-tree-count").innerText();
    counts.set(path, Number.parseInt(count.replace(/,/g, ""), 10));
  }
  return counts;
}

/** Every folder under `unit` holding a budget that passes `filter`, and how many. */
function foldersHolding(unit: string, rows: Row[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.unit !== unit) continue;
    for (let depth = 1; depth <= row.path.length; depth++) {
      const folder = row.path.slice(0, depth).join("/");
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
  }
  return counts;
}

async function searchFor(page: Page, text: string): Promise<void> {
  const box = page.getByRole("searchbox", { name: "Search budgets" });
  await box.fill(text);
  await box.press("Enter");
}

async function chooseLabel(page: Page, label: string): Promise<void> {
  const select = page.getByRole("combobox", { name: "Label" });
  // The labels are read once a person reaches for the filter.
  await select.click();
  await expect(
    select.getByRole("option", { name: label || "All labels", exact: true }),
  ).toHaveCount(1);
  await select.selectOption(label);
}

test("from all repositories to one, narrowed by folder, search and label, sorted, to a budget, its steps and its suspected commit", async ({
  page,
  context,
}) => {
  await hostPages(context);
  await open(page, explorer);
  const from = since(explorer.corpus.until);
  await nav(page)
    .getByRole("link", { name: /acme\/site/ })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SITE);
  await expect(page).toHaveURL(/#\/unit\/acme%2Fsite$/);

  // A search, a label and both narrow the folder tree and the list together: only folders
  // holding a match remain, at every depth, and each one's count equals its rows.
  for (const [search, label] of [
    ["", ""],
    ["ms", ""],
    ["", "size"],
    ["ms", "lab"],
  ] as const) {
    await searchFor(page, search);
    await chooseLabel(page, label);
    const all = explorer.listed([
      "history",
      "list",
      "--unit",
      SITE,
      ...(search ? ["--search", search] : []),
      ...(label ? ["--label", label] : []),
      "--since",
      from,
      "--limit",
      "1000",
    ]).rows;
    const shown = await wholeTree(page, SITE);
    expect(Object.fromEntries(shown)).toEqual(Object.fromEntries(foldersHolding(SITE, all)));
    // Each folder's own list holds as many rows as its count.
    for (const [folder, count] of shown) {
      await page
        .getByRole("navigation", { name: `Folders of ${SITE}` })
        .locator(`li.obs-tree-node[data-path="${folder}"] > .obs-tree-row`)
        .getByRole("link")
        .click();
      await expect(page).toHaveURL(new RegExp(`#/unit/acme%2Fsite/${part(folder)}$`));
      const rows = await scrolledRows(page, `Budgets in ${folder}`).catch(async () => {
        await expect(main(page).getByText("No budget matches.")).toBeVisible();
        return [];
      });
      expect(
        rows.length,
        `${folder} with ${search || "no search"} and ${label || "no label"}`,
      ).toBe(count);
      for (const row of rows) expect(row.file.startsWith(`${folder}/`)).toBe(true);
    }
  }
  await searchFor(page, "");
  await chooseLabel(page, "");

  // The folder `pages`, then the sort changed to alphabetical.
  await page
    .getByRole("navigation", { name: `Folders of ${SITE}` })
    .locator('li.obs-tree-node[data-path="pages"] > .obs-tree-row')
    .getByRole("link")
    .click();
  const inPages = main(page).getByRole("list", { name: "Budgets in pages", exact: true });
  await expect(inPages.getByRole("listitem").first()).toBeVisible();
  const ranked = explorer.listed([
    "history",
    "list",
    "--unit",
    SITE,
    "--path",
    "pages",
    "--since",
    from,
    "--limit",
    "1000",
  ]).rows;
  expect(keys(await scrolledRows(page, "Budgets in pages"))).toEqual(keys(ranked));
  await page.getByRole("button", { name: "A–Z" }).first().click();
  const named = explorer.listed([
    "history",
    "list",
    "--unit",
    SITE,
    "--path",
    "pages",
    "--sort",
    "name",
    "--since",
    from,
    "--limit",
    "1000",
  ]).rows;
  await expect
    .poll(async () => keys(await scrolledRows(page, "Budgets in pages")))
    .toEqual(keys(named));
  await page.getByRole("button", { name: "Biggest change" }).first().click();

  // One budget: its steps and its suspected commit, which links to its page on the host.
  await inPages
    .locator("li.obs-row[data-id=lcp-ms][data-file='pages/home/budgets.yaml']")
    .getByRole("link", { name: "lcp-ms" })
    .click();
  await expect(page).toHaveURL(/#\/budget\/acme%2Fsite\/pages%2Fhome%2Fbudgets\.yaml\/lcp-ms$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("lcp-ms");
  const story = await explorer.api(
    `budget?unit=${part(SITE)}&file=${part("pages/home/budgets.yaml")}&id=lcp-ms&since=${from}`,
    isStory,
  );
  const steps = page.locator("details").filter({ hasText: "Baseline history" });
  await expect(steps.locator("summary .obs-count")).toHaveText(
    `${story.steps.length} ${story.steps.length === 1 ? "step" : "steps"}`,
  );
  const suspect = story.row.suspects?.commits[0];
  if (!suspect?.url) throw new Error("lcp-ms has no suspected commit with a link");
  const suspected = page.locator(".obs-suspected-row");
  await expect(suspected).toContainText("Suspected");
  expect(
    await follow(
      page,
      suspected.getByRole("link", { name: new RegExp(`^Commit ${suspect.sha.slice(0, 7)}`) }),
    ),
  ).toBe(suspect.url);
});

test("other dates change the badges, totals, lists and charts together, and a folder's number equals its list filtered to Worse", async ({
  page,
}) => {
  await open(page, explorer);
  const worse = page.locator("[data-total=worse] .obs-tile-count");
  await expect(worse).toHaveText(/\d/);
  const badgeOf = (unit: string) =>
    nav(page)
      .getByRole("link", { name: new RegExp(unit.replace("/", "\\/")) })
      .locator(".obs-worse-badge .obs-count");

  for (const days of ["1", "30", "7"]) {
    await page.getByRole("combobox", { name: "Window" }).selectOption(days);
    const from = since(explorer.corpus.until, Number(days));
    const listed = explorer.listed([
      "history",
      "list",
      ...explorer.units(),
      "--since",
      from,
      "--limit",
      "1",
    ]);
    // The totals, then each repository's badge: its list filtered to Worse.
    for (const state of ["worse", "better", "fixed", "normal"]) {
      await expect(page.locator(`[data-total=${state}] .obs-tile-count`)).toHaveText(
        String(listed.totals[state]),
      );
    }
    for (const unit of listed.units) {
      const count = unit.totals.worse ?? 0;
      if (count === 0) await expect(badgeOf(unit.unit)).toHaveCount(0);
      else await expect(badgeOf(unit.unit)).toHaveText(String(count));
    }
    // The list shows the window's rows, in its order.
    const top = explorer.listed([
      "history",
      "list",
      ...explorer.units(),
      "--state",
      "worse",
      "--since",
      from,
      "--limit",
      "1",
    ]).rows[0];
    await expect(
      main(page)
        .getByRole("list", { name: "Open regressions", exact: true })
        .getByRole("listitem")
        .first(),
    ).toHaveAttribute("data-id", present(top, "open regression").id);
  }

  // A folder's number equals its list filtered to Worse.
  await nav(page)
    .getByRole("link", { name: /acme\/site/ })
    .click();
  const tree = page.getByRole("navigation", { name: `Folders of ${SITE}` });
  const pagesNode = tree.locator('li.obs-tree-node[data-path="pages"] > .obs-tree-row');
  const folderWorse = explorer.listed([
    "history",
    "list",
    "--unit",
    SITE,
    "--path",
    "pages",
    "--state",
    "worse",
    "--since",
    since(explorer.corpus.until),
    "--limit",
    "1000",
  ]).rows.length;
  await expect(pagesNode.locator(".obs-worse-badge .obs-count")).toHaveText(String(folderWorse));

  // A budget's chart is drawn over the dates picked: more of them hold more measurements.
  const file = "shared/budgets.yaml";
  await open(page, explorer, `#/budget/${part(SITE)}/${part(file)}/build-seconds`);
  const measured: number[] = [];
  for (const days of ["1", "7", "30"]) {
    await page.getByRole("combobox", { name: "Window" }).selectOption(days);
    const story = await explorer.api(
      `budget?unit=${part(SITE)}&file=${part(file)}&id=build-seconds&since=${since(explorer.corpus.until, Number(days))}`,
      isStory,
    );
    await expect(() => holdsWindow(page, story)).toPass({ timeout: 10_000 });
    measured.push(story.points.length);
  }
  expect(measured).toEqual([...new Set(measured)].sort((a, b) => a - b));
});

test("an open regression older than the dates stays flagged until a fix lands and is measured, then reads fixed", async ({
  page,
}) => {
  // Its own explorer, since the fix it looks for stays in its cache.
  const fixing = await Explorer.start("known", { env: { ONEBUDGETSPEC_UI_QUIET_SECONDS: "0" } });
  try {
    await open(
      page,
      fixing,
      `#/budget/${part(SITE)}/${part("pages/home/hero/budgets.yaml")}/tbt-ms`,
    );
    await page.getByRole("combobox", { name: "Window" }).selectOption("1");
    const badge = nav(page)
      .getByRole("link", { name: /acme\/site/ })
      .locator(".obs-worse-badge .obs-count");
    await expect(page.locator(".obs-budget-facts")).toContainText("Worse");
    const story = await fixing.api(
      `budget?unit=${part(SITE)}&file=${part("pages/home/hero/budgets.yaml")}&id=tbt-ms&since=${since(fixing.corpus.until, 1)}`,
      isStory,
    );
    const opened = story.regressions.find((regression) => regression.state === "open");
    expect(Date.parse(opened?.opened_at ?? "")).toBeLessThan(
      Date.parse(since(fixing.corpus.until, 1)),
    );
    const flagged = Number.parseInt(await badge.innerText(), 10);

    // The fix lands and is measured over four commits; once looked for, it reads fixed.
    fixing.github.advance(2);
    await page.getByRole("button", { name: "Look for newer results" }).click();
    await expect(page.locator(".obs-budget-facts")).toContainText("Fixed");
    await expect(
      page.getByRole("list", { name: "Regressions" }).locator("li").first(),
    ).toContainText("Fixed");
    await expect.poll(async () => Number.parseInt(await badge.innerText(), 10)).toBe(flagged - 1);
  } finally {
    await fixing.close();
  }
});

test("one budget's page draws its values, its steps with their expected ranges, its limit as it changed and its suspected commit where its document puts them", async ({
  page,
}) => {
  const file = "shared/budgets.yaml";
  await open(page, explorer, `#/budget/${part(SITE)}/${part(file)}/build-seconds`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("build-seconds");
  const story = await explorer.api(
    `budget?unit=${part(SITE)}&file=${part(file)}&id=build-seconds&since=${since(explorer.corpus.until)}`,
    isStory,
  );
  await holdsChart(page, story);
});

test("a change that worsened a lower-is-better and a higher-is-better budget is served and drawn on the worse side of both", async ({
  page,
}) => {
  const home = "pages/home/budgets.yaml";
  const story = await explorer.api(
    `budget?unit=${part(SITE)}&file=${part(home)}&id=inp-ms&since=${since(explorer.corpus.until)}`,
    isStory,
  );
  const newest = present(story.points.at(-1)?.commit, "newest measured commit").sha;
  // A change's document states no schema version, so it is not read as the versioned ones are.
  const answer = await page.request.get(
    `${explorer.url}/api/change?unit=${part(SITE)}&ref=${part("pull/9")}&commit=${newest}&state=worse`,
  );
  const change: unknown = await answer.json();
  if (!isChange(change)) throw new Error(`/change answered ${JSON.stringify(change)}`);
  for (const [id, direction] of [
    ["inp-ms", "max"],
    ["cache-hit-percent", "min"],
  ] as const) {
    const row = present(
      change.rows.find((each) => each.id === id),
      `worse ${id} in the change`,
    );
    expect(row.direction).toBe(direction);
    expect(row.position, `${id} in the change`).toBeGreaterThan(1);

    await open(page, explorer, `#/budget/${part(SITE)}/${part(home)}/${id}`);
    const strip = main(page).getByRole("img", { name: /toward worse from its baseline/ });
    await expect(strip).toHaveCount(1);
    // Worse is to the right of the baseline whatever the direction, well past the dot's radius.
    const centre = async (mark: string) => {
      const box = present(await strip.locator(`[data-part=${mark}]`).boundingBox(), mark);
      return box.x + box.width / 2;
    };
    expect((await centre("value")) - (await centre("baseline")), id).toBeGreaterThan(8);
  }
});

test("from the overview to a budget's chart, a point leads to its commit on the host, and a percentage chosen there redraws the range there and in the lists", async ({
  page,
  context,
}) => {
  await hostPages(context);
  await open(page, explorer);
  const list = main(page).getByRole("list", { name: "Open regressions", exact: true });
  const top = list.getByRole("listitem").first();
  await expect(top).toBeVisible();
  const strip = () => top.getByRole("img", { name: /Expected range/ }).first();
  const recorded = await strip().getAttribute("aria-label");
  const row = present(openRegressions(since(explorer.corpus.until))[0], "open regression");
  await top.getByRole("link", { name: row.id }).first().click();
  const story = await explorer.api(
    `budget?unit=${part(row.unit)}&file=${part(row.file)}&id=${part(row.id)}&since=${since(explorer.corpus.until)}`,
    isStory,
  );

  const chart = page.getByRole("figure");
  const at = Math.floor(story.points.length / 2);
  const { commit, measured_at } = present(story.points[at], "measurement");
  const dot = present(
    (await chart.locator(`[data-part=point][data-at="${measured_at}"] circle`).boundingBox()) ??
      undefined,
    "its dot",
  );
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  const popover = chart.getByRole("dialog", { name: `Commit ${commit?.sha.slice(0, 7)}` });
  expect(await follow(page, popover.getByRole("link").first())).toMatch(
    new RegExp(`^https://github\\.com/acme/\\w+/commit/${commit?.sha}$`),
  );
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  const ranges = page.getByRole("list", { name: "Baseline steps" });
  const before = await ranges.innerText();
  const verdict = await page.locator(".obs-budget-facts").innerText();
  await chart.getByRole("combobox", { name: "Expected range" }).selectOption("80%");
  await expect(ranges).not.toHaveText(before);
  expect(await page.locator(".obs-budget-facts").innerText()).toBe(verdict);
  await nav(page)
    .getByRole("link", { name: /^All repositories/ })
    .click();
  await expect(top).toHaveAttribute("data-id", row.id);
  expect(await strip().getAttribute("aria-label")).not.toBe(recorded);
});
