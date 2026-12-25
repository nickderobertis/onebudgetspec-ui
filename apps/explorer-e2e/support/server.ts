// The built `onebudgetspec-ui serve`, started as a person starts it, its GitHub reached
// through onevcs and the real `gh` at a {@link GitHubStandIn}. Each server has its own home,
// `gh` configuration and onevcs home, and the host cache a journey hands it.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The workspace's root. */
export const WORKSPACE = fileURLToPath(new URL("../../..", import.meta.url));

const EXE = process.platform === "win32" ? ".exe" : "";

/** The binary the e2e target builds first: the release build, as people run it. */
export const BINARY = join(WORKSPACE, "target", "release", `onebudgetspec-ui${EXE}`);

/** The corpus generator the e2e target builds beside it. */
export const CORPUS_BINARY = join(WORKSPACE, "target", "release", `onebudgetspec-ui-corpus${EXE}`);

/** Options of {@link serve}. */
export interface ServeOptions {
  /** The stand-in's address, or an address nothing answers on for a refused network. */
  github: string;
  /** The host cache directory. */
  cache: string;
  /** The repositories named on the command line. */
  repositories?: string[];
  /** More arguments, such as `--set`. */
  args?: string[];
  /** More environment, such as an `ONEBUDGETSPEC_` variable. */
  env?: Record<string, string>;
  /** The working directory; a fresh empty one by default. */
  cwd?: string;
}

/** A running server. */
export interface Served {
  url: string;
  pid: number;
  /** Its resident memory now and at its peak, in MiB, from /proc. */
  memory(): { now: number; peak: number };
  stop(): Promise<void>;
}

/** Start `serve` and wait for the line saying where it answers. */
export async function serve(options: ServeOptions): Promise<Served> {
  if (!existsSync(BINARY)) {
    throw new Error(`${BINARY} is not built; run \`cargo build --release -p onebudgetspec-ui\``);
  }
  const home = mkdtempSync(join(tmpdir(), "obs-explorer-home-"));
  const cwd = options.cwd ?? join(home, "work");
  mkdirSync(cwd, { recursive: true });
  const keep = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("ONEBUDGETSPEC_") &&
        !name.startsWith("GH_") &&
        !name.startsWith("GITHUB_") &&
        !/^(https?|no|all)_proxy$/i.test(name),
    ),
  );
  const child: ChildProcess = spawn(
    BINARY,
    ["serve", ...(options.repositories ?? []), "--bind", "127.0.0.1:0", ...(options.args ?? [])],
    {
      cwd,
      env: {
        ...keep,
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        ONEBUDGETSPEC_CACHE_DIR: options.cache,
        ONEVCS_HOME: join(home, "onevcs"),
        GH_CONFIG_DIR: join(home, "gh"),
        GH_HOST: "github.localhost",
        HTTP_PROXY: options.github,
        GH_TOKEN: "stand-in-token",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_PROMPT_DISABLED: "1",
        // `gh` would otherwise ask a desktop keyring over D-Bus.
        DBUS_SESSION_BUS_ADDRESS: "disabled:",
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const url = await new Promise<string>((resolve, reject) => {
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const found = /at (http:\/\/[^\s]+)\//.exec(stdout);
      if (found?.[1]) resolve(found[1]);
    });
    child.once("exit", (code) =>
      reject(new Error(`onebudgetspec-ui serve exited ${code} before serving: ${stderr}`)),
    );
  });
  const { pid } = child;
  if (pid === undefined) throw new Error("onebudgetspec-ui serve answered without a process id");
  const field = (name: string) => {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const found = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(status);
    if (!found?.[1]) throw new Error(`/proc/${pid}/status names no ${name}, so memory is unknown`);
    return Number(found[1]) / 1024;
  };
  return {
    url,
    pid,
    memory: () => ({ now: field("VmRSS"), peak: field("VmHWM") }),
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGTERM");
      await exited;
      rmSync(home, { recursive: true, force: true });
    },
  };
}
