// The required checks GitHub holds every pull request to, against the jobs that report them.
// .github/governance.json is what the create-repo skill's governance setup applies as the
// branch's required contexts; .github/workflows/ci.yml is what runs on a pull request. A name
// in one and not the other leaves a pull request waiting for a check that never reports, or
// lets a job's failure merge.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dir, "../..");

/** The five checks this repository requires, in the order governance records them. */
export const REQUIRED = ["lint", "test-linux", "test-windows", "test-macos", "budgets"];

export interface Governance {
  required_checks: string[];
  strict: boolean;
}

export interface Step {
  run?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}

export interface Job {
  if?: string;
  needs?: string[];
  steps?: Step[];
}

export interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

/** A parsed file that is not the shape these tests read, named with where to look. */
function malformed(path: string, what: string): Error {
  return new Error(`${path}: ${what}; fix the file so it parses to the shape GitHub reads`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** A mapping of names to scalar values, as `with:` and `env:` hold, read as strings. */
function stringMap(path: string, where: string, value: unknown): Record<string, string> {
  if (!isRecord(value)) throw malformed(path, `${where} is not a mapping`);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (!["string", "number", "boolean"].includes(typeof item)) {
        throw malformed(path, `${where}.${key} is not a scalar`);
      }
      return [key, String(item)];
    }),
  );
}

function parseStep(path: string, where: string, value: unknown): Step {
  if (!isRecord(value)) throw malformed(path, `${where} is not a mapping`);
  const step: Step = {};
  for (const key of ["run", "uses"] as const) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "string") throw malformed(path, `${where}.${key} is not a string`);
    step[key] = value[key];
  }
  if (value.with !== undefined) step.with = stringMap(path, `${where}.with`, value.with);
  if (value.env !== undefined) step.env = stringMap(path, `${where}.env`, value.env);
  return step;
}

function parseJob(path: string, name: string, value: unknown): Job {
  const where = `jobs.${name}`;
  if (!isRecord(value)) throw malformed(path, `${where} is not a mapping`);
  const job: Job = {};
  if (value.if !== undefined) {
    if (typeof value.if !== "string") throw malformed(path, `${where}.if is not a string`);
    job.if = value.if;
  }
  if (value.needs !== undefined) {
    const needs = typeof value.needs === "string" ? [value.needs] : value.needs;
    if (!isStringArray(needs)) throw malformed(path, `${where}.needs is not a job name or list`);
    job.needs = needs;
  }
  if (value.steps !== undefined) {
    if (!Array.isArray(value.steps)) throw malformed(path, `${where}.steps is not a list`);
    job.steps = value.steps.map((step, at) => parseStep(path, `${where}.steps[${at}]`, step));
  }
  return job;
}

export function readGovernance(): Governance {
  const path = ".github/governance.json";
  const parsed: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (!isRecord(parsed)) throw malformed(path, "the document is not an object");
  const { required_checks, strict } = parsed;
  if (!isStringArray(required_checks)) {
    throw malformed(path, "required_checks is not a list of check names");
  }
  if (typeof strict !== "boolean") throw malformed(path, "strict is not a boolean");
  return { required_checks, strict };
}

export function readWorkflow(name = "ci.yml"): Workflow {
  const path = `.github/workflows/${name}`;
  return parseWorkflow(path, readFileSync(join(root, path), "utf8"));
}

/** `text`, a workflow read from `path`, checked to be the shape these tests read. */
export function parseWorkflow(path: string, text: string): Workflow {
  const parsed: unknown = Bun.YAML.parse(text);
  if (!isRecord(parsed)) throw malformed(path, "the document is not a mapping");
  if (!isRecord(parsed.on)) throw malformed(path, "on is not a mapping of events");
  if (!isRecord(parsed.jobs)) throw malformed(path, "jobs is not a mapping");
  const jobs = Object.fromEntries(
    Object.entries(parsed.jobs).map(([job, value]) => [job, parseJob(path, job, value)]),
  );
  return { on: parsed.on, jobs };
}

/** A job reports on a pull request unless its `if` names an event other than one. */
function runsOnPullRequest(job: Job): boolean {
  const condition = job.if ?? "";
  return (
    !/github\.event_name\s*!=\s*'pull_request'/.test(condition) &&
    (!/github\.event_name\s*==/.test(condition) || /==\s*'pull_request'/.test(condition))
  );
}

/** Every way governance and the pull-request workflow disagree; empty when they agree. */
export function contractProblems(governance: Governance, workflow: Workflow): string[] {
  const problems: string[] = [];
  if (!("pull_request" in (workflow.on ?? {}))) {
    problems.push("the workflow does not run on pull_request");
  }
  const reporting = Object.entries(workflow.jobs ?? {})
    .filter(([, job]) => runsOnPullRequest(job))
    .map(([name]) => name);
  for (const name of governance.required_checks) {
    if (!reporting.includes(name)) {
      problems.push(
        `governance requires '${name}', which no pull-request job of the workflow reports`,
      );
    }
  }
  for (const name of reporting) {
    if (!governance.required_checks.includes(name)) {
      problems.push(
        `the workflow's pull-request job '${name}' is not a required check in governance`,
      );
    }
  }
  return problems;
}
