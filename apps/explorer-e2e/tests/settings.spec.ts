// Whose settings: two repositories that saved different settings are each judged by their own,
// and the app and every route show the values and the layer each came from. A variable, and
// then `--set` over it, win for both; the command line given the same settings answers the same
// documents.
import { expect, type Page, test } from "@playwright/test";
import { Explorer, type List, open, since } from "../support/journey";

type Analysis = Record<string, { value: number; layer: string }>;

/** Whether two documents say the same: equal but for the last bits of a figure, which two
 * builds may round otherwise. */
function same(left: unknown, right: unknown): boolean {
  if (typeof left === "number" && typeof right === "number")
    return Math.abs(left - right) <= 1e-9 * Math.max(Math.abs(left), Math.abs(right), 1);
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((each, at) => same(each, right[at]));
  if (left && right && typeof left === "object" && typeof right === "object") {
    const a = Object.keys(left);
    return (
      a.length === Object.keys(right).length &&
      a.every((key) =>
        same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
      )
    );
  }
  return left === right;
}

const settled = <T extends object>(document: T) => {
  const { observed_at: _, ...rest } = document as T & { observed_at?: string };
  return rest;
};

/** The settings the unit page of `unit` shows, opened from its hint: each label's text. */
async function shownSettings(page: Page, unit: string): Promise<string> {
  await page.goto(`${page.url().split("#")[0]}#/unit/${encodeURIComponent(unit)}`);
  await page.getByRole("button", { name: `Settings of ${unit}` }).click();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  const text = await tooltip.innerText();
  await page.keyboard.press("Escape");
  return text.replace(/\s+/g, " ");
}

/** The routes and the command line answer the same for `explorer`'s settings and `cli`'s. */
async function sameDocuments(
  explorer: Explorer,
  cli: { args: string[]; env: Record<string, string> },
) {
  const from = since(explorer.corpus.until);
  // A window that ends at a set time, so both answers name the same one.
  const until = new Date(Date.parse(explorer.corpus.until) + 86_400_000).toISOString();
  for (const [question, args] of [
    [
      `list?since=${from}&limit=200`,
      ["history", "list", ...explorer.units(), "--since", from, "--limit", "200"],
    ],
    [
      `tree?unit=acme%2Fshop&since=${from}`,
      ["history", "tree", "--unit", "acme/shop", "--since", from],
    ],
    [
      `budget?unit=acme%2Fsite&file=${encodeURIComponent("pages/home/budgets.yaml")}&id=lcp-ms&since=${from}`,
      [
        "history",
        "budget",
        "--unit",
        "acme/site",
        "--file",
        "pages/home/budgets.yaml",
        "lcp-ms",
        "--since",
        from,
      ],
    ],
  ] as const) {
    const route = `${question}&until=${until}`;
    const answered = settled(await explorer.api<object>(route));
    const expected = settled(
      explorer.cli<object>([...args, "--until", until, ...cli.args], cli.env),
    );
    expect(same(answered, expected), `${route}: ${JSON.stringify(answered).slice(0, 400)}`).toBe(
      true,
    );
  }
}

test("each repository is judged by the settings it saved, a variable and then --set over it win, and the command line given the same settings answers the same", async ({
  page,
}) => {
  const explorer = await Explorer.start("known");
  try {
    // Each by its own saved settings, from its project file.
    const units = (await explorer.api<List>("units")).units;
    const analysis = (unit: string) =>
      units.find((each) => each.unit === unit)?.analysis as Analysis;
    expect(analysis("acme/site").min_noise_ratio).toMatchObject({ value: 3.5, layer: "project" });
    expect(analysis("acme/site").confidence).toMatchObject({ value: 0.997, layer: "default" });
    expect(analysis("acme/shop").min_noise_ratio).toMatchObject({ value: 3, layer: "default" });
    expect(analysis("acme/shop").confidence).toMatchObject({ value: 0.99, layer: "project" });
    await sameDocuments(explorer, { args: [], env: {} });
    await open(page, explorer);
    expect(await shownSettings(page, "acme/site")).toContain("Smallest shift 3.5σ (project");
    expect(await shownSettings(page, "acme/site")).toContain("Expected range 99.7% (default)");
    expect(await shownSettings(page, "acme/shop")).toContain("Smallest shift 3σ (default)");
    expect(await shownSettings(page, "acme/shop")).toContain("Expected range 99% (project");

    // A variable covers both.
    const variable = { ONEBUDGETSPEC_ANALYSIS__MIN_NOISE_RATIO: "4" };
    await explorer.restart({ env: variable });
    for (const unit of (await explorer.api<List>("units")).units) {
      expect((unit.analysis as Analysis).min_noise_ratio).toMatchObject({
        value: 4,
        layer: "environment",
      });
    }
    await sameDocuments(explorer, { args: [], env: variable });
    await open(page, explorer);
    for (const unit of ["acme/site", "acme/shop"]) {
      expect(await shownSettings(page, unit)).toContain("Smallest shift 4σ (variable");
    }
    await expect(page.getByText("Your settings", { exact: true }).first()).toBeVisible();

    // --set over the variable wins for both.
    const flag = ["--set", "analysis.min_noise_ratio=5"];
    await explorer.restart({ env: variable, args: flag });
    for (const unit of (await explorer.api<List>("units")).units) {
      expect((unit.analysis as Analysis).min_noise_ratio).toMatchObject({
        value: 5,
        layer: "flag",
      });
    }
    // What it did not set stays each repository's own.
    const shop = (await explorer.api<List>("units")).units.find(
      (unit) => unit.unit === "acme/shop",
    );
    expect((shop?.analysis as Analysis | undefined)?.confidence).toMatchObject({
      value: 0.99,
      layer: "project",
    });
    await sameDocuments(explorer, { args: flag, env: variable });
    await open(page, explorer);
    for (const unit of ["acme/site", "acme/shop"]) {
      expect(await shownSettings(page, unit)).toContain("Smallest shift 5σ (flag");
    }
  } finally {
    await explorer.close();
  }
});
