// The published artifacts as their users take them: the wheel, the npm package and the crate,
// each installed into an empty directory and its entry point run. On Linux what they install is
// what the release workflow chose, built and published to stand-in registries (./published.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createVenv, venvPython, venvScript } from "../../scripts/python-tools.mjs";
import { LINUX } from "./main-history";
import { type Published, publishRelease } from "./published";
import { ok, root, run, runAsync, scratch } from "./support";

let release: Published;
let binary: string;
let consumer: string;

beforeAll(async () => {
  release = await publishRelease();

  const venv = join(scratch("wheel-user"), "venv");
  createVenv(venv);
  ok(
    await runAsync(
      venvPython(venv),
      ["-m", "pip", "install", "--quiet", "--no-cache-dir", ...release.wheel],
      root,
      release.env,
    ),
    "pip install",
  );
  binary = venvScript(venv, "onebudgetspec-ui");

  consumer = scratch("npm-user");
  writeFileSync(join(consumer, "package.json"), '{ "name": "consumer", "private": true }\n');
  await npmInstall(consumer, [release.npm]);
});
afterAll(() => release?.stop());

async function npmInstall(dir: string, packages: string[]) {
  const args = ["install", "--silent", "--no-audit", "--no-fund", ...packages];
  ok(await runAsync("npm", args, dir, release.env), `npm install ${packages.join(" ")}`);
}

/** The ids release-targets.toml declares, in publication order. */
function declaredTargets(): string[] {
  const text = readFileSync(join(root, "release-targets.toml"), "utf8");
  return [...text.matchAll(/^id = "([^"]+)"$/gm)].map(([, id = ""]) => id);
}

test.skipIf(!LINUX)(
  "the release workflow chooses the next lockstep version and publishes every target at it",
  () => {
    // main-history.ts lands one `fix:` on 3.4.0, whose tag holds a crate since moved and
    // unpublished and lacks one added since.
    expect(release.version).toBe("3.4.1");
    expect(declaredTargets()).toHaveLength(3);
    expect(release.workflow?.uploads).toEqual(
      declaredTargets().map((id) => `${id}@${release.version}`),
    );
    expect(release.workflow?.ghCalls).toEqual([
      expect.stringMatching(
        /^release upload v3\.4\.1 \S+onebudgetspec_ui_cli-3\.4\.1-\S+\.whl --clobber$/,
      ),
    ]);
  },
);

let crateInstall: Promise<string> | undefined;
/** The binary `cargo install` puts in place from the release's registry, installed once. */
function crateBinary(): Promise<string> {
  crateInstall ??= (async () => {
    const clone = release.workflow?.clone;
    if (!clone) throw new Error("the release workflow did not run");
    const home = scratch("crate-user");
    // cargo install reads no configuration from a checkout. Given this one's, an unoptimised
    // build reuses the dependencies the build phase's verification compiled and compiles only
    // the crate, rather than the whole graph for minutes.
    const config = join(clone.work, ".cargo/config.toml");
    const args = ["install", "onebudgetspec-ui", "--version", `=${release.version}`, "--locked"];
    ok(
      await runAsync(
        "cargo",
        [...args, "--debug", "--config", config, "--root", home],
        clone.work,
        release.env,
      ),
      "cargo install",
    );
    return join(home, "bin", "onebudgetspec-ui");
  })();
  return crateInstall;
}

test.skipIf(!LINUX)(
  "the crate installs from its registry with a binary at the release's version",
  async () => {
    expect(run(await crateBinary(), ["--version"])).toEqual({
      status: 0,
      stdout: `onebudgetspec-ui ${release.version}\n`,
      stderr: "",
    });
  },
);

// Asked to in its own variable, jemalloc prints its statistics as a program running on it exits;
// a binary on another allocator prints nothing.
test.skipIf(!LINUX)("the installed onebudgetspec-ui binaries run on jemalloc", async () => {
  for (const installed of [await crateBinary(), binary]) {
    const ran = run(installed, ["--version"], root, { _RJEM_MALLOC_CONF: "stats_print:true" });
    expect(ran.status).toBe(0);
    expect(ran.stderr).toContain("Begin jemalloc statistics");
  }
});

test("the wheel installs the binary, which prints the release's version", () => {
  expect(run(binary, ["--version"])).toEqual({
    status: 0,
    stdout: `onebudgetspec-ui ${release.version}\n`,
    stderr: "",
  });
});

test("the installed binary describes itself with --help", () => {
  const help = run(binary, ["--help"]);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("Budget history and trends for onebudgetspec");
  expect(help.stdout).toContain("Usage: onebudgetspec-ui");
});

test("the installed binary refuses an unknown flag with its usage and exit code 2", () => {
  const refused = run(binary, ["--frobnicate"]);
  expect(refused.status).toBe(2);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toContain("unexpected argument '--frobnicate'");
});

test("the installed binary serves the built-in explorer page and the API on one address", async () => {
  const home = scratch("wheel-serve");
  const served = Bun.spawn([binary, "serve", "acme/site", "--bind", "127.0.0.1:0"], {
    cwd: home,
    env: { PATH: process.env.PATH ?? "", HOME: home, ONEBUDGETSPEC_CACHE_DIR: join(home, "cache") },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const reader = served.stdout.getReader();
    let said = "";
    while (!/http:\/\/\S+\//.test(said)) {
      const { value, done } = await reader.read();
      if (done)
        throw new Error(`serve exited before serving: ${await new Response(served.stderr).text()}`);
      said += new TextDecoder().decode(value);
    }
    expect(said).toContain("onebudgetspec-ui: serving 1 repository at http://127.0.0.1:");
    const address = /(http:\/\/\S+)\//.exec(said)?.[1];
    expect(address).toBeDefined();
    const page = await fetch(`${address}/`);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await page.text();
    expect(html).toContain("<title>onebudgetspec explorer</title>");
    expect(html).not.toContain("The page was not built");
    const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(html)?.[1];
    expect(script).toBeDefined();
    const bundle = await fetch(`${address}/${script}`);
    expect(bundle.status).toBe(200);
    expect(await bundle.text()).toContain("onebudgetspec explorer");
    // The API answers beside it, refusing a repository it does not serve without asking anyone.
    const refused = await fetch(`${address}/api/list?unit=someone%2Felse`);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ error: { code: "unknown_unit" } });
  } finally {
    served.kill("SIGTERM");
    await served.exited;
  }
});

const script = (source: string) => {
  const path = join(consumer, `consumer-${Bun.hash(source)}.mjs`);
  writeFileSync(path, source);
  return run("node", [path], consumer);
};

test("the npm package installs and its entry point renders with react-dom", () => {
  const rendered = script(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { BudgetUiRoot } from "@onebudgetspec/ui";
    process.stdout.write(renderToStaticMarkup(createElement(BudgetUiRoot, { label: "Budgets" }, "ok")));
  `);
  expect(rendered).toEqual({
    status: 0,
    stdout: '<section class="obs-root" aria-label="Budgets">ok</section>',
    stderr: "",
  });
});

test("the npm package ships its stylesheet and manifest at their exported paths", () => {
  const resolved = script(`
    import { createRequire } from "node:module";
    import { readFileSync } from "node:fs";
    const require = createRequire(import.meta.url);
    const css = readFileSync(require.resolve("@onebudgetspec/ui/styles.css"), "utf8");
    const { version } = require("@onebudgetspec/ui/package.json");
    process.stdout.write(JSON.stringify({ tokens: css.includes("--obs-color-text"), version }));
  `);
  expect(resolved.status).toBe(0);
  expect(JSON.parse(resolved.stdout)).toEqual({ tokens: true, version: release.version });
});

test("a path the package does not export is refused, not reached into", () => {
  const refused = script(`import "@onebudgetspec/ui/src/root.tsx";`);
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
});

/**
 * A TypeScript consumer type-checked against the packed declarations, with the checkout's own
 * compiler and the @types/react packages/ui itself builds against, so this checks only what
 * the package ships.
 */
async function typecheck(source: string, packages?: string[]) {
  const dir = scratch("ts-user");
  writeFileSync(
    join(dir, "package.json"),
    '{ "name": "ts-consumer", "private": true, "type": "module" }\n',
  );
  const pins = JSON.parse(readFileSync(join(root, "packages/ui/package.json"), "utf8"));
  const types = pins.devDependencies?.["@types/react"];
  if (typeof types !== "string") throw new Error("packages/ui pins no @types/react; restore it");
  const extra = packages ?? [`@types/react@${types}`];
  await npmInstall(dir, [release.npm, ...extra]);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        module: "nodenext",
        moduleResolution: "nodenext",
        jsx: "react-jsx",
        skipLibCheck: false,
        types: [],
      },
      files: ["consumer.tsx"],
    }),
  );
  writeFileSync(join(dir, "consumer.tsx"), source);
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  return { dir, ...run("node", [tsc, "-p", join(dir, "tsconfig.json")], dir) };
}

const TS_CONSUMER = (label: string) => `
import { BudgetUiRoot, type BudgetUiRootProps } from "@onebudgetspec/ui";
const props: BudgetUiRootProps = { label: ${label} };
export const view = <BudgetUiRoot {...props}>ok</BudgetUiRoot>;
`;

test("a TypeScript consumer compiles against the package's exported declarations", async () => {
  expect(await typecheck(TS_CONSUMER('"Budgets"'))).toMatchObject({
    status: 0,
    stdout: "",
    stderr: "",
  });
});

test("a TypeScript consumer passing the wrong prop type is refused by those declarations", async () => {
  const refused = await typecheck(TS_CONSUMER("3"));
  expect(refused.status).not.toBe(0);
  expect(refused.stdout).toContain("Type 'number' is not assignable to type 'string'");
});

// The oldest React the peer range admits, which a host embedding the package may still run.
test("a consumer on React 18.3 type-checks against the package and renders it", async () => {
  const react18 = [
    "react@18.3.1",
    "react-dom@18.3.1",
    "@types/react@18.3",
    "@types/react-dom@18.3",
  ];
  const checked = await typecheck(TS_CONSUMER('"Budgets"'), react18);
  expect(checked).toMatchObject({ status: 0, stdout: "", stderr: "" });
  const listed = JSON.parse(ok(run("npm", ["ls", "react", "--json"], checked.dir), "npm ls react"));
  expect(listed?.dependencies?.react?.version).toBe("18.3.1");
  const path = join(checked.dir, "render.mjs");
  writeFileSync(
    path,
    `import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BudgetUiRoot } from "@onebudgetspec/ui";
process.stdout.write(renderToStaticMarkup(createElement(BudgetUiRoot, { label: "Budgets" }, "ok")));`,
  );
  expect(run("node", [path], checked.dir)).toEqual({
    status: 0,
    stdout: '<section class="obs-root" aria-label="Budgets">ok</section>',
    stderr: "",
  });
});
