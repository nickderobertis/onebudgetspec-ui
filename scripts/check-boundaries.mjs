#!/usr/bin/env node
// Holds one project to the dependency rules its tags allow, at both scopes: between projects
// (its edges in the Nx project graph) and inside it (the imports of its `src/features/`).
// Every project's `lint` target runs it for itself, so a change that draws a forbidden edge
// fails the lint of the project that drew it.
//
// Usage: node scripts/check-boundaries.mjs <project>
//
// Between projects, by `type:` tag (a project with none is tooling):
//   library -> library;  app -> library;  e2e -> app, library, tooling;  tooling -> anything.
// Inside a project's src/: a feature (src/features/<name>/) imports no other feature, and
// shared code (src/components, hooks, lib, utils) imports no feature: shared -> features -> app.
//
// Silent on success. Exit codes: 0 within bounds; 1 a boundary is crossed; 2 usage.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The project types each type may depend on; `*` is any. */
export const ALLOWED = {
  "type:library": ["type:library"],
  "type:app": ["type:library"],
  "type:e2e": ["type:app", "type:library", "type:tooling"],
  "type:tooling": ["*"],
};

const SHARED = new Set(["components", "hooks", "lib", "utils"]);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SPECIFIER =
  /(?:\bimport\s+(?:[^'"()]*?\s+from\s+)?|\bexport\s+[^'"()]*?\s+from\s+|\bimport\s*\(\s*)["']([^"']+)["']/g;

/** A project node's type tag, defaulting to tooling. */
export function typeOf(node) {
  const types = (node?.data?.tags ?? []).filter((tag) => tag.startsWith("type:"));
  return types[0] ?? "type:tooling";
}

/** Every edge of `project` in `graph` its type does not allow, as a sentence each. */
export function edgeProblems(graph, project) {
  const node = graph.nodes[project];
  if (!node) return [`'${project}' is not a project of the graph`];
  const type = typeOf(node);
  const allowed = ALLOWED[type];
  if (!allowed) return [`${project} is tagged ${type}, which no boundary rule covers`];
  const problems = [];
  for (const { target } of graph.dependencies[project] ?? []) {
    const other = graph.nodes[target];
    if (!other) continue; // an external (npm) package, not a project
    const otherType = typeOf(other);
    if (!allowed.includes("*") && !allowed.includes(otherType)) {
      problems.push(
        `${project} (${type}) depends on ${target} (${otherType}), which ${type} may not`,
      );
    }
  }
  return problems;
}

function* sourceFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (error) {
    // A project with no such directory has no sources there; any other failure is reported.
    if (error.code === "ENOENT") return;
    throw new Error(
      `check-boundaries: could not read ${dir} (${error.code ?? error.message}); check its permissions, then rerun`,
    );
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === "dist") continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (SOURCE.test(entry)) yield path;
  }
}

/** Where under `src` a path sits: a feature's name, a shared directory, or the app layer. */
function layerOf(src, path) {
  const parts = relative(src, path).split(sep);
  if (parts[0] === ".." || parts.length < 2) return { layer: "app" };
  if (parts[0] === "features" && parts.length > 2) return { layer: "feature", name: parts[1] };
  if (SHARED.has(parts[0])) return { layer: "shared" };
  return { layer: "app" };
}

/** Every import under `<root>/src` that crosses the shared -> features -> app direction. */
export function importProblems(root) {
  const src = join(root, "src");
  const problems = [];
  for (const file of sourceFiles(src)) {
    const from = layerOf(src, file);
    if (from.layer === "app") continue;
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
      if (!specifier.startsWith(".")) continue;
      const to = layerOf(src, resolve(dirname(file), specifier));
      const at = relative(root, file).split(sep).join("/");
      if (from.layer === "shared" && to.layer === "feature") {
        problems.push(`${at} is shared code importing the ${to.name} feature ('${specifier}')`);
      } else if (from.layer === "feature" && to.layer === "feature" && to.name !== from.name) {
        problems.push(
          `${at} in the ${from.name} feature imports the ${to.name} feature ('${specifier}'); compose them in the app layer`,
        );
      }
    }
  }
  return problems;
}

async function projectGraph(workspace) {
  const require = createRequire(join(workspace, "package.json"));
  const { createProjectGraphAsync } = require("nx/src/devkit-exports");
  return createProjectGraphAsync({ exitOnError: true });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [project, ...extra] = process.argv.slice(2);
  if (!project || extra.length) {
    process.stderr.write("check-boundaries: usage: check-boundaries.mjs <project>\n");
    process.exit(2);
  }
  const workspace = fileURLToPath(new URL("..", import.meta.url));
  const graph = await projectGraph(workspace);
  const root = graph.nodes[project]?.data?.root;
  const problems = [
    ...edgeProblems(graph, project),
    ...(root ? importProblems(join(workspace, root)) : []),
  ];
  if (problems.length) {
    process.stderr.write(
      `check-boundaries: ${project} crosses a boundary:\n  ${problems.join("\n  ")}\n` +
        "  fix: depend on the project its type allows (scripts/check-boundaries.mjs), or move the shared code into a project both can depend on\n",
    );
    process.exit(1);
  }
}
