// The four projects stand in one Nx graph, and a change inside one selects that project and
// the projects depending on it — never the tests of a project that does not depend on it.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./workflow-contract";

function nx(args: string[]): string {
  const done = spawnSync("bunx", ["nx", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true", NX_TUI: "false" },
    shell: process.platform === "win32",
  });
  if (done.status !== 0)
    throw new Error(`nx ${args.join(" ")} exited ${done.status}:\n${done.stderr}`);
  return done.stdout;
}

const affected = (file: string): string[] =>
  (
    JSON.parse(nx(["show", "projects", "--affected", `--files=${file}`, "--json"])) as string[]
  ).sort();

const graphFile = join(tmpdir(), `onebudgetspec-ui-graph-${process.pid}.json`);
nx(["graph", `--file=${graphFile}`]);
const graph = JSON.parse(readFileSync(graphFile, "utf8")).graph as {
  nodes: Record<string, { data: { root: string } }>;
  dependencies: Record<string, { target: string }[]>;
};
rmSync(graphFile, { force: true });
const edges = (from: string) =>
  [...new Set(graph.dependencies[from]?.map(({ target }) => target))].sort();

test("the four projects are in the graph at their roots", () => {
  expect(
    Object.fromEntries(
      ["onebudgetspec-ui", "ui", "explorer", "explorer-e2e"].map((name) => [
        name,
        graph.nodes[name]?.data.root,
      ]),
    ),
  ).toEqual({
    "onebudgetspec-ui": "crates/onebudgetspec-ui",
    ui: "packages/ui",
    explorer: "apps/explorer",
    "explorer-e2e": "apps/explorer-e2e",
  });
});

test("the edges run explorer-e2e -> explorer -> ui, the CLI journeys -> the crate, and the release journeys -> what they stage and read", () => {
  expect(edges("explorer-e2e")).toEqual(["explorer"]);
  expect(edges("explorer")).toEqual(["ui"]);
  expect(edges("ui")).toEqual([]);
  expect(edges("onebudgetspec-ui")).toEqual([]);
  expect(edges("onebudgetspec-ui-e2e")).toEqual(["onebudgetspec-ui"]);
  expect(edges("onebudgetspec-ui-root")).toEqual([]);
  expect(edges("release-e2e")).toEqual(["onebudgetspec-ui", "onebudgetspec-ui-root", "ui"]);
});

test.each([
  [
    "crates/onebudgetspec-ui/src/lib.rs",
    [
      "onebudgetspec-ui",
      "onebudgetspec-ui-coverage",
      "onebudgetspec-ui-e2e",
      "release-e2e",
      "workspace",
    ],
  ],
  // The coverage merge reads every coverage unit, and the workspace suite holds this graph;
  // the release journeys test neither, so the CLI journeys never start them.
  [
    "crates/onebudgetspec-ui-e2e/tests/cli.rs",
    ["onebudgetspec-ui-coverage", "onebudgetspec-ui-e2e", "workspace"],
  ],
  // The root project owns the manifests and scripts the release and workspace suites read.
  [
    "scripts/release.mjs",
    ["onebudgetspec-ui-coverage", "onebudgetspec-ui-root", "release-e2e", "workspace"],
  ],
  ["packages/ui/src/root.tsx", ["explorer", "explorer-e2e", "release-e2e", "ui", "workspace"]],
  ["apps/explorer/src/app.tsx", ["explorer", "explorer-e2e"]],
  ["apps/explorer-e2e/tests/explorer.spec.ts", ["explorer-e2e"]],
])("a change to %s selects exactly %p", (file, expected) => {
  expect(affected(file)).toEqual(expected);
});
