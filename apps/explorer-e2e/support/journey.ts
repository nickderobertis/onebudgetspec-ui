// One explorer as a person runs it over one corpus: the GitHub stand-in, a host cache (a copy of
// the one the corpus generator filled, or an empty one) and the built `onebudgetspec-ui serve`,
// with the released `onebudgetspec` command line over the same cache for the same questions.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { type Check, isList, isRecord, type List } from "./documents";
import { GitHubStandIn } from "./github";
import { type Served, serve, WORKSPACE } from "./server";

/** Where the corpora are written, by the global setup. */
export const CORPORA = join(WORKSPACE, "apps", "explorer-e2e", ".corpora");

/** What a corpus says of itself. */
export interface Facts {
  corpus: string;
  repositories: string[];
  stages: number;
  /** An hour after the newest commit of stage 0: the moment every journey's browser stands at. */
  until: string;
  changes: { unit: string; ref: string; head: string; results: number }[];
}

const isFacts = (value: unknown): value is Facts =>
  isRecord(value) &&
  typeof value.corpus === "string" &&
  typeof value.stages === "number" &&
  typeof value.until === "string" &&
  !Number.isNaN(Date.parse(value.until)) &&
  Array.isArray(value.repositories) &&
  value.repositories.every((each) => typeof each === "string") &&
  Array.isArray(value.changes) &&
  value.changes.every(
    (each) =>
      isRecord(each) &&
      typeof each.unit === "string" &&
      typeof each.ref === "string" &&
      typeof each.head === "string" &&
      typeof each.results === "number",
  );

/** The facts of corpus `name`. */
export function facts(name: string): Facts {
  const file = join(CORPORA, name, "facts.json");
  const read: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isFacts(read)) throw new Error(`${file} is not the facts the corpus generator writes`);
  return read;
}

/** `value`, what `asked` answered, once `is` finds it a version 1 document of the kind asked for. */
function document<T>(value: unknown, is: Check<T>, asked: string): T {
  if (!isRecord(value) || value.schema_version !== 1 || !is(value)) {
    throw new Error(
      `${asked} answered no such version 1 document: ${JSON.stringify(value).slice(0, 2000)}`,
    );
  }
  return value;
}

/** `value`, which `what` says must be there. */
export function present<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`there is no ${what}`);
  return value;
}

/** Options of {@link Explorer.start}. */
export interface StartOptions {
  /** Start from the cache the corpus generator filled; an empty cache otherwise. */
  filled?: boolean;
  /** The stand-in's stage at the start. */
  stage?: number;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** Name the corpus's repositories on the command line; else `cwd`'s settings name them. */
  named?: boolean;
}

/** A running explorer over one corpus. */
export class Explorer {
  private constructor(
    readonly corpus: Facts,
    readonly github: GitHubStandIn,
    readonly cache: string,
    public server: Served,
    private readonly options: StartOptions,
  ) {}

  /** Start the stand-in and a server over corpus `name`. */
  static async start(name: string, options: StartOptions = {}): Promise<Explorer> {
    const known = facts(name);
    const github = await GitHubStandIn.start(join(CORPORA, name));
    github.advance(options.stage ?? 0);
    const cache = mkdtempSync(join(tmpdir(), `obs-explorer-cache-${name}-`));
    if (options.filled ?? true) cpSync(join(CORPORA, name, "cache"), cache, { recursive: true });
    const server = await serve(serving(github.url, cache, known, options));
    return new Explorer(known, github, cache, server, options);
  }

  get url(): string {
    return this.server.url;
  }

  /** Stop the server and start another over the same cache, with `options` over the first's. */
  async restart(options: StartOptions = {}, github = this.github.url): Promise<void> {
    await this.server.stop();
    this.server = await serve(
      serving(github, this.cache, this.corpus, { ...this.options, ...options }),
    );
  }

  /** The API's answer to `path`, such as `list?state=worse`. */
  async api<T>(path: string, is: Check<T>): Promise<T> {
    const response = await fetch(`${this.url}/api/${path}`);
    const body: unknown = await response.json();
    if (!response.ok)
      throw new Error(`${path} answered ${response.status}: ${JSON.stringify(body)}`);
    return document(body, is, path);
  }

  /** The released command line's JSON answer to `args`, over this explorer's cache. */
  cli<T>(args: string[], is: Check<T>, env: Record<string, string> = {}): T {
    const said = this.onebudgetspec([...args, "--json"], env);
    return document(JSON.parse(said), is, args.join(" "));
  }

  /** The list the released command line answers to `args`. */
  listed(args: string[]): List {
    return this.cli(args, isList);
  }

  /** What the released command line prints for `args`, over this explorer's cache. */
  onebudgetspec(args: string[], env: Record<string, string> = {}): string {
    const home = mkdtempSync(join(tmpdir(), "obs-explorer-cli-"));
    try {
      return execFileSync(onebudgetspec(), args, {
        cwd: this.options.cwd ?? home,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: home,
          XDG_CONFIG_HOME: join(home, "config"),
          ONEBUDGETSPEC_CACHE_DIR: this.cache,
          ...env,
        },
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  /** `--unit` for every repository of the corpus. */
  units(): string[] {
    return this.corpus.repositories.flatMap((unit) => ["--unit", unit]);
  }

  async close(): Promise<void> {
    await this.server.stop();
    await this.github.close();
    rmSync(this.cache, { recursive: true, force: true });
  }
}

function serving(github: string, cache: string, known: Facts, options: StartOptions) {
  return {
    github,
    cache,
    ...((options.named ?? true) ? { repositories: known.repositories } : {}),
    ...(options.args ? { args: options.args } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
  };
}

/** The released `onebudgetspec` the workspace installed, found by its own launcher. */
export function onebudgetspec(): string {
  const require = createRequire(join(WORKSPACE, "package.json"));
  // The launcher is plain JavaScript with no types; this is the one function used of it.
  const launcher = require("@onebudgetspec/cli/lib/launcher.js") as {
    locate: (
      platform: string,
      arch: string,
      resolve: (id: string) => string,
    ) => { binary: string } | { message: string };
  };
  const own = createRequire(require.resolve("@onebudgetspec/cli/package.json"));
  const found = launcher.locate(process.platform, process.arch, own.resolve);
  if ("message" in found) throw new Error(`${found.message}; run \`just bootstrap\``);
  return found.binary;
}

/** A scratch directory for one journey, such as a working directory with its own settings. */
export function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), `obs-explorer-${prefix}-`));
  mkdirSync(directory, { recursive: true });
  return directory;
}

/** The window's start the explorer asks from at first: the last 7 days up to `until`. */
export function since(until: string, days = 7): string {
  return new Date(Date.parse(until) - days * 86_400_000).toISOString().replace(".000Z", "Z");
}

/** Open the explorer at `hash` with the browser's clock standing at the corpus's `until`. */
export async function open(page: Page, explorer: Explorer, hash = "#/"): Promise<void> {
  await page.clock.setFixedTime(new Date(explorer.corpus.until));
  await page.goto(`${explorer.url}/${hash}`);
}

/** Every row of the list named `name` in the main area, scrolled through to its end as a
 * reader scrolls: each row's unit, file and id, in the order shown. */
// llmlint: ignore-block[e2e_uses_accessible_selectors] A list draws only the rows near the screen, so reading all of one means reaching its end marker, which is hidden from assistive technology on purpose, and telling rows apart by the unit, file and id the library publishes on each.
export async function scrolledRows(
  page: Page,
  name: string,
): Promise<{ unit: string; file: string; id: string }[]> {
  const list = page.getByRole("main").getByRole("list", { name, exact: true });
  const holder = list.locator("xpath=..");
  await expect(list.getByRole("listitem").first()).toBeVisible();
  const seen: { unit: string; file: string; id: string }[] = [];
  const keysSeen = new Set<string>();
  const read = async () => {
    const rows = await list.locator("li.obs-row").evaluateAll((items) =>
      items.map((item) => ({
        unit: item.getAttribute("data-unit") ?? "",
        file: item.getAttribute("data-file") ?? "",
        id: item.getAttribute("data-id") ?? "",
      })),
    );
    // Rows the list stops drawing above the view were read already; new ones come below.
    for (const row of rows) {
      const key = `${row.unit}\n${row.file}\n${row.id}`;
      if (keysSeen.has(key)) continue;
      keysSeen.add(key);
      seen.push(row);
    }
  };
  const more = holder.getByRole("button", { name: "Show more" });
  await read();
  while ((await more.count()) > 0) {
    const before = seen.length;
    await list.locator("li.obs-sentinel").last().scrollIntoViewIfNeeded();
    await expect
      .poll(async () => {
        await read();
        return seen.length > before || (await more.count()) === 0;
      })
      .toBe(true);
  }
  await read();
  return seen;
}
// llmlint: ignore-end[e2e_uses_accessible_selectors]

/** Each row of `rows` as `unit file id`, to compare orders. */
export const keys = (rows: { unit: string; file: string; id: string }[]): string[] =>
  rows.map((row) => `${row.unit} ${row.file} ${row.id}`);
