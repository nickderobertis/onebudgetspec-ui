// The charts in a real browser, read from what they drew: every position is taken from the
// drawn elements in screen coordinates and turned back into a number through the chart's own
// axes (each tick's position and the value or time its label stands for), then held to what
// the released onebudgetspec says of the same budget.
import { expectedRange } from "@onebudgetspec/sdk/range";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type {
  BudgetPoint,
  Commit,
  HistoryBudget,
  HistoryIndex,
  HistoryList,
  HistoryShifts,
} from "../../ui/src/data/types";
import { exported, keyOf, serveChanged } from "../support/gallery";
import { type Consumer, NOW, SITE, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());
test.use({ viewport: { width: 1200, height: 900 } });

const SINCE = "2025-11-10T06:00:00Z";
const UNTIL = NOW.toISOString().replace(".000Z", "Z");

/** What the command line says of one budget over the whole fixture window. */
function story(file: string, id: string): HistoryBudget {
  return consumer.history.json<HistoryBudget>([
    "history",
    "budget",
    "--unit",
    SITE,
    "--file",
    file,
    "--since",
    SINCE,
    "--until",
    UNTIL,
    id,
  ]);
}

async function open(page: Page, file: string, id: string, more: Record<string, string> = {}) {
  await page.clock.install({ time: NOW });
  const query = new URLSearchParams({
    source: "static",
    unit: SITE,
    file,
    id,
    since: SINCE,
    until: UNTIL,
    ...more,
  });
  await page.goto(`${consumer.url}/charts.html?${query}`);
  await expect(page.locator("[data-part=stretch]").first()).toBeVisible();
}

interface Box {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

interface Drawn {
  unit: string;
  unitLabel: string;
  axis: { from: number; to: number };
  yTicks: { at: number; value: number }[];
  xTicks: { at: number; time: number; text: string }[];
  points: {
    x: number;
    y: number;
    at: string;
    sha: string | null;
    replayed: boolean;
    hollow: boolean;
    samples: Box | null;
  }[];
  steps: { step: number; x1: number; x2: number; y: number }[];
  bands: ({ step: number } & Box)[];
  limits: { x: number; y: number }[][];
  suspects: { x: number; sha: string | null }[];
  spans: ({ kind: string } & Box)[];
}

/** Everything each part of the history chart drew, in screen coordinates. */
async function drawn(
  page: Page,
): Promise<{ parts: Drawn[]; dividers: { text: string; href: string | null; x: number }[] }> {
  return page.evaluate(() => {
    const on = (element: Element, x: number, y: number) => {
      const matrix = (element as SVGGraphicsElement).getScreenCTM();
      if (!matrix) throw new Error("an element with no screen transform");
      return {
        x: matrix.a * x + matrix.c * y + matrix.e,
        y: matrix.b * x + matrix.d * y + matrix.f,
      };
    };
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const line = (element: Element) => {
      const from = on(element, number(element, "x1"), number(element, "y1"));
      const to = on(element, number(element, "x2"), number(element, "y2"));
      return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    };
    const rect = (element: Element) => {
      const x = number(element, "x");
      const y = number(element, "y");
      const a = on(element, x, y);
      const b = on(element, x + number(element, "width"), y + number(element, "height"));
      return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    };
    const parts = [...document.querySelectorAll("[data-part=stretch]")].map((part) => {
      const ticks = (selector: string) => [...part.querySelectorAll(`${selector} .visx-axis-tick`)];
      return {
        unit: part.getAttribute("data-unit") ?? "",
        unitLabel: part.querySelector(".obs-chart-unit")?.textContent ?? "",
        axis: (() => {
          const axisLine = line(part.querySelector(".obs-axis-x .visx-axis-line") as Element);
          return {
            from: Math.min(axisLine.x1, axisLine.x2),
            to: Math.max(axisLine.x1, axisLine.x2),
          };
        })(),
        yTicks: ticks(".obs-axis-y").map((tick) => ({
          at: line(tick.querySelector("line") as Element).y1,
          value: Number(tick.querySelector("[data-value]")?.getAttribute("data-value")),
        })),
        xTicks: ticks(".obs-axis-x").map((tick) => ({
          at: line(tick.querySelector("line") as Element).x1,
          time: Number(tick.querySelector("[data-time]")?.getAttribute("data-time")),
          text: tick.textContent ?? "",
        })),
        points: [...part.querySelectorAll("[data-part=point]")].map((point) => {
          const circle = point.querySelector("circle") as Element;
          const centre = on(circle, number(circle, "cx"), number(circle, "cy"));
          const samples = point.querySelector("[data-part=samples]");
          return {
            x: centre.x,
            y: centre.y,
            at: point.getAttribute("data-at") ?? "",
            sha: point.getAttribute("data-sha"),
            replayed: point.getAttribute("data-replayed") === "true",
            hollow: circle.classList.contains("obs-chart-replayed"),
            samples: samples ? line(samples) : null,
          };
        }),
        steps: [...part.querySelectorAll("[data-part=step]")].map((step) => {
          const drawnLine = line(step);
          return {
            step: number(step, "data-step"),
            x1: drawnLine.x1,
            x2: drawnLine.x2,
            y: drawnLine.y1,
          };
        }),
        bands: [...part.querySelectorAll("[data-part=band]")].map((band) => ({
          step: number(band, "data-step"),
          ...rect(band),
        })),
        limits: [...part.querySelectorAll("[data-part=limit]")].map((path) => {
          const values =
            (path.getAttribute("d") ?? "").match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)?.map(Number) ?? [];
          const corners = [];
          for (let at = 0; at + 1 < values.length; at += 2)
            corners.push(on(path, values[at] as number, values[at + 1] as number));
          return corners;
        }),
        suspects: [...part.querySelectorAll("[data-part=suspect]")].map((mark) => ({
          x: line(mark.querySelector("line") as Element).x1,
          sha: mark.getAttribute("data-sha"),
        })),
        spans: [...part.querySelectorAll("[data-part=range], [data-part=gradual]")].map((span) => ({
          kind: span.getAttribute("data-part") ?? "",
          ...rect(span.querySelector("rect") as Element),
        })),
      };
    });
    const dividers = [...document.querySelectorAll("[data-part=divider]")].map((divider) => ({
      text: divider.textContent ?? "",
      href: divider.querySelector("a")?.getAttribute("href") ?? null,
      x: (divider as SVGGraphicsElement).getBoundingClientRect().x,
    }));
    return { parts, dividers };
  });
}

/** A linear axis through its own ticks: the number at a screen position. */
function inverse(ticks: { at: number; value: number }[]): (at: number) => number {
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  const first = ticks[0] as { at: number; value: number };
  const last = ticks[ticks.length - 1] as { at: number; value: number };
  const slope = (last.value - first.value) / (last.at - first.at);
  // Every tick stands where the same line puts it.
  for (const tick of ticks)
    expect(Math.abs(first.value + (tick.at - first.at) * slope - tick.value)).toBeLessThan(
      Math.abs(slope) * 0.6,
    );
  return (at) => first.value + (at - first.at) * slope;
}

/** The screen position of a number on a linear axis read from its ticks. */
function forward(ticks: { at: number; value: number }[]): (value: number) => number {
  const first = ticks[0] as { at: number; value: number };
  const last = ticks[ticks.length - 1] as { at: number; value: number };
  return (value) =>
    first.at + ((value - first.value) * (last.at - first.at)) / (last.value - first.value);
}

const ms = (at: string) => Date.parse(at);

/** A value and a time as a reader should meet them, written here apart from the library's own
 * formatter: three significant figures, whole from 100 up; to the minute, in UTC. */
function reading(value: number, unit: string): string {
  const whole = Number.isInteger(value) || value >= 100;
  return `${whole ? Math.round(value).toLocaleString("en-US") : value.toPrecision(3)} ${unit}`;
}
const clock = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

/** Hold one part to its stretch of the story: every point, step, band and limit. */
function holds(part: Drawn, budget: HistoryBudget, stretch: number) {
  const yOf = inverse(part.yTicks);
  const pxPerValue = Math.abs(1 / ((yOf(1000) - yOf(0)) / 1000));
  const near = (value: number) => 0.75 / pxPerValue + Math.abs(value) * 1e-9;
  for (const tick of part.xTicks) expect(Number.isFinite(tick.time)).toBe(true);
  const xOf = forward(part.xTicks.map((tick) => ({ at: tick.at, value: tick.time })));
  const points = budget.points.filter((point) => point.stretch === stretch);
  expect(part.unit).toBe(budget.stretches[stretch]?.measure_unit);
  expect(part.unitLabel).toBe(budget.stretches[stretch]?.measure_unit);
  expect(part.points.length).toBe(points.length);
  for (const [index, point] of points.entries()) {
    const shown = part.points[index];
    if (!shown) throw new Error(`no point drawn for ${point.measured_at}`);
    expect(shown.at).toBe(point.measured_at);
    expect(shown.sha).toBe(point.commit?.sha ?? null);
    expect(Math.abs(shown.x - xOf(ms(point.measured_at)))).toBeLessThan(1);
    expect(Math.abs(yOf(shown.y) - point.value)).toBeLessThan(near(point.value));
    expect(shown.replayed).toBe(point.replayed);
    expect(shown.hollow).toBe(point.replayed);
    if (
      point.low !== undefined &&
      point.low !== null &&
      point.high !== undefined &&
      point.high !== null
    ) {
      if (!shown.samples)
        throw new Error(`${point.measured_at} has samples but no sample range drawn`);
      expect(Math.abs(shown.samples.x1 - shown.x)).toBeLessThan(0.5);
      expect(Math.abs(yOf(Math.max(shown.samples.y1, shown.samples.y2)) - point.low)).toBeLessThan(
        near(point.low),
      );
      expect(Math.abs(yOf(Math.min(shown.samples.y1, shown.samples.y2)) - point.high)).toBeLessThan(
        near(point.high),
      );
    } else {
      expect(shown.samples).toBeNull();
    }
  }
  const from = ms(points[0]?.measured_at ?? "");
  const to = ms(points[points.length - 1]?.measured_at ?? "");
  const steps = budget.steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.stretch === stretch && ms(step.to) >= from && ms(step.from) <= to);
  expect(part.steps.map((step) => step.step).sort()).toEqual(
    steps.map(({ index }) => index).sort(),
  );
  expect(part.bands.map((band) => band.step).sort()).toEqual(
    steps.map(({ index }) => index).sort(),
  );
  const clamp = (at: number) => Math.min(xOf(to), Math.max(xOf(from), xOf(at)));
  for (const { step, index } of steps) {
    const line = part.steps.find((each) => each.step === index);
    const band = part.bands.find((each) => each.step === index);
    if (!line || !band) throw new Error(`step ${index} is not drawn once`);
    // Its mean over its own distinct measurements.
    const own = [
      ...new Set(
        points
          .filter((point) => point.step === index && !point.replayed)
          .map((point) => point.value),
      ),
    ];
    if (own.length === step.measurements) {
      expect(
        Math.abs(own.reduce((sum, value) => sum + value, 0) / own.length - step.mean),
      ).toBeLessThan(near(step.mean));
    }
    expect(Math.abs(yOf(line.y) - step.mean)).toBeLessThan(near(step.mean));
    expect(Math.abs(Math.min(line.x1, line.x2) - clamp(ms(step.from)))).toBeLessThan(1);
    expect(
      Math.abs(Math.max(line.x1, line.x2) - Math.max(clamp(ms(step.to)), clamp(ms(step.from)) + 1)),
    ).toBeLessThan(1);
    // A band thinner than a pixel is drawn a pixel high, from its upper end.
    const thin = (step.high - step.low) * pxPerValue < 1 ? 1 / pxPerValue : 0;
    expect(Math.abs(yOf(Math.min(band.y1, band.y2)) - step.high)).toBeLessThan(near(step.high));
    expect(Math.abs(yOf(Math.max(band.y1, band.y2)) - step.low)).toBeLessThan(
      near(step.low) + thin,
    );
    // The step lies inside its band.
    expect(line.y).toBeGreaterThanOrEqual(Math.min(band.y1, band.y2) - 0.5);
    expect(line.y).toBeLessThanOrEqual(Math.max(band.y1, band.y2) + 0.5);
  }
  // Nothing crosses out of the part's own plot.
  const inside = (x: number) => x >= part.axis.from - 1 && x <= part.axis.to + 1;
  for (const each of [
    ...part.steps.flatMap((step) => [step.x1, step.x2]),
    ...part.bands.flatMap((band) => [band.x1, band.x2]),
    ...part.points.map((point) => point.x),
    ...part.limits.flat().map((corner) => corner.x),
  ]) {
    expect(inside(each)).toBe(true);
  }
  return { yOf, xOf, near };
}

const SUDDEN = [
  { id: "lcp-ms", file: "pages/home/budgets.yaml", direction: "up" },
  { id: "ttfb-ms", file: "pages/docs/budgets.yaml", direction: "down" },
];
const GRADUAL = [
  { id: "js-kib", file: "pages/blog/post/budgets.yaml", direction: "up" },
  { id: "image-kib", file: "pages/blog/post/budgets.yaml", direction: "down" },
];
const UNMEASURED = [
  { id: "gap-up-ms", file: "pages/blog/budgets.yaml", direction: "up" },
  { id: "gap-down-ms", file: "pages/blog/budgets.yaml", direction: "down" },
];

/** Serve every commit host's page, so following a mark lands somewhere to read its address. */
async function hostCommits(page: Page) {
  await page
    .context()
    .route("https://example.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>commit</title>" }),
    );
}

/** The address the popover's title leads to, opened in a new tab as a person opens it. */
async function follow(page: Page): Promise<string> {
  await hostCommits(page);
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    popover(page).getByRole("link").first().click(),
  ]);
  await tab.waitForLoadState();
  return tab.url();
}

const chart = (page: Page) => page.getByRole("figure");
const popover = (page: Page) => chart(page).getByRole("dialog");
const slider = (page: Page) => chart(page).getByRole("slider");
const short = (commit: Commit) => commit.sha.slice(0, 7);

/** That `shown` says `commit` and its own time, and links only where an address is recorded. */
async function saysCommit(shown: Locator, commit: Commit) {
  await expect(shown).toContainText(commit.summary);
  await expect(shown).toContainText(`Committed ${clock(commit.committed_at)}`);
  await expect(shown.getByText(short(commit), { exact: true })).toBeVisible();
  await expect(shown).not.toContainText("Measured");
  const title = shown.getByRole("link", { name: commit.summary, exact: true });
  if (commit.url) {
    await expect(title).toHaveAttribute("href", commit.url);
    await expect(title).toHaveAttribute("target", "_blank");
  } else {
    await expect(shown.getByRole("link")).toHaveCount(0);
  }
}

test.describe("HistoryChart draws what the documents say", () => {
  for (const budget of SUDDEN) {
    test(`a sudden change ${budget.direction}: ${budget.id}, its points, steps and suspected commit`, async ({
      page,
    }) => {
      const known = story(budget.file, budget.id);
      await open(page, budget.file, budget.id);
      const { parts } = await drawn(page);
      expect(parts.length).toBe(1);
      const part = parts[0] as Drawn;
      const { xOf } = holds(part, known, 0);
      const change = known.row.change;
      const suspect = known.row.suspects?.commits[0];
      if (!change || !suspect) throw new Error(`${budget.id} has no change with a suspect`);
      expect(change.amount > 0).toBe(budget.direction === "up");
      expect(known.row.suspects?.total).toBe(1);
      const marks = part.suspects.filter((mark) => mark.sha === suspect.sha);
      expect(marks.length).toBe(1);
      expect(Math.abs((marks[0]?.x ?? 0) - xOf(ms(suspect.committed_at)))).toBeLessThan(1);
      if (budget.id === "lcp-ms") {
        expect(part.points.filter((point) => point.samples).length).toBe(
          known.points.filter((point) => point.low !== undefined).length,
        );
        expect(part.points.filter((point) => point.samples).length).toBeGreaterThan(100);
      }
      // The mark opens the commit's popover, whose title leads to it.
      await page.getByRole("button", { name: `Suspected commit ${short(suspect)}` }).click();
      await saysCommit(popover(page), suspect);
      expect(await follow(page)).toBe(suspect.url);
    });
  }

  for (const budget of GRADUAL) {
    test(`a gradual change ${budget.direction}: ${budget.id}, its span and no suspected commit`, async ({
      page,
    }) => {
      const known = story(budget.file, budget.id);
      await open(page, budget.file, budget.id);
      const { parts } = await drawn(page);
      const part = parts[0] as Drawn;
      const { xOf } = holds(part, known, 0);
      const span = known.row.suspects?.span;
      if (!span) throw new Error(`${budget.id} has no gradual span`);
      expect(known.row.change?.kind).toBe("gradual");
      const gradual = part.spans.filter((each) => each.kind === "gradual");
      expect(gradual.length).toBe(1);
      const clamp = (at: number) => Math.min(part.axis.to, Math.max(part.axis.from, xOf(at)));
      expect(
        Math.abs(
          Math.min(gradual[0]?.x1 ?? 0, gradual[0]?.x2 ?? 0) - clamp(ms(span.first.committed_at)),
        ),
      ).toBeLessThan(1);
      expect(
        Math.abs(
          Math.max(gradual[0]?.x1 ?? 0, gradual[0]?.x2 ?? 0) - clamp(ms(span.last.committed_at)),
        ),
      ).toBeLessThan(2);
      // It names no commit, so it opens none.
      await expect(page.getByRole("button", { name: /^Gradual/ })).toHaveCount(0);
      expect(part.suspects).toEqual([]);
    });
  }

  for (const budget of UNMEASURED) {
    test(`an unmeasured-range change ${budget.direction}: ${budget.id}, a span between the measurements around it`, async ({
      page,
    }) => {
      const known = story(budget.file, budget.id);
      await open(page, budget.file, budget.id);
      const { parts } = await drawn(page);
      const part = parts[0] as Drawn;
      holds(part, known, 0);
      const suspects = known.row.suspects;
      const first = suspects?.commits[0];
      const last = suspects?.commits[(suspects?.commits.length ?? 0) - 1];
      if (!suspects || !first || !last) throw new Error(`${budget.id} has no suspected range`);
      expect(suspects.total).toBeGreaterThan(1);
      const before = known.points
        .filter((point) => ms(point.measured_at) < ms(first.committed_at))
        .pop();
      const after = known.points.find((point) => point.commit?.sha === last.sha);
      if (!before || !after) throw new Error("no measurements around the range");
      const xBefore = part.points.find((point) => point.at === before.measured_at)?.x ?? Number.NaN;
      const xAfter = part.points.find((point) => point.at === after.measured_at)?.x ?? Number.NaN;
      const ranges = part.spans.filter((each) => each.kind === "range");
      expect(ranges.length).toBe(1);
      expect(Math.abs(Math.min(ranges[0]?.x1 ?? 0, ranges[0]?.x2 ?? 0) - xBefore)).toBeLessThan(1);
      expect(Math.abs(Math.max(ranges[0]?.x1 ?? 0, ranges[0]?.x2 ?? 0) - xAfter)).toBeLessThan(1);
      expect(part.suspects).toEqual([]);
      await page.getByRole("button", { name: /commits, none measured between/ }).click();
      await saysCommit(popover(page), last);
      expect(await follow(page)).toBe(last.url);
    });
  }

  test("a replayed measurement is marked", async ({ page }) => {
    const known = story("pages/home/budgets.yaml", "cache-hit-ms");
    expect(known.points.filter((point) => point.replayed).length).toBeGreaterThan(10);
    await open(page, "pages/home/budgets.yaml", "cache-hit-ms");
    const { parts } = await drawn(page);
    holds(parts[0] as Drawn, known, 0);
  });

  test("the limit line changes level at the commit that changed it", async ({ page }) => {
    const known = story("pages/blog/budgets.yaml", "cls");
    await open(page, "pages/blog/budgets.yaml", "cls");
    const { parts } = await drawn(page);
    const part = parts[0] as Drawn;
    const { yOf, xOf, near } = holds(part, known, 0);
    const raised = known.points.find((point) => point.limit === 30);
    if (!raised) throw new Error("cls's limit never changes");
    expect(raised.commit?.summary).toBe("commit 90");
    expect(part.limits.length).toBe(1);
    const corners = part.limits[0] ?? [];
    const levels = corners.map((corner) => yOf(corner.y));
    // Every corner stands at 12 or 30, and the level changes once, at the first measurement
    // under the new limit.
    for (const level of levels)
      expect(Math.min(Math.abs(level - 12), Math.abs(level - 30))).toBeLessThan(near(30));
    const at = levels.findIndex((level) => Math.abs(level - 30) < near(30));
    expect(levels.slice(0, at).every((level) => Math.abs(level - 12) < near(12))).toBe(true);
    expect(levels.slice(at).every((level) => Math.abs(level - 30) < near(30))).toBe(true);
    expect(Math.abs((corners[at]?.x ?? 0) - xOf(ms(raised.measured_at)))).toBeLessThan(1);
    expect(Math.abs((corners[at - 1]?.x ?? 0) - xOf(ms(raised.measured_at)))).toBeLessThan(1);
  });
});

const REMEASURED = [
  { id: "score", file: "pages/docs/budgets.yaml", changed: "unit", parts: 2 },
  { id: "build-seconds", file: "pages/docs/budgets.yaml", changed: "command", parts: 2 },
  { id: "render-ms", file: "pages/docs/budgets.yaml", changed: "unit", parts: 3 },
];

test.describe("a budget that came to measure something else", () => {
  for (const budget of REMEASURED) {
    test(`${budget.id}: each stretch in its own part on its own scale, "Measured differently" and the commit between`, async ({
      page,
    }) => {
      const known = story(budget.file, budget.id);
      expect(known.stretches.length).toBe(budget.parts);
      await open(page, budget.file, budget.id);
      const { parts, dividers } = await drawn(page);
      expect(parts.length).toBe(budget.parts);
      for (const [stretch, part] of parts.entries()) holds(part, known, stretch);
      // Each part stands apart from the next, with a divider naming the commit between.
      expect(dividers.length).toBe(budget.parts - 1);
      for (const [at, divider] of dividers.entries()) {
        const left = parts[at] as Drawn;
        const right = parts[at + 1] as Drawn;
        expect(left.axis.to).toBeLessThan(divider.x);
        expect(divider.x).toBeLessThan(right.axis.from);
        expect(divider.text).toContain("Measured");
        expect(divider.text).toContain("differently");
        const commits = known.stretches[at + 1]?.remeasured?.commits?.commits ?? [];
        const commit = commits[commits.length - 1];
        if (!commit) throw new Error(`stretch ${at + 1} names no commit`);
        expect(divider.text).toContain(commit.sha.slice(0, 7));
        expect(divider.href).toBe(commit.url);
        expect(known.stretches[at + 1]?.remeasured?.changed).toContain(budget.changed);
      }
    });
  }

  test("its page shows the regression open then closed as measured differently, and its row's trend holds only the newest stretch", async ({
    page,
  }) => {
    const known = story("pages/docs/budgets.yaml", "score");
    const closed = known.regressions.find(
      (regression) => regression.state === "measured_differently",
    );
    if (!closed?.closed_by)
      throw new Error("score's regression was not closed as measured differently");
    await page.clock.install({ time: NOW });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(
      `${consumer.url}/explorer.html#/budget/${encodeURIComponent("page/docs")}/${encodeURIComponent("pages/docs/budgets.yaml")}/score`,
    );
    const item = page.locator(".obs-regression[data-state=measured_differently]");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Measured differently");
    await expect(item).toContainText("changed its unit");
    await expect(item).toContainText("while it was worse");
    const ended = closed.closed_by.commits[closed.closed_by.commits.length - 1];
    await expect(item.locator(`a[href="${ended?.url}"]`)).toHaveCount(1);
    await expect(item).toContainText(ended?.sha.slice(0, 7) ?? "");

    // The row in a list draws its newest stretch alone.
    const list = consumer.history.json<HistoryList>([
      "history",
      "list",
      "--unit",
      SITE,
      "--search",
      "score",
      "--since",
      SINCE,
      "--until",
      UNTIL,
    ]);
    const row = list.rows.find((each) => each.id === "score");
    const newest = known.stretches[known.stretches.length - 1];
    if (!row || !newest) throw new Error("no score row");
    expect(row.trend.every((point) => ms(point.at) >= ms(newest.from))).toBe(true);
    await open(page, "pages/docs/budgets.yaml", "score");
    const trend = page.locator("section[aria-label=Trend] [data-part=point]");
    await expect(trend).toHaveCount(known.row.trend.length);
    const times = await trend.evaluateAll((points) =>
      points.map((point) => point.getAttribute("data-at") ?? ""),
    );
    expect(times.every((at) => ms(at) >= ms(newest.from))).toBe(true);
  });
});

test.describe("a budget no longer declared", () => {
  const removedRoutes = [
    {
      name: "the static export",
      url: () =>
        `${consumer.url}/explorer.html#/budget/site-wide/${encodeURIComponent("shared/budgets.yaml")}/old-metric`,
    },
    {
      name: "the live source",
      url: () =>
        `${consumer.url}/live.html#/budget/${encodeURIComponent(SITE)}/${encodeURIComponent("shared/budgets.yaml")}/old-metric`,
    },
  ];
  for (const route of removedRoutes) {
    test(`opens from its address over ${route.name}, says so with the commit, its regression ended`, async ({
      page,
    }) => {
      const known = story("shared/budgets.yaml", "old-metric");
      const removed = known.row.removed;
      const commit = removed?.commits.commits[removed.commits.commits.length - 1];
      if (!removed || !commit) throw new Error("old-metric is not removed");
      await page.clock.install({ time: NOW });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(route.url());
      const notice = page.locator(".obs-removed");
      await expect(notice).toContainText("No longer declared");
      await expect(notice.locator(`a[href="${commit.url}"]`)).toHaveCount(1);
      await expect(notice).not.toContainText("worse then");
      expect(known.row.state).toBe("normal");
      expect(known.row.regression ?? null).toBeNull();
      await expect(page.locator("[data-part=stretch]").first()).toBeVisible();
      // It is in no list or count.
      await page.goto(route.url().replace(/#.*$/, "#/"));
      await expect(page.locator("li.obs-row").first()).toBeVisible();
      await expect(page.locator('li.obs-row[data-id="old-metric"]')).toHaveCount(0);
      const total = await page.locator("[data-total=budgets] .obs-count").textContent();
      const list = consumer.history.json<HistoryList>(["history", "list", "--limit", "1"]);
      expect(Number(total?.replaceAll(",", ""))).toBe(list.totals.budgets);
      const searched = consumer.history.json<HistoryList>([
        "history",
        "list",
        "--search",
        "old-metric",
      ]);
      expect(searched.totals.budgets).toBe(0);
    });
  }
});

/** The range strip's drawn marks, in screen x. */
async function strip(page: Page, section = "Range") {
  return page.locator(`section[aria-label="${section}"] svg`).evaluate((svg) => {
    const on = (element: Element, x: number) => {
      const matrix = (element as SVGGraphicsElement).getScreenCTM();
      if (!matrix) throw new Error("no screen transform");
      return matrix.a * x + matrix.e;
    };
    const attr = (element: Element | null, name: string) => Number(element?.getAttribute(name));
    const baseline = svg.querySelector("[data-part=baseline]") as Element;
    const expected = svg.querySelector("[data-part=expected]") as Element;
    const samples = svg.querySelector("[data-part=samples]");
    const value = svg.querySelector("[data-part=value]") as Element;
    return {
      baseline: on(baseline, attr(baseline, "x1")),
      expected: [
        on(expected, attr(expected, "x")),
        on(expected, attr(expected, "x") + attr(expected, "width")),
      ],
      samples: samples
        ? [on(samples, attr(samples, "x1")), on(samples, attr(samples, "x2"))]
        : null,
      value: on(value, attr(value, "cx")),
    };
  });
}

test.describe("RangeStrip, TrendSpark and ShiftTimeline", () => {
  const STRIPS = [
    { id: "lcp-ms", file: "pages/home/budgets.yaml", direction: "max" },
    { id: "build-seconds", file: "pages/docs/budgets.yaml", direction: "max" },
    { id: "frame-rate", file: "pages/home/budgets.yaml", direction: "min" },
    { id: "score", file: "pages/docs/budgets.yaml", direction: "min" },
  ];
  for (const each of STRIPS) {
    test(`RangeStrip places ${each.id} (${each.direction === "max" ? "lower" : "higher"} is better) on one scale, worse to the right`, async ({
      page,
    }) => {
      const known = story(each.file, each.id);
      const row = known.row;
      const baseline = row.baseline;
      if (
        !baseline ||
        row.current === undefined ||
        row.current === null ||
        row.position === undefined ||
        row.position === null
      ) {
        throw new Error(`${each.id} has no position`);
      }
      expect(row.direction).toBe(each.direction);
      await open(page, each.file, each.id);
      const drawnStrip = await strip(page);
      const worse = (value: number) =>
        (row.direction === "max" ? value - baseline.mean : baseline.mean - value) / baseline.sd;
      // The scale from the baseline and one end of the expected range, then every other mark.
      const ends = [worse(baseline.low), worse(baseline.high)];
      const px = (Math.max(...drawnStrip.expected) - drawnStrip.baseline) / Math.max(...ends);
      expect(px).toBeGreaterThan(0);
      expect(
        Math.abs(Math.min(...drawnStrip.expected) - (drawnStrip.baseline + Math.min(...ends) * px)),
      ).toBeLessThan(0.5);
      expect(Math.abs(drawnStrip.value - (drawnStrip.baseline + row.position * px))).toBeLessThan(
        0.5,
      );
      // Right is worse: the expected range's worse end, high under max and low under min, is
      // the right one, and the value stands on the side its position says.
      const [lowX, highX] = [
        drawnStrip.baseline + worse(baseline.low) * px,
        drawnStrip.baseline + worse(baseline.high) * px,
      ];
      expect(each.direction === "max" ? highX > lowX : lowX > highX).toBe(true);
      expect(Math.sign(drawnStrip.value - drawnStrip.baseline)).toBe(Math.sign(row.position));
      if (row.samples) {
        if (!drawnStrip.samples) throw new Error(`${each.id} has samples but none drawn`);
        const sampleEnds = [worse(row.samples.low), worse(row.samples.high)]
          .map((at) => drawnStrip.baseline + at * px)
          .sort((a, b) => a - b);
        const shown = [...drawnStrip.samples].sort((a, b) => a - b);
        expect(Math.abs((shown[0] ?? 0) - (sampleEnds[0] ?? 0))).toBeLessThan(0.5);
        expect(Math.abs((shown[1] ?? 0) - (sampleEnds[1] ?? 0))).toBeLessThan(0.5);
      } else {
        expect(drawnStrip.samples).toBeNull();
      }
    });
  }

  test("RangeStrip draws a worse value right of its baseline and a better one left, where lower is better and where higher is", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    const ids = ["pages/home/budgets.yaml|lcp-ms", "pages/home/budgets.yaml|frame-rate"].join(",");
    await page.goto(
      `${consumer.url}/charts.html?${new URLSearchParams({ view: "strips", unit: SITE, ids, since: SINCE, until: UNTIL })}`,
    );
    for (const [id, direction] of [
      ["lcp-ms", "max"],
      ["frame-rate", "min"],
    ] as const) {
      await expect(
        page.locator(`section[aria-label="${id} higher"] [data-part=value]`),
      ).toHaveCount(1);
      const higher = await strip(page, `${id} higher`);
      const lower = await strip(page, `${id} lower`);
      // 2.5 times its noise either way: worse to the right, as far as its position says, on
      // the scale the expected range's worse end gives.
      const baseline = story("pages/home/budgets.yaml", id).row.baseline;
      if (!baseline) throw new Error(`${id} has no baseline`);
      const worseEnd =
        (direction === "max" ? baseline.high - baseline.mean : baseline.mean - baseline.low) /
        baseline.sd;
      const px = (Math.max(...higher.expected) - higher.baseline) / worseEnd;
      const worseIs = direction === "max" ? higher : lower;
      const betterIs = direction === "max" ? lower : higher;
      expect(worseIs.value).toBeGreaterThan(worseIs.baseline);
      expect(betterIs.value).toBeLessThan(betterIs.baseline);
      expect(Math.abs(worseIs.value - worseIs.baseline - 2.5 * px)).toBeLessThan(0.5);
      expect(Math.abs(betterIs.baseline - betterIs.value - 2.5 * px)).toBeLessThan(0.5);
    }
  });

  test("TrendSpark draws every point of the trend in order", async ({ page }) => {
    const known = story("pages/home/budgets.yaml", "lcp-ms");
    await open(page, "pages/home/budgets.yaml", "lcp-ms");
    const points = await page
      .locator("section[aria-label=Trend] [data-part=point]")
      .evaluateAll((circles) =>
        circles.map((circle) => {
          const matrix = (circle as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
          const cx = Number(circle.getAttribute("cx"));
          const cy = Number(circle.getAttribute("cy"));
          return {
            at: circle.getAttribute("data-at") ?? "",
            x: matrix.a * cx + matrix.e,
            y: matrix.d * cy + matrix.f,
          };
        }),
      );
    const trend = known.row.trend;
    expect(points.map((point) => point.at)).toEqual(trend.map((point) => point.at));
    // Left to right in time, each at its time and height on one linear scale.
    const first = trend[0];
    const last = trend[trend.length - 1];
    if (!first || !last) throw new Error("an empty trend");
    const firstDrawn = points[0] as { x: number; y: number };
    const lastDrawn = points[points.length - 1] as { x: number; y: number };
    const xPer = (lastDrawn.x - firstDrawn.x) / (ms(last.at) - ms(first.at));
    const low = trend.reduce((best, point) => (point.value < best.value ? point : best));
    const high = trend.reduce((best, point) => (point.value > best.value ? point : best));
    const yLow = points[trend.indexOf(low)]?.y ?? 0;
    const yHigh = points[trend.indexOf(high)]?.y ?? 0;
    const yPer = (yHigh - yLow) / (high.value - low.value);
    expect(yPer).toBeLessThan(0);
    for (const [index, point] of trend.entries()) {
      const at = points[index] as { x: number; y: number };
      expect(Math.abs(at.x - (firstDrawn.x + (ms(point.at) - ms(first.at)) * xPer))).toBeLessThan(
        0.5,
      );
      expect(Math.abs(at.y - (yLow + (point.value - low.value) * yPer))).toBeLessThan(0.5);
    }
  });

  test("ShiftTimeline draws each shift at its time in its unit's row", async ({ page }) => {
    const known = consumer.history.json<HistoryShifts>([
      "history",
      "shifts",
      "--since",
      SINCE,
      "--until",
      UNTIL,
    ]);
    expect(known.shifts.length).toBeGreaterThan(5);
    await page.clock.install({ time: NOW });
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(
      `${consumer.url}/charts.html?${new URLSearchParams({ view: "shifts", since: SINCE, until: UNTIL })}`,
    );
    await expect(page.locator("[data-part=shift]").first()).toBeVisible();
    const shown = await page.evaluate(() => {
      const x = (element: Element, at: number) => {
        const matrix = (element as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
        return matrix.a * at + matrix.e;
      };
      const y = (element: Element, at: number) => {
        const matrix = (element as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
        return matrix.d * at + matrix.f;
      };
      return {
        rows: [...document.querySelectorAll(".obs-shift-row")].map((row) => {
          const grid = row.querySelector("line") as Element;
          return {
            unit: row.getAttribute("data-unit") ?? "",
            label: row.querySelector("text")?.textContent ?? "",
            y: y(grid, Number(grid.getAttribute("y1"))),
            shifts: [...row.querySelectorAll("[data-part=shift]")].map((circle) => ({
              id: circle.getAttribute("data-id") ?? "",
              at: circle.getAttribute("data-at") ?? "",
              x: x(circle, Number(circle.getAttribute("cx"))),
              y: y(circle, Number(circle.getAttribute("cy"))),
            })),
          };
        }),
        ticks: [...document.querySelectorAll(".visx-axis-tick")].map((tick) => {
          const line = tick.querySelector("line") as Element;
          return {
            at: x(line, Number(line.getAttribute("x1"))),
            time: Number(tick.querySelector("[data-time]")?.getAttribute("data-time")),
          };
        }),
      };
    });
    const xOf = forward(shown.ticks.map((tick) => ({ at: tick.at, value: tick.time })));
    let drawnShifts = 0;
    for (const row of shown.rows) {
      expect(row.label).toBe(row.unit);
      for (const shift of row.shifts) {
        drawnShifts += 1;
        const own = known.shifts.find(
          (each) => each.unit === row.unit && each.id === shift.id && each.at === shift.at,
        );
        if (!own)
          throw new Error(`${shift.id} at ${shift.at} is drawn in ${row.unit}, where no shift is`);
        expect(Math.abs(shift.x - xOf(ms(own.at)))).toBeLessThan(1);
        expect(Math.abs(shift.y - row.y)).toBeLessThan(0.5);
      }
    }
    expect(drawnShifts).toBe(known.shifts.length);
  });
});

const LCP = { file: "pages/home/budgets.yaml", id: "lcp-ms" };
const WEEK = { since: "2026-01-02T06:00:00Z" };
const HOUR = 3_600_000;

interface At {
  x: number;
  y: number;
}
interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// llmlint: ignore-block[e2e_uses_accessible_selectors] What this reads is where the cursor, its labels and the axes' labels were drawn, which no role or name says; what a person acts on is found by role.
/** Where the cursor's lines, its labels and every visible axis label stand on screen. */
async function cursorOf(page: Page) {
  return chart(page).evaluate((figure) => {
    const edges = (element: Element): Edges => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const one = (selector: string): Element => {
      const found = figure.querySelector(selector);
      if (!found) throw new Error(`the chart draws no ${selector}`);
      return found;
    };
    const time = edges(one("[data-part=cursor] line[data-axis=time]"));
    const value = edges(one("[data-part=cursor] line[data-axis=value]"));
    const labels = (["value", "time"] as const).map((axis) => {
      const label = one(`[data-cursor-label=${axis}]`);
      return { axis, text: label.textContent ?? "", ...edges(label) };
    });
    const ticks = [...figure.querySelectorAll("text")]
      .filter((text) => getComputedStyle(text).visibility === "visible")
      .map((text) => ({ text: text.textContent ?? "", ...edges(text) }));
    return {
      x: (time.left + time.right) / 2,
      y: (value.top + value.bottom) / 2,
      labels,
      ticks,
      figure: edges(figure),
    };
  });
}

/** Each measurement's dot on screen, in the order drawn. */
async function dots(page: Page): Promise<At[]> {
  return chart(page)
    .locator("[data-part=point] circle")
    .evaluateAll((circles) =>
      circles.map((circle) => {
        const box = circle.getBoundingClientRect();
        return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
      }),
    );
}
// llmlint: ignore-end[e2e_uses_accessible_selectors]

const present = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`no ${what}`);
  return value;
};

/** Hold the cursor to `point`, drawn at `at`: both lines, both labels, and no label of either
 * axis under them or outside the chart. */
async function restsOn(page: Page, point: BudgetPoint, at: At) {
  const sha = point.commit ? ` · ${short(point.commit)}` : "";
  const said = [reading(point.value, "ms"), `Measured ${clock(point.measured_at)}${sha}`];
  await expect
    .poll(async () => (await cursorOf(page)).labels.map((label) => label.text))
    .toEqual(said);
  const cursor = await cursorOf(page);
  expect(Math.abs(cursor.x - at.x)).toBeLessThan(1);
  expect(Math.abs(cursor.y - at.y)).toBeLessThan(1);
  for (const label of cursor.labels) {
    expect(label.left).toBeGreaterThanOrEqual(cursor.figure.left - 0.5);
    expect(label.right).toBeLessThanOrEqual(cursor.figure.right + 0.5);
    expect(label.bottom).toBeLessThanOrEqual(cursor.figure.bottom + 0.5);
    const covered = cursor.ticks.filter(
      (tick) =>
        tick.left < label.right &&
        tick.right > label.left &&
        tick.top < label.bottom &&
        tick.bottom > label.top,
    );
    expect(covered, `under ${label.text}`).toEqual([]);
  }
}

/** Serve lcp-ms's story over the export as `change` makes it; answers what the page then holds. */
function changedStory(page: Page, change: (story: HistoryBudget) => HistoryBudget): HistoryBudget {
  const path = `budgets/${keyOf(consumer, LCP.id)}.json`;
  serveChanged<HistoryBudget>(page, consumer, path, change);
  return change(exported<HistoryBudget>(consumer, path));
}

const later = (at: string, by: number) => new Date(ms(at) + by).toISOString().replace(".000Z", "Z");

/** The story with a measurement almost on top of the one before it, one with no commit and one
 * whose commit has no address. */
const PAIR = 5;
const BARE = 8;
const UNLINKED = 11;
function awkward(story: HistoryBudget): HistoryBudget {
  const points = story.points.map((point, at): BudgetPoint => {
    if (at === PAIR) {
      const before = present(story.points[PAIR - 1], "point before the pair");
      return { ...point, measured_at: later(before.measured_at, 10 * 60_000), value: before.value };
    }
    if (at === BARE) return { ...point, commit: null };
    if (at === UNLINKED && point.commit)
      return { ...point, commit: { ...point.commit, url: null } };
    return point;
  });
  return { ...story, points };
}

type Way = "pointer" | "touch" | "keyboard";

/** Open the popover of the measurement at `index`, reaching it as `way` does. */
async function choose(page: Page, way: Way, index: number, count: number) {
  if (way !== "keyboard") {
    const { x, y } = present((await dots(page))[index], `dot ${index}`);
    if (way === "pointer") await page.mouse.click(x, y);
    else await page.touchscreen.tap(x, y);
    return;
  }
  for (let tabs = 0; tabs < 20; tabs++) {
    if (await slider(page).evaluate((plot) => plot === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(slider(page)).toBeFocused();
  const fromEnd = count - 1 - index;
  await page.keyboard.press(fromEnd < index ? "End" : "Home");
  for (let steps = 0; steps < Math.min(index, fromEnd); steps++)
    await page.keyboard.press(fromEnd < index ? "ArrowLeft" : "ArrowRight");
  await page.keyboard.press("Enter");
}

test.describe("the commit behind a measurement", () => {
  test.use({ hasTouch: true });
  for (const way of ["pointer", "touch", "keyboard"] as const) {
    test(`by ${way}, any measurement opens its own commit, and Escape and a press outside close it`, async ({
      page,
    }) => {
      const { points } = changedStory(page, awkward);
      await open(page, LCP.file, LCP.id);
      const last = points.length - 1;
      for (const index of [20, 0, last, PAIR - 1, PAIR, BARE, UNLINKED]) {
        const point = present(points[index], `point ${index}`);
        await choose(page, way, index, points.length);
        await expect(popover(page)).toHaveCount(1);
        if (point.commit) await saysCommit(popover(page), point.commit);
        else await expect(popover(page)).toHaveText(`Measured ${clock(point.measured_at)}`);
        if (index % 2 === 0) {
          await page.keyboard.press("Escape");
          await expect(slider(page)).toBeFocused();
        } else if (way === "touch") await page.touchscreen.tap(5, 890);
        else await page.mouse.click(5, 890);
        await expect(popover(page)).toHaveCount(0);
      }
      // Another measurement's popover takes the place of the one open.
      if (way === "keyboard") return;
      await choose(page, way, 20, points.length);
      await expect(popover(page)).toHaveCount(1);
      await choose(page, way, last, points.length);
      await expect(popover(page)).toHaveCount(1);
      await saysCommit(popover(page), present(points[last]?.commit ?? undefined, "last commit"));
    });
  }

  test("its title leads to the recorded address in a new tab, beside the consumer's own mark and additions", async ({
    page,
  }) => {
    const known = story(LCP.file, LCP.id);
    const commit = present(known.points[20]?.commit ?? undefined, "commit");
    await open(page, LCP.file, LCP.id);
    await choose(page, "pointer", 20, known.points.length);
    // llmlint: ignore[e2e_uses_accessible_selectors] The mark is hidden from assistive technology on purpose, so it has no role or name.
    await expect(popover(page).getByRole("link").locator("svg")).toHaveCount(1);
    expect(await follow(page)).toBe(commit.url);

    await open(page, LCP.file, LCP.id, { page: "yes" });
    await choose(page, "pointer", 20, known.points.length);
    const title = popover(page).getByRole("link", { name: commit.summary, exact: true });
    await expect(title).toContainText("↗");
    // llmlint: ignore[e2e_uses_accessible_selectors] The library's mark, hidden from assistive technology on purpose, is what must be gone.
    await expect(title.locator("svg")).toHaveCount(0);
    await expect(popover(page).getByRole("link", { name: `Build ${short(commit)}` })).toBeVisible();
  });

  for (const way of ["pointer", "touch", "keyboard"] as const) {
    test(`by ${way}, a suspected commit's mark opens that commit, though another's measurement is nearer`, async ({
      page,
    }) => {
      const moved = (budget: HistoryBudget): HistoryBudget => {
        const suspect = present(budget.row.suspects?.commits[0], "suspect");
        const own = budget.points.findIndex((point) => point.commit?.sha === suspect.sha);
        const before = present(budget.points[own - 1], "measurement before the suspect's");
        const at = later(before.measured_at, 60_000);
        const earlier = (commit: Commit) =>
          commit.sha === suspect.sha ? { ...commit, committed_at: at } : commit;
        const inside = <S extends { commits: Commit[] }>(suspects: S | null | undefined) =>
          suspects ? { ...suspects, commits: suspects.commits.map(earlier) } : null;
        return {
          ...budget,
          row: { ...budget.row, suspects: inside(budget.row.suspects) },
          regressions: budget.regressions.map((each) => ({
            ...each,
            suspects: inside(each.suspects),
          })),
        };
      };
      const known = changedStory(page, moved);
      const suspect = present(known.row.suspects?.commits[0], "suspect");
      await open(page, LCP.file, LCP.id);
      const mark = page.getByRole("button", { name: `Suspected commit ${short(suspect)}` });
      // llmlint: ignore[e2e_uses_accessible_selectors] The mark is found by role; its diamond, above the plot, is one shape of it.
      const diamond = await mark.locator("path").boundingBox();
      const box = present(diamond ?? undefined, "diamond");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const nearest = (await dots(page)).reduce(
        (best, dot, index) =>
          Math.abs(dot.x - x) < best.away ? { index, away: Math.abs(dot.x - x) } : best,
        { index: -1, away: Number.POSITIVE_INFINITY },
      );
      expect(known.points[nearest.index]?.commit?.sha).not.toBe(suspect.sha);
      if (way === "pointer") await page.mouse.click(x, y);
      else if (way === "touch") await page.touchscreen.tap(x, y);
      else {
        await slider(page).focus();
        for (let tabs = 0; tabs < 10; tabs++) {
          if (await mark.evaluate((each) => each === document.activeElement)) break;
          await page.keyboard.press("Tab");
        }
        await expect(mark).toBeFocused();
        await page.keyboard.press("Enter");
      }
      await saysCommit(popover(page), suspect);
      await page.keyboard.press("Escape");
      await expect(popover(page)).toHaveCount(0);
      await expect(mark).toBeFocused();
    });
  }
});

test.describe("the cursor reads a measurement off both axes", () => {
  test("it rests on the latest, follows the pointer and the arrow keys, and its hash opens the commit", async ({
    page,
  }) => {
    const known = changedStory(page, (budget) => budget);
    await open(page, LCP.file, LCP.id, WEEK);
    const points = known.points.filter((point) => ms(point.measured_at) >= ms(WEEK.since));
    const drawnAt = await dots(page);
    expect(drawnAt).toHaveLength(points.length);
    const last = points.length - 1;
    const holdsAt = (index: number) =>
      restsOn(
        page,
        present(points[index], `point ${index}`),
        present(drawnAt[index], `dot ${index}`),
      );
    await holdsAt(last);

    const box = present((await chart(page).boundingBox()) ?? undefined, "chart");
    for (let x = box.x + 1; x < box.x + box.width; x += 37) {
      await page.mouse.move(x, box.y + box.height / 2);
      await holdsAt(
        drawnAt.reduce(
          (best, dot, index) =>
            Math.abs(dot.x - x) < Math.abs(present(drawnAt[best], "dot").x - x) ? index : best,
          0,
        ),
      );
    }
    await page.mouse.move(0, 0);
    await holdsAt(last);

    await slider(page).focus();
    await page.keyboard.press("ArrowRight");
    await holdsAt(last);
    await page.keyboard.press("ArrowLeft");
    await holdsAt(last - 1);
    const spoken = present(points[last - 1], "measurement");
    await expect(slider(page)).toHaveAttribute(
      "aria-valuetext",
      `${reading(spoken.value, "ms")}, measured ${clock(spoken.measured_at)}, commit ${short(present(spoken.commit ?? undefined, "commit"))}`,
    );
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowLeft");
    await holdsAt(0);

    for (const index of [last, 30]) {
      await page.mouse.move(0, 0);
      if (index !== last) {
        await slider(page).focus();
        await page.keyboard.press("Home");
        for (let steps = 0; steps < index; steps++) await page.keyboard.press("ArrowRight");
      } else await slider(page).blur();
      const commit = present(points[index]?.commit ?? undefined, `commit of ${index}`);
      const hash = chart(page).getByRole("button", { name: `Commit ${short(commit)}` });
      if (index === last) await hash.click();
      else {
        await hash.focus();
        await page.keyboard.press("Enter");
      }
      await saysCommit(popover(page), commit);
      await page.keyboard.press("Escape");
      await expect(hash).toBeFocused();
      await holdsAt(index);
    }
  });

  test("a value whose unit is long is read whole, clear of the first measurement", async ({
    page,
  }) => {
    const known = changedStory(page, (budget) => ({
      ...budget,
      stretches: budget.stretches.map((stretch) => ({ ...stretch, measure_unit: "requests" })),
    }));
    await open(page, LCP.file, LCP.id);
    await slider(page).focus();
    await page.keyboard.press("Home");
    const first = present(known.points[0], "point");
    await expect
      .poll(async () => (await cursorOf(page)).labels[0]?.text)
      .toBe(reading(first.value, "requests"));
    const { labels, figure } = await cursorOf(page);
    expect(labels[0]?.left).toBeGreaterThanOrEqual(figure.left);
    expect(labels[0]?.right).toBeLessThan(present((await dots(page))[0], "dot").x - 3);
  });
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("a tap moves the cursor and opens the commit, and the cursor stays there once it closes, until another tap", async ({
    page,
  }) => {
    const known = changedStory(page, (budget) => budget);
    await open(page, LCP.file, LCP.id, WEEK);
    const points = known.points.filter((point) => ms(point.measured_at) >= ms(WEEK.since));
    const drawnAt = await dots(page);
    for (const index of [Math.floor(points.length / 2), 0]) {
      const point = present(points[index], `point ${index}`);
      const at = present(drawnAt[index], `dot ${index}`);
      await page.touchscreen.tap(at.x, at.y);
      await saysCommit(popover(page), present(point.commit ?? undefined, "commit"));
      const box = present((await popover(page).boundingBox()) ?? undefined, "popover");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      await page.touchscreen.tap(200, 830);
      await expect(popover(page)).toHaveCount(0);
      await restsOn(page, point, at);
    }
  });
});

test.describe("read far from UTC", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  test("every day's tick stands at its midnight UTC, left of what was measured just after it", async ({
    page,
  }) => {
    const known = changedStory(page, (budget) => budget);
    await open(page, LCP.file, LCP.id, WEEK);
    const part = present((await drawn(page)).parts[0], "chart part");
    const days = part.xTicks.filter((tick) => /^[A-Z][a-z]{2} \d+$/.test(tick.text));
    expect(days.length).toBeGreaterThan(3);
    for (const tick of days) expect(tick.time % (24 * HOUR)).toBe(0);
    let held = 0;
    for (const tick of days) {
      const after = known.points.find(
        (point) => ms(point.measured_at) > tick.time && ms(point.measured_at) < tick.time + HOUR,
      );
      if (!after) continue;
      const dot = present(
        part.points.find((point) => point.at === after.measured_at),
        "its dot",
      );
      expect(dot.x).toBeGreaterThan(tick.at);
      held += 1;
    }
    expect(held).toBeGreaterThan(0);

    // Over a day the ticks between midnights give their hour, not a day they do not start.
    await open(page, LCP.file, LCP.id, { since: "2026-01-08T06:00:00Z" });
    const { xTicks } = present((await drawn(page)).parts[0], "chart part");
    expect(xTicks.length).toBeGreaterThan(2);
    for (const tick of xTicks) {
      const at = new Date(tick.time).toISOString();
      expect(tick.text).toBe(at.endsWith("T00:00:00.000Z") ? "Jan 9" : at.slice(11, 16));
    }
  });

  test("an axis within one day names it once, on the first of its hours", async ({ page }) => {
    await open(page, LCP.file, LCP.id, { since: "2026-01-09T01:00:00Z" });
    const { xTicks } = present((await drawn(page)).parts[0], "chart part");
    expect(xTicks.length).toBeGreaterThan(2);
    const hours = xTicks.map((tick) => new Date(tick.time).toISOString().slice(11, 16));
    expect(xTicks.map((tick) => tick.text)).toEqual([`Jan 9 ${hours[0]}`, ...hours.slice(1)]);
  });

  test("an axis with room for few ticks still has two days to read every time off", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    // Two ticks over these eight days would be a week apart, and only one Sunday is among them.
    await open(page, LCP.file, LCP.id, { since: "2026-01-01T12:00:00Z" });
    const { xTicks } = present((await drawn(page)).parts[0], "chart part");
    expect(xTicks).toHaveLength(2);
    for (const tick of xTicks) {
      expect(tick.time % (24 * HOUR)).toBe(0);
      expect(tick.text).toBe(`Jan ${new Date(tick.time).getUTCDate()}`);
    }
  });
});

const percentage = (page: Page) =>
  chart(page).getByRole("combobox", { name: "Expected range", exact: true });

test("nothing about a measurement is written under the plot", async ({ page }) => {
  await open(page, LCP.file, LCP.id);
  const known = story(LCP.file, LCP.id);
  const latest = present(known.points.at(-1), "measurement");
  await expect(chart(page)).toContainText(reading(latest.value, "ms"));
  expect(await chart(page).innerText()).not.toMatch(/(Sample|Expected) range [\d−]/);
  const { labels, figure } = await cursorOf(page);
  // The cursor's time is the last thing the chart shows.
  const time = present(labels[1], "time label");
  expect(figure.bottom - time.bottom).toBeLessThan(6);
});

// llmlint: ignore-block[e2e_uses_accessible_selectors] A line's dashes have no role or name; the library names the parts it draws for exactly this.
test("the limit's swatch is the chart's own dashed line, at least two dashes of it", async ({
  page,
}) => {
  await open(page, LCP.file, LCP.id);
  const dashes = (line: Locator) =>
    line.evaluate((each) => {
      const { strokeDasharray, strokeWidth, stroke } = getComputedStyle(each);
      return { strokeDasharray, strokeWidth, stroke };
    });
  const swatch = chart(page).getByText("Limit", { exact: true }).locator("line");
  const drawnLine = await dashes(chart(page).locator("[data-part=limit]"));
  expect(await dashes(swatch)).toEqual(drawnLine);
  const [dash = 0, gap = 0] = drawnLine.strokeDasharray.split(",").map(Number.parseFloat);
  const width = present((await swatch.boundingBox()) ?? undefined, "swatch").width;
  expect(dash).toBeGreaterThan(0);
  expect(width).toBeGreaterThanOrEqual(2 * dash + gap);
});
// llmlint: ignore-end[e2e_uses_accessible_selectors]

for (const { own, offered } of [
  { own: 0.997, offered: ["80%", "90%", "95%", "99%", "99.7%"] },
  { own: 0.985, offered: ["80%", "90%", "95%", "98.5%", "99%", "99.7%"] },
]) {
  test(`with a repository's own setting of ${own}, the tooltip alone says what the range is and at which percentage`, async ({
    page,
  }) => {
    changedStory(page, (budget) => ({
      ...budget,
      analysis: {
        ...budget.analysis,
        confidence: { ...budget.analysis.confidence, value: own },
      },
    }));
    await open(page, LCP.file, LCP.id);
    await expect(percentage(page).getByRole("option")).toHaveText(offered);
    const about = chart(page).getByRole("button", { name: "About the expected range" });
    const says = async (percent: string) => {
      await expect(page.getByText(/prediction interval/i)).toHaveCount(0);
      await about.hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        `Prediction interval at ${percent}: where the next result should fall ${percent} of the time if nothing changed.`,
      );
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    };
    await says(`${own * 100}%`);
    await percentage(page).selectOption("90%");
    await says("90%");
  });
}

test("a percentage chosen in the chart redraws every range on the page and moves nothing else", async ({
  page,
}) => {
  // Recorded at 95%, so that one choice narrows it and another widens it.
  const recorded = <S extends { mean: number; sd: number; measurements: number }>(step: S): S => ({
    ...step,
    ...expectedRange(step, 0.95),
  });
  const known = changedStory(page, (budget) => ({
    ...budget,
    analysis: {
      ...budget.analysis,
      confidence: { ...budget.analysis.confidence, value: 0.95 },
    },
    steps: budget.steps.map(recorded),
    row: {
      ...budget.row,
      baseline: budget.row.baseline ? recorded(budget.row.baseline) : null,
    },
  }));
  // A page's rows come from the export's index.
  serveChanged<HistoryIndex>(page, consumer, "index.json", (index) => ({
    ...index,
    rows: index.rows.map((row) =>
      row.unit === SITE && row.id === LCP.id && row.baseline
        ? { ...row, baseline: recorded(row.baseline) }
        : row,
    ),
  }));
  await open(page, LCP.file, LCP.id, { page: "yes" });
  const baseline = present(known.row.baseline ?? undefined, "baseline");
  // llmlint: ignore-block[e2e_uses_accessible_selectors] Which range each part draws and where every other mark stands have no role or name; the library publishes them as data attributes and positions.
  const ranges = () =>
    page.evaluate(() => {
      const read = (selector: string) =>
        [...document.querySelectorAll(selector)].map((each) => ({
          low: Number(each.getAttribute("data-low")),
          high: Number(each.getAttribute("data-high")),
          height: each.getBoundingClientRect().height,
          width: each.getBoundingClientRect().width,
        }));
      return {
        chart: read("figure [data-part=band]"),
        strips: read("[data-part=expected]"),
        trends: read(".obs-trend-band"),
      };
    });
  /** Everything a choice must leave as it was. */
  const rest = () =>
    page.evaluate(() => {
      const where = (selector: string) =>
        [...document.querySelectorAll(selector)].map((each) => {
          const { x, y, width, height } = each.getBoundingClientRect();
          return [x, y, width, height].map((side) => Math.round(side * 10));
        });
      return {
        marks: where(
          "circle, [data-part=limit], [data-part=step], [data-part=samples], [data-part=baseline], [data-part=suspect], .visx-axis-tick line, .obs-trend-line",
        ),
        // A strip's own words give its range, which is what a choice changes.
        rows: [...document.querySelectorAll("li.obs-row")].map((row) =>
          row.textContent?.replaceAll(/Expected range \S+ \S+ to \S+ \w+/g, ""),
        ),
      };
    });
  // llmlint: ignore-end[e2e_uses_accessible_selectors]
  const settings = async () => {
    const button = page.getByRole("button", { name: "Settings", exact: true });
    await button.focus();
    const text = await page.getByRole("tooltip").innerText();
    await button.blur();
    return text;
  };
  const steps = page.getByRole("list", { name: "Baseline steps" }).getByRole("listitem");
  const near = (shown: number, expected: number) =>
    expect(Math.abs(shown - expected)).toBeLessThan(1e-6 * Math.max(1, Math.abs(expected)));
  const holdsRange = async (
    rangeOf: (step: HistoryBudget["steps"][number]) => { low: number; high: number },
  ) => {
    const shown = await ranges();
    expect(shown.chart).toHaveLength(known.steps.length);
    for (const [index, step] of known.steps.entries()) {
      near(shown.chart[index]?.low ?? Number.NaN, rangeOf(step).low);
      near(shown.chart[index]?.high ?? Number.NaN, rangeOf(step).high);
      await expect(steps.nth(known.steps.length - 1 - index)).toContainText(
        `Expected range ${reading(rangeOf(step).low, "ms")} to ${reading(rangeOf(step).high, "ms")}`,
      );
    }
    const newest = present(
      known.steps.find((step) => step.mean === baseline.mean),
      "newest step",
    );
    for (const each of [...shown.strips, ...shown.trends]) {
      near(each.low, rangeOf(newest).low);
      near(each.high, rangeOf(newest).high);
    }
    // The strip and trend beside the chart, and the row's own.
    expect(shown.strips.length).toBeGreaterThanOrEqual(2);
    expect(shown.trends.length).toBeGreaterThanOrEqual(2);
    return shown;
  };

  const asRecorded = await holdsRange((step) => ({ low: step.low, high: step.high }));
  const before = { ...(await rest()), settings: await settings() };
  expect(before.marks.length).toBeGreaterThan(300);
  for (const [percent, confidence] of [
    ["80%", 0.8],
    ["99.7%", 0.997],
  ] as const) {
    await percentage(page).selectOption(percent);
    const drawnNow = await holdsRange((step) => expectedRange(step, confidence));
    for (const part of ["chart", "strips", "trends"] as const) {
      const side = part === "strips" ? "width" : "height";
      const [was, now] = [asRecorded[part][0]?.[side] ?? 0, drawnNow[part][0]?.[side] ?? 0];
      if (confidence > 0.95) expect(now, part).toBeGreaterThanOrEqual(was);
      else expect(now, part).toBeLessThan(was);
    }
    expect({ ...(await rest()), settings: await settings() }).toEqual(before);
  }
});

test("a range far wider than the recorded one is cut at the plot's edge", async ({ page }) => {
  const narrow = <S extends { mean: number; sd: number }>(step: S): S => ({
    ...step,
    low: step.mean - step.sd / 100,
    high: step.mean + step.sd / 100,
  });
  // One measurement a step: at 99.7% its range is hundreds of standard deviations wide.
  changedStory(page, (budget) => ({
    ...budget,
    steps: budget.steps.map((step) => ({ ...narrow(step), measurements: 2 })),
  }));
  await open(page, LCP.file, LCP.id);
  const known = await drawn(page);
  await percentage(page).selectOption("99.7%");
  const wide = await drawn(page);
  expect(wide.parts[0]?.points).toEqual(known.parts[0]?.points);
  // llmlint: ignore[e2e_uses_accessible_selectors] The value axis's line has no role or name, and its ends are the plot's edges.
  const line = chart(page).locator(".obs-axis-y .visx-axis-line");
  const axis = present((await line.boundingBox()) ?? undefined, "value axis");
  for (const band of wide.parts[0]?.bands ?? []) {
    expect(Math.min(band.y1, band.y2)).toBeLessThan(axis.y + 1.5);
    expect(Math.max(band.y1, band.y2)).toBeGreaterThan(axis.y + axis.height - 1.5);
  }
});
