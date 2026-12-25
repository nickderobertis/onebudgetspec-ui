// scripts/check-boundaries.mjs, the rule every project's lint holds itself to: run for real
// against this repository's graph, and against graphs and source trees that cross a boundary.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { edgeProblems, importProblems } from "../../scripts/check-boundaries.mjs";
import { root } from "./workflow-contract";

const check = (project: string) => {
  const done = spawnSync("node", [join(root, "scripts/check-boundaries.mjs"), project], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NX_DAEMON: "false" },
  });
  return { status: done.status, stderr: done.stderr };
};

test.each([
  "onebudgetspec-ui",
  "onebudgetspec-ui-e2e",
  "ui",
  "explorer",
  "explorer-e2e",
  "release-e2e",
  "source-scan",
  "workspace",
])("%s is within its boundaries", (project) => {
  expect(check(project)).toEqual({ status: 0, stderr: "" });
});

test("a project the graph does not have is refused", () => {
  const result = check("nope");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("'nope' is not a project of the graph");
});

const node = (tags: string[]) => ({ data: { tags } });
const graph = (dependencies: Record<string, string[]>) => ({
  nodes: {
    ui: node(["type:library"]),
    explorer: node(["type:app"]),
    "explorer-e2e": node(["type:e2e"]),
    server: node(["type:app"]),
    repo: node([]),
  },
  dependencies: Object.fromEntries(
    Object.entries(dependencies).map(([from, to]) => [from, to.map((target) => ({ target }))]),
  ),
});

test("the library depending on an app is refused, naming both", () => {
  expect(edgeProblems(graph({ ui: ["explorer", "npm:react"] }), "ui")).toEqual([
    "ui (type:library) depends on explorer (type:app), which type:library may not",
  ]);
});

test("an app depending on another app is refused; on the library it is allowed", () => {
  expect(edgeProblems(graph({ explorer: ["ui", "server"] }), "explorer")).toEqual([
    "explorer (type:app) depends on server (type:app), which type:app may not",
  ]);
});

test("an e2e project may depend on apps, libraries and untagged tooling", () => {
  expect(
    edgeProblems(graph({ "explorer-e2e": ["explorer", "ui", "repo"] }), "explorer-e2e"),
  ).toEqual([]);
});

function tree(files: Record<string, string>): string {
  const at = mkdtempSync(join(process.env.ONEPIPELINE_NODE_SCRATCH_DIR || tmpdir(), "boundaries-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), text);
  }
  return at;
}

test("a feature importing another feature is refused; the app layer composing them is not", () => {
  const at = tree({
    "src/features/history/chart.tsx": 'import { Row } from "../trend/row";\nimport "./local";\n',
    "src/features/history/local.ts": "export {};\n",
    "src/features/trend/row.tsx":
      'import { format } from "../../lib/format";\nexport const Row = format;\n',
    "src/lib/format.ts": "export const format = 1;\n",
    "src/app.tsx": 'import "./features/history/chart";\nimport "./features/trend/row";\n',
  });
  expect(importProblems(at)).toEqual([
    "src/features/history/chart.tsx in the history feature imports the trend feature ('../trend/row'); compose them in the app layer",
  ]);
});

test("shared code importing a feature is refused", () => {
  const at = tree({
    "src/hooks/use-thing.ts": 'export { x } from "../features/history/x";\n',
    "src/features/history/x.ts": "export const x = 1;\n",
  });
  expect(importProblems(at)).toEqual([
    "src/hooks/use-thing.ts is shared code importing the history feature ('../features/history/x')",
  ]);
});
