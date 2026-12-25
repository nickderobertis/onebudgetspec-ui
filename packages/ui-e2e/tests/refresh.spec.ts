// Newer results over the live source, with no refresh code in the consumer: what the server
// holds shows at once; a later result shows without a reload when a page opens, when a person
// returns more than ten minutes after the last look and when they ask; only the units that
// changed are read again; between looks the page sends nothing. With `autoRefresh={false}`,
// only a person's request and the consumer's own `useBudgetRefresh().refresh` look.
import { expect, type Page, test } from "@playwright/test";
import { type Consumer, SHOP, SITE, serveConsumer } from "../support/serve";

/** Late enough that both later results fall inside the page's window. */
const LATER_NOW = new Date("2026-01-09T09:00:00Z");
const BUDGET = `#/budget/${encodeURIComponent(SITE)}/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`;
/** When lcp-ms was last measured as the fixture first holds it, and after each later result. */
const HELD = "2026-01-09 05:10 UTC";
const LATER_1 = "2026-01-09 06:10 UTC";
const LATER_2 = "2026-01-09 07:10 UTC";

let consumer: Consumer;
test.beforeEach(async () => {
  consumer = await serveConsumer();
});
test.afterEach(async () => consumer.close());

async function open(page: Page, path: string) {
  await page.clock.install({ time: LATER_NOW });
  await page.goto(`${consumer.url}/${path}`);
  // A reload would lose this; every later result must arrive without one.
  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });
}

const refreshes = () => consumer.served.log.filter((entry) => entry.route === "refresh");
const facts = (page: Page) => page.locator(".obs-budget-facts");
const settled = async (page: Page) => {
  await expect(page.locator(".obs-loading")).toHaveCount(0);
  await page.waitForTimeout(300);
};

async function stillKept(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
}

/** Every request after `from` that names units names only `units`. */
function readOnly(from: number, units: string[]) {
  const named = consumer.served.log
    .slice(from)
    .filter((entry) => entry.method === "GET" && entry.params.unit);
  expect(named.length).toBeGreaterThan(0);
  for (const entry of named)
    for (const unit of entry.params.unit ?? []) expect(units).toContain(unit);
}

test("a page shows what the server holds, then a later result once another page opens, reading only that unit", async ({
  page,
}) => {
  await open(page, `live.html${BUDGET}`);
  await expect(facts(page)).toContainText(HELD);
  // Opening the page looked once, for the unit on screen, and found nothing new.
  await expect.poll(() => refreshes().length).toBe(1);
  await expect(page.locator(".obs-last-look")).toHaveText(/^Last looked 2026-01-09 09:0\d UTC$/);
  await settled(page);
  // Between looks the page sends nothing, however long it stays open.
  const quiet = consumer.served.log.length;
  await page.clock.fastForward("30:00");
  await page.waitForTimeout(500);
  expect(consumer.served.log.length).toBe(quiet);

  consumer.history.later(1);
  const before = consumer.served.log.length;
  await page.getByRole("link", { name: "acme/site" }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme/site");
  const top = page.getByRole("main").getByRole("list", { name: "Top changes of acme/site" });
  await expect(top.locator('li[data-id="lcp-ms"]')).toContainText(LATER_1);
  await stillKept(page);
  readOnly(before, [SITE]);
  expect(consumer.served.log.slice(before).some((entry) => entry.params.unit?.includes(SHOP))).toBe(
    false,
  );
});

test("a person returning more than ten minutes after the last look sees a later result", async ({
  page,
}) => {
  await open(page, `live.html${BUDGET}`);
  await expect(facts(page)).toContainText(HELD);
  await expect.poll(() => refreshes().length).toBe(1);
  await settled(page);
  consumer.history.later(1);
  // Back after five minutes: too soon to look again.
  await page.clock.fastForward("05:00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(500);
  expect(refreshes().length).toBe(1);
  await expect(facts(page)).toContainText(HELD);
  // Back after eleven: it looks, for the unit on screen, and shows the later result.
  const before = consumer.served.log.length;
  await page.clock.fastForward("06:00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => refreshes().length).toBe(2);
  await expect(facts(page)).toContainText(LATER_1);
  await stillKept(page);
  readOnly(before, [SITE]);
});

test("a person asking sees a later result, and the time of the last look", async ({ page }) => {
  await open(page, `live.html${BUDGET}`);
  await expect(facts(page)).toContainText(HELD);
  await expect.poll(() => refreshes().length).toBe(1);
  await settled(page);
  consumer.history.later(1);
  await page.clock.fastForward("02:00");
  await page.getByRole("button", { name: "Look for newer results" }).click();
  await expect(facts(page)).toContainText(LATER_1);
  await expect(page.locator(".obs-last-look")).toHaveText(/^Last looked 2026-01-09 09:0[2-3] UTC$/);
  await stillKept(page);
});

test("with autoRefresh off, nothing looks on its own; asking does, and so does the consumer's own button", async ({
  page,
}) => {
  await open(page, `live.html?manual${BUDGET}`);
  await expect(facts(page)).toContainText(HELD);
  await settled(page);
  consumer.history.later(1);
  // Opening another page and coming back after more than ten minutes send no refresh.
  await page.getByRole("link", { name: "acme/site" }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme/site");
  await page.goBack();
  await page.clock.fastForward("11:00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(500);
  expect(refreshes()).toEqual([]);
  await expect(facts(page)).toContainText(HELD);
  await expect(page.locator(".obs-last-look")).toHaveText("Not looked yet");
  // Asking on the page shows it without a reload.
  await page.getByRole("button", { name: "Look for newer results" }).click();
  await expect(facts(page)).toContainText(LATER_1);
  expect(refreshes().length).toBe(1);
  // Another later result, shown by the consumer's own button calling refresh.
  consumer.history.later(2);
  await page.getByRole("button", { name: "Consumer refresh" }).click();
  await expect(facts(page)).toContainText(LATER_2);
  expect(refreshes().length).toBe(2);
  await stillKept(page);
});

test("a list read to its end stays while its newer results are read, says when they cannot be, and reads them again as the reader returns to its end", async ({
  page,
}) => {
  await open(page, `live.html#/unit/${encodeURIComponent(SITE)}`);
  const list = page.locator(".obs-budget-list").filter({
    has: page.getByRole("list", { name: "Top changes of acme/site" }),
  });
  const rows = list.locator("li.obs-row");
  const more = list.getByRole("button", { name: "Show more" });
  const drawn = () =>
    rows.evaluateAll((all) =>
      all.map((row) => `${row.getAttribute("data-file")} ${row.getAttribute("data-id")}`),
    );
  await expect(rows).toHaveCount(10);
  await settled(page);

  // The reader reaches the first page's end while newer results are awaited: the rows stay, and
  // the list reads on once they come, though as many rows took their place.
  consumer.history.later(1);
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const topChanges = /\/api\/list\?.*limit=10(&|$)/;
  await page.route(topChanges, async (route) => {
    await held;
    await route.continue();
  });
  const awaited = page.waitForRequest(topChanges);
  await page.getByRole("button", { name: "Look for newer results" }).click();
  await awaited;
  await expect(rows).toHaveCount(10);
  await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(10);
  answer();
  await expect.poll(() => rows.count()).toBeGreaterThan(10);
  await page.unroute(topChanges);

  while ((await more.count()) > 0) {
    await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await settled(page);
  }
  const whole = await drawn();
  expect(new Set(whole).size).toBe(whole.length);
  await expect(list.locator('li[data-id="lcp-ms"]')).toContainText(LATER_1);

  // Newer results that cannot be read leave every row, with why, and a way to read them again.
  consumer.history.later(2);
  await page.route(topChanges, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "the list broke" } }),
    }),
  );
  await page.getByRole("button", { name: "Look for newer results" }).click();
  await expect(list.getByRole("alert")).toContainText("the list broke");
  expect(await drawn()).toEqual(whole);
  await page.unroute(topChanges);
  // Coming back to the list's end asks again, and so does the button there.
  await expect(more).toBeVisible();
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await expect(list.locator('li[data-id="lcp-ms"]')).toContainText(LATER_2, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(list.getByRole("alert")).toHaveCount(0);
  while ((await more.count()) > 0) {
    await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await settled(page);
  }
  const again = await drawn();
  expect(new Set(again).size).toBe(again.length);
  expect([...again].sort()).toEqual([...whole].sort());
  await stillKept(page);
});
