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
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FORGE_TOKEN } from "./forge";
import {
  BASE,
  checkoutStating,
  cloneToMain,
  GH_LIST,
  git,
  LINUX,
  landOnMain,
  mergeProposal,
  PROPOSE_STEP,
  propose,
  proposed,
  releaseStep,
  SELECT_STEP,
  stopForges,
  version,
  workflowRun,
  workflowStep,
} from "./main-history";
import { root, run } from "./support";

afterEach(stopForges);

/** The pin of `tool` in .github/ci-tool-versions, which release-plz.yml installs. */
function pin(tool: string): string {
  const lines = readFileSync(join(root, ".github/ci-tool-versions"), "utf8").split(/\r?\n/);
  const found = lines.map((line) => line.split("=")).find(([name]) => name === tool)?.[1];
  if (!found) throw new Error(`.github/ci-tool-versions pins no ${tool}`);
  return found;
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
