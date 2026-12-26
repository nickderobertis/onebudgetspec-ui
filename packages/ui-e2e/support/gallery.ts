// What the browser journeys share: opening the gallery page at the journeys' time, the
// export's own documents, and handing a page real documents with a field added.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { HistoryIndex } from "../../ui/src/data/types";
import { type Consumer, NOW } from "./serve";

/** The site's address in the explorer's hash. */
export const SITE_PART = encodeURIComponent("example.test/acme/site");

/** Open `gallery.html` with `query` at the journeys' time. */
export async function openGallery(
  page: Page,
  consumer: Consumer,
  query: string,
  hash = "",
): Promise<void> {
  await page.clock.install({ time: NOW });
  await page.goto(`${consumer.url}/gallery.html?${query}${hash}`);
}

/** The export's index, as `onebudgetspec history export` wrote it. */
export function exportedIndex(consumer: Consumer): HistoryIndex {
  return JSON.parse(
    readFileSync(join(consumer.history.root, "export", "index.json"), "utf8"),
  ) as HistoryIndex;
}

/** An exported file, parsed. */
export function exported<T>(consumer: Consumer, path: string): T {
  return JSON.parse(readFileSync(join(consumer.history.root, "export", path), "utf8")) as T;
}

/** The export key of one budget. */
export function keyOf(consumer: Consumer, id: string, unit = "example.test/acme/site"): string {
  const row = exportedIndex(consumer).rows.find((each) => each.id === id && each.unit === unit);
  if (!row) throw new Error(`the export holds no ${id} of ${unit}`);
  return row.key;
}

/** Serve `path` of the export as `change` makes it: the real document, a field added. */
export async function serveChanged<T>(
  page: Page,
  consumer: Consumer,
  path: string,
  change: (document: T) => T,
): Promise<void> {
  const changed = change(exported<T>(consumer, path));
  await page.route(`**/export/${path}`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(changed) }),
  );
}

/** Hand the documents view `documents` before it loads. */
export async function handDocuments(page: Page, documents: unknown): Promise<void> {
  await page.addInitScript((handed) => {
    (window as unknown as { galleryDocuments: unknown }).galleryDocuments = handed;
  }, documents);
}

/** The colours a theme gives text, quiet text, Worse, Better and a mark of neither, read from the page. */
export async function palette(
  page: Page,
): Promise<{ text: string; quiet: string; worse: string; better: string; neutral: string }> {
  return page.evaluate(() => {
    const probe = (variable: string) => {
      const element = document.createElement("span");
      element.style.color = `var(${variable})`;
      document.body.append(element);
      const color = getComputedStyle(element).color;
      element.remove();
      return color;
    };
    return {
      text: probe("--obs-color-text"),
      quiet: probe("--obs-color-text-quiet"),
      worse: probe("--obs-color-worse"),
      better: probe("--obs-color-better"),
      neutral: probe("--obs-color-chart-neutral"),
    };
  });
}

/** Whether the page scrolls sideways. */
export async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth > root.clientWidth + 1;
  });
}

/** Scroll the explorer until every section it loads as the reader nears it has loaded, as a
 * reader scrolling to the end of the page does. */
export async function reachEverything(page: Page): Promise<void> {
  await page.getByRole("listitem").first().waitFor();
  // llmlint: ignore[e2e_uses_accessible_selectors] The marker of a section not loaded yet is hidden from assistive technology on purpose, so it has no role or name.
  const waiting = page.locator(".obs-not-reached");
  for (let left = await waiting.count(); left > 0; left = await waiting.count()) {
    await waiting.first().scrollIntoViewIfNeeded();
    await expect.poll(() => waiting.count()).toBeLessThan(left);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}
