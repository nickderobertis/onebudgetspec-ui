#!/usr/bin/env node
// Moves every published manifest to one version: the Cargo workspace's
// [workspace.package] version (which the crate and, through maturin, the wheel inherit),
// packages/ui/package.json, and Cargo.lock's entries for the workspace's own crates. Each release job's build phase runs it with
// the tag's version before it packages anything, so what it stages carries the tag.
//
// Usage: node scripts/set-version.mjs <X.Y.Z> [--root DIR]
//   --root  the checkout to move (default: this one); the staged release journey moves a
//           scratch copy rather than the checkout it runs in.
//
// Silent on success. Exit codes: 0 moved (or already there); 1 a step failed; 2 usage.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RELEASE_VERSION_RE } from "./semver.mjs";

export const VERSION_RE = RELEASE_VERSION_RE;

/** Every manifest one release moves, relative to the checkout's root. */
export const MANIFESTS = {
  cargo: "Cargo.toml",
  npm: "packages/ui/package.json",
};

class Refusal extends Error {
  constructor(message, status = 1) {
    super(message);
    this.status = status;
  }
}

/** The `[workspace.package]` version the checkout at `root` states, which every crate inherits. */
export function workspaceVersion(root) {
  const path = join(root, "Cargo.toml");
  let table = "";
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const header = /^\s*\[([^[\]]+)\]\s*(#.*)?$/.exec(line);
    if (header) table = header[1].trim();
    else if (table === "workspace.package") {
      const version = /^version\s*=\s*"([^"]*)"/.exec(line)?.[1];
      if (version !== undefined) return version;
    }
  }
  throw new Refusal(
    `${path} has no [workspace.package] version = "..." line; restore that line (every member inherits it through version.workspace = true), then rerun`,
  );
}

/** Move [workspace.package] version, answering whether it was anything else before. */
function setWorkspaceVersion(path, version) {
  const lines = readFileSync(path, "utf8").split("\n");
  let table = "";
  let found = false;
  let moved = false;
  for (const [index, line] of lines.entries()) {
    const header = /^\s*\[([^[\]]+)\]\s*(#.*)?$/.exec(line);
    if (header) table = header[1].trim();
    else if (table === "workspace.package" && /^version\s*=\s*"[^"]*"/.test(line)) {
      const updated = line.replace(/^version\s*=\s*"[^"]*"/, `version = "${version}"`);
      moved ||= updated !== line;
      lines[index] = updated;
      found = true;
    }
  }
  if (!found) {
    throw new Refusal(
      `${path} has no [workspace.package] version = "..." line to move; restore that line (every member inherits it through version.workspace = true), then rerun`,
    );
  }
  if (moved) writeFileSync(path, lines.join("\n"));
  return moved;
}

function setPackageVersion(path, version) {
  const text = readFileSync(path, "utf8");
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Refusal(`${path} is not valid JSON (${error.message}); restore it, then rerun`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Refusal(`${path} is not a package manifest object; restore it, then rerun`);
  }
  data.version = version;
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Whether Cargo.lock records one of the workspace's own crates (an entry with no `source`)
 * at a version other than `version`, as a run interrupted between the two writes leaves it.
 */
function lockfileBehind(path, version) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw new Refusal(
      `could not read ${path} (${error.code ?? error.message}); check its permissions, then rerun`,
    );
  }
  const entries = text.split(/\r?\n\[\[package\]\]\r?\n/).slice(1);
  // A lockfile with no package entries is not one cargo wrote, so it is resolved again.
  if (!entries.length) return true;
  return entries.some((entry) => {
    if (/^source = /m.test(entry)) return false;
    const at = /^version = "([^"]*)"$/m.exec(entry)?.[1];
    return at !== version;
  });
}

/** Move the checkout at `root` to `version`: its manifests and its lockfile. */
export function setVersion(root, version) {
  if (!VERSION_RE.test(version)) {
    throw new Refusal(`'${version}' is not a release version X.Y.Z`, 2);
  }
  const moved = setWorkspaceVersion(join(root, MANIFESTS.cargo), version);
  setPackageVersion(join(root, MANIFESTS.npm), version);
  // A release job's checkout is normally at the tag's version already (the release pull
  // request moved it), and needs no crate index then; a moved version, or a lockfile an
  // interrupted run left behind its manifest, re-resolves only the workspace's own entries.
  if (!moved && !lockfileBehind(join(root, "Cargo.lock"), version)) return;
  const lock = spawnSync("cargo", ["update", "--workspace", "--quiet"], {
    cwd: root,
    encoding: "utf8",
  });
  if (lock.status !== 0) {
    throw new Refusal(
      `cargo could not move Cargo.lock to ${version}: ${lock.stderr || lock.error?.message}; run \`cargo update --workspace\` there and fix what it reports`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at === -1 ? fileURLToPath(new URL("..", import.meta.url)) : args[at + 1];
  const rest = at === -1 ? args : args.filter((_, index) => index !== at && index !== at + 1);
  try {
    if (rest.length !== 1 || !root) {
      throw new Refusal("usage: set-version.mjs <X.Y.Z> [--root DIR]", 2);
    }
    setVersion(resolve(root), rest[0]);
  } catch (error) {
    if (error instanceof Refusal) {
      process.stderr.write(`set-version: ${error.message}\n`);
      process.exit(error.status);
    }
    process.stderr.write(
      `set-version: ${error.stack ?? error}\nset-version: this is a bug in scripts/set-version.mjs, not in the checkout; restore the manifests with \`git checkout -- Cargo.toml Cargo.lock packages/ui/package.json\` and report it with the trace above\n`,
    );
    process.exit(1);
  }
}
