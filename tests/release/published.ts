// One release as its users find it. On Linux, where release-plz.yml runs, the release workflow
// itself makes it: release-plz.yml's steps choose and tag the next version of main's history
// (./main-history.ts), then the steps release.yml states for this host's build job and for its
// publish job build, upload and verify it against stand-in registries (./registries.ts).
// Elsewhere no job runs release-plz, so the artifacts are the files the build phases stage.
import { expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD_JOBS, hostJob } from "../../scripts/release.mjs";
import {
  type Clone,
  cloneToMain,
  git,
  LINUX,
  mergeProposal,
  propose,
  releaseStep,
  workflowSteps,
} from "./main-history";
import { SECRETS, StandInRegistries } from "./registries";
import { BUILD_ENV, ok, runAsync, type Staged, stage, stagedIn } from "./support";

export interface Published {
  version: string;
  /** The files the build phases staged, which outlive `stop`. */
  staged: Staged;
  /** What pip, npm and cargo are asked to install, under `env`. */
  wheel: string[];
  npm: string;
  env: Record<string, string>;
  /** What the workflow left behind; undefined where it did not run. */
  workflow?: { clone: Clone; uploads: string[]; ghCalls: string[] };
  stop(): void;
}

/** The wheel each platform's build job uploads, by job, as maturin names it. */
const PLATFORM_TAGS: Record<string, string> = {
  "build-linux": "manylinux_2_34_x86_64",
  "build-linux-arm64": "manylinux_2_34_aarch64",
  "build-macos": "macosx_11_0_arm64",
  "build-windows": "win_amd64",
};

/** Run every `just release` step release.yml states for `job`, each with the secrets it names. */
async function runReleaseJob(job: string, tag: string, cwd: string, env: Record<string, string>) {
  const steps = workflowSteps("release.yml", job).filter((s) => s.run.startsWith("just release "));
  if (!steps.length) throw new Error(`release.yml's ${job} job runs no \`just release\` step`);
  for (const step of steps) {
    const secrets = Object.entries(step.env).map(([key, value]) => {
      const name = /^\$\{\{ secrets\.(\w+) \}\}$/.exec(value)?.[1] ?? "";
      const secret = SECRETS[name];
      if (!secret)
        throw new Error(`step '${step.name}' sets ${key} to ${value}, not a known secret`);
      return [key, secret];
    });
    const stepEnv = { ...env, TAG: tag, ...Object.fromEntries(secrets) };
    ok(await runAsync("bash", ["-c", step.run], cwd, stepEnv), step.run);
  }
}

async function releaseFromMain(): Promise<Published> {
  const job = hostJob();
  if (!job) throw new Error(`no release build job builds on ${process.platform}-${process.arch}`);
  const clone = cloneToMain();
  const registries = new StandInRegistries();
  const stop = () => {
    registries.stop();
    clone.forge.stop();
  };
  try {
    const version = propose(clone);
    mergeProposal(clone, version);
    const tagged = await releaseStep(clone);
    expect(tagged.status, tagged.output).toBe(0);
    const tag = `v${version}`;
    git(clone, ["fetch", "--quiet", "origin", `refs/tags/${tag}:refs/tags/${tag}`]);
    git(clone, ["checkout", "--quiet", tag]);

    writeFileSync(clone.ghLog, "");
    const env = {
      ...registries.environment(),
      PATH: clone.env.PATH ?? "",
      RELEASE_E2E_GH_LOG: clone.ghLog,
      ...BUILD_ENV,
    };
    await runReleaseJob(job, tag, clone.work, env);
    for (const other of Object.keys(BUILD_JOBS).filter((name) => name !== job)) {
      registries.listWheel(
        `onebudgetspec_ui_cli-${version}-py3-none-${PLATFORM_TAGS[other]}.whl`,
        version,
      );
    }
    await runReleaseJob("publish", tag, clone.work, env);
    return {
      version,
      // Where scripts/release.mjs stages without --out, as release.yml runs it.
      staged: stagedIn(join(clone.work, "target", "release-stage"), version),
      wheel: [`onebudgetspec-ui-cli==${version}`],
      npm: `@onebudgetspec/ui@${version}`,
      env,
      workflow: {
        clone,
        uploads: registries.uploads,
        ghCalls: readFileSync(clone.ghLog, "utf8").split("\n").filter(Boolean),
      },
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

async function makeRelease(): Promise<Published> {
  if (LINUX) return releaseFromMain();
  const version = "1.2.3";
  const staged = stage(version);
  const { wheel, npm } = staged;
  return { version, staged, wheel: ["--no-index", wheel], npm, env: {}, stop: () => {} };
}

let release: Promise<Published> | undefined;

/**
 * The one release the suite makes, whichever file asks first; the rest share it. The install
 * journeys `stop` its servers once they have installed from them.
 */
export function publishRelease(): Promise<Published> {
  release ??= makeRelease();
  return release;
}
