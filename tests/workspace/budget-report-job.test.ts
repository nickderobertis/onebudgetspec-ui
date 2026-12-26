// ci.yml's `budgets` job reports every enforced budget a test job saved no result for by running
// its command in that job's own checkout — which is every package budget on a pull request that
// does not reach the package. So each such command must measure in a fresh checkout prepared only
// by the steps the job runs before the report. This copies the tracked tree to a directory with
// no installed packages and no build, runs those steps there, then checks each enforced budget
// the way the report does: a measurement error (exit 3) or an invalid file (exit 2) fails here,
// as it fails the required check. Over or within its limit is the budget's verdict, not this
// test's. The timed budgets' commands record their telemetry by running their journeys, five
// minutes from nothing with a release build for the explorer's, which `explorer-e2e:e2e` and
// `ui-e2e:e2e` prove in the same CI job; here the real command and recipe run up to that one call,
// which a stand-in answers. The job runs on a
// push to main as well as on a pull request, and ci.yml's top-level env reads the pull request's
// SHAs, which are empty on a push, so the steps run under both.
import { afterAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readWorkflow, root } from "./workflow-contract";

const ACTION = "nickderobertis/onebudgetspec-github-action@";
// The selection below mirrors the v1 README ("What runs"): its default `budget-files` glob, the
// directories it never reads, its own telemetry reader (run after the checks), and the inputs
// that leave a budget unenforced. The first test fails when ci.yml names another reference or
// passes an input this selection does not read; a 1.x release that moves the tag fails nothing.
// llmlint: ignore[contracts_have_one_source_or_a_drift_gate] ci.yml follows the action's moving v1 tag by decision, so its releases need no change here; a 1.x release that changed what the report runs would show in the budgets job itself, which runs that release.
const MIRRORED = `${ACTION}v1`;
const READ_INPUTS = [
  "token",
  "enforcement-exclude-labels",
  "saved-results-artifacts",
  "omit-labels",
];
const OWN_TELEMETRY = ["onebudgetspec-github-action", "telemetry"];
const NOT_PRODUCTION = new Set(["fixture", "fixtures", "__fixtures__", "testdata", "conformance"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const labelList = (value: string | undefined) =>
  (value ?? "").split(/[\s,]+/).filter((label) => label !== "");

function run(command: string[], cwd: string, env: Record<string, string> = {}) {
  const result = Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`.trim(),
  };
}

/** A `bunx` in `directory` that answers the timed journeys, and the install of their browser,
 * which `just bootstrap` proves, by writing the telemetry they record; it runs anything else. */
function journeysStandIn(directory: string): Record<string, string> {
  const real = Bun.which("bunx");
  if (!real) throw new Error("bunx is not on PATH; install the bun package.json names");
  mkdirSync(directory, { recursive: true });
  const none = { charged: 0, uncharged: 0, count: 0 };
  const hour = {
    requests: none,
    first_load: none,
    looks_that_found_nothing: none,
    looks_that_found_a_result: none,
  };
  const at = { measured_at: "2026-01-09T06:00:00Z" };
  const memory = {
    peak_mib: 1,
    after_start_mib: 1,
    after_pages_mib: [],
    sustained_mib: [1],
    cache_mib: 1,
  };
  const summaries = { ready_seconds: 0.5, requests: 1, bytes: 1, index_ms: 1, draw_ms: 1 };
  const telemetry = {
    "summary-scale.json": { ...at, ...summaries },
    "explorer-scale.json": { ...at, page_ready_seconds: 0.5, pages: [], memory },
    "explorer-requests.json": { ...at, first_hour: hour, warm_hour: hour },
  };
  for (const [name, document] of Object.entries(telemetry)) {
    writeFileSync(join(directory, name), JSON.stringify(document));
  }
  const script = `#!/usr/bin/env bash
case "$*" in
  "playwright install"*) ;;
  "nx run explorer-e2e:e2e") mkdir -p apps/explorer-e2e/telemetry && cp "${directory}"/explorer-*.json apps/explorer-e2e/telemetry/ ;;
  "playwright test"*"--project scale"*) mkdir -p telemetry && cp "${directory}/summary-scale.json" telemetry/ ;;
  *) exec "${real}" "$@" ;;
esac
`;
  writeFileSync(join(directory, "bunx"), script, { mode: 0o755 });
  return { PATH: `${directory}:${process.env.PATH ?? ""}` };
}

/** The budgets job's steps before the report action, and the action's own inputs. */
function budgetsJob() {
  const steps = readWorkflow("ci.yml").jobs.budgets?.steps ?? [];
  const at = steps.findIndex((step) => step.uses?.startsWith(ACTION));
  if (at < 0) throw new Error(`ci.yml: the budgets job has no ${ACTION} step; restore it`);
  return { before: steps.slice(0, at), uses: steps[at]?.uses, inputs: steps[at]?.with ?? {} };
}

/**
 * ci.yml's top-level env as each event the budgets job runs on sets it: every value reads the
 * pull request, so a push sets each name to an empty string and a pull request to `sha`.
 */
function eventEnvs(sha: string): Record<"push" | "pull_request", Record<string, string>> {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
  );
  const env = isRecord(parsed) && isRecord(parsed.env) ? parsed.env : {};
  const names = Object.keys(env);
  for (const name of names) {
    if (!/^\$\{\{ github\.event\.pull_request\.[a-z_.]+ \}\}$/.test(String(env[name]))) {
      throw new Error(
        `ci.yml: env.${name} is not a pull request field; extend eventEnvs to model it`,
      );
    }
  }
  return {
    push: Object.fromEntries(names.map((name) => [name, ""])),
    pull_request: Object.fromEntries(names.map((name) => [name, sha])),
  };
}

/** Each enforced budget the report would run here: `[budgets file, id]`. */
function enforced(inputs: Record<string, string>): [string, string][] {
  const skipped = new Set([
    ...labelList(inputs["enforcement-exclude-labels"]),
    ...labelList(inputs["omit-labels"]),
  ]);
  const listed = run(["git", "ls-files", "-z", "--", "*budgets.yaml"], root).output.split("\0");
  return listed
    .filter((file) => file.endsWith("budgets.yaml"))
    .filter((file) => !file.split("/").some((part) => NOT_PRODUCTION.has(part)))
    .flatMap((file) => {
      const parsed: unknown = Bun.YAML.parse(readFileSync(join(root, file), "utf8"));
      const budgets = isRecord(parsed) ? parsed.budgets : undefined;
      if (!Array.isArray(budgets)) throw new Error(`${file}: budgets is not a list; restore it`);
      return budgets.flatMap((budget: unknown): [string, string][] => {
        if (!isRecord(budget) || typeof budget.id !== "string") {
          throw new Error(`${file}: a budget has no id; restore it`);
        }
        const labels = Array.isArray(budget.labels) ? budget.labels : [];
        const command = Array.isArray(budget.command) ? budget.command : [];
        if (labels.some((label) => skipped.has(String(label)))) return [];
        if (OWN_TELEMETRY.every((part, at) => command[at] === part)) return [];
        return [[file, budget.id]];
      });
    });
}

test("the budgets job runs the report release and inputs this selection mirrors", () => {
  const { uses, inputs } = budgetsJob();
  expect({ uses, inputs: Object.keys(inputs).sort() }).toEqual({
    uses: MIRRORED,
    inputs: [...READ_INPUTS].sort(),
  });
});

const work = mkdtempSync(join(tmpdir(), "budget-report-job-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

// The job runs on ubuntu-latest only, so its steps are proven on Linux.
test.skipIf(process.platform !== "linux")(
  "every enforced budget measures in a checkout prepared only by the budgets job's steps",
  () => {
    const { before, inputs } = budgetsJob();
    const budgets = enforced(inputs);
    expect(budgets.length).toBeGreaterThan(0);

    const tracked = run(["git", "ls-files", "-z", "-co", "--exclude-standard"], root);
    for (const file of tracked.output.split("\0").filter((path) => path !== "")) {
      cpSync(join(root, file), join(work, file), { recursive: true });
    }
    for (const command of [
      ["git", "init", "-q"],
      ["git", "add", "-A"],
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "c"],
    ]) {
      expect(run(command, work).status).toBe(0);
    }

    // `uses:` steps are what this runner already provides: the checkout, just and bun. A push
    // runs first: it is the event whose empty env a pull request's run cannot catch.
    const sha = run(["git", "rev-parse", "HEAD"], work).output;
    const envs = eventEnvs(sha);
    expect(Object.keys(envs.push)).toContain("NX_BASE");
    const output = join(work, ".github-output");
    for (const event of ["push", "pull_request"] as const) {
      writeFileSync(output, "");
      for (const step of before.filter((step) => step.run !== undefined)) {
        const script = step.run ?? "";
        expect(script).not.toContain("${{");
        const prepared = run(["bash", "-e", "-o", "pipefail", "-c", script], work, {
          ...envs[event],
          GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output,
        });
        expect({ event, step: script, ...prepared }).toMatchObject({ status: 0 });
      }
    }

    const journeys = journeysStandIn(join(work, ".stand-in"));
    for (const [file, id] of budgets) {
      const checked = run(["bunx", "onebudgetspec", "check", file, "--id", id], work, journeys);
      // 0 within, 1 over: either is a measurement. 2 and 3 are the report's errors.
      const measured = checked.status === 0 || checked.status === 1;
      expect({ budget: `${dirname(file)}:${id}`, measured, ...checked }).toMatchObject({
        measured: true,
      });
    }
  },
);

// The justfile validates NX_BASE when it loads, so a value carrying shell syntax stops every
// recipe — the budgets job's included — before any command runs.
test("the budgets job's recipes refuse an NX_BASE carrying shell syntax before running", () => {
  const marker = join(work, "nx-base-injected");
  const refused = run(["just", "budget-report-prep"], root, {
    NX_BASE: `main;touch ${marker}`,
  });
  expect(refused.status).not.toBe(0);
  expect(refused.output).toContain("NX_BASE must be a plain git ref or SHA");
  expect(existsSync(marker)).toBe(false);
});
