// The released `onebudgetspec` asked about the fixture host, as every history test here and in
// packages/ui-e2e asks it: a fresh copy of ./host in a temporary directory, the stand-in
// provider beside it, a fresh host cache and no user file. Nothing is mocked: each answer is
// the command line's own JSON.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { HistoryIndex } from "../../src/data/types";

const here = dirname(fileURLToPath(import.meta.url));

/** The site, whose budgets are pages. */
export const SITE = "example.test/acme/site";
/** The shop, a second repository whose `lcp-ms` repeats the site's name. */
export const SHOP = "example.test/acme/shop";
/** The site's unlanded pull request. */
export const PULL = { ref: "pull/12", head: "1212121212121212121212121212121212121212" } as const;
/** The end of every window the tests ask about: an hour after the site's newest commit held. */
export const UNTIL = "2026-01-09T06:00:00Z";

/** The released binary, as the workspace installed it. */
export function binary(): string {
  // The released command line's own launcher names its platform carrier's binary, so the
  // binary runs directly on every platform the workspace installs it on.
  const require = createRequire(join(here, "..", "..", "package.json"));
  const launcher = require("@onebudgetspec/cli/lib/launcher.js") as {
    locate: (
      platform: string,
      arch: string,
      resolve: (id: string) => string,
    ) => { binary: string } | { message: string };
  };
  // The carrier is resolved from the command line's own package, where it is installed.
  const own = createRequire(require.resolve("@onebudgetspec/cli/package.json"));
  const found = launcher.locate(process.platform, process.arch, own.resolve);
  if ("message" in found) throw new Error(`${found.message}; run \`just bootstrap\``);
  return found.binary;
}

/** One fixture host and cache: ask it questions, move it to a later state, export it. */
export class FixtureHistory {
  readonly root: string;
  /** Command lines `run` started that have not yet exited. */
  private readonly running = new Set<ChildProcess>();

  constructor() {
    this.root = mkdtempSync(join(tmpdir(), "obs-ui-history-"));
    cpSync(join(here, "host"), this.host, { recursive: true });
    for (const name of ["xdg", "home", "cache"])
      mkdirSync(join(this.root, name), { recursive: true });
    writeFileSync(
      join(this.root, "onebudgetspec.yaml"),
      [
        `provider: ${JSON.stringify(["node", join(here, "provider.mjs"), this.host])}`,
        "cache: {from: host}",
        "repositories:",
        `  - repository: ${SITE}`,
        `  - repository: ${SHOP}`,
        "",
      ].join("\n"),
    );
  }

  get host(): string {
    return join(this.root, "host");
  }

  /** The environment every question runs in, `extra` over it. */
  environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const keep = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("ONEBUDGETSPEC_")),
    );
    return {
      ...keep,
      ONEBUDGETSPEC_CACHE_DIR: join(this.root, "cache"),
      XDG_CONFIG_HOME: join(this.root, "xdg"),
      HOME: join(this.root, "home"),
      APPDATA: join(this.root, "xdg"),
      LOCALAPPDATA: join(this.root, "home"),
      ...extra,
    };
  }

  /** The command line's JSON answer to `args`, synchronously. */
  json<T = unknown>(args: readonly string[], extra: Record<string, string> = {}): T {
    const out = execFileSync(binary(), [...args, "--json"], {
      cwd: this.root,
      env: this.environment(extra),
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    return JSON.parse(out) as T;
  }

  /** The command line's answer to `args`: its exit status, stdout and stderr. */
  async run(
    args: readonly string[],
    extra: Record<string, string> = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(binary(), [...args], {
        cwd: this.root,
        env: this.environment(extra),
        // Its own process group on POSIX, so `settle` can stop the provider it started too.
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const out = { stdout: "", stderr: "" };
      for (const stream of ["stdout", "stderr"] as const)
        child[stream].setEncoding("utf8").on("data", (chunk: string) => (out[stream] += chunk));
      // It reads nothing, so nothing it or its provider starts can wait on its input.
      child.stdin.end();
      this.running.add(child);
      // A command line that could not start ends with its error, one that ran with its status.
      const ended = (status: number | null | Error) => {
        this.running.delete(child);
        const failed = status instanceof Error;
        resolve({
          code: failed ? 1 : (status ?? 1),
          stdout: out.stdout,
          stderr: failed ? `${out.stderr}${status.message}` : out.stderr,
        });
      };
      child.once("error", ended);
      child.once("close", ended);
    });
  }

  /** Wait until every command line `run` started has exited, stopping any still running
   * after `grace` milliseconds with everything it started, so the folder is never removed
   * under a live process. A command line that outlives its stop rejects. */
  async settle(grace = 2_000): Promise<void> {
    const live = [...this.running].flatMap((child) =>
      child.pid !== undefined && child.exitCode === null && child.signalCode === null
        ? [{ child, pid: child.pid }]
        : [],
    );
    this.running.clear();
    await Promise.all(live.map(({ child, pid }) => settleOne(child, pid, grace)));
  }

  /** Write an export of everything, with the pull request, into `out`; answers `out`. */
  export(out = join(this.root, "export")): string {
    execFileSync(
      binary(),
      ["history", "export", "--out", out, "--change", `${SITE}:${PULL.ref}:${PULL.head}`],
      { cwd: this.root, env: this.environment(), encoding: "utf8" },
    );
    return out;
  }

  /** The site's host state as it stands once later result `n` (1 or 2) is saved. */
  later(n: 1 | 2): void {
    const site = join(this.host, "site");
    rmSync(site, { recursive: true, force: true });
    cpSync(join(this.host, `later-${n}`), site, { recursive: true });
  }

  /** The site as it stands once two more base pushes saved their results and no compact file,
   * read by settings that fold one: more than a reader folds, so its history is unavailable. */
  pastFoldLimit(): void {
    const site = join(this.host, "site");
    const commits = join(this.host, "later-2", "commits.json");
    const results = join(site, "artifacts", "budget-results.json");
    // Both files are the generator's own, in the provider's shapes.
    const newest = JSON.parse(readFileSync(commits, "utf8")) as {
      sha: string;
      committed_at: string;
    }[];
    const pushed = newest.slice(0, 2).map(({ sha, committed_at }) => ({
      key: `results-${sha}`,
      ref: "main",
      head_sha: sha,
      created_at: committed_at,
    }));
    cpSync(commits, join(site, "commits.json"));
    writeFileSync(
      results,
      JSON.stringify([...pushed, ...JSON.parse(readFileSync(results, "utf8"))]),
    );
    appendFileSync(
      join(this.root, "onebudgetspec.yaml"),
      "checkpoints: {every: 1, fold_limit: 1}\n",
    );
  }

  /** Every request the provider received, by its op. */
  requests(): { op: string; repository?: string }[] {
    const log = join(this.host, "requests.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { op?: string; repository?: string })
      .filter(
        (entry): entry is { op: string; repository?: string } => typeof entry.op === "string",
      );
  }

  dispose(): void {
    // Windows releases a stopped process's hold on its working directory a moment after it
    // ends, so a busy folder is tried again, a bounded number of times.
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** Whether `child`, or on POSIX any process of its group, is still running. */
function running(child: ChildProcess, pid: number): boolean {
  if (child.exitCode === null && child.signalCode === null) return true;
  try {
    // Signal 0 only asks whether the group has a member left; Windows has no process groups,
    // so there it names no process and throws.
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stop the command line `pid` and every process it started: its process tree on Windows,
 * its group elsewhere. */
function stopTree(pid: number): void {
  if (process.platform === "win32") execFileSync("taskkill", ["/pid", `${pid}`, "/T", "/F"]);
  else process.kill(-pid, "SIGKILL");
}

/** How long a stopped command line and what it started may take to be gone. */
const STOPPED_WITHIN = 5_000;

/** Resolve once `child` and, on POSIX, its whole group are gone; stop them after `grace`, and
 * reject if they still run `STOPPED_WITHIN` after that. */
async function settleOne(child: ChildProcess, pid: number, grace: number): Promise<void> {
  const goneWithin = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms;
    while (running(child, pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    return !running(child, pid);
  };
  if (await goneWithin(grace)) return;
  stopTree(pid);
  if (!(await goneWithin(STOPPED_WITHIN))) throw new Error(`command line ${pid} outlived its stop`);
}

/** Every file of an export by its path inside it, parsed, as a static source's `documents`. */
export function documentsOf(out: string): Record<string, unknown> {
  const documents: Record<string, unknown> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".json")) {
        documents[relative(out, path).split("\\").join("/")] = JSON.parse(
          readFileSync(path, "utf8"),
        );
      }
    }
  };
  walk(out);
  return documents;
}

/** An export's index. The released command line wrote it, and its schema is what names its shape. */
export const indexOf = (documents: Readonly<Record<string, unknown>>): HistoryIndex =>
  documents["index.json"] as HistoryIndex;

/** `documents` as an export written before onebudgetspec 0.3.4 holds them: the same files
 * without every change's `suspects`, nor each point's `position` and `result_link`. 0.3.3's
 * export of this fixture differs from 0.3.4's by these three fields alone, besides its times. */
export function predating(documents: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const without = (value: unknown, keys: readonly string[]) => {
    const copy = { ...(value as Record<string, unknown>) };
    for (const key of keys) delete copy[key];
    return copy;
  };
  return Object.fromEntries(
    Object.entries(documents).map(([path, document]) => {
      const held = document as { rows?: { changes: unknown[] }[]; points?: unknown[] };
      if (path === "index.json" && held.rows) {
        const rows = held.rows.map((row) => ({
          ...row,
          changes: row.changes.map((change) => without(change, ["suspects"])),
        }));
        return [path, { ...held, rows }];
      }
      if (path.startsWith("budgets/") && held.points) {
        const points = held.points.map((point) => without(point, ["position", "result_link"]));
        return [path, { ...held, points }];
      }
      return [path, document];
    }),
  );
}
