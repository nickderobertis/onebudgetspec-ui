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
  const node = Object.hasOwn(graph.nodes, project) ? graph.nodes[project] : undefined;
  if (!node) return [`'${project}' is not a project of the graph`];
  const type = typeOf(node);
  const allowed = Object.hasOwn(ALLOWED, type) ? ALLOWED[type] : undefined;
  if (!allowed) return [`${project} is tagged ${type}, which no boundary rule covers`];
  const problems = [];
  for (const { target } of graph.dependencies[project] ?? []) {
    const other = Object.hasOwn(graph.nodes, target) ? graph.nodes[target] : undefined;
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
    let directory;
    try {
      directory = statSync(path).isDirectory();
    } catch (error) {
      throw new Error(
        `check-boundaries: could not read ${path} (${error.code ?? error.message}); remove it if it is a broken link, or fix its permissions, then rerun`,
      );
    }
    if (directory) yield* sourceFiles(path);
    else if (SOURCE.test(entry)) yield path;
  }
}

/**
 * Where a path sits relative to `src`: a feature's name, a shared directory, the app layer,
 * or outside `src` altogether, which no layer rule covers.
 */
function layerOf(src, path) {
  const parts = relative(src, path).split(sep);
  if (parts[0] === "..") return { layer: "outside" };
  if (parts.length < 2) return { layer: "app" };
  if (parts[0] === "features" && parts.length > 2) return { layer: "feature", name: parts[1] };
  if (SHARED.has(parts[0])) return { layer: "shared" };
  return { layer: "app" };
}

/**
 * Every relative import under `<root>/src` that runs against the shared -> features -> app
 * direction: shared code importing a feature or the app, or a feature importing another
 * feature or the app. A package import is a dependency between projects, which
 * {@link edgeProblems} holds to the graph instead.
 */
export function importProblems(root) {
  const src = join(root, "src");
  const problems = [];
  for (const file of sourceFiles(src)) {
    const from = layerOf(src, file);
    if (from.layer === "app") continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(
        `check-boundaries: could not read ${file} (${error.code ?? error.message}); fix its permissions, then rerun`,
      );
    }
    for (const [, specifier] of text.matchAll(SPECIFIER)) {
      if (!specifier.startsWith(".")) continue;
      const to = layerOf(src, resolve(dirname(file), specifier));
      if (to.layer === "outside") continue;
      const at = relative(root, file).split(sep).join("/");
      if (to.layer === "app") {
        problems.push(
          `${at} is ${from.layer === "shared" ? "shared code" : `in the ${from.name} feature`} importing the app layer ('${specifier}'); pass what it needs in from the app instead`,
        );
      } else if (from.layer === "shared" && to.layer === "feature") {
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
  let graph;
  try {
    graph = await projectGraph(workspace);
  } catch (error) {
    process.stderr.write(
      `check-boundaries: nx could not build the project graph (${error.message}); run \`bunx nx show projects\` to see what it reports, fix that, then rerun\n`,
    );
    process.exit(1);
  }
  const root = Object.hasOwn(graph.nodes, project) ? graph.nodes[project].data?.root : undefined;
  let problems;
  try {
    problems = [
      ...edgeProblems(graph, project),
      ...(root ? importProblems(join(workspace, root)) : []),
    ];
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  if (problems.length) {
    process.stderr.write(
      `check-boundaries: ${project} crosses a boundary:\n  ${problems.join("\n  ")}\n` +
        "  fix: depend on the project its type allows (scripts/check-boundaries.mjs), or move the shared code into a project both can depend on\n",
    );
    process.exit(1);
  }
}
