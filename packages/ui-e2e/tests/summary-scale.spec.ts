// A page of dimension summaries over a large static export: 2,870 budgets of 380 pages in six
// dimensions. It asks for the export's index alone, once, and ranks every page of each
// dimension from it. The time until all of them are drawn is recorded, with its parts, to
// telemetry/summary-scale.json, which budgets/summary-ready.mjs reads; nothing here judges it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { formatValue } from "../../ui/src/shared/format";
import { PROJECT } from "../support/consumer";
import { summaryItems } from "../support/dimensions";
import { BUDGETS, PAGES, writeScaleExport } from "../support/scale";
import { type Consumer, NOW, serveConsumer } from "../support/serve";

const TELEMETRY = join(PROJECT, "telemetry", "summary-scale.json");
/** Each dimension's median and worst pages, by the figure `support/scale.ts` gives each page. */
const DRAWN = [
  { name: "Largest paint", unit: "ms", median: 2152.5, worst: [3100, 3095, 3090] },
  { name: "Interaction delay", unit: "ms", median: 230.5, worst: [420, 419, 418] },
  { name: "Smoothness", unit: "fps", median: 39.05, worst: [20.1, 20.2, 20.3], first: true },
  { name: "Download size", unit: "kib", median: 471, worst: [850, 848, 846] },
  { name: "Calls", unit: "requests", median: 200.5, worst: [390, 389, 388] },
  { name: "Script time", unit: "ms", median: 871.5, worst: [1440, 1437, 1434] },
] as const;

declare global {
  interface Window {
    /** When every dimension was drawn, in milliseconds since the page was asked for. */
    summariesDrawnAt?: number;
  }
}

let consumer: Consumer;
let exported: string;
test.beforeAll(async () => {
  exported = mkdtempSync(join(tmpdir(), "obs-ui-scale-"));
  writeScaleExport(exported);
  consumer = await serveConsumer({ exported });
});
test.afterAll(async () => {
  await consumer.close();
  rmSync(exported, { recursive: true, force: true });
});

test("a page of summaries over 2,870 budgets reads the index alone, once, and ranks every page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/export/") || pathname.startsWith("/api/")) asked.push(pathname);
  });
  // Playwright's clock would stop the timings read below, so only `Date.now` is held.
  await page.addInitScript((now) => {
    Date.now = () => now;
    // llmlint: ignore-block[e2e_uses_accessible_selectors] A frame's own check reads the document with selectors, having no roles to ask; what it finds is asserted by role below.
    const check = () => {
      const summaries = [...document.querySelectorAll('ul[aria-label="Dimensions"] > li')];
      const drawn = summaries.every(
        (summary) =>
          summary.getBoundingClientRect().height > 0 && summary.querySelectorAll("li").length === 3,
      );
      if (summaries.length === 6 && drawn) window.summariesDrawnAt = performance.now();
      else requestAnimationFrame(check);
    };
    // llmlint: ignore-end[e2e_uses_accessible_selectors]
    requestAnimationFrame(check);
  }, NOW.getTime());

  await page.goto(`${consumer.url}/dimensions.html?view=summaries`);
  await page.waitForFunction(() => window.summariesDrawnAt !== undefined);
  const summaries = summaryItems(page);
  const text = async (at: number) =>
    (await summaries.nth(at).innerText()).replace(/\s+/g, " ").trim();
  await expect(summaries).toHaveCount(DRAWN.length);
  for (const [at, { name, unit, median, worst, ...low }] of DRAWN.entries()) {
    // The highest pages are the worst, but where a lower figure is.
    const pages = "first" in low ? ["p-001", "p-002", "p-003"] : ["p-380", "p-379", "p-378"];
    const ranked = worst.map(
      (value, place) => `${pages[place]} page Over limit ${formatValue(value, unit)}`,
    );
    expect(await text(at)).toBe(
      [name, "Median", formatValue(median, unit), "of 380 pages", ...ranked].join(" "),
    );
  }
  expect(asked).toEqual(["/export/index.json"]);

  const timed = await page.evaluate(() => {
    const drawnAt = window.summariesDrawnAt ?? 0;
    const received = [
      ...performance.getEntriesByType("navigation"),
      ...performance.getEntriesByType("resource"),
    ].filter(
      (entry): entry is PerformanceResourceTiming =>
        entry instanceof PerformanceResourceTiming && entry.startTime <= drawnAt,
    );
    const index = received.find((entry) => entry.name.endsWith("/export/index.json"));
    if (!index) throw new Error("the page has no timing of the index it read");
    return {
      ready_seconds: Math.round(drawnAt) / 1000,
      requests: received.length,
      bytes: received.reduce((sum, entry) => sum + entry.transferSize, 0),
      index_bytes: index.encodedBodySize,
      index_ms: Math.round(index.responseEnd - index.startTime),
      draw_ms: Math.round(drawnAt - index.responseEnd),
    };
  });
  mkdirSync(dirname(TELEMETRY), { recursive: true });
  writeFileSync(
    TELEMETRY,
    `${JSON.stringify(
      {
        measured_at: new Date().toISOString(),
        workload: `one browser tab at 1440x900 with an empty cache over a static export on loopback: ${BUDGETS} budgets in ${PAGES} units and 6 dimensions, 200 commits each`,
        ...timed,
      },
      null,
      2,
    )}\n`,
  );
});
