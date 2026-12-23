// The packed consumer's whole experience at phone width, by touch: the menu reaches the pages
// and their nested folders, search and labels narrow the list and the menu's folders, the
// whole page's top changes come before any folder is opened, one budget leads to its suspected
// commit's link, and nothing scrolls sideways.
import { expect, type Page, test } from "@playwright/test";
import { type Consumer, NOW, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function noSideways(page: Page) {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
}

const menu = (page: Page) => page.getByRole("navigation", { name: /navigation$/ });

test("by touch, the menu reaches a page's nested folders, filters narrow both, and a budget leads to its commit", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await page
    .context()
    .route("https://example.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "commit" }),
    );
  await page.goto(`${consumer.url}/explorer.html`);
  await expect(
    page
      .getByRole("main")
      .getByRole("list", { name: "Open regressions" })
      .locator("li.obs-row")
      .first(),
  ).toBeVisible();
  await noSideways(page);
  // The menu is closed until tapped.
  await expect(menu(page)).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(menu(page)).toBeVisible();
  await noSideways(page);
  await menu(page)
    .getByRole("link", { name: /docs page/ })
    .tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("docs page");
  // The whole page's top changes come first, before any folder is opened.
  const top = page.getByRole("main").getByRole("list", { name: "Top changes of docs page" });
  await expect(top.locator("li.obs-row").first()).toBeVisible();
  await expect(page.getByRole("main").getByRole("list", { name: /^Budgets in / })).toHaveCount(0);
  await noSideways(page);

  // Down the nested folders from the menu.
  await page.getByRole("button", { name: "Menu" }).tap();
  const tree = page.getByRole("navigation", { name: "Folders of docs page" });
  await tree.getByRole("button", { name: "Open guide" }).tap();
  await tree.getByRole("button", { name: "Open deep" }).tap();
  await expect(tree.locator("li.obs-tree-node[data-path='guide/deep']")).toBeVisible();
  await noSideways(page);
  await tree.getByRole("link", { name: /deep/ }).tap();
  const deep = page.getByRole("main").getByRole("list", { name: "Budgets in guide/deep" });
  await expect(deep.locator("li.obs-row").first()).toBeVisible();
  await noSideways(page);

  // A search and a label narrow the list and the menu's folders.
  await page.goto(`${consumer.url}/explorer.html#/unit/page%2Fdocs`);
  await expect(top.locator("li.obs-row").first()).toBeVisible();
  const allRows = await top.locator("li.obs-row").count();
  await page.getByRole("button", { name: "Menu" }).tap();
  const search = page.getByRole("searchbox", { name: "Search budgets" });
  await search.tap();
  await search.fill("ttfb");
  await search.press("Enter");
  await expect.poll(() => top.locator("li.obs-row").count()).toBe(1);
  await expect(top.locator("li.obs-row")).toHaveAttribute("data-id", "ttfb-ms");
  await expect(tree.locator("li.obs-tree-node")).toHaveCount(1);
  await expect(tree.locator("li.obs-tree-node .obs-tree-count")).toHaveText("1 budgets");
  await search.fill("");
  // The labels are read once a person reaches for the filter.
  await page.getByRole("combobox", { name: "Label" }).tap();
  await page.getByRole("combobox", { name: "Label" }).selectOption("size");
  await expect.poll(() => top.locator("li.obs-row").count()).toBeLessThan(allRows);
  const sized = await page.evaluate(async () => {
    const { source } = (
      window as unknown as {
        consumer: { source: { list: (q: unknown) => Promise<{ rows: { id: string }[] }> } };
      }
    ).consumer;
    return (await source.list({ unit: ["page/docs"], label: ["size"], limit: 1000 })).rows.map(
      (row) => row.id,
    );
  });
  expect(sized.length).toBeGreaterThan(0);
  await expect.poll(() => top.locator("li.obs-row").count()).toBe(Math.min(10, sized.length));
  for (const id of await top
    .locator("li.obs-row")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id")))) {
    expect(sized).toContain(id);
  }
  const sizedFolders = await tree.locator("li.obs-tree-node .obs-tree-count").allInnerTexts();
  expect(
    sizedFolders.reduce((sum, text) => sum + Number.parseInt(text, 10), 0),
  ).toBeLessThanOrEqual(sized.length);
  await noSideways(page);
  await page.getByRole("combobox", { name: "Label" }).selectOption("");

  // One budget, by tapping its collapsed row open, then its history and suspected commit.
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(menu(page)).toBeHidden();
  const row = top.locator('li[data-id="ttfb-ms"]');
  await expect(row).toBeVisible();
  const toggle = row.getByRole("button", { expanded: false });
  await expect(toggle).toContainText(/ttfb-ms−43\.1 ms \(−23%\) better · 10\.5σ/);
  await toggle.tap();
  await row.getByRole("link", { name: "Open history" }).tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ttfb-ms");
  await noSideways(page);
  const suspected = page.locator(".obs-suspected-row a.obs-commit-sha");
  await expect(suspected).toHaveText("134ed9a");
  const [popup] = await Promise.all([page.waitForEvent("popup"), suspected.tap()]);
  await popup.waitForLoadState();
  expect(popup.url()).toMatch(/\/commit\/134ed9a/);
});
