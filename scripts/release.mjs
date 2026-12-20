#!/usr/bin/env node
// One phase of one job of .github/workflows/release.yml, which runs it as
// `just release <job> <phase> --tag vX.Y.Z`.
//
// Jobs and what they publish:
//   build-linux, build-linux-arm64, build-macos, build-windows
//       the onebudgetspec-ui-cli wheel of that platform, to PyPI (and to the GitHub Release)
//   publish
//       after every platform's wheel is served: the @onebudgetspec/ui npm package, then the
//       onebudgetspec-ui crate last, so a crate at a version means the other two exist
//
// Phases:
//   build      move the manifests to the tag's version (scripts/set-version.mjs), build and
//              stage this job's artifacts, then install those exact files into empty
//              directories and run them. `publish build` also checks the staged npm package,
//              wheel, installed binary and crate carry one version (verify-staged-release).
//   publish    upload what `build` staged; a version a registry already serves is skipped.
//   verify     install or resolve the published version back from the registries.
//   available  (publish only) wait until PyPI serves every platform's wheel.
//
// Options: --tag vX.Y.Z (required); --root DIR, the checkout to release (default: this one);
// --out DIR, where artifacts are staged (default: <root>/target/release-stage).
//
// v0.0.0 is the placeholder release-plz tags before anything has been released: every phase
// of it prints one line and exits 0 without building or publishing anything.
//
// One line per phase on success. Exit codes: 0 done; 1 a step failed; 2 usage.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensurePythonTools, TOOLS_VENV, venvScript } from "./python-tools.mjs";
import {
  BINARY,
  binaryVersion,
  CRATE_NAME,
  installWheel,
  NPM_NAME,
  onlyFile,
  Refusal,
  removeDir,
  runBinary,
  STAGE,
  scratchDir,
  WHEEL_NAME,
} from "./release-artifacts.mjs";
import { setVersion, VERSION_RE } from "./set-version.mjs";
import { verifyStaged } from "./verify-staged-release.mjs";

const WINDOWS = process.platform === "win32";

/** Each platform build job: the Rust target it compiles and the wheel tag that target earns. */
export const BUILD_JOBS = {
  "build-linux": { target: "x86_64-unknown-linux-gnu", wheelTag: /manylinux_\d+_\d+_x86_64\.whl$/ },
  "build-linux-arm64": {
    target: "aarch64-unknown-linux-gnu",
    wheelTag: /manylinux_\d+_\d+_aarch64\.whl$/,
  },
  "build-macos": { target: "aarch64-apple-darwin", wheelTag: /macosx_\d+_\d+_arm64\.whl$/ },
  "build-windows": { target: "x86_64-pc-windows-msvc", wheelTag: /win_amd64\.whl$/ },
};

/** What the `publish` job uploads, in order: the crate last. */
export const PUBLISH_ORDER = ["npm", "crate"];

export const PLACEHOLDER = "0.0.0";

const PHASES = {
  build: ["build", "publish", "verify"],
  publish: ["available", "build", "publish", "verify"],
};

/** The build job whose artifacts this host builds natively, if it is one the release has. */
export function hostJob() {
  const key = `${process.platform}-${process.arch}`;
  return {
    "linux-x64": "build-linux",
    "linux-arm64": "build-linux-arm64",
    "darwin-arm64": "build-macos",
    "win32-x64": "build-windows",
  }[key];
}

function run(command, args, { cwd, env, problem, next, quiet = true }) {
  const done = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    shell: WINDOWS && ["npm", "bunx"].includes(command),
    stdio: quiet ? "pipe" : "inherit",
  });
  if (done.status !== 0) {
    const output = quiet ? `${done.stdout ?? ""}${done.stderr ?? ""}`.trim() : "";
    throw new Refusal(
      `${problem}${output ? `:\n${output}` : ""}${done.error ? ` (${done.error.message})` : ""}; ${next}`,
    );
  }
  return done.stdout ?? "";
}

async function retry(what, attempt, { tries = 30, delayMs = 20_000 } = {}) {
  for (let index = 1; ; index += 1) {
    const answer = await attempt();
    if (answer) return answer;
    if (index === tries) {
      throw new Refusal(`${what} after ${tries} tries; rerun the job once the registry catches up`);
    }
    await new Promise((done) => setTimeout(done, delayMs));
  }
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { "User-Agent": "onebudgetspec-ui-release" } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Refusal(`${url} answered HTTP ${response.status}`);
  return response.json();
}

const pypiRelease = (version) => fetchJson(`https://pypi.org/pypi/${WHEEL_NAME}/${version}/json`);
const npmRelease = (version) =>
  fetchJson(`https://registry.npmjs.org/${NPM_NAME.replace("/", "%2F")}/${version}`);
const crateRelease = (version) =>
  fetchJson(`https://crates.io/api/v1/crates/${CRATE_NAME}/${version}`);

// ---- the wheel ------------------------------------------------------------------------

function buildWheel(ctx, job) {
  ensurePythonTools();
  const out = join(ctx.out, STAGE.wheel);
  removeDir(out);
  run(
    venvScript(TOOLS_VENV, "maturin"),
    ["build", "--release", "--locked", "--target", BUILD_JOBS[job].target, "--out", out],
    {
      cwd: join(ctx.root, "crates", "onebudgetspec-ui"),
      problem: `maturin could not build the ${job} wheel`,
      next: "fix what it reports, then rerun this phase",
    },
  );
  const wheel = onlyFile(out, ".whl", "wheel");
  if (!BUILD_JOBS[job].wheelTag.test(wheel)) {
    throw new Refusal(`${wheel} is not tagged for ${job}'s platform; check the build target`);
  }
  return wheel;
}

/** Install the wheel into an empty environment and run its entry point. */
export function testInstallWheel(source, version, options) {
  const scratch = scratchDir("wheel-install");
  try {
    const binary = installWheel(source, scratch, options);
    const printed = binaryVersion(binary);
    if (printed !== version) {
      throw new Refusal(`the installed ${BINARY} prints ${printed}, not the release's ${version}`);
    }
    const help = runBinary(binary, ["--help"]);
    if (help.status !== 0 || !help.stdout.includes(`Usage: ${BINARY}`)) {
      throw new Refusal(`the installed ${BINARY} --help exited ${help.status}`);
    }
  } finally {
    removeDir(scratch);
  }
}

// ---- the npm package and the crate --------------------------------------------------

function buildNpm(ctx) {
  run("bun", ["install", "--frozen-lockfile"], {
    cwd: ctx.root,
    problem: "bun could not install the workspace",
    next: "run `bun install --frozen-lockfile` and fix what it reports",
  });
  const pkg = join(ctx.root, "packages", "ui");
  run("bunx", ["tsdown", "--fail-on-warn"], {
    cwd: pkg,
    problem: `tsdown could not build ${NPM_NAME}`,
    next: "run `bunx nx run ui:build` and fix what it reports",
  });
  const out = join(ctx.out, STAGE.npm);
  removeDir(out);
  mkdirSync(out, { recursive: true });
  run("npm", ["pack", "--silent", "--pack-destination", out], {
    cwd: pkg,
    problem: `npm could not pack ${NPM_NAME}`,
    next: "fix what it reports, then rerun this phase",
  });
  return onlyFile(out, ".tgz", "npm package");
}

const CONSUMER = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BudgetUiRoot } from "${NPM_NAME}";
import { createRequire } from "node:module";
createRequire(import.meta.url).resolve("${NPM_NAME}/styles.css");
process.stdout.write(renderToStaticMarkup(createElement(BudgetUiRoot, { label: "Budgets" }, "ok")));
`;

/** Install the packed package into an empty directory and render its entry point. */
export function testInstallNpm(source, version) {
  const scratch = scratchDir("npm-install");
  try {
    writeFileSync(join(scratch, "package.json"), '{ "name": "consumer", "private": true }\n');
    run("npm", ["install", "--silent", "--no-audit", "--no-fund", source], {
      cwd: scratch,
      problem: `npm could not install ${source}`,
      next: "check network access to the npm registry and rerun",
    });
    writeFileSync(join(scratch, "consumer.mjs"), CONSUMER);
    const rendered = run("node", ["consumer.mjs"], {
      cwd: scratch,
      problem: `the installed ${NPM_NAME} did not render`,
      next: "fix packages/ui's exports, then rerun",
    });
    const expected = '<section class="obs-root" aria-label="Budgets">ok</section>';
    if (rendered !== expected) {
      throw new Refusal(`the installed ${NPM_NAME} rendered ${rendered}, not ${expected}`);
    }
    const installed = run("npm", ["ls", NPM_NAME, "--json"], {
      cwd: scratch,
      problem: "npm could not list what it installed",
      next: "rerun",
    });
    const at = JSON.parse(installed).dependencies?.[NPM_NAME]?.version;
    if (at !== version) throw new Refusal(`npm installed ${NPM_NAME}@${at}, not ${version}`);
  } finally {
    removeDir(scratch);
  }
}

function buildCrate(ctx) {
  run("cargo", ["package", "--locked", "--allow-dirty", "-p", CRATE_NAME], {
    cwd: ctx.root,
    problem: `cargo could not package ${CRATE_NAME}`,
    next: "fix what it reports, then rerun this phase",
  });
  const targetDir = process.env.CARGO_TARGET_DIR || join(ctx.root, "target");
  const out = join(ctx.out, STAGE.crate);
  removeDir(out);
  mkdirSync(out, { recursive: true });
  const name = `${CRATE_NAME}-${ctx.version}.crate`;
  copyFileSync(join(targetDir, "package", name), join(out, name));
  return join(out, name);
}

function stageHostWheel(ctx) {
  const dir = join(ctx.out, STAGE.wheel);
  if (existsSync(dir) && readdirSync(dir).some((name) => name.endsWith(".whl"))) return;
  ensurePythonTools();
  run(
    venvScript(TOOLS_VENV, "pip"),
    [
      "download",
      "--quiet",
      "--no-deps",
      "--only-binary",
      ":all:",
      "--dest",
      dir,
      `${WHEEL_NAME}==${ctx.version}`,
    ],
    {
      problem: `pip could not download this host's ${WHEEL_NAME} ${ctx.version} wheel`,
      next: "run the `available` phase first",
    },
  );
}

// ---- the phases ----------------------------------------------------------------------

async function buildJobPhase(ctx, job, phase) {
  if (phase === "build") {
    setVersion(ctx.root, ctx.version);
    const wheel = buildWheel(ctx, job);
    testInstallWheel(wheel, ctx.version);
    return `staged and test-installed ${wheel}`;
  }
  if (phase === "publish") {
    const wheel = onlyFile(join(ctx.out, STAGE.wheel), ".whl", "wheel");
    const token = process.env.PYPI_TOKEN;
    if (!token) throw new Refusal("PYPI_TOKEN is not set; add the PYPI_TOKEN repository secret");
    run(
      venvScript(TOOLS_VENV, "maturin"),
      ["upload", "--skip-existing", "--non-interactive", wheel],
      {
        env: { MATURIN_PYPI_TOKEN: token },
        problem: `maturin could not upload ${wheel} to PyPI`,
        next: "fix what it reports, then rerun this phase",
      },
    );
    run("gh", ["release", "upload", ctx.tag, wheel, "--clobber"], {
      cwd: ctx.root,
      problem: `gh could not attach ${wheel} to the ${ctx.tag} GitHub Release`,
      next: "check GH_TOKEN and rerun this phase",
    });
    return `published ${wheel}`;
  }
  await retry(`PyPI does not serve ${WHEEL_NAME} ${ctx.version}`, async () =>
    Boolean(await pypiRelease(ctx.version)),
  );
  testInstallWheel(`${WHEEL_NAME}==${ctx.version}`, ctx.version, { fromIndex: true });
  return `installed ${WHEEL_NAME} ${ctx.version} from PyPI and ran it`;
}

async function publishJobPhase(ctx, phase) {
  if (phase === "available") {
    await retry(
      `PyPI does not serve every platform's ${WHEEL_NAME} ${ctx.version} wheel`,
      async () => {
        const release = await pypiRelease(ctx.version);
        const files = (release?.urls ?? []).map((file) => file.filename);
        return Object.values(BUILD_JOBS).every(({ wheelTag }) =>
          files.some((f) => wheelTag.test(f)),
        );
      },
    );
    return `PyPI serves every platform's ${WHEEL_NAME} ${ctx.version} wheel`;
  }
  if (phase === "build") {
    setVersion(ctx.root, ctx.version);
    const tgz = buildNpm(ctx);
    testInstallNpm(tgz, ctx.version);
    buildCrate(ctx);
    stageHostWheel(ctx);
    verifyStaged(ctx.out, ctx.version);
    return `staged ${NPM_NAME} and ${CRATE_NAME} ${ctx.version}, one version with the wheel`;
  }
  if (phase === "publish") {
    for (const artifact of PUBLISH_ORDER) {
      if (artifact === "npm" && !(await npmRelease(ctx.version))) {
        const token = process.env.NODE_AUTH_TOKEN;
        if (!token)
          throw new Refusal("NODE_AUTH_TOKEN is not set; add the NPM_TOKEN repository secret");
        const userconfig = join(scratchDir("npmrc"), ".npmrc");
        // biome-ignore lint/suspicious/noTemplateCurlyInString: npm expands ${NODE_AUTH_TOKEN} from the environment as it reads this file, so the token itself is never written to disk.
        writeFileSync(userconfig, "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n");
        const tgz = onlyFile(join(ctx.out, STAGE.npm), ".tgz", "npm package");
        run("npm", ["publish", tgz, "--access", "public", "--userconfig", userconfig], {
          problem: `npm could not publish ${NPM_NAME} ${ctx.version}`,
          next: "fix what it reports, then rerun this phase",
        });
      }
      if (artifact === "crate" && !(await crateRelease(ctx.version))) {
        if (!process.env.CARGO_REGISTRY_TOKEN) {
          throw new Refusal("CARGO_REGISTRY_TOKEN is not set; add the repository secret");
        }
        run("cargo", ["publish", "--locked", "--allow-dirty", "-p", CRATE_NAME], {
          cwd: ctx.root,
          problem: `cargo could not publish ${CRATE_NAME} ${ctx.version}`,
          next: "fix what it reports, then rerun this phase",
        });
      }
    }
    return `published ${PUBLISH_ORDER.join(" then ")} at ${ctx.version}`;
  }
  await retry(`npm does not serve ${NPM_NAME} ${ctx.version}`, async () =>
    Boolean(await npmRelease(ctx.version)),
  );
  testInstallNpm(`${NPM_NAME}@${ctx.version}`, ctx.version);
  await retry(`crates.io does not serve ${CRATE_NAME} ${ctx.version}`, async () =>
    Boolean(await crateRelease(ctx.version)),
  );
  return `npm and crates.io serve ${ctx.version}`;
}

export function parseArgs(argv) {
  const [job, phase, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index], rest[index + 1]];
    if (!["--tag", "--root", "--out"].includes(flag) || value === undefined) {
      throw new Refusal(`unknown or valueless option '${flag}'`, 2);
    }
    options[flag.slice(2)] = value;
  }
  const kind = job === "publish" ? "publish" : job in BUILD_JOBS ? "build" : undefined;
  if (!kind) {
    throw new Refusal(
      `'${job}' is not a release job; use publish or ${Object.keys(BUILD_JOBS).join(", ")}`,
      2,
    );
  }
  if (!PHASES[kind].includes(phase)) {
    throw new Refusal(`'${phase}' is not a phase of ${job}; use ${PHASES[kind].join(", ")}`, 2);
  }
  const version = /^v(.+)$/.exec(options.tag ?? "")?.[1];
  if (!version || !VERSION_RE.test(version)) {
    throw new Refusal(`--tag must be the release tag vX.Y.Z, got '${options.tag ?? ""}'`, 2);
  }
  const root = resolve(options.root ?? fileURLToPath(new URL("..", import.meta.url)));
  return {
    job,
    phase,
    tag: options.tag,
    version,
    root,
    out: resolve(options.out ?? join(root, "target", "release-stage")),
  };
}

export async function main(argv) {
  const ctx = parseArgs(argv);
  if (ctx.version === PLACEHOLDER) {
    return `v${PLACEHOLDER} is the unreleased placeholder tag; ${ctx.job} ${ctx.phase} publishes nothing`;
  }
  return ctx.job === "publish"
    ? publishJobPhase(ctx, ctx.phase)
    : buildJobPhase(ctx, ctx.job, ctx.phase);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (summary) => console.log(`release: ${summary}`),
    (error) => {
      process.stderr.write(`release: ${error instanceof Refusal ? error.message : error.stack}\n`);
      process.exit(error instanceof Refusal ? error.status : 1);
    },
  );
}
