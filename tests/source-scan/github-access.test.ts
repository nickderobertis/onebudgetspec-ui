// GitHub and version control are reached through onevcs alone, which onebudgetspec's provider
// links: no source here starts `git` or `gh` or names GitHub's API address. The scan reads
// every source file of the repository, and a call planted in any of them fails it.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

const SOURCE = /(?:\.(?:rs|[cm]?[jt]sx?|sh|py|html)|(?:^|\/)justfile)$/;

/** Files that may, each with why. None is part of the crate, the app or the component package:
 * they run in this repository's own CI and tests, and ship in nothing. */
const MAY: Record<string, string> = {
  "apps/explorer-e2e/support/github.ts": "is the GitHub stand-in, answering at its address",
  "apps/explorer-e2e/support/server.ts": "names the folder of gh's settings, kept from the user's",
  "scripts/actions-budget-figures.sh": "reads this repository's CI run times",
  "scripts/actions-cache-prune.mjs": "prunes this repository's CI caches",
  "scripts/nx-remote-cache.mjs": "reports this repository's CI cache use",
  "scripts/nx-version-free-inputs.mjs": "lists the tracked manifests the CI cache keys on",
  "scripts/release-propose.sh": "opens this repository's release pull request",
  "scripts/release-select.mjs": "selects what a release of this repository holds",
  "scripts/release.mjs": "attaches this repository's wheels to its GitHub release",
  "scripts/set-version.mjs": "tells a person how to restore what it wrote",
  "scripts/setup-llmlint.sh": "finds the checkout to install the linter in",
  "tests/release/forge.ts": "is the release tests' stand-in for GitHub",
  "tests/release/main-history.ts": "drives a release in a clone",
  "tests/release/release-plz.test.ts": "drives a release in a clone",
  "tests/release/support.ts": "copies the tracked tree for the release tests",
  "tests/workspace/budget-report-job.test.ts": "runs the budget report over a scratch checkout",
  "tests/source-scan/github-access.test.ts": "is this scan, which lists files and plants calls",
};

/** A program named `git` or `gh` in a string, by itself or by path or leading a command line. */
const NAMED = /["'`](?:[^"'`\s]*[\\/])?(?:git|gh)(?:\.exe)?(?=["'`\s])/;
/** `git` or `gh` where a shell starts a command. */
const SHELLED = /(?:^|[|&;(])\s*(?:git|gh)\s/;
const ADDRESS = /api\.github\.com|GITHUB_API_URL/i;

/** Whether a line is a comment alone, which starts nothing. */
const comment = (file: string, line: string) =>
  (/(?:\.(?:sh|py)|justfile)$/.test(file) ? /^\s*#/ : /^\s*(?:[:?]\s*)?(?:\/\/|\/\*|\*)/).test(
    line,
  );

/** Every line under `directory` that starts `git` or `gh` or names GitHub's API address. */
function scan(directory: string): { file: string; at: string }[] {
  const listed = spawnSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    cwd: directory,
    encoding: "utf8",
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  // A file deleted but not yet committed is listed too.
  const deleted = new Set(
    spawnSync("git", ["ls-files", "-z", "-d"], { cwd: directory, encoding: "utf8" }).stdout.split(
      "\0",
    ),
  );
  return listed.stdout
    .split("\0")
    .filter((file) => SOURCE.test(file) && !deleted.has(file))
    .flatMap((file) =>
      readFileSync(join(directory, file), "utf8")
        .split(/\r?\n/)
        .flatMap((line, index) =>
          !comment(file, line) && [NAMED, SHELLED, ADDRESS].some((rule) => rule.test(line))
            ? [{ file, at: `${file}:${index + 1}: ${line.trim()}` }]
            : [],
        ),
    );
}

const scratch = mkdtempSync(join(tmpdir(), "onebudgetspec-ui-scan-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const found = scan(root);

test("no source of the crate, the app, the component package or the rest starts git or gh or names GitHub's API", () => {
  expect(found.filter(({ file }) => !Object.hasOwn(MAY, file)).map(({ at }) => at)).toEqual([]);
});

test("every file allowed to still does, and none is shipped", () => {
  const doing = new Set(found.map(({ file }) => file));
  expect(Object.keys(MAY).filter((file) => !doing.has(file))).toEqual([]);
  expect(
    Object.keys(MAY).filter((file) => /^(?:crates|packages|apps\/explorer)\//.test(file)),
  ).toEqual([]);
});

test.each([
  ["crates/onebudgetspec-ui/src/api.rs", 'let out = Command::new("git").arg("log").output()?;'],
  ["crates/onebudgetspec-ui/src/serve.rs", 'const HOST: &str = "https://api.github.com";'],
  ["crates/onebudgetspec-ui/build.rs", 'Command::new("/usr/bin/gh")'],
  ["apps/explorer/src/app.tsx", "fetch(`https://api.github.com/repos/acme/site`);"],
  ["apps/explorer/vite.config.ts", 'execSync("git rev-parse HEAD");'],
  ["packages/ui/src/data/http.ts", 'spawnSync("gh", ["api", route]);'],
  ["packages/ui/tsdown.config.ts", "await $`git status`;"],
  ["scripts/session-setup.sh", 'open="$(gh pr list)"'],
  ["justfile", "    cd apps && git clean -fdx"],
])("a call planted in %s fails the scan", (file, line) => {
  const checkout = mkdtempSync(join(scratch, "planted-"));
  spawnSync("git", ["init", "-q"], { cwd: checkout });
  mkdirSync(dirname(join(checkout, file)), { recursive: true });
  const text = readFileSync(join(root, file), "utf8");
  writeFileSync(join(checkout, file), text);
  expect(scan(checkout)).toEqual([]);
  writeFileSync(join(checkout, file), `${text}\n${line}\n`);
  expect(scan(checkout).map(({ at }) => at)).toEqual([
    `${file}:${text.split(/\r?\n/).length + 1}: ${line.trim()}`,
  ]);
});
