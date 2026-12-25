// How a reader is told what a budget did: the two ranges kept apart, the settings and their
// layers, every change as absolute, relative and σ with a word for its verdict, and the
// verdict's colour on drawn marks alone, in dark and in light.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Analysis, HistoryTree } from "../../ui/src/data/types";
import { WORK } from "../support/consumer";
import {
  handDocuments,
  openGallery,
  palette,
  reachEverything,
  SITE_PART,
} from "../support/gallery";
import { type Consumer, SITE, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

const budgetHash = (file: string, id: string) =>
  `#/budget/${SITE_PART}/${encodeURIComponent(file)}/${encodeURIComponent(id)}`;

test("a measurement with samples shows its Sample range beside a separate Expected range, one without a dot alone", async ({
  page,
}) => {
  await openGallery(
    page,
    consumer,
    "view=explorer&source=static",
    budgetHash("pages/home/budgets.yaml", "lcp-ms"),
  );
  const readout = page.locator(".obs-chart-readout");
  await expect(readout).toContainText(/Sample range \d+ ms to \d+ ms \(5 samples\)/);
  await expect(readout).toContainText(/Expected range \d+ ms to \d+ ms/);
  // Two labels, each its own: the legend names both, apart.
  const legend = page.locator(".obs-chart-legend");
  await expect(legend.getByText("Sample range", { exact: true })).toHaveCount(1);
  await expect(legend.getByText("Expected range", { exact: true })).toHaveCount(1);
  expect(await page.locator(".obs-history-chart [data-part=samples]").count()).toBeGreaterThan(100);
  await expect(page.locator(".obs-budget-strip [data-part=samples]")).toHaveCount(1);
  await expect(page.locator(".obs-budget-strip [data-part=expected]")).toHaveCount(1);

  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash("pages/docs/budgets.yaml", "ttfb-ms")}`,
  );
  await expect(page.locator(".obs-chart-readout")).toContainText(/Expected range/);
  await expect(page.locator(".obs-chart-readout")).not.toContainText("Sample range");
  await expect(page.locator(".obs-chart-legend")).not.toContainText("Sample range");
  await expect(page.locator(".obs-history-chart [data-part=samples]")).toHaveCount(0);
  // The strip draws the value as a dot alone, beside its expected range.
  await expect(page.locator(".obs-budget-strip [data-part=samples]")).toHaveCount(0);
  await expect(page.locator(".obs-budget-strip [data-part=value]")).toHaveCount(1);
});

/** Every word a reader or assistive technology meets on the page. */
async function words(page: Page): Promise<string> {
  return page.evaluate(() => {
    const named = [
      ...document.querySelectorAll("[aria-label],[title],title,[aria-description]"),
    ].map((element) =>
      [element.getAttribute("aria-label"), element.getAttribute("title"), element.textContent].join(
        " ",
      ),
    );
    return `${document.body.textContent}\n${named.join("\n")}`;
  });
}

const FORBIDDEN = [/confidence interval/i, /×\s*noise/i];

test("no text or accessible name in the package or on its pages says confidence interval or × noise", async ({
  page,
}) => {
  const pages = [
    `view=explorer&source=static`,
    `view=explorer&source=static${budgetHash("pages/home/budgets.yaml", "lcp-ms")}`,
    `view=explorer&source=live${budgetHash("pages/home/budgets.yaml", "lcp-ms")}`,
    `view=explorer&source=static#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
    `view=list&source=static`,
  ];
  for (const query of pages) {
    await openGallery(page, consumer, query);
    await page.locator(".obs-row, .obs-budget-page, .obs-change-row").first().waitFor();
    // Every hint opened, so what it explains is read too.
    for (const hint of await page.locator(".obs-hint-button").all()) {
      if (!(await hint.isVisible())) continue;
      await hint.focus();
      for (const pattern of FORBIDDEN) expect(await words(page)).not.toMatch(pattern);
      await page.keyboard.press("Escape");
    }
    for (const pattern of FORBIDDEN) expect(await words(page)).not.toMatch(pattern);
  }
  // And nothing the published package ships says it either.
  const dist = join(WORK, "node_modules", "@onebudgetspec", "ui", "dist");
  const files = readdirSync(dist).filter(
    (name) => statSync(join(dist, name)).isFile() && !name.endsWith(".map"),
  );
  expect(files.length).toBeGreaterThan(10);
  for (const name of files) {
    const text = readFileSync(join(dist, name), "utf8");
    for (const pattern of FORBIDDEN) expect(text, name).not.toMatch(pattern);
  }
});

test("the settings show each value with its layer, labelled on the page only where the viewer set one", async ({
  page,
}) => {
  const tree = (extra: Record<string, string> = {}, args: string[] = []) =>
    consumer.history.json<HistoryTree>(["history", "tree", "--unit", SITE, ...args], extra)
      .analysis;
  const project = tree();
  const flag = tree({}, ["--set", "analysis.confidence=0.99"]);
  const variable = tree({ ONEBUDGETSPEC_ANALYSIS__MIN_MEASUREMENTS: "6" });
  const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const userFile = join(consumer.history.root, "xdg", "onebudgetspec", "config.yaml");
  mkdirSync(join(consumer.history.root, "xdg", "onebudgetspec"), { recursive: true });
  writeFileSync(userFile, "analysis:\n  noise_floor_percent: 2\n");
  const user = tree();
  rmSync(userFile);
  // The documents say what each layer is: the site's own project file, and the viewer's.
  expect(project.min_noise_ratio.layer).toBe("project");
  expect(project.confidence.layer).toBe("default");
  expect(flag.confidence).toMatchObject({ layer: "flag", value: 0.99 });
  expect(variable.min_measurements).toMatchObject({ layer: "environment", value: 6 });
  expect(user.noise_floor_percent).toMatchObject({ layer: "user", value: 2 });
  const sets: Analysis[] = [project, flag, variable, user];
  await handDocuments(page, { analyses: sets });
  await openGallery(page, consumer, "view=documents");
  const LAYER: Record<string, string> = {
    flag: "flag",
    environment: "variable",
    project: "project",
    user: "user file",
    default: "default",
  };
  for (const [at, set] of sets.entries()) {
    const holder = page.locator(`[data-analysis="${at}"]`);
    const own = Object.values(set).some((setting) =>
      ["flag", "environment", "user"].includes(setting.layer),
    );
    // Only a viewer's own setting leaves a label on the page.
    await expect(holder.getByText("Your settings", { exact: true })).toHaveCount(own ? 1 : 0);
    expect((await holder.innerText()).trim()).toBe(own ? "i\nYour settings" : "i");
    await holder.getByRole("button", { name: `Settings of set ${at}` }).hover();
    const panel = holder.getByRole("tooltip");
    await expect(panel).toBeVisible();
    for (const setting of Object.values(set)) {
      await expect(panel).toContainText(
        `(${LAYER[setting.layer]}${setting.name ? `: ${setting.name}` : ""})`,
      );
    }
    await expect(panel).toContainText(`Smallest shift${set.min_noise_ratio.value}σ`);
    await expect(panel).toContainText(`Expected range${+(set.confidence.value * 100).toFixed(2)}%`);
    await page.mouse.move(0, 0);
    await expect(panel).toHaveCount(0);
  }
});

const FPS = /^−\d+\.\d+ fps \(−\d+%\)$/;
const MS_FELL = /^−\d+(\.\d)? ms \(−\d+%\)$/;
const SIGMA = /\d+(\.\d)?σ/;

test("a fall reads with its sign and its verdict in every list, page and change that shows one", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=explorer&source=static");
  await reachEverything(page);
  const fps = page.locator("li.obs-row[data-id=frame-rate] .obs-row-desktop");
  await expect(fps.locator(".obs-change")).toHaveText(FPS);
  await expect(fps.locator(".obs-verdict")).toHaveText(/^Worse · \d+\.\dσ$/);
  const ttfb = page.locator("li.obs-row[data-id=ttfb-ms] .obs-row-desktop");
  await expect(ttfb.locator(".obs-change")).toHaveText(MS_FELL);
  await expect(ttfb.locator(".obs-verdict")).toHaveText(/^Better · \d+\.\dσ$/);

  // Each one's own page.
  for (const [file, id, pattern, word] of [
    ["pages/home/budgets.yaml", "frame-rate", FPS, "Worse"],
    ["pages/docs/budgets.yaml", "ttfb-ms", MS_FELL, "Better"],
  ] as const) {
    await page.goto(
      `${consumer.url}/gallery.html?view=explorer&source=static${budgetHash(file, id)}`,
    );
    await expect(page.locator(".obs-budget-change")).toHaveText(pattern);
    await expect(page.locator(".obs-budget-facts")).toContainText(
      new RegExp(`^${word} · \\d+\\.\\dσ`),
    );
  }

  // The pull request, judged against its base: its faster first byte is Better.
  await page.goto(
    `${consumer.url}/gallery.html?view=explorer&source=static#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
  );
  const change = page.locator("li.obs-change-row[data-id=ttfb-ms]");
  await expect(change.locator(".obs-change")).toHaveText(MS_FELL);
  await expect(change.locator(".obs-verdict")).toHaveText(/^Better · \d+\.\dσ$/);
  await expect(page.locator("li.obs-change-row[data-id=tbt-ms] .obs-change")).toHaveText(
    /^\+\d+\.\d ms \(\+\d+%\)$/,
  );

  // At phone width the collapsed row says the same.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${consumer.url}/gallery.html?view=explorer&source=static`);
  await reachEverything(page);
  await expect(page.locator("li.obs-row[data-id=frame-rate] .obs-row-summary")).toHaveText(
    /^−\d+\.\d+ fps \(−\d+%\) worse · \d+\.\dσ$/,
  );
  await expect(page.locator("li.obs-row[data-id=ttfb-ms] .obs-row-summary")).toHaveText(
    /^−\d+(\.\d)? ms \(−\d+%\) better · \d+\.\dσ$/,
  );
});

test("every change gives its absolute amount, its relative change and its σ; a small one never reads −0%", async ({
  page,
}) => {
  await openGallery(page, consumer, "view=list&source=static");
  const every = page.getByRole("list", { name: "Every budget" });
  await expect(every.locator("li.obs-row")).toHaveCount(84);
  const rows = every.locator("li.obs-row .obs-row-desktop");
  let changed = 0;
  for (const row of await rows.all()) {
    const change = row.locator(".obs-change");
    if ((await change.count()) === 0) continue;
    changed += 1;
    // The first line: a change from 0 has its hint beside it.
    const text = (await change.innerText()).trim().split("\n")[0];
    expect(text).toMatch(/^([+−][\d.,]+ \S+ \([+−][\d.]+%\)|From 0 to [\d.,]+ \S+)$/);
    await expect(row.locator(".obs-verdict")).toHaveText(SIGMA);
  }
  expect(changed).toBeGreaterThanOrEqual(12);

  // Changes under 1%, handed as real rows with their sizes set small.
  const list = await (
    await fetch(
      `${consumer.url}/api/list?limit=200&since=2026-01-02T06:00:00Z&until=2026-01-09T06:00:00Z`,
    )
  ).json();
  const lcp = list.rows.find((row: { id: string }) => row.id === "lcp-ms");
  const small = [0.42, -0.38, -0.03, 0.96].map((percent, at) => ({
    ...lcp,
    id: `small-${at}`,
    change: { ...lcp.change, percent, amount: (lcp.baseline.mean * percent) / 100 },
  }));
  await handDocuments(page, { rows: small });
  await page.goto(`${consumer.url}/gallery.html?view=documents`);
  const texts = await page.locator("li.obs-row .obs-row-desktop .obs-change").allInnerTexts();
  expect(texts.map((text) => text.replace(/^.*\(/, "("))).toEqual([
    "(+0.4%)",
    "(−0.4%)",
    "(−0.03%)",
    "(+1.0%)",
  ]);
  for (const text of texts) expect(text).not.toMatch(/[+−]0%|[+−]0\.0%/);
});

for (const theme of ["light", "dark"] as const) {
  test(`in ${theme}, the verdict colour is only on chart marks and glyphs; words, σ and counts are plain`, async ({
    page,
  }) => {
    for (const query of [
      `view=explorer&source=static${budgetHash("pages/home/budgets.yaml", "lcp-ms")}`,
      `view=list&source=static`,
      `view=explorer&source=static#/change/${SITE_PART}/${encodeURIComponent("pull/12")}/${"12".repeat(20)}`,
    ]) {
      await openGallery(
        page,
        consumer,
        `${query.split("#")[0]}&theme=${theme}`,
        query.includes("#") ? `#${query.split("#")[1]}` : "",
      );
      await page.locator(".obs-row, .obs-budget-page, .obs-change-row").first().waitFor();
      await page.waitForTimeout(300);
      const colours = await palette(page);
      expect(colours.worse).not.toBe(colours.text);
      const found = await page.evaluate(({ worse, better }) => {
        const verdict = new Set([worse, better]);
        const wrong: string[] = [];
        let marks = 0;
        for (const element of document.body.querySelectorAll("*")) {
          const style = getComputedStyle(element);
          const own = [...element.childNodes].some(
            (node) => node.nodeType === 3 && node.textContent?.trim(),
          );
          const inSvg = element instanceof SVGElement;
          if (inSvg && (verdict.has(style.fill) || verdict.has(style.stroke))) marks += 1;
          const glyph = element.closest(".obs-glyph");
          if (own && verdict.has(style.color) && !glyph)
            wrong.push(
              `${element.className} "${element.textContent?.slice(0, 40)}" ${style.color}`,
            );
          if (!inSvg && verdict.has(style.backgroundColor))
            wrong.push(`${element.className} background ${style.backgroundColor}`);
        }
        return { wrong, marks };
      }, colours);
      expect(found.wrong).toEqual([]);
      expect(found.marks).toBeGreaterThan(0);
      // The words, the σ figure and every count are plain text, the badge's too.
      for (const selector of [
        ".obs-change",
        ".obs-verdict",
        ".obs-budget-change",
        ".obs-budget-facts",
        ".obs-count",
        ".obs-tile-count",
        ".obs-worse-badge .obs-count",
      ]) {
        for (const element of (await page.locator(selector).all()).slice(0, 20)) {
          if (!(await element.isVisible())) continue;
          const color = await element.evaluate((node) => getComputedStyle(node).color);
          expect([colours.text, colours.quiet], `${selector} in ${theme}`).toContain(color);
        }
      }
    }
  });
}
