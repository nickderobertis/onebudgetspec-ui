// Stages a release the way .github/workflows/release.yml does — `just release <job> build`
// on this host's platform build job, then `just release publish build` — from a scratch copy
// of this checkout moved to a test version, so the checkout the suite runs in is never
// rewritten and a version that is not the tree's is exercised.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { forCmd, hostJob } from "../../scripts/release.mjs";

export const root = resolve(import.meta.dir, "../..");
export const WINDOWS = process.platform === "win32";

/** A fresh, empty directory for one test to own. */
export function scratch(label: string): string {
  const base = join(process.env.ONEPIPELINE_NODE_SCRATCH_DIR || tmpdir(), "release-e2e");
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${label}-`));
}

export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function run(command: string, args: string[], cwd = root, env = {}): Ran {
  // npm and just are .cmd shims on Windows, started only through its shell, so their
  // arguments are quoted, or refused, as scripts/release.mjs does for its own.
  const shell = WINDOWS && ["npm", "just"].includes(command);
  const done = spawnSync(command, shell ? forCmd(args, `${command} could not run`) : args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    shell,
  });
  return { status: done.status, stdout: done.stdout ?? "", stderr: done.stderr ?? "" };
}

/** {@link run} without blocking, so a stand-in server in this process answers the command. */
export async function runAsync(
  command: string,
  args: string[],
  cwd = root,
  env: Record<string, string> = {},
): Promise<Ran> {
  const shell = WINDOWS && ["npm", "just"].includes(command);
  const child = spawn(command, shell ? forCmd(args, `${command} could not run`) : args, {
    cwd,
    env: { ...process.env, ...env },
    shell,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ended = new Promise<number | null>((done, failed) => {
    child.on("error", failed);
    child.on("close", done);
  });
  const said = ["", ""];
  [child.stdout, child.stderr].forEach((stream, at) => {
    stream.setEncoding("utf8").on("data", (chunk: string) => {
      said[at] += chunk;
    });
  });
  const status = await ended;
  return { status, stdout: said[0] ?? "", stderr: said[1] ?? "" };
}

export function ok(ran: Ran, what: string): string {
  if (ran.status !== 0)
    throw new Error(`${what} exited ${ran.status}:\n${ran.stdout}${ran.stderr}`);
  return ran.stdout;
}

/** Copy every file git would commit from this checkout into a new directory. */
function copyCheckout(): string {
  const to = scratch("checkout");
  const listed = ok(
    run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
    "git ls-files",
  );
  for (const file of listed.split("\0").filter(Boolean)) {
    mkdirSync(dirname(join(to, file)), { recursive: true });
    try {
      copyFileSync(join(root, file), join(to, file));
    } catch (error) {
      // A file deleted in the working tree but not yet from the index stages nothing.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return to;
}

export interface Staged {
  version: string;
  dir: string;
  npm: string;
  wheel: string;
  crate: string;
}

const only = (dir: string, suffix: string) => {
  const [name, ...more] = readdirSync(dir).filter((file) => file.endsWith(suffix));
  if (!name || more.length) throw new Error(`expected one *${suffix} in ${dir}`);
  return join(dir, name);
};

const stagings = new Map<string, Staged>();

/** Stage every artifact at `version` with the release jobs' own commands, once per version. */
export function stage(version: string): Staged {
  const known = stagings.get(version);
  if (known) return known;
  const job = hostJob();
  if (!job) throw new Error(`no release build job builds on ${process.platform}-${process.arch}`);
  const checkout = copyCheckout();
  const dir = scratch(`stage-${version}`);
  // One target directory for every copy, so a second version recompiles only the crate.
  const env = { CARGO_TARGET_DIR: join(root, "target", "release-journey") };
  for (const [releaseJob, phase] of [
    [job, "build"],
    ["publish", "build"],
  ] as const) {
    const args = ["release", releaseJob, phase, "--tag", `v${version}`, "--root", checkout];
    ok(run("just", [...args, "--out", dir], root, env), `just ${args.join(" ")}`);
  }
  const staged = {
    version,
    dir,
    npm: only(join(dir, "npm"), ".tgz"),
    wheel: only(join(dir, "wheels"), ".whl"),
    crate: only(join(dir, "crate"), ".crate"),
  };
  stagings.set(version, staged);
  return staged;
}
