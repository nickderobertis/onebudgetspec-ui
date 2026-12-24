// What keeping the dashboard current costs GitHub: 20 repositories that each save the compact
// file, 200 base commits each. An hour from an empty cache, then an hour from the cache it
// filled: the all-repositories page opened, then looked at every 10 minutes, with one new base
// commit per repository in each hour. Requests are counted where the GitHub stand-in behind the
// real `gh` receives them, charged or not, and written to telemetry/explorer-requests.json,
// which the explorer's budgets read; the journey asserts no count.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { GitHubRequest } from "../support/github";
import { CORPORA, Explorer } from "../support/journey";

const TELEMETRY = join(CORPORA, "..", "telemetry", "explorer-requests.json");
const LOOK_EVERY_MS = 10 * 60 * 1000;

interface Spent {
  charged: number;
  uncharged: number;
}

const spent = (requests: GitHubRequest[]): Spent => ({
  charged: requests.filter((request) => request.charged).length,
  uncharged: requests.filter((request) => request.api && !request.charged).length,
});

const sum = (parts: Spent[]): Spent => ({
  charged: parts.reduce((total, part) => total + part.charged, 0),
  uncharged: parts.reduce((total, part) => total + part.uncharged, 0),
});

/** Whether `value` is what a look answers: the repositories whose history changed. */
const isRefreshed = (value: unknown): value is { changed: unknown[] } =>
  typeof value === "object" && value !== null && "changed" in value && Array.isArray(value.changed);

/** One hour of use: the page opened, then looked at every ten minutes, the stand-in moving to
 * `newer` before the third look. */
async function hour(page: Page, explorer: Explorer, newer: number) {
  const opened = explorer.github.requests.length;
  await page.clock.install({ time: new Date(explorer.corpus.until) });
  const first = page.waitForResponse("**/api/refresh");
  await page.goto(`${explorer.url}/`);
  await expect(
    page
      .getByRole("main")
      .getByRole("list", { name: "Open regressions" })
      .getByRole("listitem")
      .first(),
  ).toBeVisible();
  await first;
  const firstLoad = spent(explorer.github.since(opened));
  const empty: Spent[] = [];
  const found: Spent[] = [];
  for (let look = 1; look <= 6; look++) {
    if (look === 3) explorer.github.advance(newer);
    await page.clock.runFor(LOOK_EVERY_MS);
    const mark = explorer.github.requests.length;
    const looked = page.waitForResponse("**/api/refresh");
    // A person comes back to the tab.
    // llmlint: ignore[tests_mirror_real_usage] Headless Chromium keeps every page focused, so bringing another tab to the front raises no focus event here; this is the one the browser sends.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const answer: unknown = await (await looked).json();
    if (!isRefreshed(answer)) throw new Error(`the look answered ${JSON.stringify(answer)}`);
    await expect(page.getByRole("button", { name: "Look for newer results" })).toBeEnabled();
    const cost = spent(explorer.github.since(mark));
    (answer.changed.length > 0 ? found : empty).push(cost);
  }
  const looks = { nothing_new: sum(empty), found: sum(found) };
  return {
    requests: sum([firstLoad, looks.nothing_new, looks.found]),
    first_load: firstLoad,
    looks_that_found_nothing: { count: empty.length, ...looks.nothing_new },
    looks_that_found_a_result: { count: found.length, ...looks.found },
  };
}

test("an hour from an empty cache and an hour from the filled one, counted where GitHub would charge them", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  // The browser's clock steps through the hour and the server's does not, so the server looks
  // whenever the page asks rather than holding a minute after each look.
  const explorer = await Explorer.start("requests", {
    filled: false,
    env: { ONEBUDGETSPEC_UI_QUIET_SECONDS: "0" },
  });
  try {
    expect(explorer.corpus.repositories).toHaveLength(20);
    const firstContext = await browser.newContext();
    const firstHour = await hour(await firstContext.newPage(), explorer, 1);
    await firstContext.close();

    await explorer.restart();
    const warmContext = await browser.newContext();
    const warmHour = await hour(await warmContext.newPage(), explorer, 2);
    await warmContext.close();

    mkdirSync(join(TELEMETRY, ".."), { recursive: true });
    writeFileSync(
      TELEMETRY,
      `${JSON.stringify(
        {
          measured_at: new Date().toISOString(),
          workload:
            "20 repositories that each save the compact file, 200 base commits each; the all repositories page opened, then looked at every 10 minutes for an hour; one new base commit per repository in that hour",
          first_hour: firstHour,
          warm_hour: warmHour,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await explorer.close();
  }
});
