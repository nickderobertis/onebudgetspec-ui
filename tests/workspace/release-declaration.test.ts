// release-targets.toml against what actually publishes: the manifests the targets are named
// and versioned by, the release.yml jobs that publish them, the order scripts/release.mjs
// publishes in, and the probe a consumer asks about each one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD_JOBS, PUBLISH_ORDER } from "../../scripts/release.mjs";
import { readWorkflow, root } from "./workflow-contract";

interface Target {
  id: string;
  name: string;
  published_by: string;
  manifest: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A TOML file's root table; what each test then reads from it, it checks with `expect`. */
function toml(path: string): Record<string, unknown> {
  const parsed: unknown = Bun.TOML.parse(readFileSync(join(root, path), "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path}: not a TOML table; restore the file`);
  return parsed;
}

/** `value` at `keys` below `table`, or undefined where a key is missing or not a table. */
function at(table: unknown, ...keys: string[]): unknown {
  return keys.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), table);
}

function readDeclaration(): { schema_version: unknown; probe: string; target: Target[] } {
  const path = "release-targets.toml";
  const { schema_version, probe, target } = toml(path);
  if (typeof probe !== "string") throw new Error(`${path}: probe is not a script path`);
  const fields = ["id", "name", "published_by", "manifest"] as const;
  const isTarget = (entry: unknown): entry is Target =>
    isRecord(entry) && fields.every((field) => typeof entry[field] === "string");
  if (!Array.isArray(target) || !target.every(isTarget)) {
    throw new Error(`${path}: each [[target]] needs string ${fields.join(", ")}`);
  }
  return { schema_version, probe, target };
}

const declaration = readDeclaration();
const release = readWorkflow("release.yml");
const runs = (job: string) =>
  (release.jobs[job]?.steps ?? []).map((step) => step.run ?? "").join("\n");

test("three targets, in publication order: the wheels, then npm, then the crate last", () => {
  expect(declaration.schema_version).toBe(3);
  expect(declaration.target.map(({ id, name }) => [name, id])).toEqual([
    ["pypi", "pypi:onebudgetspec-ui-cli"],
    ["npm", "npm:@onebudgetspec/ui"],
    ["crate", "crate:onebudgetspec-ui"],
  ]);
});

test("each target's id is the name its manifest publishes under, at the one lockstep version", () => {
  const workspace = at(toml("Cargo.toml"), "workspace", "package", "version");
  expect(workspace).toBeString();
  expect(toml("crates/onebudgetspec-ui/pyproject.toml").project).toMatchObject({
    name: "onebudgetspec-ui-cli",
    dynamic: ["version"],
  });
  const npm = JSON.parse(readFileSync(join(root, "packages/ui/package.json"), "utf8"));
  expect(npm).toMatchObject({ name: "@onebudgetspec/ui", version: workspace });
  expect(npm.private).toBeUndefined();
  expect(toml("crates/onebudgetspec-ui/Cargo.toml").package).toMatchObject({
    name: "onebudgetspec-ui",
    version: { workspace: true },
  });
  expect(declaration.target.map(({ name, manifest }) => [name, manifest])).toEqual([
    ["pypi", "Cargo.toml"],
    ["npm", "packages/ui/package.json"],
    ["crate", "Cargo.toml"],
  ]);
});

test("each build job publishes its own platform's wheel", () => {
  const pypi = declaration.target.find((target) => target.name === "pypi");
  for (const job of Object.keys(BUILD_JOBS)) {
    expect(pypi?.published_by).toContain(job);
    expect(runs(job)).toContain(`just release ${job} publish --tag "$TAG"`);
    const publish = release.jobs[job]?.steps?.find((step) => step.run?.includes(`${job} publish`));
    expect(publish?.env?.PYPI_TOKEN).toMatch(/^\$\{\{ secrets\.PYPI_TOKEN \}\}$/);
    // A wheel publisher holds no credential for the registries the publish job owns.
    expect(Object.keys(publish?.env ?? {})).not.toContain("NODE_AUTH_TOKEN");
    expect(Object.keys(publish?.env ?? {})).not.toContain("CARGO_REGISTRY_TOKEN");
  }
});

test("the publish job runs only after every wheel, and publishes npm before the crate", () => {
  expect([...(release.jobs.publish?.needs ?? [])].sort()).toEqual(Object.keys(BUILD_JOBS).sort());
  const steps = runs("publish");
  const order = ["publish available", "publish build", "publish publish", "publish verify"].map(
    (phase) => steps.indexOf(`just release ${phase}`),
  );
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(PUBLISH_ORDER).toEqual(["npm", "crate"]);
  for (const name of ["npm", "crate"]) {
    expect(declaration.target.find((target) => target.name === name)?.published_by).toContain(
      "just release publish publish",
    );
  }
});

let respond: (path: string) => Response = () => new Response("", { status: 404 });
let registry: ReturnType<typeof Bun.serve>;
const requests: string[] = [];

beforeAll(() => {
  registry = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      return respond(path);
    },
  });
});
afterAll(() => {
  registry.stop(true);
});

async function probe(args: string[], origin = `http://127.0.0.1:${registry.port}`) {
  const child = Bun.spawn(["node", join(root, declaration.probe), ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "",
      SYSTEMROOT: process.env.SYSTEMROOT ?? "",
      ONEBUDGETSPEC_UI_PROBE_NPM: origin,
      ONEBUDGETSPEC_UI_PROBE_PYPI: origin,
      ONEBUDGETSPEC_UI_PROBE_CRATES: origin,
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

const ANSWERS: Record<string, [string, unknown]> = {
  "npm:@onebudgetspec/ui": [
    "/@onebudgetspec%2Fui/latest",
    { name: "@onebudgetspec/ui", version: "1.4.0" },
  ],
  "pypi:onebudgetspec-ui-cli": ["/pypi/onebudgetspec-ui-cli/json", { info: { version: "1.4.0" } }],
  "crate:onebudgetspec-ui": [
    "/api/v1/crates/onebudgetspec-ui",
    { crate: { max_stable_version: "1.4.0" } },
  ],
};

test("the probe answers each declared target with the version its registry serves", async () => {
  expect(Object.keys(ANSWERS).sort()).toEqual(declaration.target.map((target) => target.id).sort());
  for (const [id, [path, body]] of Object.entries(ANSWERS)) {
    respond = (asked) => (asked === path ? Response.json(body) : new Response("", { status: 500 }));
    requests.length = 0;
    expect(await probe([id])).toEqual({ status: 0, stdout: "1.4.0\n", stderr: "" });
    expect(requests).toEqual([path]);
  }
});

test("a 404 is the registry saying there is no release: an empty answer", async () => {
  respond = () => new Response("not found", { status: 404 });
  for (const { id } of declaration.target) {
    expect(await probe([id])).toEqual({ status: 0, stdout: "", stderr: "" });
  }
});

test.each([
  ["a server error", () => new Response("down", { status: 503 })],
  ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
  ["a document with no version", () => Response.json({})],
  ["a version that is not one", () => Response.json({ version: "latest; rm -rf" })],
])("%s is not answered, rather than answered empty", async (_name, response) => {
  respond = response;
  const result = await probe(["npm:@onebudgetspec/ui"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toStartWith("release-probe: ");
});

test("a registry it cannot reach is not answered", async () => {
  const result = await probe(["crate:onebudgetspec-ui"], "http://127.0.0.1:1");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("could not reach");
});

test("an id this repository does not declare is refused, and no id is a usage error", async () => {
  const undeclared = await probe(["npm:react"]);
  expect(undeclared.status).toBe(1);
  expect(undeclared.stderr).toContain("not a target this repository declares");
  expect((await probe([])).status).toBe(2);
});
