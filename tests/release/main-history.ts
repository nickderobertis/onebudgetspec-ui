// Main's history as .github/workflows/release-plz.yml sees it, and that workflow's release steps
// run over it as the workflow runs them, in a disposable repository whose origin is a bare
// repository behind a stand-in GitHub (./forge.ts). The history is this checkout's tree at a
// version and tag state the caller chooses. No registry credential is set, and every cargo
// release-plz starts is recorded.
import { expect } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FORGE_TOKEN, StandInForge } from "./forge";
import { ok, root, run, runAsync, scratch } from "./support";

export const LINUX = process.platform === "linux";
const RELEASE_STEP = "Tag and cut the GitHub Release of a merged release pull request";
export const SELECT_STEP = "Choose the lockstep release and move every manifest to it";
export const PROPOSE_STEP = "Open or update the release pull request";
const FIX = "fix: a change lands on main";
const BRANCH = "release-plz-lockstep";
/** The proposer's lookup of an open release pull request, as the stand-in `gh` records it. */
export const GH_LIST = `pr list --state open --head ${BRANCH} --json number,isCrossRepository --jq map(select(.isCrossRepository == false)) | .[0].number // empty`;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface Step {
  name: string;
  run: string;
  env: Record<string, string>;
}

/** The steps of `job` in the workflow `file` that run a command, as that file states them. */
export function workflowSteps(file: string, job: string): Step[] {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  );
  const jobs = isRecord(parsed) ? parsed.jobs : undefined;
  const stated = isRecord(jobs) ? jobs[job] : undefined;
  const steps: unknown[] = isRecord(stated) && Array.isArray(stated.steps) ? stated.steps : [];
  return steps.flatMap((step) => {
    if (!isRecord(step) || typeof step.run !== "string") return [];
    const name = typeof step.name === "string" ? step.name : "";
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(isRecord(step.env) ? step.env : {})) {
      if (typeof value !== "string") throw new Error(`step '${name}' sets ${key} to a non-string`);
      env[key] = value;
    }
    return [{ name, run: step.run, env }];
  });
}

/** The release-plz job's step `name`, as release-plz.yml states it. */
export function workflowStep(name: string): Step {
  const step = workflowSteps("release-plz.yml", "release-plz").find((s) => s.name === name);
  if (!step) {
    throw new Error(`release-plz.yml's release-plz job has no step '${name}' that runs a command`);
  }
  return step;
}

/**
 * Where every clone builds, under one CARGO_HOME: release-plz builds the crate's API docs,
 * dependencies included, to compare them, a minute from cold and seconds once another clone
 * has. cargo reuses a dependency only where its source is at the same path.
 */
const JOURNEY_TARGET = join(root, "target", "release-plz-journey");

/**
 * The environment of a runner holding no credential to any registry or forge: only the
 * variables the toolchain needs, a fresh HOME, git reading no user or system configuration (so
 * no credential helper), and a CARGO_HOME that shares the registry cache and nothing else.
 */
function uncredentialed(dir: string): Record<string, string> {
  const home = process.env.HOME ?? homedir();
  const realCargoHome = process.env.CARGO_HOME ?? join(home, ".cargo");
  const cargoHome = join(JOURNEY_TARGET, "cargo-home");
  mkdirSync(cargoHome, { recursive: true });
  for (const cache of ["registry", "git"]) {
    if (existsSync(join(realCargoHome, cache)) && !existsSync(join(cargoHome, cache)))
      symlinkSync(join(realCargoHome, cache), join(cargoHome, cache), "dir");
  }
  const freshHome = join(dir, "home");
  mkdirSync(freshHome);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: freshHome,
    CARGO_HOME: cargoHome,
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(home, ".rustup"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

export interface Clone {
  dir: string;
  bare: string;
  work: string;
  forge: StandInForge;
  /** Every `cargo` invocation release-plz made, one argument line each. */
  cargoLog: string;
  /** Every `gh` invocation the proposer made, one argument line each. */
  ghLog: string;
  env: Record<string, string>;
}

const clones: Clone[] = [];
/** Stop the stand-in forge of every clone made so far. */
export function stopForges() {
  for (const clone of clones.splice(0)) clone.forge.stop();
}

export const git = (clone: Clone, args: string[], cwd = clone.work) =>
  ok(run("git", args, cwd, clone.env), `git ${args.join(" ")}`).trim();

const IDENTITY = {
  GIT_AUTHOR_NAME: "release-e2e",
  GIT_AUTHOR_EMAIL: "release-e2e@example.invalid",
  GIT_COMMITTER_NAME: "release-e2e",
  GIT_COMMITTER_EMAIL: "release-e2e@example.invalid",
};

/** The version main's own history releases from: never one a checkout under test states. */
export const BASE = "3.4.0";

/** Move the checkout at `dir` to `version` with the repository's own set-version.mjs. */
function setVersion(dir: string, version: string, env: Record<string, string>) {
  const args = [join(root, "scripts/set-version.mjs"), version, "--root", dir];
  ok(run("node", args, dir, env), `set-version ${version}`);
}

/** Edit the file at `path`, refusing when `from` is not in it, so a stale edit fails here. */
function replaceIn(path: string, from: string, to: string) {
  const text = readFileSync(path, "utf8");
  if (!text.includes(from)) throw new Error(`${path} holds no ${JSON.stringify(from)} to edit`);
  writeFileSync(path, text.replace(from, to));
}

/**
 * Turn the checkout at `dir` into the workspace an earlier release was cut from: the fixture
 * generator was then a publishable crate at another path, and the corpus generator did not
 * exist. release-plz reads the last tag's tree, so it meets a crate that has since moved and
 * stopped publishing, and none where this tree has one.
 */
function rewindWorkspace(dir: string, env: Record<string, string>) {
  const [generator, before] = [
    "packages/ui/test/fixtures/generator",
    "crates/onebudgetspec-ui-fixtures",
  ];
  const corpus = "apps/explorer-e2e/corpus";
  cpSync(join(dir, generator), join(dir, before), { recursive: true });
  for (const gone of [generator, corpus]) rmSync(join(dir, gone), { recursive: true });
  replaceIn(join(dir, before, "Cargo.toml"), "publish = false\n", "");
  replaceIn(join(dir, "Cargo.toml"), `"${generator}"`, `"${before}"`);
  replaceIn(join(dir, "Cargo.toml"), `  "${corpus}",\n`, "");
  ok(run("cargo", ["update", "--workspace", "--quiet"], dir, env), "cargo update --workspace");
}

/**
 * A fresh repository in `dir` whose one commit is `source`'s working tree moved to `version`,
 * tagged `v<version>` when `tagged`, and first changed by `edit` where one is given. Answers
 * the unedited tree. `source` is left untouched.
 */
function commitTree(
  source: string,
  dir: string,
  env: Record<string, string>,
  { version, tagged, edit }: { version: string; tagged: boolean; edit?: typeof rewindWorkspace },
): string {
  const g = (args: string[], cwd = dir) => ok(run("git", args, cwd, env), `git ${args.join(" ")}`);
  g(["init", "--quiet", "--initial-branch=main", dir], source);
  g(["--git-dir", join(dir, ".git"), "--work-tree", source, "add", "--all"], source);
  g(["checkout", "--quiet", "--", "."]);
  setVersion(dir, version, env);
  g(["add", "--all"]);
  const tree = g(["write-tree"]).trim();
  if (edit) {
    edit(dir, env);
    g(["add", "--all"]);
  }
  g(["commit", "--quiet", "--message", `chore: the tree under test, at ${version}`]);
  if (tagged) g(["tag", `v${version}`]);
  return tree;
}

/**
 * Main's history as release-plz.yml sees it, built from `source`'s working tree (this checkout
 * by default) and owing nothing to the version that tree states or the tags its history holds:
 * one commit of an earlier workspace (`rewindWorkspace`) at `base`, tagged `v<base>` when
 * `released`, then a `fix:` commit landing the tree itself. Pushed to a fresh origin behind the stand-in forge.
 */
export function cloneToMain({ base = BASE, released = true, source = root } = {}): Clone {
  const dir = scratch("release-plz");
  const bare = join(dir, "origin.git");
  const work = join(dir, "work");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const forge = new StandInForge(bare, FORGE_TOKEN);
  const cargoLog = join(dir, "cargo.log");
  const ghLog = join(dir, "gh.log");
  writeFileSync(cargoLog, "");
  writeFileSync(ghLog, "");
  const cargo = Bun.which("cargo");
  if (!cargo) throw new Error("cargo is not on PATH; run just bootstrap");
  // Observes, then runs the real cargo: release-plz starts cargo through $CARGO. Paths reach
  // both scripts through the environment, never their shell source.
  writeFileSync(
    join(bin, "cargo-recorder"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$RELEASE_E2E_CARGO_LOG"\nexec "$RELEASE_E2E_CARGO" "$@"\n`,
    { mode: 0o755 },
  );
  // The forge's command line: no open pull request to update, and each call recorded.
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$RELEASE_E2E_GH_LOG"\n`,
    {
      mode: 0o755,
    },
  );
  const clean = uncredentialed(dir);
  const env = {
    ...clean,
    ...IDENTITY,
    PATH: `${bin}:${clean.PATH}`,
    CARGO_TARGET_DIR: JOURNEY_TARGET,
    RELEASE_E2E_CARGO: cargo,
    RELEASE_E2E_CARGO_LOG: cargoLog,
    RELEASE_E2E_GH_LOG: ghLog,
  };
  const clone: Clone = { dir, bare, work, forge, cargoLog, ghLog, env };
  clones.push(clone);
  git(clone, ["init", "--quiet", "--bare", "--initial-branch=main", bare], dir);
  const tree = commitTree(source, work, env, {
    version: base,
    tagged: released,
    edit: rewindWorkspace,
  });
  git(clone, ["read-tree", "--reset", "-u", tree]);
  landOnMain(clone, FIX);
  git(clone, ["remote", "add", "origin", forge.url]);
  git(clone, ["config", `url.${bare}.insteadOf`, forge.url]);
  git(clone, ["push", "--quiet", "origin", "HEAD:refs/heads/main", "refs/tags/*:refs/tags/*"]);
  // The workspace `just bootstrap` installs, for the selector's Nx: beside the clone, which
  // module resolution reaches by walking up, since `release-plz update` copies the clone
  // and refuses a symlink inside it that leads out.
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  return clone;
}

/** Commit `message` on main as a change to the published crate, which the affected graph counts. */
export function landOnMain(clone: Clone, message: string) {
  git(clone, ["checkout", "--quiet", "main"]);
  const readme = join(clone.work, "crates/onebudgetspec-ui/README.md");
  writeFileSync(readme, `${readFileSync(readme, "utf8")}\n<!-- ${message} -->\n`);
  git(clone, ["commit", "--quiet", "--all", "--message", message]);
}

/** release-plz.yml's release step, run as the workflow runs it, with a stand-in token. */
export async function releaseStep(clone: Clone) {
  const step = workflowStep(RELEASE_STEP);
  expect(step.run).toBe('release-plz release --forge github --git-token "$GITHUB_TOKEN"');
  writeFileSync(clone.cargoLog, "");
  const callsBefore = clone.forge.calls.length;
  const { status, stdout, stderr } = await runAsync("bash", ["-c", step.run], clone.work, {
    ...clone.env,
    GITHUB_TOKEN: FORGE_TOKEN,
    CARGO: join(clone.dir, "bin", "cargo-recorder"),
  });
  return {
    status,
    output: `${stdout}${stderr}`,
    calls: clone.forge.calls.slice(callsBefore),
    cargo: readFileSync(clone.cargoLog, "utf8").split("\n").filter(Boolean),
  };
}

export function workflowRun(clone: Clone, name: string, env: Record<string, string>) {
  const step = workflowStep(name);
  return run("bash", ["-c", step.run], clone.work, { ...clone.env, ...env });
}

/**
 * The selector then the proposer, as release-plz.yml runs them after its release step,
 * answering the version they proposed and opened the release pull request for.
 */
export function propose(clone: Clone): string {
  writeFileSync(clone.ghLog, "");
  const selected = workflowRun(clone, SELECT_STEP, workflowStep(SELECT_STEP).env);
  expect(selected.status, `${selected.stdout}${selected.stderr}`).toBe(0);
  const next = readFileSync(join(clone.work, "target/release-proposal"), "utf8").trim();
  const opened = workflowRun(clone, PROPOSE_STEP, { GH_TOKEN: FORGE_TOKEN });
  expect(opened, `${opened.stdout}${opened.stderr}`).toEqual({
    status: 0,
    stdout: `release-propose: opened the release pull request for ${next}\n`,
    stderr: "",
  });
  expect(git(clone, ["log", "-1", "--format=%s", BRANCH], clone.bare)).toBe(
    `chore(release): ${next}`,
  );
  expect(readFileSync(clone.ghLog, "utf8")).toBe(
    `${GH_LIST}\npr create --head ${BRANCH} --title chore(release): ${next} --body-file target/release-notes.md\n`,
  );
  return next;
}

/** What `read` makes of `path` on the release pull request's branch, as origin holds it. */
export const proposed = <T>(clone: Clone, path: string, read: (text: string) => T) =>
  read(git(clone, ["show", `refs/heads/${BRANCH}:${path}`], clone.bare));

/** Squash-merge the release pull request into main, as the forge reports it, answering the commit. */
export function mergeProposal(clone: Clone, next: string): string {
  const headSha = git(clone, ["rev-parse", BRANCH]);
  git(clone, ["checkout", "--quiet", "main"]);
  git(clone, ["merge", "--quiet", "--squash", BRANCH]);
  git(clone, ["commit", "--quiet", "--message", `chore(release): ${next} (#7)`]);
  git(clone, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
  const mergeSha = git(clone, ["rev-parse", "HEAD"]);
  clone.forge.merged.push({
    number: 7,
    branch: BRANCH,
    headSha,
    mergeSha,
    title: `chore(release): ${next}`,
  });
  return mergeSha;
}

export const version = (manifest: string) => /^version = "([^"]+)"/m.exec(manifest)?.[1];

/**
 * A scratch checkout whose tree states `at`: an untagged proposed version, as a release pull
 * request's own tree does in CI, or one whose `v<at>` tag its history holds. The suite runs on
 * either, so the clones it builds must owe nothing to the version their source states.
 */
export function checkoutStating(at: string, tagged: boolean): string {
  const dir = scratch("source");
  const env = uncredentialed(dir);
  const checkout = join(dir, "checkout");
  commitTree(root, checkout, { ...env, ...IDENTITY }, { version: at, tagged });
  return checkout;
}
