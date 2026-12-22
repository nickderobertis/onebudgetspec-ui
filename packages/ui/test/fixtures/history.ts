// The released `onebudgetspec` asked about the fixture host, as every history test here and in
// packages/ui-e2e asks it: a fresh copy of ./host in a temporary directory, the stand-in
// provider beside it, a fresh host cache and no user file. Nothing is mocked: each answer is
// the command line's own JSON.
import { type ChildProcess, execFile, execFileSync } from "node:child_process";
import {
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
      const child = execFile(
        binary(),
        [...args],
        {
          cwd: this.root,
          env: this.environment(extra),
          encoding: "utf8",
          maxBuffer: 256 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
          resolve({ code, stdout, stderr });
        },
      );
      // It reads nothing, so nothing it or its provider starts can wait on its input.
      child.stdin?.end();
      this.running.add(child);
      child.once("exit", () => this.running.delete(child));
      child.once("error", () => this.running.delete(child));
    });
  }

  /** Wait until every command line `run` started has exited, stopping any still running
   * after `grace` milliseconds, so the folder is never removed under a live process. */
  async settle(grace = 2_000): Promise<void> {
    const live = [...this.running].filter(
      (child) => child.exitCode === null && child.signalCode === null,
    );
    await Promise.all(
      live.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            const stop = setTimeout(() => child.kill(), grace);
            child.once("exit", () => {
              clearTimeout(stop);
              resolve();
            });
          }),
      ),
    );
    this.running.clear();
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
    rmSync(this.root, { recursive: true, force: true });
  }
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
