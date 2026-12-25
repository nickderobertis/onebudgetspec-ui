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
// v0.0.0 is the manifests' version before anything has been released, which release-plz never
// tags (release-plz.toml): should a v0.0.0 Release be cut anyway, every phase of it prints one
// line and exits 0 without building or publishing anything.
//
// ONEBUDGETSPEC_UI_REGISTRY_NPM, ONEBUDGETSPEC_UI_REGISTRY_PYPI and
// ONEBUDGETSPEC_UI_REGISTRY_CRATES replace the origin each registry's release document is read
// from, for the suite's local server; uploads and installs always go to the real registries.
//
// One line per phase on success. Exit codes: 0 done; 1 a step failed; 2 usage.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostPython, installPythonToolsOnce, TOOLS_VENV, venvScript } from "./python-tools.mjs";
import {
  BINARY,
  binaryVersion,
  CRATE_NAME,
  crateVersion,
  installWheel,
  NPM_NAME,
  npmVersion,
  onlyFile,
  Refusal,
  removeDir,
  runBinary,
  STAGE,
  scratchDir,
  WHEEL_NAME,
  wheelVersion,
} from "./release-artifacts.mjs";
import { TARGETS as PROBE_TARGETS } from "./release-probe.mjs";
import { SEMVER_RE } from "./semver.mjs";
import { setVersion, VERSION_RE, workspaceVersion } from "./set-version.mjs";
import { verifyStaged } from "./verify-staged-release.mjs";

const WINDOWS = process.platform === "win32";

/**
 * Each platform build job: the Node `platform-arch` host it runs on, the Rust target it
 * compiles and the wheel tag that target earns.
 */
export const BUILD_JOBS = {
  "build-linux": {
    host: "linux-x64",
    target: "x86_64-unknown-linux-gnu",
    wheelTag: /manylinux_\d+_\d+_x86_64\.whl$/,
  },
  "build-linux-arm64": {
    host: "linux-arm64",
    target: "aarch64-unknown-linux-gnu",
    wheelTag: /manylinux_\d+_\d+_aarch64\.whl$/,
  },
  "build-macos": {
    host: "darwin-arm64",
    target: "aarch64-apple-darwin",
    wheelTag: /macosx_\d+_\d+_arm64\.whl$/,
  },
  "build-windows": {
    host: "win32-x64",
    target: "x86_64-pc-windows-msvc",
    wheelTag: /win_amd64\.whl$/,
  },
};

/** What the `publish` job uploads, in order: the crate last. */
export const PUBLISH_ORDER = ["npm", "crate"];

export const PLACEHOLDER = "0.0.0";

/** The phases each kind of job runs, in order: a build job's, then the publish job's. */
export const PHASES = {
  build: ["build", "publish", "verify"],
  publish: ["available", "build", "publish", "verify"],
};

/** The build job whose artifacts this host builds natively, if it is one the release has. */
export function hostJob() {
  const key = `${process.platform}-${process.arch}`;
  return Object.keys(BUILD_JOBS).find((job) => BUILD_JOBS[job].host === key);
}

/**
 * `args` as Windows' cmd.exe should read them: npm and bunx are .cmd shims there, which
 * Node only starts through that shell, and it joins arguments unquoted. So an argument
 * with a character cmd.exe interprets is refused, and one with a space is quoted.
 */
export function forCmd(args, problem) {
  return args.map((arg) => {
    if (/[&|<>^%!"`\r\n]/.test(arg)) {
      throw new Refusal(
        `${problem}: ${JSON.stringify(arg)} holds a character Windows' shell would interpret; use a path without & | < > ^ % ! " or a newline`,
      );
    }
    return /\s/.test(arg) ? `"${arg}"` : arg;
  });
}

function run(command, args, { cwd, env, problem, next, quiet = true }) {
  const shell = WINDOWS && ["npm", "bunx"].includes(command);
  const done = spawnSync(command, shell ? forCmd(args, problem) : args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    shell,
    stdio: quiet ? "pipe" : "inherit",
  });
  if (done.status !== 0) {
    const output = quiet ? `${done.stdout ?? ""}${done.stderr ?? ""}`.trim() : "";
    const ended = done.error
      ? done.error.message
      : done.signal
        ? `killed by ${done.signal}`
        : `exit status ${done.status}`;
    throw new Refusal(`${problem} (${ended})${output ? `:\n${output}` : ""}; ${next}`);
  }
  return done.stdout ?? "";
}

/**
 * A whole-number setting from the environment, or `fallback` when it is unset. The suite
 * shortens the registry waits with these; a release job leaves them unset.
 */
function wholeNumber(name, fallback, least, most) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (!/^\d{1,10}$/.test(value) || Number(value) < least || Number(value) > most) {
    throw new Refusal(
      `${name} must be a whole number from ${least} to ${most}, got '${value}'; fix or unset it`,
      2,
    );
  }
  return Number(value);
}

async function retry(
  what,
  attempt,
  {
    tries = wholeNumber("ONEBUDGETSPEC_UI_REGISTRY_TRIES", 30, 1, 1000),
    // setTimeout's own ceiling: a longer delay would fire at once.
    delayMs = wholeNumber("ONEBUDGETSPEC_UI_REGISTRY_DELAY_MS", 20_000, 0, 2_147_483_647),
  } = {},
) {
  for (let index = 1; ; index += 1) {
    const answer = await attempt();
    if (answer) return answer;
    if (index === tries) {
      // `what` may be a function, read now, so it can name what the last try saw.
      const named = typeof what === "function" ? what() : what;
      throw new Refusal(
        `${named} after ${tries} tries; rerun the job once the registry catches up`,
      );
    }
    await new Promise((done) => setTimeout(done, delayMs));
  }
}

/**
 * The registry's document at `url`, or undefined when it serves none (404). A document
 * `identifies` refuses is not the release asked for, so it is refused rather than read.
 */
async function fetchRelease(url, identifies) {
  let response;
  try {
    response = await fetch(url, { headers: { "User-Agent": "onebudgetspec-ui-release" } });
  } catch (error) {
    throw new Refusal(
      `could not reach ${url} (${error.cause?.code ?? error.message}); check the runner's network access, then rerun this phase`,
    );
  }
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Refusal(
      `${url} answered HTTP ${response.status}; check the registry's status page, then rerun this phase`,
    );
  }
  let body;
  try {
    body = await response.json();
  } catch (error) {
    throw new Refusal(`${url} answered with no JSON (${error.message}); rerun this phase`);
  }
  if (!identifies(body)) {
    throw new Refusal(
      `${url} answered a document that does not describe this release; open it to see what the registry serves, then rerun this phase`,
    );
  }
  return body;
}

const isObject = (value) => typeof value === "object" && value !== null;
// PyPI normalizes project names (PEP 503), so the name it answers may differ in case or separator.
const pep503 = (name) =>
  String(name)
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/** The registry origin `name` is read from: its override, held to a bare http(s) origin. */
function origin(name, real) {
  const variable = `ONEBUDGETSPEC_UI_REGISTRY_${name}`;
  const value = process.env[variable];
  if (value === undefined) return real;
  let url;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== value) {
    throw new Refusal(
      `${variable} must be a bare http(s) origin such as http://127.0.0.1:8080, got '${value}'; unset it to read the real registry`,
    );
  }
  return value;
}
// The providers' release routes. Their contract is checked where it can be, against the real
// registries: each release job's `verify` phase reads them there after publishing.
const pypiRelease = (version) =>
  fetchRelease(
    `${origin("PYPI", "https://pypi.org")}/pypi/${WHEEL_NAME}/${version}/json`,
    (body) =>
      isObject(body?.info) &&
      pep503(body.info.name) === WHEEL_NAME &&
      body.info.version === version &&
      Array.isArray(body.urls) &&
      body.urls.every((file) => isObject(file) && typeof file.filename === "string"),
  );
const npmRelease = (version) =>
  fetchRelease(
    `${origin("NPM", "https://registry.npmjs.org")}/${NPM_NAME.replace("/", "%2F")}/${version}`,
    (body) => body?.name === NPM_NAME && body.version === version,
  );
const crateRelease = (version) =>
  fetchRelease(
    `${origin("CRATES", "https://crates.io")}/api/v1/crates/${CRATE_NAME}/${version}`,
    (body) => body?.version?.crate === CRATE_NAME && body.version.num === version,
  );

function buildWheel(ctx, job) {
  installPythonToolsOnce();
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

/**
 * Refuse to publish `artifact` unless it states this release's `version`: a publish phase
 * runs on its own, so what the build phase staged is checked again at the upload.
 */
function publishable(artifact, stated, ctx) {
  if (stated !== ctx.version) {
    throw new Refusal(
      `${artifact} is at ${stated}, not ${ctx.version}; stage this release again with its build phase (--tag ${ctx.tag}), then rerun publish`,
    );
  }
}

/** Install the wheel into an empty environment and run its entry point. */
export function testInstallWheel(source, version, options) {
  const scratch = scratchDir("wheel-install");
  try {
    const binary = installWheel(source, scratch, options);
    const printed = binaryVersion(binary);
    if (printed !== version) {
      throw new Refusal(
        `the installed ${BINARY} prints ${printed}, not the release's ${version}; rebuild the wheel from a checkout moved to ${version} (the build phase does), then rerun`,
      );
    }
    const help = runBinary(binary, ["--help"]);
    if (help.status !== 0 || !help.stdout.includes(`Usage: ${BINARY}`)) {
      throw new Refusal(
        `the installed ${BINARY} --help exited ${help.status} without a "Usage: ${BINARY}" line, printing ${JSON.stringify(help.stdout + help.stderr)}; fix the binary's help, then rerun this phase`,
      );
    }
  } finally {
    removeDir(scratch);
  }
}

/**
 * Build the explorer page the binary embeds and place it in the crate's `page/`, which its
 * build script embeds and `cargo package` carries, so the wheel and the crate each serve it.
 */
function buildPage(ctx) {
  run("just", ["install-js"], {
    cwd: ctx.root,
    problem: "the JavaScript workspace could not be installed",
    next: "run `just install-js` and fix what it reports",
  });
  // The project's own build target, uncached: a replayed dist could predate this version.
  // A production bundle whatever runs this: a test runner sets NODE_ENV=test, which would
  // bundle React's development build.
  run("bunx", ["nx", "run", "explorer:build", "--skip-nx-cache", "--output-style=static"], {
    cwd: ctx.root,
    env: { NX_DAEMON: "false", NODE_ENV: "production" },
    problem: "nx could not build the explorer page the binary serves",
    next: "run `bunx nx run explorer:build` and fix what it reports",
  });
  const page = join(ctx.root, "crates", "onebudgetspec-ui", "page");
  removeDir(page);
  cpSync(join(ctx.root, "apps", "explorer", "dist"), page, { recursive: true });
}

function buildNpm(ctx) {
  // Only the JavaScript workspace: `just bootstrap` also fetches crates, the Python tools and
  // a browser, which a release job has no use for and installs from its own steps.
  run("just", ["install-js"], {
    cwd: ctx.root,
    problem: "the JavaScript workspace could not be installed",
    next: "run `just install-js` and fix what it reports",
  });
  const pkg = join(ctx.root, "packages", "ui");
  // The project's own build target, uncached: a replayed dist could predate this version.
  run("bunx", ["nx", "run", "ui:build", "--skip-nx-cache", "--output-style=static"], {
    cwd: ctx.root,
    env: { NX_DAEMON: "false" },
    problem: `nx could not build ${NPM_NAME}`,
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

/**
 * Install the packed package into an empty directory and render its entry point. A package
 * that installs yet renders other markup, or that npm cannot list, is reachable only by
 * publishing a broken build with React from the registry, so those two refusals have no
 * committed test; the install journeys hold the render and staged-release the version.
 */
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
      throw new Refusal(
        `the installed ${NPM_NAME} rendered ${rendered}, not ${expected}; fix BudgetUiRoot in packages/ui or this check together, then rerun`,
      );
    }
    const installed = run("npm", ["ls", NPM_NAME, "--json"], {
      cwd: scratch,
      problem: "npm could not list what it installed",
      next: "rerun this phase",
    });
    let listing;
    try {
      listing = JSON.parse(installed);
    } catch (error) {
      throw new Refusal(
        `npm ls printed something that is not JSON (${error.message}); rerun this phase`,
      );
    }
    const isObject = (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    const entry =
      isObject(listing) && isObject(listing.dependencies)
        ? listing.dependencies[NPM_NAME]
        : undefined;
    if (!isObject(entry) || typeof entry.version !== "string") {
      throw new Refusal(
        `npm ls did not list ${NPM_NAME} with a version after installing it; rerun this phase, and check the install output if it recurs`,
      );
    }
    const at = entry.version;
    if (at !== version) {
      throw new Refusal(
        `npm installed ${NPM_NAME}@${at}, not ${version}; pack packages/ui from a checkout moved to ${version} (the build phase does), then rerun`,
      );
    }
  } finally {
    removeDir(scratch);
  }
}

// `cargo package` verifies what it packs by building those sources alone, which is the build
// `cargo install` runs, so a crate that would not install fails this phase. The binary those
// sources make is run by the install journeys from the wheel, which maturin builds from the
// same crate. A committed `cargo install` journey would compile the crate once more, minutes
// per run, to reach no path these do not, so none exists.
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

/**
 * The wheel this host's build job published, from PyPI, unless one is staged already. Only a
 * real release has one there to download, so no committed test reaches the download; the
 * staging journeys stage a wheel first, and release.yml's publish job is its proof.
 */
function stageHostWheel(ctx) {
  const dir = join(ctx.out, STAGE.wheel);
  if (existsSync(dir) && readdirSync(dir).some((name) => name.endsWith(".whl"))) return;
  installPythonToolsOnce();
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

// The uploads (maturin, npm and cargo publish, gh release upload) and the installs back from
// the registries need this repository's publishing credentials and the real registries, so no
// committed test runs them: a journey would publish for real. Their proof is release.yml's own
// `verify` phase. What the phases read from the registries before deciding is held by the
// local-registry tests in tests/release/refusals.test.ts, and the build phases by the staged
// release and install journeys there.
async function buildJobPhase(ctx, job, phase) {
  if (phase === "build") {
    setVersion(ctx.root, ctx.version);
    buildPage(ctx);
    const wheel = buildWheel(ctx, job);
    testInstallWheel(wheel, ctx.version);
    return `staged and test-installed ${wheel}`;
  }
  if (phase === "publish") {
    const wheel = onlyFile(join(ctx.out, STAGE.wheel), ".whl", "wheel");
    if (!BUILD_JOBS[job].wheelTag.test(wheel)) {
      throw new Refusal(
        `${wheel} is not tagged for ${job}'s platform; stage it with this job's build phase, then rerun publish`,
      );
    }
    publishable(wheel, wheelVersion(wheel, hostPython()), ctx);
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
    buildPage(ctx);
    buildCrate(ctx);
    stageHostWheel(ctx);
    verifyStaged(ctx.out, ctx.version);
    return `staged ${NPM_NAME} and ${CRATE_NAME} ${ctx.version}, one version with the wheel`;
  }
  if (phase === "publish") {
    for (const artifact of PUBLISH_ORDER) {
      if (artifact === "npm" && !(await npmRelease(ctx.version))) {
        const tgz = onlyFile(join(ctx.out, STAGE.npm), ".tgz", "npm package");
        publishable(tgz, npmVersion(tgz), ctx);
        const token = process.env.NODE_AUTH_TOKEN;
        if (!token)
          throw new Refusal("NODE_AUTH_TOKEN is not set; add the NPM_TOKEN repository secret");
        const userconfig = join(scratchDir("npmrc"), ".npmrc");
        // biome-ignore lint/suspicious/noTemplateCurlyInString: npm expands ${NODE_AUTH_TOKEN} from the environment as it reads this file, so the token itself is never written to disk.
        writeFileSync(userconfig, "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n");
        run("npm", ["publish", tgz, "--access", "public", "--userconfig", userconfig], {
          problem: `npm could not publish ${NPM_NAME} ${ctx.version}`,
          next: "fix what it reports, then rerun this phase",
        });
      }
      if (artifact === "crate" && !(await crateRelease(ctx.version))) {
        // cargo publish packages the checkout again: both the crate the build phase staged
        // from it and the checkout itself must be at this release.
        const crate = onlyFile(join(ctx.out, STAGE.crate), ".crate", "crate");
        publishable(crate, crateVersion(crate), ctx);
        publishable(join(ctx.root, "Cargo.toml"), workspaceVersion(ctx.root), ctx);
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
  // Every artifact is now published, so the probe a consumer asks is run against the real
  // registries: a provider that moved a route or a field fails this release, not a consumer.
  const probe = fileURLToPath(new URL("./release-probe.mjs", import.meta.url));
  for (const id of Object.keys(PROBE_TARGETS)) {
    let said = "";
    await retry(
      () => `the release probe answers no version for ${id} (last: ${said})`,
      async () => {
        const asked = spawnSync(process.execPath, [probe, id], { encoding: "utf8" });
        const answer = asked.stdout?.trim() ?? "";
        said =
          asked.error?.message ??
          (asked.stderr?.trim() ||
            `exit status ${asked.status}, answered ${JSON.stringify(answer)}`);
        return asked.status === 0 && SEMVER_RE.test(answer);
      },
    );
  }
  return `npm and crates.io serve ${ctx.version}, and the probe answers every target`;
}

export function parseArgs(argv) {
  const [job, phase, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index], rest[index + 1]];
    if (!["--tag", "--root", "--out"].includes(flag) || value === undefined) {
      throw new Refusal(
        `unknown or valueless option '${flag}'; usage: just release <job> <phase> --tag vX.Y.Z [--root DIR] [--out DIR]`,
        2,
      );
    }
    options[flag.slice(2)] = value;
  }
  const kind = job === "publish" ? "publish" : Object.hasOwn(BUILD_JOBS, job) ? "build" : undefined;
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
      if (error instanceof Refusal) {
        process.stderr.write(`release: ${error.message}\n`);
        process.exit(error.status);
      }
      process.stderr.write(
        `release: ${error.stack}\nrelease: this is a bug in scripts/release.mjs, not a refusal; rerun this phase once, and report the trace above if it recurs\n`,
      );
      process.exit(1);
    },
  );
}
