// The release steps of .github/workflows/release-plz.yml, run as that workflow runs them, in a
// disposable repository whose origin is a bare repository behind a stand-in GitHub (./forge.ts).
// Each test builds main's history from this checkout's tree at a version and tag state it
// chooses, so the suite passes whatever the tree states: a released version, or the untagged
// version a release pull request's own tree proposes. The steps run are the pinned release-plz with release-plz.toml, then the selector and the
// proposer. No registry credential is set, and every cargo release-plz starts is recorded, so
// a configuration that lets release-plz publish fails here.
//
// Linux only: release-plz.yml runs on ubuntu-latest, and CI's test-linux job is the one that
// installs release-plz at its .github/ci-tool-versions pin.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FORGE_TOKEN, StandInForge } from "./forge";
import { ok, root, run, scratch } from "./support";

const LINUX = process.platform === "linux";
const RELEASE_STEP = "Tag and cut the GitHub Release of a merged release pull request";
const SELECT_STEP = "Choose the lockstep release and move every manifest to it";
const PROPOSE_STEP = "Open or update the release pull request";
const FIX = "fix: a change lands on main";
const BRANCH = "release-plz-lockstep";
/** The proposer's lookup of an open release pull request, as the stand-in `gh` records it. */
const GH_LIST = `pr list --state open --head ${BRANCH} --json number,isCrossRepository --jq map(select(.isCrossRepository == false)) | .[0].number // empty`;

/** The pin of `tool` in .github/ci-tool-versions, which release-plz.yml installs. */
function pin(tool: string): string {
  const lines = readFileSync(join(root, ".github/ci-tool-versions"), "utf8").split(/\r?\n/);
  const found = lines.map((line) => line.split("=")).find(([name]) => name === tool)?.[1];
  if (!found) throw new Error(`.github/ci-tool-versions pins no ${tool}`);
  return found;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The `run` and `env` of the release-plz job's step `name`, as release-plz.yml states them. */
function workflowStep(name: string): { run: string; env: Record<string, string> } {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/release-plz.yml"), "utf8"),
  );
  const jobs = isRecord(parsed) ? parsed.jobs : undefined;
  const job = isRecord(jobs) ? jobs["release-plz"] : undefined;
  const steps = isRecord(job) && Array.isArray(job.steps) ? job.steps : [];
  const step: unknown = steps.find((s) => isRecord(s) && s.name === name);
  if (!isRecord(step) || typeof step.run !== "string") {
    throw new Error(`release-plz.yml's release-plz job has no step '${name}' that runs a command`);
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(isRecord(step.env) ? step.env : {})) {
    if (typeof value !== "string") throw new Error(`step '${name}' sets ${key} to a non-string`);
    env[key] = value;
  }
  return { run: step.run, env };
}

/**
 * The environment of a runner holding no credential to any registry or forge: only the
 * variables the toolchain needs, a fresh HOME, git reading no user or system configuration (so
 * no credential helper), and a CARGO_HOME that shares the registry cache and nothing else.
 */
function uncredentialed(dir: string): Record<string, string> {
  const home = process.env.HOME ?? homedir();
  const realCargoHome = process.env.CARGO_HOME ?? join(home, ".cargo");
  const cargoHome = join(dir, "cargo-home");
  mkdirSync(cargoHome);
  for (const cache of ["registry", "git"]) {
    if (existsSync(join(realCargoHome, cache)))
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

interface Clone {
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
afterEach(() => {
  for (const clone of clones.splice(0)) clone.forge.stop();
});

const git = (clone: Clone, args: string[], cwd = clone.work) =>
  ok(run("git", args, cwd, clone.env), `git ${args.join(" ")}`).trim();

const IDENTITY = {
  GIT_AUTHOR_NAME: "release-e2e",
  GIT_AUTHOR_EMAIL: "release-e2e@example.invalid",
  GIT_COMMITTER_NAME: "release-e2e",
  GIT_COMMITTER_EMAIL: "release-e2e@example.invalid",
};

/** The version main's own history releases from: never one a checkout under test states. */
const BASE = "3.4.0";

/** Move the checkout at `dir` to `version` with the repository's own set-version.mjs. */
function setVersion(dir: string, version: string, env: Record<string, string>) {
  const args = [join(root, "scripts/set-version.mjs"), version, "--root", dir];
  ok(run("node", args, dir, env), `set-version ${version}`);
}

/**
 * A fresh repository in `dir` whose one commit is `source`'s working tree moved to `version`,
 * tagged `v<version>` when `tagged`. `source` is left untouched.
 */
function commitTree(
  source: string,
  dir: string,
  env: Record<string, string>,
  { version, tagged }: { version: string; tagged: boolean },
) {
  const g = (args: string[], cwd = dir) => ok(run("git", args, cwd, env), `git ${args.join(" ")}`);
  g(["init", "--quiet", "--initial-branch=main", dir], source);
  g(["--git-dir", join(dir, ".git"), "--work-tree", source, "add", "--all"], source);
  g(["checkout", "--quiet", "--", "."]);
  setVersion(dir, version, env);
  g(["add", "--all"]);
  g(["commit", "--quiet", "--message", `chore: the tree under test, at ${version}`]);
  if (tagged) g(["tag", `v${version}`]);
}

/**
 * Main's history as release-plz.yml sees it, built from `source`'s working tree (this checkout
 * by default) and owing nothing to the version that tree states or the tags its history holds:
 * one commit of the tree moved to `base`, tagged `v<base>` when `released`, then a `fix:`
 * commit landing on it. Pushed to a fresh origin behind the stand-in forge.
 */
function cloneToMain({ base = BASE, released = true, source = root } = {}): Clone {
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
    RELEASE_E2E_CARGO: cargo,
    RELEASE_E2E_CARGO_LOG: cargoLog,
    RELEASE_E2E_GH_LOG: ghLog,
  };
  const clone: Clone = { dir, bare, work, forge, cargoLog, ghLog, env };
  clones.push(clone);
  git(clone, ["init", "--quiet", "--bare", "--initial-branch=main", bare], dir);
  commitTree(source, work, env, { version: base, tagged: released });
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
function landOnMain(clone: Clone, message: string) {
  git(clone, ["checkout", "--quiet", "main"]);
  const readme = join(clone.work, "crates/onebudgetspec-ui/README.md");
  writeFileSync(readme, `${readFileSync(readme, "utf8")}\n<!-- ${message} -->\n`);
  git(clone, ["commit", "--quiet", "--all", "--message", message]);
}

/** release-plz.yml's release step, run as the workflow runs it, with a stand-in token. */
async function releaseStep(clone: Clone) {
  const step = workflowStep(RELEASE_STEP);
  expect(step.run).toBe('release-plz release --forge github --git-token "$GITHUB_TOKEN"');
  writeFileSync(clone.cargoLog, "");
  const callsBefore = clone.forge.calls.length;
  // Asynchronous, so this process's stand-in forge answers release-plz while it runs.
  const child = Bun.spawn(["bash", "-c", step.run], {
    cwd: clone.work,
    env: {
      ...clone.env,
      GITHUB_TOKEN: FORGE_TOKEN,
      CARGO: join(clone.dir, "bin", "cargo-recorder"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return {
    status,
    output: `${stdout}${stderr}`,
    calls: clone.forge.calls.slice(callsBefore),
    cargo: readFileSync(clone.cargoLog, "utf8").split("\n").filter(Boolean),
  };
}

function workflowRun(clone: Clone, name: string, env: Record<string, string>) {
  const step = workflowStep(name);
  return run("bash", ["-c", step.run], clone.work, { ...clone.env, ...env });
}

/**
 * The selector then the proposer, as release-plz.yml runs them after its release step,
 * answering the version they proposed and opened the release pull request for.
 */
function propose(clone: Clone): string {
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
const proposed = <T>(clone: Clone, path: string, read: (text: string) => T) =>
  read(git(clone, ["show", `refs/heads/${BRANCH}:${path}`], clone.bare));

/** Squash-merge the release pull request into main, as the forge reports it, answering the commit. */
function mergeProposal(clone: Clone, next: string): string {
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

const version = (manifest: string) => /^version = "([^"]+)"/m.exec(manifest)?.[1];

/**
 * A scratch checkout whose tree states `at`: an untagged proposed version, as a release pull
 * request's own tree does in CI, or one whose `v<at>` tag its history holds. The suite runs on
 * either, so the clones it builds must owe nothing to the version their source states.
 */
function checkoutStating(at: string, tagged: boolean): string {
  const dir = scratch("source");
  const env = uncredentialed(dir);
  const checkout = join(dir, "checkout");
  commitTree(root, checkout, { ...env, ...IDENTITY }, { version: at, tagged });
  return checkout;
}

test.skipIf(!LINUX)("release-plz is installed at its pin", () => {
  const wanted = pin("release-plz");
  const found = run("release-plz", ["--version"]);
  expect(
    found.stdout.trim(),
    `install release-plz ${wanted} (cargo binstall release-plz@${wanted}); CI's test-linux job installs it`,
  ).toBe(`release-plz ${wanted}`);
});

test.skipIf(!LINUX)(
  "a push with no merged release pull request: release-plz release succeeds, publishing and cutting nothing",
  async () => {
    const clone = cloneToMain();
    const head = git(clone, ["rev-parse", "HEAD"]);
    const released = await releaseStep(clone);
    expect(released.status, released.output).toBe(0);
    expect(released.output).toContain("skipping release: current commit is not from a release PR");
    expect(released.calls).toEqual([
      {
        method: "GET",
        path: `/api/v3/repos/nickderobertis/onebudgetspec-ui/commits/${head}/pulls`,
        body: undefined,
      },
    ]);
    // An empty recording would pass the publish check below vacuously.
    expect(released.cargo).toContainEqual(expect.stringMatching(/^metadata /));
    expect(released.cargo.filter((line) => line.startsWith("publish"))).toEqual([]);
    expect(git(clone, ["tag", "--list"], clone.bare)).toBe(git(clone, ["tag", "--list"]));
  },
);

const SOURCES: [string, () => string][] = [
  ["this checkout", () => root],
  [
    "an untagged proposed version, as a release pull request's tree",
    () => checkoutStating("0.1.0", false),
  ],
  ["an already-released version", () => checkoutStating("0.1.0", true)],
];

describe.each(SOURCES)("from a tree stating %s", (_, source) => {
  test.skipIf(!LINUX)(
    "a push proposes the lockstep release, a later push grows it, and merging it tags v<version>, after which the selector and proposer run clean",
    async () => {
      const clone = cloneToMain({ source: source() });
      expect(version(readFileSync(join(clone.work, "Cargo.toml"), "utf8"))).toBe(BASE);
      expect((await releaseStep(clone)).status).toBe(0);
      expect(propose(clone)).toBe("3.4.1");
      expect(proposed(clone, "Cargo.toml", version)).toBe("3.4.1");

      // A version proposed, not yet merged: the next push to main moves the same proposal.
      landOnMain(clone, "feat: another change lands on main");
      git(clone, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
      const skipped = await releaseStep(clone);
      expect(skipped.status, skipped.output).toBe(0);
      expect(skipped.calls.filter((call) => call.method !== "GET")).toEqual([]);
      const next = propose(clone);
      expect(next).toBe("3.5.0");
      expect(proposed(clone, "Cargo.toml", version)).toBe(next);
      expect(proposed(clone, "packages/ui/package.json", (t) => JSON.parse(t).version)).toBe(next);
      expect(proposed(clone, "Cargo.lock", (t) => t)).toContain(
        `name = "onebudgetspec-ui"\nversion = "${next}"`,
      );
      const notes = readFileSync(join(clone.work, "target/release-notes.md"), "utf8");
      expect(notes).toStartWith(`## [${next}] - `);
      expect(notes).toContain("### Added\n\n- another change lands on main\n");
      expect(notes).toContain("### Fixed\n\n- a change lands on main\n");
      expect(proposed(clone, "CHANGELOG.md", (t) => t)).toContain(notes.trim());

      // The release pull request merged, not yet tagged: release-plz.yml runs on the commit
      // it lands, and its release step tags it before the selector reads the manifests.
      const mergeSha = mergeProposal(clone, next);
      const released = await releaseStep(clone);
      expect(released.status, released.output).toBe(0);
      expect(released.cargo.filter((line) => line.startsWith("publish"))).toEqual([]);
      const tag = `v${next}`;
      const writes = released.calls.filter((call) => call.method !== "GET");
      expect(
        writes.map(
          ({ method, path }) => `${method} ${path.replace(/^.*\/repos\/[^/]+\/[^/]+\//, "")}`,
        ),
      ).toEqual(["POST git/tags", "POST git/refs", "POST releases"]);
      expect(writes[0]?.body).toMatchObject({ tag, object: mergeSha, type: "commit" });
      expect(writes[1]?.body).toMatchObject({ ref: `refs/tags/${tag}` });
      // The GitHub Release release.yml fires on: named for the tag, published, with the notes.
      expect(writes[2]?.body).toMatchObject({
        tag_name: tag,
        name: tag,
        draft: false,
        prerelease: false,
        body: expect.stringContaining("- a change lands on main"),
      });
      expect(git(clone, ["rev-parse", `${tag}^{commit}`], clone.bare)).toBe(mergeSha);
      // The job's checkout predates the tag, as the workflow's does.
      expect(
        run("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], clone.work, clone.env)
          .status,
      ).toBe(1);

      // The same run's next steps: the selector finds the tag at origin and proposes nothing,
      // and the proposer has nothing to open.
      writeFileSync(clone.ghLog, "");
      const selected = workflowRun(clone, SELECT_STEP, workflowStep(SELECT_STEP).env);
      expect(selected, `${selected.stdout}${selected.stderr}`).toEqual({
        status: 0,
        stdout: `release-select: nothing proposes a release; every manifest stays at ${next}\n`,
        stderr: "",
      });
      const idle = workflowRun(clone, PROPOSE_STEP, { GH_TOKEN: FORGE_TOKEN });
      expect(idle, `${idle.stdout}${idle.stderr}`).toEqual({
        status: 0,
        stdout: "release-propose: nothing to propose\n",
        stderr: "",
      });
      expect(readFileSync(clone.ghLog, "utf8")).toBe(`${GH_LIST}\n`);

      // A rerun of the job, its checkout now holding the tag, cuts nothing again.
      const rerun = await releaseStep(clone);
      expect(rerun.status, rerun.output).toBe(0);
      expect(rerun.calls.filter((call) => call.method !== "GET")).toEqual([]);
    },
  );
});

test.skipIf(!LINUX)("before any release, a push proposes the first one from 0.0.0", async () => {
  const clone = cloneToMain({ base: "0.0.0", released: false });
  expect((await releaseStep(clone)).status).toBe(0);
  expect(propose(clone)).toBe("0.0.1");
  expect(proposed(clone, "Cargo.toml", version)).toBe("0.0.1");
});

test.skipIf(!LINUX)("a released version whose tag origin lost is refused, not re-released", () => {
  const clone = cloneToMain();
  const manifest = join(clone.work, "Cargo.toml");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace(/^version = "[^"]+"/m, 'version = "999.0.0"'),
  );
  git(clone, ["commit", "--quiet", "--all", "--message", "chore(release): 999.0.0"]);
  const selected = workflowRun(clone, SELECT_STEP, workflowStep(SELECT_STEP).env);
  expect(selected.status).toBe(1);
  expect(selected.stderr).toBe(
    "release-select: the last release's tag v999.0.0 is not in this clone, and origin does not serve it; push the v999.0.0 tag back to the commit that released it, then rerun\n",
  );
});
