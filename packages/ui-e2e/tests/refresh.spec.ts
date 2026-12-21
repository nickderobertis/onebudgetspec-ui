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
const UNIT = `#/unit/${encodeURIComponent(SITE)}`;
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
