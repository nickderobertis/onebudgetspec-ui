// What the release scripts refuse, and that each refusal names a next action: release.mjs's
// arguments and the registry documents it reads, release-probe.mjs's targets, and the
// artifacts verify-staged-release.mjs reads back. The artifacts are written here, small and
// broken on purpose, so no release is staged; the registries are a local server.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { hostPython } from "../../scripts/python-tools.mjs";
import { testInstallWheel } from "../../scripts/release.mjs";
import { ok, root, run, scratch, WINDOWS } from "./support";

const RELEASE = join(root, "scripts", "release.mjs");

/**
 * The --root and --out every call here passes, so a regressed guard that let a phase run would
 * move and stage an empty scratch directory, never this checkout (tests/release/AGENTS.md).
 */
const away = (label: string) => [
  "--root",
  scratch(`${label}-root`),
  "--out",
  scratch(`${label}-out`),
];

test("a job name inherited from Object is not a release job", () => {
  const ran = run("node", [
    RELEASE,
    "constructor",
    "build",
    "--tag",
    "v1.2.3",
    ...away("inherited"),
  ]);
  expect(ran.status).toBe(2);
  expect(ran.stderr).toContain("'constructor' is not a release job; use publish or build-linux");
});

test("an unknown option is refused with the usage", () => {
  const ran = run("node", [
    RELEASE,
    "publish",
    "build",
    "--tag",
    "v1.2.3",
    ...away("bogus"),
    "--bogus",
    "x",
  ]);
  expect(ran.status).toBe(2);
  expect(ran.stderr).toContain(
    "unknown or valueless option '--bogus'; usage: just release <job> <phase> --tag vX.Y.Z",
  );
});

test("a probe target name inherited from Object is not a declared target", () => {
  const ran = run("node", [join(root, "scripts", "release-probe.mjs"), "constructor"]);
  expect(ran.status).toBe(1);
  expect(ran.stdout).toBe("");
  expect(ran.stderr).toContain("'constructor' is not a target this repository declares");
});

let answers: Record<string, () => Response> = {};
let registry: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  registry = Bun.serve({
    port: 0,
    fetch: (request) =>
      answers[new URL(request.url).pathname]?.() ?? new Response("", { status: 404 }),
  });
});
afterAll(() => registry.stop(true));

const json = (body: unknown) => () => Response.json(body);
const NPM_PATH = "/@onebudgetspec%2Fui/1.2.3";
const CRATE_PATH = "/api/v1/crates/onebudgetspec-ui/1.2.3";
const PYPI_PATH = "/pypi/onebudgetspec-ui-cli/1.2.3/json";
const npmDoc = { name: "@onebudgetspec/ui", version: "1.2.3" };
const crateDoc = { version: { crate: "onebudgetspec-ui", num: "1.2.3" } };

/** Run a phase against the local registry: spawned, so the server answers while it runs. */
async function release(job: string, phase: string) {
  const origin = registry.url.origin;
  const child = Bun.spawn(["node", RELEASE, job, phase, "--tag", "v1.2.3", ...away(phase)], {
    cwd: root,
    env: {
      ...process.env,
      ONEBUDGETSPEC_UI_REGISTRY_NPM: origin,
      ONEBUDGETSPEC_UI_REGISTRY_PYPI: origin,
      ONEBUDGETSPEC_UI_REGISTRY_CRATES: origin,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, stdout, stderr };
}

test("PyPI serving every platform's wheel under its normalized name is available", async () => {
  answers = {
    [PYPI_PATH]: json({
      info: { name: "OneBudgetSpec_UI.cli", version: "1.2.3" },
      urls: [
        "manylinux_2_17_x86_64.whl",
        "manylinux_2_17_aarch64.whl",
        "macosx_11_0_arm64.whl",
        "win_amd64.whl",
      ].map((tag) => ({ filename: `onebudgetspec_ui_cli-1.2.3-py3-none-${tag}` })),
    }),
  };
  expect(await release("publish", "available")).toEqual({
    status: 0,
    stdout: "release: PyPI serves every platform's onebudgetspec-ui-cli 1.2.3 wheel\n",
    stderr: "",
  });
});

test("a PyPI document for another version is refused, not read as this release", async () => {
  answers = { [PYPI_PATH]: json({ info: { name: "onebudgetspec-ui-cli", version: "1.2.4" } }) };
  const ran = await release("publish", "available");
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    `${PYPI_PATH} answered a document that does not describe this release; open it`,
  );
});

test("npm and crates.io already serving the version publish nothing and need no token", async () => {
  answers = { [NPM_PATH]: json(npmDoc), [CRATE_PATH]: json(crateDoc) };
  expect(await release("publish", "publish")).toEqual({
    status: 0,
    stdout: "release: published npm then crate at 1.2.3\n",
    stderr: "",
  });
});

test("a crates.io document naming another crate is refused", async () => {
  answers = {
    [NPM_PATH]: json(npmDoc),
    [CRATE_PATH]: json({ version: { crate: "other", num: "1.2.3" } }),
  };
  const ran = await release("publish", "publish");
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(`${CRATE_PATH} answered a document that does not describe`);
});

test("an npm document for another package is refused", async () => {
  answers = { [NPM_PATH]: json({ name: "other", version: "1.2.3" }) };
  const ran = await release("publish", "publish");
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(`${NPM_PATH} answered a document that does not describe`);
});

const pypiDoc = (info: unknown, urls: unknown = []) => json({ info, urls });
const misidentified: [string, string, string, Record<string, () => Response>][] = [
  [
    "a PyPI document for another project",
    "available",
    PYPI_PATH,
    { [PYPI_PATH]: pypiDoc({ name: "other", version: "1.2.3" }) },
  ],
  ["a PyPI document with no info", "available", PYPI_PATH, { [PYPI_PATH]: pypiDoc("nope") }],
  [
    "a PyPI document whose files are not a list",
    "available",
    PYPI_PATH,
    { [PYPI_PATH]: pypiDoc({ name: "onebudgetspec-ui-cli", version: "1.2.3" }, "x") },
  ],
  [
    "a PyPI file with no filename",
    "available",
    PYPI_PATH,
    { [PYPI_PATH]: pypiDoc({ name: "onebudgetspec-ui-cli", version: "1.2.3" }, [{ filename: 7 }]) },
  ],
  [
    "an npm document for another version",
    "publish",
    NPM_PATH,
    { [NPM_PATH]: json({ ...npmDoc, version: "1.2.4" }) },
  ],
  [
    "a crates.io document for another version",
    "publish",
    CRATE_PATH,
    {
      [NPM_PATH]: json(npmDoc),
      [CRATE_PATH]: json({ version: { crate: "onebudgetspec-ui", num: "1.2.4" } }),
    },
  ],
];

for (const [what, phase, path, served] of misidentified) {
  test(`${what} is refused, not read as this release`, async () => {
    answers = served;
    const ran = await release("publish", phase);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain(`${path} answered a document that does not describe this release`);
  });
}

test("a registry override that is not a bare origin is refused before any request", async () => {
  const child = Bun.spawn(
    ["node", RELEASE, "publish", "publish", "--tag", "v1.2.3", ...away("override")],
    {
      cwd: root,
      env: { ...process.env, ONEBUDGETSPEC_UI_REGISTRY_NPM: `${registry.url.origin}/path?q=1` },
      stderr: "pipe",
    },
  );
  const [stderr, status] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(status).toBe(1);
  expect(stderr).toContain("ONEBUDGETSPEC_UI_REGISTRY_NPM must be a bare http(s) origin");
});

test("an unreachable registry is refused with the address and what to check", async () => {
  const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
  const origin = closed.url.origin;
  closed.stop(true);
  const child = Bun.spawn(
    ["node", RELEASE, "publish", "publish", "--tag", "v1.2.3", ...away("unreachable")],
    {
      cwd: root,
      env: { ...process.env, ONEBUDGETSPEC_UI_REGISTRY_NPM: origin },
      stderr: "pipe",
    },
  );
  const [stderr, status] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(status).toBe(1);
  expect(stderr).toContain(`could not reach ${origin}${NPM_PATH} (`);
  expect(stderr).toContain("check the runner's network access, then rerun this phase");
});

test("a registry error is refused with its status and what to do", async () => {
  answers = { [NPM_PATH]: () => new Response("down", { status: 503 }) };
  const ran = await release("publish", "publish");
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    `${NPM_PATH} answered HTTP 503; check the registry's status page, then rerun this phase`,
  );
});

test("a registry answer that is not JSON is refused", async () => {
  answers = { [NPM_PATH]: () => new Response("<html>", { status: 200 }) };
  const ran = await release("publish", "publish");
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(`${NPM_PATH} answered with no JSON`);
  expect(ran.stderr).toContain("rerun this phase");
});

/** One ustar header and body for a regular file, with `size` written as given. */
function tarEntry(name: string, body: string, size = body.length.toString(8)): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write("0000644\0", 100);
  header.write(`${size.padStart(11, "0")}\0`, 124);
  header.write("0", 156);
  header.write("ustar\0" + "00", 257);
  // The checksum is computed over the header with its own field read as spaces.
  header.write("        ", 148);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  padded.write(body);
  return Buffer.concat([header, padded]);
}

const tgz = (...entries: Buffer[]) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

const CRATE_MANIFEST = '[package]\nname = "onebudgetspec-ui"\nversion = "1.2.3"\n';
const NPM_MANIFEST = '{ "name": "@onebudgetspec/ui", "version": "1.2.3" }';

/** A wheel holding `files`, written with the host's Python. */
function wheel(path: string, files: Record<string, string>) {
  const [python, ...args] = hostPython();
  ok(
    run(python, [
      ...args,
      "-c",
      "import json, sys, zipfile\n" +
        "with zipfile.ZipFile(sys.argv[1], 'w') as z:\n" +
        "    for name, text in json.loads(sys.argv[2]).items():\n" +
        "        info = zipfile.ZipInfo(name)\n" +
        "        info.external_attr = 0o100755 << 16\n" +
        "        z.writestr(info, text)",
      path,
      JSON.stringify(files),
    ]),
    "writing a wheel",
  );
}

const INFO = "onebudgetspec_ui_cli-1.2.3.dist-info";
const METADATA = "Metadata-Version: 2.1\nName: onebudgetspec-ui-cli\nVersion: 1.2.3\n";
const WHEEL = "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n";
/** An installable wheel; `script` becomes its `onebudgetspec-ui` entry point when given. */
const wheelFiles = (script?: string, metadata = METADATA): Record<string, string> => ({
  [`${INFO}/METADATA`]: metadata,
  [`${INFO}/WHEEL`]: WHEEL,
  [`${INFO}/RECORD`]: "",
  ...(script ? { "onebudgetspec_ui_cli-1.2.3.data/scripts/onebudgetspec-ui": script } : {}),
});

interface Staging {
  crate?: Buffer;
  npm?: Buffer;
  wheel?: Record<string, string>;
}

/** A staging directory of the three artifacts, each well-formed unless `broken` replaces it. */
function staging(label: string, broken: Staging) {
  const dir = scratch(label);
  for (const sub of ["crate", "npm", "wheels"]) mkdirSync(join(dir, sub));
  writeFileSync(
    join(dir, "crate", "onebudgetspec-ui-1.2.3.crate"),
    broken.crate ?? tgz(tarEntry("onebudgetspec-ui-1.2.3/Cargo.toml", CRATE_MANIFEST)),
  );
  writeFileSync(
    join(dir, "npm", "onebudgetspec-ui-1.2.3.tgz"),
    broken.npm ?? tgz(tarEntry("package/package.json", NPM_MANIFEST)),
  );
  wheel(
    join(dir, "wheels", "onebudgetspec_ui_cli-1.2.3-py3-none-any.whl"),
    broken.wheel ?? wheelFiles(),
  );
  const ran = run("node", [join(root, "scripts", "verify-staged-release.mjs"), dir, "1.2.3"]);
  expect(ran.status).toBe(1);
  expect(ran.stdout).toBe("");
  return ran.stderr;
}

test("a crate of another name is refused, saying to package it again", () => {
  const manifest = '[package]\nname = "other"\nversion = "1.2.3"\n';
  expect(
    staging("crate-name", { crate: tgz(tarEntry("other-1.2.3/Cargo.toml", manifest)) }),
  ).toContain("packages other, not onebudgetspec-ui; package crates/onebudgetspec-ui again");
});

test("a crate whose manifest states no version is refused", () => {
  const manifest = '[package]\nname = "onebudgetspec-ui"\n';
  expect(
    staging("crate-versionless", { crate: tgz(tarEntry("onebudgetspec-ui/Cargo.toml", manifest)) }),
  ).toContain("packages onebudgetspec-ui with no version, not onebudgetspec-ui");
});

test("a crate with no manifest is refused, saying to stage it again", () => {
  expect(staging("crate-empty", { crate: tgz(tarEntry("x/README.md", "hi")) })).toContain(
    "holds no member the release reads its version from; stage it again",
  );
});

test("a tar member whose size is not octal is refused as malformed", () => {
  const crate = tgz(tarEntry("onebudgetspec-ui-1.2.3/Cargo.toml", CRATE_MANIFEST, "-17"));
  expect(staging("crate-size", { crate })).toContain('states size "00000000-17"); stage it again');
});

test("a tar member whose size runs past the archive is refused as malformed", () => {
  const entry = tarEntry("onebudgetspec-ui-1.2.3/Cargo.toml", CRATE_MANIFEST, "77777777");
  const crate = gzipSync(entry);
  expect(staging("crate-truncated", { crate })).toContain("is not a well-formed tarball");
});

test("an npm package of another name is refused, saying to pack it again", () => {
  const npm = tgz(tarEntry("package/package.json", '{ "name": "other", "version": "1.2.3" }'));
  expect(staging("npm-name", { npm })).toContain(
    "packs other, not @onebudgetspec/ui; pack packages/ui again",
  );
});

test("a wheel with no METADATA is refused, saying to build it again", () => {
  expect(staging("wheel-unreadable", { wheel: { [`${INFO}/WHEEL`]: WHEEL } })).toContain(
    "could not read the METADATA of",
  );
});

test("a wheel of another project is refused", () => {
  const metadata = "Metadata-Version: 2.1\nName: other\nVersion: 1.2.3\n";
  expect(staging("wheel-name", { wheel: wheelFiles(undefined, metadata) })).toContain(
    "is a wheel of other, not onebudgetspec-ui-cli; build it again",
  );
});

test("a wheel whose metadata states no version is refused", () => {
  const metadata = "Metadata-Version: 2.1\nName: onebudgetspec-ui-cli\n";
  expect(staging("wheel-versionless", { wheel: wheelFiles(undefined, metadata) })).toContain(
    "with no Version, not onebudgetspec-ui-cli",
  );
});

test("a wheel pip will not install is refused, saying to build it again", () => {
  const files = wheelFiles();
  delete files[`${INFO}/WHEEL`];
  expect(staging("wheel-uninstallable", { wheel: files })).toContain("pip could not install");
});

test("a wheel that installs no binary is refused, saying to install it again", () => {
  expect(staging("wheel-binaryless", {})).toContain(
    "install the wheel again into an empty environment, or rebuild it",
  );
});

// pip installs a wheel's scripts as written, which on Windows is not the .exe launcher the
// release reads, so these wheels have no runnable binary there.
test.skipIf(WINDOWS)("a binary printing no version is refused with what it printed", () => {
  const script = "#!python\nprint('nope')\n";
  expect(staging("wheel-versionless-binary", { wheel: wheelFiles(script) })).toContain(
    '--version exited 0 printing "nope\\n", not "onebudgetspec-ui <version>"; rebuild',
  );
});

/** A wheel whose binary prints `version` and answers --help with `help`'s exit code. */
function scriptedWheel(label: string, version: string, help: number): string {
  const path = join(scratch(label), "onebudgetspec_ui_cli-1.2.3-py3-none-any.whl");
  wheel(
    path,
    wheelFiles(
      "#!python\nimport sys\n" +
        `if sys.argv[1:] == ['--version']: print('onebudgetspec-ui ${version}')\n` +
        `else: sys.exit(${help})\n`,
    ),
  );
  return path;
}

test.skipIf(WINDOWS)("an installed binary at another version than the release is refused", () => {
  expect(() => testInstallWheel(scriptedWheel("binary-version", "9.9.9", 0), "1.2.3")).toThrow(
    "the installed onebudgetspec-ui prints 9.9.9, not the release's 1.2.3; rebuild the wheel",
  );
});

test.skipIf(WINDOWS)("an installed binary whose --help fails is refused", () => {
  expect(() => testInstallWheel(scriptedWheel("binary-help", "1.2.3", 3), "1.2.3")).toThrow(
    'the installed onebudgetspec-ui --help exited 3 without a "Usage: onebudgetspec-ui" line',
  );
});
