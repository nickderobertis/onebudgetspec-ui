// The published package as a consumer installs it: it depends on no design system, its
// declarations take every document type from @onebudgetspec/sdk and declare none, and each
// of its entry points can be imported alone.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { WORK } from "../support/consumer";

const INSTALLED = join(WORK, "node_modules", "@onebudgetspec", "ui");
const ENTRIES = ["", "/data", "/sort", "/charts", "/lists", "/explorer"];
/** The document types onebudgetspec declares, which the library may only import. */
const DOCUMENTS = [
  "BudgetRow",
  "HistoryList",
  "HistoryTree",
  "HistoryBudget",
  "HistoryShifts",
  "HistoryChange",
  "HistoryIndex",
  "IndexRow",
  "ListedUnit",
  "Totals",
  "Regression",
  "Suspects",
  "Commit",
  "Step",
  "Change",
];

const manifest = () =>
  JSON.parse(readFileSync(join(INSTALLED, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    exports: Record<string, unknown>;
  };

test("the installed package depends on onebudgetspec's SDK and the chart packages alone", () => {
  const { dependencies = {}, peerDependencies = {} } = manifest();
  expect(Object.keys(dependencies).sort()).toEqual([
    "@onebudgetspec/sdk",
    "@visx/axis",
    "@visx/group",
    "@visx/scale",
    "@visx/shape",
  ]);
  expect(Object.keys(peerDependencies).sort()).toEqual(["react", "react-dom"]);
});

test("its declarations import every document type from @onebudgetspec/sdk and declare none", () => {
  const declarations = readdirSync(join(INSTALLED, "dist")).filter((name) =>
    name.endsWith(".d.mts"),
  );
  expect(declarations.length).toBeGreaterThan(5);
  const text = declarations
    .map((name) => readFileSync(join(INSTALLED, "dist", name), "utf8"))
    .join("\n");
  for (const type of DOCUMENTS) {
    // A type the library names is one taken from the SDK's documents, never one written out.
    expect(text).not.toMatch(new RegExp(`interface\\s+${type}\\b|type\\s+${type}\\s*=\\s*\\{`));
  }
  const imported = [
    ...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@onebudgetspec\/sdk"/g),
  ].flatMap((match) =>
    (match[1] ?? "").split(",").map((name) =>
      name
        .trim()
        .replace(/^type\s+/, "")
        // A type the library adds `dimension` to is imported under another name.
        .replace(/\s+as\s+.*$/, ""),
    ),
  );
  for (const type of [
    "BudgetRow",
    "HistoryList",
    "HistoryTree",
    "HistoryBudget",
    "HistoryShifts",
    "HistoryChange",
    "HistoryIndex",
  ]) {
    expect(imported).toContain(type);
  }
  // Every other document shape is taken from those, never written out.
  expect(text).not.toMatch(/interface\s+\w+\s*\{[^}]*\bnoise_ratio\s*:/);
});

test("each entry point imports alone, in a fresh process of its own", () => {
  const exported = Object.keys(manifest().exports);
  for (const entry of ENTRIES) expect(exported).toContain(`.${entry}`);
  for (const entry of ENTRIES) {
    const specifier = `@onebudgetspec/ui${entry}`;
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(specifier)}); process.stdout.write(String(Object.keys(m).length));`,
      ],
      { cwd: WORK, encoding: "utf8" },
    );
    expect(Number(out), `${specifier} printed ${out}`).toBeGreaterThan(0);
  }
});
