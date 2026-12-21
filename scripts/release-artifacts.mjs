// What a staged release holds, read back from the artifacts themselves: the version the
// packed npm package, the wheel's metadata, the binary installed from that wheel and the
// packaged crate each carry. scripts/release.mjs and scripts/verify-staged-release.mjs read
// through these, so the release jobs and the staged release journey judge one way.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createVenv, venvPython, venvScript } from "./python-tools.mjs";
import { SEMVER_RE } from "./semver.mjs";

export const NPM_NAME = "@onebudgetspec/ui";
export const WHEEL_NAME = "onebudgetspec-ui-cli";
export const CRATE_NAME = "onebudgetspec-ui";
export const BINARY = "onebudgetspec-ui";

/** Where each artifact sits inside a staging directory. */
export const STAGE = { npm: "npm", wheel: "wheels", crate: "crate" };

export class Refusal extends Error {
  constructor(message, status = 1) {
    super(message);
    this.status = status;
  }
}

/** The one file in `dir` ending in `suffix`, refused by name when there is none or several. */
export function onlyFile(dir, suffix, what) {
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(suffix));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Refusal(
        `could not read ${dir} (${error.code ?? error.message}); check its permissions, then stage again with \`just release\``,
      );
    }
    names = [];
  }
  if (names.length !== 1) {
    throw new Refusal(
      `expected one ${what} (*${suffix}) in ${dir}, found ${names.length ? names.join(", ") : "none"}; stage it with \`just release\` first`,
    );
  }
  return join(dir, names[0]);
}

/** The text of the member of the gzipped tarball `path` whose name `match` accepts. */
export function tarMember(path, match) {
  const tar = gunzipSync(readFileSync(path));
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    // The header's own checksum, over its bytes with the checksum field read as spaces, before
    // any field it carries is trusted. Some writers summed signed bytes, so either sum passes.
    const stated = field(148, 8).trim();
    let unsigned = 0;
    let signed = 0;
    header.forEach((byte, at) => {
      const value = at >= 148 && at < 156 ? 0x20 : byte;
      unsigned += value;
      signed += value > 127 ? value - 256 : value;
    });
    const sum = /^[0-7]+$/.test(stated) ? Number.parseInt(stated, 8) : Number.NaN;
    if (sum !== unsigned && sum !== signed) {
      throw new Refusal(
        `${path} is not a well-formed tarball (a header at byte ${offset} fails its checksum); stage it again with \`just release\``,
      );
    }
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const sizeField = field(124, 12).trim() || "0";
    const size = /^[0-7]+$/.test(sizeField) ? Number.parseInt(sizeField, 8) : Number.NaN;
    const type = field(156, 1);
    const body = offset + 512;
    if (!Number.isSafeInteger(size) || body + size > tar.length) {
      throw new Refusal(
        `${path} is not a well-formed tarball (member ${JSON.stringify(name)} states size ${JSON.stringify(sizeField)}); stage it again with \`just release\``,
      );
    }
    if ((type === "0" || type === "") && match(name)) {
      return tar.subarray(body, body + size).toString("utf8");
    }
    offset = body + Math.ceil(size / 512) * 512;
  }
  throw new Refusal(
    `${path} holds no member the release reads its version from; stage it again with \`just release\``,
  );
}

/** The version `package.json` inside the packed npm tarball states. */
export function npmVersion(tgz) {
  const again = "pack packages/ui again with `just release`";
  let manifest;
  try {
    manifest = JSON.parse(tarMember(tgz, (name) => name === "package/package.json"));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(`${tgz} packs a package.json that is not JSON (${error.message}); ${again}`);
  }
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    throw new Refusal(`${tgz} packs a package.json that is not a manifest object; ${again}`);
  }
  if (manifest.name !== NPM_NAME) {
    throw new Refusal(`${tgz} packs ${manifest.name}, not ${NPM_NAME}; ${again}`);
  }
  if (typeof manifest.version !== "string" || !SEMVER_RE.test(manifest.version)) {
    throw new Refusal(
      `${tgz} packs ${NPM_NAME} with no release version (${JSON.stringify(manifest.version)}); ${again}`,
    );
  }
  return manifest.version;
}

/** The version the packaged crate's normalized Cargo.toml states. */
export function crateVersion(crate) {
  const manifest = tarMember(crate, (name) => /^[^/]+\/Cargo\.toml$/.test(name));
  // cargo writes the normalized manifest, so [package] states `name = "..."` and
  // `version = "..."` as literal lines of its own table.
  const fields = {};
  let table = "";
  for (const line of manifest.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]\s*$/.exec(line);
    if (header) table = header[1];
    const field = /^(name|version) = "([^"]+)"$/.exec(line);
    if (table === "package" && field) fields[field[1]] = field[2];
  }
  const { name, version } = fields;
  if (name !== CRATE_NAME || !version) {
    throw new Refusal(
      `${crate} packages ${name ?? "no crate"}${version ? "" : " with no version"}, not ${CRATE_NAME}; package crates/onebudgetspec-ui again with \`just release\``,
    );
  }
  return version;
}

function python(args, problem, next) {
  const done = spawnSync(args[0], args.slice(1), { encoding: "utf8" });
  if (done.status !== 0) {
    throw new Refusal(
      `${problem}: ${done.stderr || done.error?.message || `exit ${done.status}`}; ${next}`,
    );
  }
  return done.stdout;
}

/** The `Version:` the wheel's METADATA states, read with the Python command `interpreter`. */
export function wheelVersion(wheel, interpreter) {
  const metadata = python(
    [
      ...interpreter,
      "-c",
      "import sys, zipfile\n" +
        "z = zipfile.ZipFile(sys.argv[1])\n" +
        "[name] = [n for n in z.namelist() if n.endswith('.dist-info/METADATA')]\n" +
        "sys.stdout.write(z.read(name).decode())",
      wheel,
    ],
    `could not read the METADATA of ${wheel}`,
    "build the wheel again with `just release`, or run `just bootstrap` if the interpreter is missing",
  );
  const name = /^Name: (.+)$/m.exec(metadata)?.[1]?.trim();
  const version = /^Version: (.+)$/m.exec(metadata)?.[1]?.trim();
  if (name !== WHEEL_NAME || !version) {
    throw new Refusal(
      `${wheel} is a wheel of ${name ?? "no project"}${version ? "" : " with no Version"}, not ${WHEEL_NAME}; build it again with \`just release\``,
    );
  }
  return version;
}

/** Run the installed binary with `args`, answering its exit code and output. */
export function runBinary(path, args) {
  const done = spawnSync(path, args, { encoding: "utf8" });
  if (done.error) {
    throw new Refusal(
      `could not run ${path}: ${done.error.message}; install the wheel again into an empty environment, or rebuild it with \`just release\``,
    );
  }
  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
}

/**
 * Install `wheel` (or the requirement `spec` from PyPI) into a new, empty virtual
 * environment under `scratch`, answering the path of the `onebudgetspec-ui` it put there.
 */
export function installWheel(source, scratch, { fromIndex = false } = {}) {
  const venv = mkdtempSync(join(scratch, "venv-"));
  createVenv(venv);
  const args = ["-m", "pip", "install", "--quiet", "--disable-pip-version-check"];
  if (fromIndex) args.push("--no-cache-dir", source);
  else args.push("--no-index", source);
  python(
    [venvPython(venv), ...args],
    `pip could not install ${source}`,
    fromIndex
      ? "check that the version is on PyPI for this platform, then retry"
      : "build the wheel again with `just release` for this platform",
  );
  return venvScript(venv, BINARY);
}

/** The version `onebudgetspec-ui --version` prints. */
export function binaryVersion(binary) {
  const { status, stdout, stderr } = runBinary(binary, ["--version"]);
  const version = /^onebudgetspec-ui (\S+)\n$/.exec(stdout)?.[1];
  if (status !== 0 || !version) {
    throw new Refusal(
      `${binary} --version exited ${status} printing ${JSON.stringify(stdout + stderr)}, not "onebudgetspec-ui <version>"; rebuild the binary's wheel with \`just release\` and install it again`,
    );
  }
  return version;
}

/** A scratch directory under the dispatch's or the host's temporary root. */
export function scratchDir(label) {
  return mkdtempSync(join(process.env.RELEASE_SCRATCH_DIR || tmpdir(), `${label}-`));
}

export function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
