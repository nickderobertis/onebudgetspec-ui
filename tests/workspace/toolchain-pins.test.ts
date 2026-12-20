// Values stated in more than one file, because each tool reads its own: these hold every
// copy to the one it must equal.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { root } from "./workflow-contract";

const read = (path: string) => readFileSync(join(root, path), "utf8");

type Table = Record<string, unknown>;

/** `value` as a table, or a failure naming `where` — a manifest is read, never assumed. */
function table(value: unknown, where: string): Table {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${where} is not a table; fix that file`);
  return value as Table; // checked just above: a non-null, non-array object
}

function optional<T>(
  value: unknown,
  where: string,
  is: (v: unknown) => v is T,
  kind: string,
): T | undefined {
  if (value === undefined || is(value)) return value;
  throw new Error(`${where} is not ${kind}; fix that file`);
}

const isString = (v: unknown): v is string => typeof v === "string";
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString);

function required(value: unknown, where: string): string {
  const found = optional(value, where, isString, "a string");
  if (!found) throw new Error(`${where} is missing; fix that file`);
  return found;
}

const tomlFile = (path: string) => table(Bun.TOML.parse(read(path)), path);
const jsonFile = (path: string) => table(JSON.parse(read(path)), path);

/** The `NAME=VERSION` pins of .github/ci-tool-versions, which every CI job installs from. */
function ciPins(): Record<string, string> {
  const pins: Record<string, string> = {};
  for (const line of read(".github/ci-tool-versions").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const pin = /^([a-z0-9-]+)=([A-Za-z0-9._+-]+)$/.exec(line);
    if (!pin?.[1] || !pin[2])
      throw new Error(`malformed pin '${line}' in .github/ci-tool-versions`);
    pins[pin[1]] = pin[2];
  }
  return pins;
}

const rootPackage = () => jsonFile("package.json");

test("clippy's msrv is the workspace's rust-version", () => {
  const msrv = required(tomlFile("clippy.toml").msrv, "clippy.toml msrv");
  const workspace = table(tomlFile("Cargo.toml").workspace, "Cargo.toml [workspace]");
  const pkg = table(workspace.package, "Cargo.toml [workspace.package]");
  expect(msrv).toBe(required(pkg["rust-version"], "Cargo.toml rust-version"));
});

test("CI installs the bun the workspace's packageManager names", () => {
  expect(`bun@${ciPins().bun}`).toBe(
    required(rootPackage().packageManager, "package.json packageManager"),
  );
});

test("CI's onebudgetspec is the release of the CLI the workspace depends on", () => {
  const dev = table(rootPackage().devDependencies, "package.json devDependencies");
  expect(ciPins()["onebudgetspec-cli"]).toBe(
    required(dev["@onebudgetspec/cli"], "package.json @onebudgetspec/cli"),
  );
});

// .github/release-published-paths decides whether a merge changed a published artifact. The
// create-repo composer derives it from the published manifests; this derives it the same way
// (compose_repo_plan.py's published_paths), so a package added, unpublished or re-included
// without regenerating the file fails here.
const SKIPPED = new Set(["node_modules", "target", ".git", ".nx", ".tools", "tests", "fixtures"]);

function* manifests(dir: string, name: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (SKIPPED.has(entry) || entry === ".venv") continue;
    if (statSync(path).isDirectory()) yield* manifests(path, name);
    else if (entry === name) yield relative(root, path).split(sep).join("/");
  }
}

const prefixOf = (manifest: string) =>
  manifest.includes("/") ? `${manifest.slice(0, manifest.lastIndexOf("/"))}/` : "";

function derivedPublishedPaths(): string[] {
  const paths = new Set<string>();
  for (const manifest of manifests(root, "Cargo.toml")) {
    const data = tomlFile(manifest);
    if (data.package === undefined) continue;
    const pkg = table(data.package, `${manifest} [package]`);
    if (optional(pkg.publish, `${manifest} publish`, isBoolean, "a boolean") === false) continue;
    const prefix = prefixOf(manifest);
    for (const path of ["Cargo.toml", "src/**", "build.rs"]) paths.add(prefix + path);
    for (const kind of ["lib", "bin"]) {
      const targets = data[kind] === undefined ? [] : [data[kind]].flat();
      for (const target of targets) {
        const path = table(target, `${manifest} [${kind}]`).path;
        const at = optional(path, `${manifest} [${kind}] path`, isString, "a string");
        if (at) paths.add(prefix + at);
      }
    }
    const include = optional(pkg.include, `${manifest} include`, isStrings, "a list of strings");
    for (const included of include ?? []) paths.add(prefix + included);
    for (const path of ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"]) paths.add(path);
  }
  for (const manifest of manifests(root, "package.json")) {
    const data = jsonFile(manifest);
    if (optional(data.private, `${manifest} private`, isBoolean, "a boolean") === true) continue;
    const files = optional(data.files, `${manifest} files`, isStrings, "a list of strings") ?? [];
    const prefix = prefixOf(manifest);
    for (const path of ["package.json", "src/**", ...files]) paths.add(prefix + path);
    for (const path of ["bun.lock", "package-lock.json", "pnpm-lock.yaml"]) paths.add(path);
  }
  for (const manifest of manifests(root, "pyproject.toml")) {
    const data = tomlFile(manifest);
    const uv = table(
      table(data.tool ?? {}, `${manifest} [tool]`).uv ?? {},
      `${manifest} [tool.uv]`,
    );
    const packaged = optional(uv.package, `${manifest} tool.uv.package`, isBoolean, "a boolean");
    if (data.project === undefined || packaged === false) continue;
    const prefix = prefixOf(manifest);
    for (const path of ["pyproject.toml", "src/**"]) paths.add(prefix + path);
    paths.add("uv.lock");
  }
  return [...paths].sort();
}

test("the published-path inventory is the one the published manifests derive", () => {
  const listed = read(".github/release-published-paths")
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"));
  expect(listed.sort()).toEqual(derivedPublishedPaths());
});
