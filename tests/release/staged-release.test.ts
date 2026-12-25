// The three artifacts one release stages carry one version, and the check that says so names
// the artifact that does not.
import { beforeAll, expect, test } from "bun:test";
import { cpSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { testInstallNpm } from "../../scripts/release.mjs";
import { tarMember } from "../../scripts/release-artifacts.mjs";
import { publishRelease } from "./published";
import { root, run, type Staged, scratch, stage } from "./support";

let release: Staged;
let other: Staged;

beforeAll(async () => {
  release = (await publishRelease()).staged;
  other = stage("9.9.9");
});

const verify = (dir: string, version: string) =>
  run("node", [join(root, "scripts", "verify-staged-release.mjs"), dir, version]);

/** The release's staging with one artifact swapped for the one staged at another version. */
function mixed(artifact: "npm" | "wheel" | "crate"): string {
  const dir = scratch(`mixed-${artifact}`);
  cpSync(release.dir, dir, { recursive: true });
  const sub = { npm: "npm", wheel: "wheels", crate: "crate" }[artifact];
  rmSync(join(dir, sub), { recursive: true });
  cpSync(join(other.dir, sub), join(dir, sub), { recursive: true });
  return dir;
}

test("the staged npm package, wheel, installed binary and crate are all the release's version", () => {
  expect(basename(release.npm)).toBe(`onebudgetspec-ui-${release.version}.tgz`);
  expect(basename(release.crate)).toBe(`onebudgetspec-ui-${release.version}.crate`);
  expect(basename(release.wheel)).toStartWith(`onebudgetspec_ui_cli-${release.version}-`);
  expect(verify(release.dir, release.version)).toEqual({
    status: 0,
    stdout: `verify-staged-release: npm package, wheel, binary and crate are all ${release.version}\n`,
    stderr: "",
  });
});

// `cargo package` builds a crate with no page too, as one that says it was not built, so only
// the staged crate's own members show that `cargo install` would serve the explorer.
test("the staged crate carries the explorer page and every asset that page loads", () => {
  const member = (path: string) =>
    tarMember(
      release.crate,
      (name: string) => name === `onebudgetspec-ui-${release.version}/page/${path}`,
    );
  const index = member("index.html");
  const assets = [...index.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map(([, path = ""]) => path);
  expect(assets.map((path) => path.replace(/^.*\./, "")).sort()).toEqual(["css", "js"]);
  for (const path of assets) expect(member(path).length).toBeGreaterThan(0);
});

test("an npm package staged at another version fails, naming the npm package alone", () => {
  const result = verify(mixed("npm"), release.version);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    `the npm package @onebudgetspec/ui is 9.9.9, not the release's ${release.version}`,
  );
  expect(result.stderr).not.toContain("wheel");
  expect(result.stderr).not.toContain("the crate");
});

test("a wheel staged at another version fails, naming its metadata and the binary it installs", () => {
  const result = verify(mixed("wheel"), release.version);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    `the onebudgetspec-ui-cli wheel's metadata is 9.9.9, not the release's ${release.version}`,
  );
  expect(result.stderr).toContain(
    `the onebudgetspec-ui binary installed from the wheel is 9.9.9, not the release's ${release.version}`,
  );
  expect(result.stderr).not.toContain("npm package");
  expect(result.stderr).not.toContain("the crate");
});

test("a crate staged at another version fails, naming the crate alone", () => {
  const result = verify(mixed("crate"), release.version);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    `the crate onebudgetspec-ui is 9.9.9, not the release's ${release.version}`,
  );
  expect(result.stderr).not.toContain("npm package");
  expect(result.stderr).not.toContain("wheel");
});

test("a staging missing an artifact is refused, naming what is missing", () => {
  const dir = scratch("incomplete");
  cpSync(release.dir, dir, { recursive: true });
  rmSync(join(dir, "crate"), { recursive: true });
  const result = verify(dir, release.version);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("expected one crate (*.crate)");
});

test("the staged npm package installed for another release's version is refused", () => {
  expect(() => testInstallNpm(release.npm, "9.9.9")).toThrow(
    `npm installed @onebudgetspec/ui@${release.version}, not 9.9.9; pack packages/ui from a checkout moved to 9.9.9`,
  );
});
