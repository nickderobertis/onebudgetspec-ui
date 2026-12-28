// What a history chart drew, read back in screen coordinates, and held to the budget document
// it was drawn from: each point at its time and value, each baseline step at its mean inside
// its expected range, the limit at each level it had, and each suspected commit at its time.
import { expect, type Page } from "@playwright/test";
import type { Story } from "./documents";
import { present } from "./journey";

interface Tick {
  at: number;
  value: number;
}

// llmlint: ignore-block[e2e_uses_accessible_selectors] What this reads is where each mark was drawn, which no role or text says: the library publishes each mark's part, time and step as data attributes for exactly this.
/** Every part of the chart on `page`, in screen coordinates. */
export async function drawn(page: Page) {
  await expect(page.locator("[data-part=stretch]").first()).toBeVisible();
  return page.evaluate(() => {
    const within = (part: Element, selector: string): Element => {
      const found = part.querySelector(selector);
      if (!found) throw new Error(`a chart part holds no ${selector}`);
      return found;
    };
    const on = (element: Element, x: number, y: number) => {
      // Every element read here is a mark inside the chart's own <svg>.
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
      const a = on(element, number(element, "x"), number(element, "y"));
      const b = on(
        element,
        number(element, "x") + number(element, "width"),
        number(element, "y") + number(element, "height"),
      );
      return { y1: a.y, y2: b.y };
    };
    return [...document.querySelectorAll("[data-part=stretch]")].map((part) => {
      const ticks = (selector: string, attribute: string, along: "x1" | "y1") =>
        [...part.querySelectorAll(`${selector} .visx-axis-tick`)].map((tick) => ({
          at: line(within(tick, "line"))[along],
          value: Number(tick.querySelector(`[${attribute}]`)?.getAttribute(attribute)),
        }));
      return {
        stretch: number(part, "data-stretch"),
        yTicks: ticks(".obs-axis-y", "data-value", "y1"),
        xTicks: ticks(".obs-axis-x", "data-time", "x1"),
        points: [...part.querySelectorAll("[data-part=point]")].map((point) => {
          const circle = within(point, "circle");
          const centre = on(circle, number(circle, "cx"), number(circle, "cy"));
          return { x: centre.x, y: centre.y, at: point.getAttribute("data-at") ?? "" };
        }),
        steps: [...part.querySelectorAll("[data-part=step]")].map((step) => ({
          step: number(step, "data-step"),
          y: line(step).y1,
        })),
        bands: [...part.querySelectorAll("[data-part=band]")].map((band) => ({
          step: number(band, "data-step"),
          ...rect(band),
        })),
        limits: [...part.querySelectorAll("[data-part=limit]")].map((path) => {
          const values =
            (path.getAttribute("d") ?? "").match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)?.map(Number) ?? [];
          const corners = [];
          for (let at = 0; at + 1 < values.length; at += 2)
            corners.push(on(path, values[at] ?? Number.NaN, values[at + 1] ?? Number.NaN));
          return corners;
        }),
        suspects: [...part.querySelectorAll("[data-part=suspect]")].map((mark) => ({
          x: line(within(mark, "line")).x1,
          sha: mark.getAttribute("data-sha"),
        })),
      };
    });
  });
}

// llmlint: ignore-end[e2e_uses_accessible_selectors]

/** A linear axis through its ticks: from a screen position to a number, and back. */
function axis(ticks: Tick[]): { of: (at: number) => number; to: (value: number) => number } {
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  const first = present(ticks[0], "first tick");
  const last = present(ticks.at(-1), "last tick");
  const slope = (last.value - first.value) / (last.at - first.at);
  return {
    of: (at) => first.value + (at - first.at) * slope,
    to: (value) => first.at + (value - first.value) / slope,
  };
}

/** Hold the chart's one part to `story`, whatever window it is of: every point, every step and
 * its expected range. */
export async function holdsWindow(page: Page, story: Story) {
  const parts = await drawn(page);
  expect(parts.length).toBe(1);
  const part = present(parts[0], "chart part");
  const y = axis(part.yTicks);
  const x = axis(part.xTicks);
  const pixel = Math.abs(y.of(1) - y.of(0));
  const near = (value: number) => pixel * 0.75 + Math.abs(value) * 1e-9;
  const points = story.points.filter((point) => point.stretch === part.stretch);
  expect(part.points.map((point) => point.at)).toEqual(points.map((point) => point.measured_at));
  for (const [index, point] of points.entries()) {
    const shown = present(part.points[index], `point ${index} drawn`);
    expect(Math.abs(shown.x - x.to(Date.parse(point.measured_at)))).toBeLessThan(1);
    expect(Math.abs(y.of(shown.y) - point.value)).toBeLessThan(near(point.value));
  }
  const from = Date.parse(points[0]?.measured_at ?? "");
  const to = Date.parse(points[points.length - 1]?.measured_at ?? "");
  const steps = story.steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        step.stretch === part.stretch && Date.parse(step.to) >= from && Date.parse(step.from) <= to,
    );
  expect(steps.length).toBeGreaterThan(0);
  expect(part.steps.map((step) => step.step).sort()).toEqual(
    steps.map(({ index }) => index).sort(),
  );
  for (const { step, index } of steps) {
    const level = part.steps.find((each) => each.step === index);
    const band = part.bands.find((each) => each.step === index);
    if (!level || !band) throw new Error(`step ${index} is not drawn`);
    expect(Math.abs(y.of(level.y) - step.mean)).toBeLessThan(near(step.mean));
    expect(Math.abs(y.of(Math.min(band.y1, band.y2)) - step.high)).toBeLessThan(near(step.high));
    expect(Math.abs(y.of(Math.max(band.y1, band.y2)) - step.low)).toBeLessThan(
      near(step.low) + (step.high - step.low < pixel ? pixel : 0),
    );
  }
  return { part, points, steps, x, y, near };
}

/** Hold the chart to `story` as {@link holdsWindow} does, over a window that holds more than one
 * step, a limit that changed and a suspect: each limit level and the suspect too. */
export async function holdsChart(page: Page, story: Story): Promise<void> {
  const { part, points, steps, x, y, near } = await holdsWindow(page, story);
  expect(steps.length).toBeGreaterThan(1);
  // The limit: one line, at each level a point's limit had, changing where it changed.
  const levels = [
    ...new Set(points.flatMap((point) => (typeof point.limit === "number" ? [point.limit] : []))),
  ];
  expect(levels.length).toBeGreaterThan(1);
  const corners = part.limits.flat();
  for (const corner of corners) {
    expect(Math.min(...levels.map((level) => Math.abs(y.of(corner.y) - level)))).toBeLessThan(
      near(Math.max(...levels)),
    );
  }
  const changed = points.find(
    (point, index) => index > 0 && point.limit !== points[index - 1]?.limit,
  );
  if (!changed) throw new Error("the limit never changes in the window");
  expect(
    corners.some((corner) => Math.abs(corner.x - x.to(Date.parse(changed.measured_at))) < 1),
  ).toBe(true);
  // The suspected commit, at its time, opening the commit whose title links to its page on the host.
  const suspect = story.row.suspects?.commits[0];
  if (!suspect) throw new Error("no suspected commit");
  const marks = part.suspects.filter((mark) => mark.sha === suspect.sha);
  expect(marks.length).toBe(1);
  expect(Math.abs((marks[0]?.x ?? 0) - x.to(Date.parse(suspect.committed_at)))).toBeLessThan(1);
  await page
    .getByRole("button", { name: new RegExp(`^Suspected commit ${suspect.sha.slice(0, 7)}`) })
    .click();
  const popover = page.getByRole("figure").getByRole("dialog");
  await expect(popover.getByRole("link").first()).toHaveAttribute("href", suspect.url ?? "");
  await page.keyboard.press("Escape");
}
