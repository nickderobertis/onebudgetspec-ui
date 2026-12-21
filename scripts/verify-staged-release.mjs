#!/usr/bin/env node
// Checks that a staged release carries one version, without publishing anything: the
// version the packed npm package states, the wheel's METADATA states and the binary
// installed from that wheel prints must each equal the packaged crate's, and the crate's
// must be the release's. `just release publish build` runs it before anything platform-
// independent publishes; the staged release journey runs it on what the same commands staged.
//
// Usage: node scripts/verify-staged-release.mjs <STAGE_DIR> <X.Y.Z>
//   STAGE_DIR holds npm/*.tgz, wheels/*.whl and crate/*.crate, as `just release` stages them.
//
// One line on success; on failure, one line per artifact that differs, naming it.
// Exit codes: 0 one version; 1 an artifact differs or cannot be read; 2 usage.
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostPython } from "./python-tools.mjs";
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
  STAGE,
  scratchDir,
  WHEEL_NAME,
  wheelVersion,
} from "./release-artifacts.mjs";
import { VERSION_RE } from "./set-version.mjs";

/** Read every staged artifact's version, answering them by artifact. */
export function stagedVersions(stage) {
  const tgz = onlyFile(join(stage, STAGE.npm), ".tgz", "npm package");
  const wheel = onlyFile(join(stage, STAGE.wheel), ".whl", "wheel");
  const crate = onlyFile(join(stage, STAGE.crate), ".crate", "crate");
  const scratch = scratchDir("verify-staged");
  try {
    return {
      crate: crateVersion(crate),
      npm: npmVersion(tgz),
      wheel: wheelVersion(wheel, hostPython()),
      binary: binaryVersion(installWheel(wheel, scratch)),
    };
  } finally {
    removeDir(scratch);
  }
}

const DESCRIBE = {
  crate: `the crate ${CRATE_NAME}`,
  npm: `the npm package ${NPM_NAME}`,
  wheel: `the ${WHEEL_NAME} wheel's metadata`,
  binary: `the ${BINARY} binary installed from the wheel`,
};

/**
 * Refuse, naming each artifact that differs, unless every staged artifact is at `version`
 * — so the npm package, the wheel's metadata and the installed binary all equal the
 * packaged crate's version, and that is the release's.
 */
export function verifyStaged(stage, version) {
  const versions = stagedVersions(stage);
  const problems = Object.entries(DESCRIBE)
    .filter(([artifact]) => versions[artifact] !== version)
    .map(([artifact, what]) => `${what} is ${versions[artifact]}, not the release's ${version}`);
  if (problems.length) {
    throw new Refusal(
      `the staged artifacts differ:\n  ${problems.join("\n  ")}\nstage them again from one checkout with \`just release publish build --tag v${version}\`, which moves every manifest to the tag first`,
    );
  }
  return versions;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [stage, version, ...extra] = process.argv.slice(2);
  try {
    if (!stage || !version || extra.length || !VERSION_RE.test(version)) {
      throw new Refusal("usage: verify-staged-release.mjs <STAGE_DIR> <X.Y.Z>", 2);
    }
    verifyStaged(resolve(stage), version);
    console.log(`verify-staged-release: npm package, wheel, binary and crate are all ${version}`);
  } catch (error) {
    if (error instanceof Refusal) {
      process.stderr.write(`verify-staged-release: ${error.message}\n`);
      process.exit(error.status);
    }
    process.stderr.write(
      `verify-staged-release: ${error.stack}\nverify-staged-release: this is a bug in scripts/verify-staged-release.mjs; stage again with \`just release\`, and report the trace above if it recurs\n`,
    );
    process.exit(1);
  }
}
