// The `ui-library-gzip-kb` budget's command: the gzipped kilobytes (1,000 bytes) a consumer's
// bundle gains from importing everything @onebudgetspec/ui exports, measured fresh by
// bundling the built package (`dist`) the way a consumer's bundler does: one minified
// production bundle importing every entry point and stylesheet package.json exports, React
// left out. Its detail gives each entry point imported alone, and the chart packages alone.
//
// Usage: node budgets/bundle-size.mjs   (from packages/ui, after its build)
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { report } from "@onebudgetspec/sdk";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

/** Each script entry point and stylesheet the package exports, read from its `exports` so a new
 * one is measured without editing this file: `[name, path under dist]` and paths under dist. */
function exported() {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const entries = [];
  const styles = [];
  for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
    if (subpath === "./package.json") continue;
    const path = typeof target === "string" ? target : target?.import;
    if (typeof path !== "string" || !path.startsWith("./dist/"))
      throw Error(
        `package.json exports ${subpath} as neither a dist script nor a dist stylesheet; measure it here, then rerun`,
      );
    const file = path.slice("./dist/".length);
    if (file.endsWith(".css")) styles.push(file);
    else if (file.endsWith(".mjs"))
      entries.push([subpath === "." ? "index" : subpath.slice(2), file]);
    else
      throw Error(
        `package.json exports ${subpath} as ${path}, neither .mjs nor .css; measure it here, then rerun`,
      );
  }
  if (entries.length === 0)
    throw Error("package.json exports no entry point; check its exports, then rerun");
  return { entries, styles };
}

const { entries: ENTRIES, styles: STYLES } = exported();
const EXTERNAL = ["react", "react-dom", "react/jsx-runtime", "react-dom/client"];
const CHARTS = ["@visx/scale", "@visx/shape", "@visx/axis", "@visx/group"];

/** Bundle `source` as a consumer's production build and answer its gzipped bytes. */
function bundled(name, source) {
  const work = mkdtempSync(join(tmpdir(), `obs-ui-size-${name}-`));
  try {
    const entry = join(work, "entry.mjs");
    writeFileSync(entry, source);
    const out = join(work, "out");
    const args = [
      "build",
      entry,
      "--outdir",
      out,
      "--minify",
      "--target",
      "browser",
      "--production",
    ];
    for (const external of EXTERNAL) args.push("--external", external);
    try {
      execFileSync(process.platform === "win32" ? "bun.exe" : "bun", args, { stdio: "pipe" });
    } catch (error) {
      throw Error(
        `bundling ${name} failed: ${error.stderr?.toString().trim() || error.message}; fix what it names, then rerun`,
      );
    }
    let bytes = 0;
    for (const file of readdirSync(out, { recursive: true })) {
      if (/\.(m?js|css)$/.test(String(file)))
        bytes += gzipSync(readFileSync(join(out, String(file))), { level: 9 }).length;
    }
    return bytes;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const url = (path) => JSON.stringify(join(dist, path).replaceAll("\\", "/"));

try {
  if (!existsSync(join(dist, "index.mjs"))) {
    throw Error("packages/ui/dist holds no build: run `bunx nx run ui:build`, then rerun");
  }
  // Every export used, so the bundler keeps all of it, as a consumer importing everything has.
  const all = bundled(
    "all",
    `${ENTRIES.map(([, file], at) => `import * as e${at} from ${url(file)};`).join("\n")}\n${STYLES.map((file) => `import ${url(file)};`).join("\n")}\nglobalThis.keep = [${ENTRIES.map((_, at) => `e${at}`).join(", ")}];\n`,
  );
  const alone = ENTRIES.map(([entry, file]) => [
    entry,
    bundled(entry, `import * as e from ${url(file)};\nglobalThis.keep = e;\n`),
  ]);
  const charts = bundled(
    "visx",
    `${CHARTS.map((name, at) => `import * as c${at} from ${JSON.stringify(fileURLToPath(import.meta.resolve(name)).replaceAll("\\", "/"))};`).join("\n")}\nglobalThis.keep = [${CHARTS.map((_, at) => `c${at}`).join(", ")}];\n`,
  );
  const kb = (bytes) => (bytes / 1000).toFixed(1);
  const value = Math.round(all / 100) / 10;
  report(
    value,
    `everything with styles ${kb(all)} kB gzipped; alone: ${alone.map(([entry, bytes]) => `${entry} ${kb(bytes)} kB`).join(", ")}; the chart packages (${CHARTS.join(", ")}) ${kb(charts)} kB`,
  );
} catch (error) {
  console.error(`bundle-size: ${error.message}`);
  process.exit(1);
}
