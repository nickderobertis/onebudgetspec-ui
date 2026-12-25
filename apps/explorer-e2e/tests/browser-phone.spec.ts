// The browser journeys a phone can do, at phone width and by touch, over the same known
// histories: a collapsed row says what changed until it is tapped, and the menu, the folders,
// the filters, a budget and its suspected commit are all a few taps away.
import { expect, type Page, test } from "@playwright/test";
import { isStory } from "../support/documents";
import { Explorer, keys, open, present, scrolledRows, since } from "../support/journey";

// llmlint: ignore-file[e2e_uses_accessible_selectors] A person taps here by role and name; what stays a selector tells a row's collapsed line from its opened detail and from the desktop layout, all in the page at once, by the part names and budget keys the library publishes for it.
let explorer: Explorer;
test.beforeAll(async () => {
  explorer = await Explorer.start("known");
});
test.afterAll(async () => explorer.close());

const SITE = "acme/site";

async function noSideways(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
  ).toBe(false);
}

test("at phone width every open regression is listed collapsed to its name and its change, and opens on a tap", async ({
  page,
  context,
}) => {
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "commit" }),
  );
  await open(page, explorer);
  const from = since(explorer.corpus.until);
  const expected = explorer.listed([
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
  const list = page.getByRole("main").getByRole("list", { name: "Open regressions", exact: true });
  const first = list.getByRole("listitem").first();
  await expect(first).toBeVisible();
  await noSideways(page);
  // Collapsed: the name, then how much it changed, absolute and relative, its verdict and σ.
  await expect(first.locator(".obs-row-desktop")).toBeHidden();
  for (const row of (await list.locator("li.obs-row").all()).slice(0, 6)) {
    await expect(row.locator(".obs-row-phone .obs-name")).toHaveText(/\S/);
    await expect(row.locator(".obs-row-summary")).toHaveText(
      /^[+−][\d.,]+ \S+ \([+−][\d.]+%\) worse · \d+\.\dσ$/,
    );
    await expect(row.locator(".obs-row-detail")).toBeHidden();
  }
  expect(keys(await scrolledRows(page, "Open regressions"))).toEqual(keys(expected));

  // A tap opens one: its values, its trend, where it is and its suspected commit.
  await page.evaluate(() => window.scrollTo(0, 0));
  const top = present(expected[0], "open regression");
  const toggle = first.getByRole("button");
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const detail = first.locator(".obs-row-detail");
  await expect(detail).toBeVisible();
  await expect(detail.locator(".obs-row-values-phone")).toHaveText(/^\S+ → \S+/);
  await expect(detail).toContainText(top.path.join("/"));
  const commit = top.suspects?.commits[0];
  if (!commit?.url) throw new Error(`${top.id} has no suspected commit with a link`);
  const [opened] = await Promise.all([
    page.waitForEvent("popup"),
    detail.getByRole("link", { name: new RegExp(`^Commit ${commit.sha.slice(0, 7)}`) }).tap(),
  ]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe(commit.url);
  await opened.close();
});

test("by touch, the menu reaches one repository's folders, the filters narrow the tree and the list together, and a budget leads to its commit", async ({
  page,
  context,
}) => {
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "commit" }),
  );
  await open(page, explorer);
  const from = since(explorer.corpus.until);
  const menu = page.getByRole("navigation", { name: /navigation$/ });
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(menu).toBeVisible();
  await noSideways(page);
  await menu.getByRole("link", { name: /acme\/site/ }).tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SITE);

  // Search and label, from the menu, narrow the folders and the list together.
  await page.getByRole("button", { name: "Menu" }).tap();
  const box = page.getByRole("searchbox", { name: "Search budgets" });
  await box.tap();
  await box.fill("ms");
  await box.press("Enter");
  const label = page.getByRole("combobox", { name: "Label" });
  await label.tap();
  await expect(label.getByRole("option", { name: "lab", exact: true })).toHaveCount(1);
  await label.selectOption("lab");
  const rows = explorer.listed([
    "history",
    "list",
    "--unit",
    SITE,
    "--search",
    "ms",
    "--label",
    "lab",
    "--since",
    from,
    "--limit",
    "1000",
  ]).rows;
  const tree = page.getByRole("navigation", { name: `Folders of ${SITE}` });
  await expect(tree.locator("li.obs-tree-node")).toHaveCount(1);
  await expect(tree.locator("li.obs-tree-node[data-path=pages] .obs-tree-count")).toHaveText(
    `${rows.filter((row) => row.path[0] === "pages").length} budgets`,
  );
  await tree.locator("li.obs-tree-node[data-path=pages] > .obs-tree-row").getByRole("link").tap();
  await expect(page).toHaveURL(/#\/unit\/acme%2Fsite\/pages$/);
  await expect(menu).toBeHidden();
  const inPages = await scrolledRows(page, "Budgets in pages");
  expect(new Set(keys(inPages))).toEqual(
    new Set(keys(rows.filter((row) => row.path[0] === "pages"))),
  );
  await noSideways(page);

  // One budget, by tapping its collapsed row open, then its page, its steps and its commit.
  const lcp = page
    .getByRole("main")
    .getByRole("list", { name: "Budgets in pages", exact: true })
    .locator("li.obs-row[data-id=lcp-ms][data-file='pages/home/budgets.yaml']");
  await lcp.getByRole("button").tap();
  await expect(lcp.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  await lcp
    .locator(".obs-row-detail")
    .getByRole("link", { name: /history|lcp-ms/i })
    .first()
    .tap();
  await expect(page).toHaveURL(/#\/budget\/acme%2Fsite\/pages%2Fhome%2Fbudgets\.yaml\/lcp-ms$/);
  await expect(page.locator(".obs-budget-change")).toHaveText(/^[+−][\d.,]+ ms \([+−][\d.]+%\)$/);
  await noSideways(page);
  const steps = page.locator("details").filter({ hasText: "Baseline history" });
  await steps.locator("summary").tap();
  await expect(steps.locator("li").first()).toBeVisible();
  const story = await explorer.api(
    `budget?unit=${encodeURIComponent(SITE)}&file=${encodeURIComponent("pages/home/budgets.yaml")}&id=lcp-ms&since=${from}`,
    isStory,
  );
  const commit = story.row.suspects?.commits[0];
  if (!commit?.url) throw new Error("lcp-ms has no suspected commit with a link");
  const [opened] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .locator(".obs-suspected-row")
      .getByRole("link", { name: new RegExp(`^Commit ${commit.sha.slice(0, 7)}`) })
      .tap(),
  ]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe(commit.url);
});
