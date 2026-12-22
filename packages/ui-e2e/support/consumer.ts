// The packed consumer every journey here drives: @onebudgetspec/ui as `npm pack` publishes
// it, installed into a fresh project of its own beside React, and that project's pages
// (consumer/*.html) built by Vite as a consumer's own build would. Global setup builds it once
// per run into .consumer/; each journey serves it with `serveConsumer`.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** packages/ui-e2e. */
export const PROJECT = join(here, "..");
/** packages/ui, the package under test. */
export const PACKAGE = join(PROJECT, "..", "ui");
/** The consumer's own package name, which marks a directory as an earlier consumer build. */
const CONSUMER_NAME = "budget-consumer";

/** `OBS_CONSUMER_DIR` when it is an absolute path that is missing, empty or an earlier consumer
 * build, since every run removes it first; `.consumer` when unset. */
function consumerDir(asked: string | undefined): string {
  if (asked === undefined || asked === "") return join(PROJECT, ".consumer");
  if (!isAbsolute(asked))
    throw new Error(`OBS_CONSUMER_DIR must be an absolute path; got ${asked}`);
  if (!existsSync(asked) || readdirSync(asked).length === 0) return asked;
  let name: unknown;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(asked, "package.json"), "utf8"));
    if (typeof manifest === "object" && manifest !== null && "name" in manifest)
      name = manifest.name;
  } catch {
    name = undefined;
  }
  if (name !== CONSUMER_NAME)
    throw new Error(
      `OBS_CONSUMER_DIR ${asked} holds files but no earlier consumer build; point it at a new or empty directory`,
    );
  return asked;
}

/** Where the consumer is installed and built: `.consumer`, or `OBS_CONSUMER_DIR`, so two runs
 * in one checkout never build into each other's. */
export const WORK = consumerDir(process.env.OBS_CONSUMER_DIR);
/** The consumer's built pages. */
export const DIST = join(WORK, "dist");

const bun = process.platform === "win32" ? "bun.exe" : "bun";

function run(command: string, args: string[], cwd: string): string {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const failed = error as { stderr?: string; stdout?: string; message: string };
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd}: ${failed.stderr || failed.stdout || failed.message}; fix what it names, then rerun`,
    );
  }
}

/** Pack the built package, install it into a fresh consumer and build the consumer's pages. */
export async function buildConsumer(): Promise<void> {
  if (!existsSync(join(PACKAGE, "dist", "index.mjs"))) {
    throw new Error("packages/ui has no build: run `bunx nx run ui:build`, then rerun");
  }
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  run(bun, ["pm", "pack", "--destination", WORK, "--quiet"], PACKAGE);
  const tarball = readdirSync(WORK).find((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error(`bun pm pack wrote no tarball into ${WORK}`);
  const react = (
    createRequire(join(PACKAGE, "package.json"))("react/package.json") as { version: string }
  ).version;
  writeFileSync(
    join(WORK, "package.json"),
    `${JSON.stringify(
      {
        name: CONSUMER_NAME,
        private: true,
        type: "module",
        dependencies: { "@onebudgetspec/ui": `file:./${tarball}`, react, "react-dom": react },
      },
      null,
      2,
    )}\n`,
  );
  run(bun, ["install", "--silent"], WORK);
  cpSync(join(PROJECT, "consumer"), WORK, { recursive: true });
  // The reference look: onepipeline-ui's design system stylesheet, beside the pages.
  const reference = createRequire(join(PROJECT, "package.json")).resolve(
    "@oneharness/ui/styles.css",
  );
  // Served from the consumer's public folder, so the build copies it as it is.
  mkdirSync(join(WORK, "public", "reference"), { recursive: true });
  cpSync(reference, join(WORK, "public", "reference", "oneharness.css"));
  const pages = readdirSync(WORK).filter((name) => name.endsWith(".html"));
  const { build } = await import("vite");
  const react_ = (await import("@vitejs/plugin-react")).default;
  await build({
    root: WORK,
    configFile: false,
    logLevel: "warn",
    plugins: [react_()],
    build: {
      outDir: DIST,
      emptyOutDir: true,
      rollupOptions: {
        input: Object.fromEntries(
          pages.map((page) => [page.replace(/\.html$/, ""), join(WORK, page)]),
        ),
      },
    },
  });
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".map": "application/json",
};

/** A built page or asset by its path, `/` being `static.html`; under `/export/`, a file of
 * `exported` where one is given. */
export function consumerFile(
  path: string,
  exported?: string,
): { body: Buffer; type: string } | undefined {
  const root = path.startsWith("/export/") && exported ? exported : DIST;
  const relative =
    path.startsWith("/export/") && exported
      ? path.slice("/export/".length)
      : path.replace(/^\/+/, "");
  if (relative.includes("..")) return undefined;
  const file = join(root, relative || "static.html");
  try {
    return { body: readFileSync(file), type: TYPES[extname(file)] ?? "application/octet-stream" };
  } catch {
    return undefined;
  }
}
