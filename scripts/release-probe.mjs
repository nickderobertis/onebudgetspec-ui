#!/usr/bin/env node
// What a registry serves right now for one artifact release-targets.toml declares.
//
//   usage: release-probe.mjs <id>     e.g. release-probe.mjs crate:onebudgetspec-ui
//
// Three answers, and keeping the last two apart is the whole point:
//   * exit 0 with one line on stdout: the version the registry serves now;
//   * exit 0 with nothing on stdout: the registry says it has no release of it (a 404);
//   * non-zero with the reason on stderr: not answered. Exit 2 is a usage error.
//
// A consumer holds on "not answered" and stops holding on "no release", so a failed lookup is
// never reported as an empty answer. A probe rules on nothing and refuses no publication.
//
// ONEBUDGETSPEC_UI_PROBE_NPM, ONEBUDGETSPEC_UI_PROBE_PYPI and ONEBUDGETSPEC_UI_PROBE_CRATES
// replace each registry's origin, for the suite's local server.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SEMVER_RE } from "./semver.mjs";

/**
 * The origin to ask for one registry: the named override when it is set, else `fallback`.
 * An override must be a bare http(s) origin, so nothing in it becomes part of the path.
 */
function origin(name, fallback) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  let url;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== value) {
    refuse(
      `${name} must be a bare http(s) origin such as http://127.0.0.1:4873, got '${value}'; fix or unset it`,
      2,
    );
  }
  return value;
}
/**
 * Each declared id: the URL its registry answers it at, and where that answer's version is.
 * These are the providers' public APIs, so no file here can be their source: the publish
 * job's `verify` phase runs this probe against the real registries on every release.
 */
export const TARGETS = {
  "npm:@onebudgetspec/ui": {
    url: () =>
      `${origin("ONEBUDGETSPEC_UI_PROBE_NPM", "https://registry.npmjs.org")}/@onebudgetspec%2Fui/latest`,
    version: (body) => body.version,
  },
  "pypi:onebudgetspec-ui-cli": {
    url: () =>
      `${origin("ONEBUDGETSPEC_UI_PROBE_PYPI", "https://pypi.org")}/pypi/onebudgetspec-ui-cli/json`,
    version: (body) => body.info?.version,
  },
  "crate:onebudgetspec-ui": {
    url: () =>
      `${origin("ONEBUDGETSPEC_UI_PROBE_CRATES", "https://crates.io")}/api/v1/crates/onebudgetspec-ui`,
    version: (body) => body.crate?.max_stable_version ?? body.crate?.max_version,
  },
};

const VERSION = SEMVER_RE;

function refuse(reason, status = 1) {
  process.stderr.write(`release-probe: ${reason}\n`);
  process.exit(status);
}

async function probe(id) {
  const target = Object.hasOwn(TARGETS, id) ? TARGETS[id] : undefined;
  if (!target)
    refuse(
      `'${id}' is not a target this repository declares; it declares ${Object.keys(TARGETS).join(", ")}`,
    );
  const url = target.url();
  let response;
  try {
    response = await fetch(url, {
      headers: { "User-Agent": "onebudgetspec-ui-release-probe", Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    refuse(`could not reach ${url} (${error.cause?.code ?? error.name}); ask again later`);
  }
  if (response.status === 404) return;
  if (response.status !== 200) refuse(`${url} answered HTTP ${response.status}; ask again later`);
  let version;
  try {
    version = target.version(await response.json());
  } catch (error) {
    refuse(`${url} answered a document that could not be read (${error.message}); ask again later`);
  }
  if (typeof version !== "string" || !VERSION.test(version)) {
    refuse(
      `${url} answered no semantic version (${JSON.stringify(version ?? null)}); ask again later`,
    );
  }
  process.stdout.write(`${version}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1)
    refuse(`takes exactly one identifier, one of ${Object.keys(TARGETS).join(", ")}`, 2);
  await probe(args[0]);
}
