// The release steps of .github/workflows/release-plz.yml, run as that workflow runs them, in a
// disposable clone of this checkout whose origin is a bare repository behind a stand-in GitHub
// (./forge.ts): the pinned release-plz with release-plz.toml, then the selector and the
// proposer. No registry credential is set, and every cargo release-plz starts is recorded, so
// a configuration that lets release-plz publish fails here.
//
// Linux only: release-plz.yml runs on ubuntu-latest, and CI's test-linux job is the one that
// installs release-plz at its .github/ci-tool-versions pin.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StandInForge } from "./forge";
import { ok, root, run, scratch } from "./support";

const LINUX = process.platform === "linux";
const RELEASE_STEP = "Tag and cut the GitHub Release of a merged release pull request";
const SELECT_STEP = "Choose the lockstep release and move every manifest to it";
const PROPOSE_STEP = "Open or update the release pull request";
const FIX = "fix: a change lands on main";

/** The pin of `tool` in .github/ci-tool-versions, which release-plz.yml installs. */
function pin(tool: string): string {
  const lines = readFileSync(join(root, ".github/ci-tool-versions"), "utf8").split(/\r?\n/);
  const found = lines.map((line) => line.split("=")).find(([name]) => name === tool)?.[1];
  if (!found) throw new Error(`.github/ci-tool-versions pins no ${tool}`);
  return found;
}

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
}

/** The `run` and `env` of the release-plz job's step `name`, as release-plz.yml states them. */
function workflowStep(name: string): { run: string; env: Record<string, string> } {
  const parsed = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/release-plz.yml"), "utf8"),
  ) as { jobs: { "release-plz": { steps: Step[] } } };
  const step = parsed.jobs["release-plz"].steps.find((s) => s.name === name);
  if (!step?.run) throw new Error(`release-plz.yml has no step '${name}' that runs a command`);
  return { run: step.run, env: step.env ?? {} };
}

/** The environment of a CI runner holding no credential to any registry or forge. */
function uncredentialed(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/TOKEN|PASSWORD|^CARGO_REGISTR/.test(name)) env[name] = value;
  }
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

/**
 * This checkout pushed to main as a fresh origin's history, with the working tree's changes
 * landing as one more `fix:` commit: the push release-plz.yml runs on.
 */
function cloneToMain(): Clone {
  const dir = scratch("release-plz");
  const bare = join(dir, "origin.git");
  const work = join(dir, "work");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const forge = new StandInForge(bare);
  const cargoLog = join(dir, "cargo.log");
  const ghLog = join(dir, "gh.log");
  writeFileSync(cargoLog, "");
  writeFileSync(ghLog, "");
  const cargo = Bun.which("cargo");
  if (!cargo) throw new Error("cargo is not on PATH; run just bootstrap");
  // Observes, then runs the real cargo: release-plz starts cargo through $CARGO.
  writeFileSync(
    join(bin, "cargo-recorder"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${cargoLog}'\nexec '${cargo}' "$@"\n`,
    { mode: 0o755 },
  );
  // The forge's command line: no open pull request to update, and each call recorded.
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${ghLog}'\n`, {
    mode: 0o755,
  });
  const env = {
    ...uncredentialed(),
    PATH: `${bin}:${process.env.PATH}`,
    GIT_AUTHOR_NAME: "release-e2e",
    GIT_AUTHOR_EMAIL: "release-e2e@example.invalid",
    GIT_COMMITTER_NAME: "release-e2e",
    GIT_COMMITTER_EMAIL: "release-e2e@example.invalid",
  };
  const clone: Clone = { dir, bare, work, forge, cargoLog, ghLog, env };
  clones.push(clone);
  git(clone, ["init", "--quiet", "--bare", "--initial-branch=main", bare], dir);
  git(clone, ["clone", "--quiet", "--no-local", root, work], dir);
  // Stage the checkout's working tree into the clone's index, leaving the checkout untouched.
  git(clone, ["--git-dir", join(work, ".git"), "--work-tree", root, "add", "--all"], root);
  git(clone, ["checkout", "--quiet", "--", "."]);
  git(clone, ["clean", "--quiet", "--force", "-d"]);
  // The fix touches the published crate, so the affected graph counts it.
  const readme = join(work, "crates/onebudgetspec-ui/README.md");
  writeFileSync(readme, `${readFileSync(readme, "utf8")}\n<!-- fixed -->\n`);
  git(clone, ["commit", "--quiet", "--all", "--message", FIX]);
  git(clone, ["checkout", "--quiet", "-B", "main"]);
  git(clone, ["remote", "set-url", "origin", forge.url]);
  git(clone, ["config", `url.${bare}.insteadOf`, forge.url]);
  git(clone, ["push", "--quiet", "origin", "HEAD:refs/heads/main", "refs/tags/*:refs/tags/*"]);
  // The workspace `just bootstrap` installs, for the selector's Nx: beside the clone, which
  // module resolution reaches by walking up, since `release-plz update` copies the clone
  // and refuses a symlink inside it that leads out.
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  return clone;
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
      GITHUB_TOKEN: "stand-in-token",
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

const version = (manifest: string) => /^version = "([^"]+)"/m.exec(manifest)?.[1];
/** Whether X.Y.Z `a` is a later version than `b`. */
const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  if (!x || !y) return false;
  for (const [at, part] of x.entries()) if (part !== y[at]) return part > (y[at] ?? 0);
  return false;
};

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
    // It asked the forge about this commit, with the workflow's token, and wrote nothing there.
    expect(released.calls).toEqual([
      {
        method: "GET",
        path: `/api/v3/repos/nickderobertis/onebudgetspec-ui/commits/${head}/pulls`,
        body: undefined,
        authorized: true,
      },
    ]);
    expect(released.cargo.filter((line) => line.startsWith("publish"))).toEqual([]);
    expect(git(clone, ["tag", "--list"], clone.bare)).toBe(git(clone, ["tag", "--list"]));
  },
);

test.skipIf(!LINUX)(
  "the next push proposes the lockstep release, and merging it tags and releases v<version>",
  async () => {
    const clone = cloneToMain();
    const before = version(readFileSync(join(clone.work, "Cargo.toml"), "utf8"));
    if (!before) throw new Error("the root Cargo.toml states no version");
    expect((await releaseStep(clone)).status).toBe(0);

    // The selector and the proposer, as the workflow runs them after the release step.
    const selected = workflowRun(clone, SELECT_STEP, workflowStep(SELECT_STEP).env);
    expect(selected.status, `${selected.stdout}${selected.stderr}`).toBe(0);
    const next = readFileSync(join(clone.work, "target/release-proposal"), "utf8").trim();
    expect(next).toMatch(/^\d+\.\d+\.\d+$/);
    expect(newer(next, before), `${next} is not after ${before}`).toBe(true);
    const proposed = workflowRun(clone, PROPOSE_STEP, { GH_TOKEN: "stand-in-token" });
    expect(proposed, `${proposed.stdout}${proposed.stderr}`).toEqual({
      status: 0,
      stdout: `release-propose: opened the release pull request for ${next}\n`,
      stderr: "",
    });

    // The release pull request's branch, as origin holds it: one commit moving every manifest.
    const branch = "refs/heads/release-plz-lockstep";
    const show = (path: string) => git(clone, ["show", `${branch}:${path}`], clone.bare);
    expect(git(clone, ["log", "-1", "--format=%s", branch], clone.bare)).toBe(
      `chore(release): ${next}`,
    );
    expect(version(show("Cargo.toml"))).toBe(next);
    expect(JSON.parse(show("packages/ui/package.json")).version).toBe(next);
    expect(show("Cargo.lock")).toContain(`name = "onebudgetspec-ui"\nversion = "${next}"`);
    const notes = readFileSync(join(clone.work, "target/release-notes.md"), "utf8");
    expect(notes).toStartWith(`## [${next}] - `);
    expect(notes).toContain("### Fixed\n\n- a change lands on main\n");
    expect(show("CHANGELOG.md")).toContain(notes.trim());
    expect(readFileSync(clone.ghLog, "utf8")).toBe(
      [
        "pr list --state open --head release-plz-lockstep --json number,isCrossRepository --jq map(select(.isCrossRepository == false)) | .[0].number // empty",
        `pr create --head release-plz-lockstep --title chore(release): ${next} --body-file target/release-notes.md`,
        "",
      ].join("\n"),
    );

    // The pull request squash-merges, and release-plz.yml runs on the commit it lands.
    const headSha = git(clone, ["rev-parse", "release-plz-lockstep"]);
    git(clone, ["checkout", "--quiet", "main"]);
    git(clone, ["merge", "--quiet", "--squash", "release-plz-lockstep"]);
    git(clone, ["commit", "--quiet", "--message", `chore(release): ${next} (#7)`]);
    git(clone, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
    const mergeSha = git(clone, ["rev-parse", "HEAD"]);
    clone.forge.merged.push({
      number: 7,
      branch: "release-plz-lockstep",
      headSha,
      mergeSha,
      title: `chore(release): ${next}`,
    });
    const released = await releaseStep(clone);
    expect(released.status, released.output).toBe(0);
    expect(released.cargo.filter((line) => line.startsWith("publish"))).toEqual([]);
    const tag = `v${next}`;
    const writes = clone.forge.writes();
    expect(
      writes.map(
        ({ method, path }) => `${method} ${path.replace(/^.*\/repos\/[^/]+\/[^/]+\//, "")}`,
      ),
    ).toEqual(["POST git/tags", "POST git/refs", "POST releases"]);
    expect(writes.every((call) => call.authorized)).toBe(true);
    expect(writes[0]?.body).toMatchObject({ tag, object: mergeSha, type: "commit" });
    expect(writes[1]?.body).toMatchObject({ ref: `refs/tags/${tag}` });
    // The GitHub Release release.yml fires on: named for the tag, published, with the notes.
    expect(writes[2]?.body).toMatchObject({
      tag_name: tag,
      name: tag,
      draft: false,
      prerelease: false,
    });
    expect(writes[2]?.body).toMatchObject({
      body: expect.stringContaining("- a change lands on main"),
    });
    expect(git(clone, ["rev-parse", `${tag}^{commit}`], clone.bare)).toBe(mergeSha);

    // A rerun once the tag is fetched, as a retried job's checkout holds it, cuts nothing again.
    git(clone, ["fetch", "--quiet", "origin", `refs/tags/${tag}:refs/tags/${tag}`]);
    const rerun = await releaseStep(clone);
    expect(rerun.status, rerun.output).toBe(0);
    expect(rerun.calls.filter((call) => call.method !== "GET")).toEqual([]);
  },
);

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
