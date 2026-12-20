// v0.0.0 is the tag release-plz cuts for the manifests' starting version before anything has
// been released: every phase of every release job runs and publishes nothing.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run, scratch } from "./support";

const JOBS = {
  "build-linux": ["build", "publish", "verify"],
  "build-linux-arm64": ["build", "publish", "verify"],
  "build-macos": ["build", "publish", "verify"],
  "build-windows": ["build", "publish", "verify"],
  publish: ["available", "build", "publish", "verify"],
};

test.each(
  Object.entries(JOBS).flatMap(([job, phases]) => phases.map((phase) => [job, phase] as const)),
)("v0.0.0 %s %s exits 0 having staged and published nothing", (job, phase) => {
  const out = join(scratch("placeholder"), "stage");
  // No registry token is set: a phase that tried to publish would refuse without one.
  const result = run("just", ["release", job, phase, "--tag", "v0.0.0", "--out", out], undefined, {
    PYPI_TOKEN: "",
    NODE_AUTH_TOKEN: "",
    CARGO_REGISTRY_TOKEN: "",
  });
  expect(result).toEqual({
    status: 0,
    stdout: `release: v0.0.0 is the unreleased placeholder tag; ${job} ${phase} publishes nothing\n`,
    stderr: "",
  });
  expect(existsSync(out)).toBe(false);
});

test("a tag that is not vX.Y.Z is a usage error, not a placeholder", () => {
  const result = run("just", ["release", "publish", "build", "--tag", "0.0.0"]);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("--tag must be the release tag vX.Y.Z, got '0.0.0'");
});

test("a job the release does not have is a usage error", () => {
  const result = run("just", ["release", "build-solaris", "build", "--tag", "v1.0.0"]);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("'build-solaris' is not a release job");
});
