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

/** A `concurrency:` block; the string form is its group alone. */
export interface Concurrency {
  group: string;
  "cancel-in-progress"?: string;
}

export interface Job {
  if?: string;
  needs?: string[];
  steps?: Step[];
  concurrency?: Concurrency;
}

export interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
  concurrency?: Concurrency;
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

function parseConcurrency(path: string, where: string, value: unknown): Concurrency {
  if (typeof value === "string") return { group: value };
  const block = stringMap(path, where, value);
  if (block.group === undefined) throw malformed(path, `${where}.group is missing`);
  return { ...block, group: block.group };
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
  if (value.concurrency !== undefined) {
    job.concurrency = parseConcurrency(path, `${where}.concurrency`, value.concurrency);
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
  const workflow: Workflow = { on: parsed.on, jobs };
  if (parsed.concurrency !== undefined) {
    workflow.concurrency = parseConcurrency(path, "concurrency", parsed.concurrency);
  }
  return workflow;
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

/** The `github` context fields a concurrency group may read, as one event sets them. */
export interface GitHubContext {
  workflow: string;
  event_name: "push" | "pull_request";
  ref: string;
  sha: string;
  event: { pull_request?: { number: number } };
}

type Value = string | number | boolean | null;

/**
 * `text` with each `${{ }}` expression replaced by its value under `github`, as GitHub evaluates
 * it. Only what a concurrency group needs is read: `github.*` paths, single-quoted strings,
 * `==`, `!=`, `&&`, `||`, `!` and parentheses; anything else throws, naming the expression.
 */
export function interpolate(text: string, github: GitHubContext): string {
  return text.replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => {
    const value = evaluate(expression, github);
    return value === null ? "" : String(value);
  });
}

function evaluate(expression: string, github: GitHubContext): Value {
  const tokens =
    expression.match(/'(?:[^']|'')*'|==|!=|&&|\|\||!|\(|\)|[A-Za-z_][\w.-]*|\S/g) ?? [];
  let at = 0;
  const fail = (): never => {
    throw new Error(`cannot evaluate \${{${expression}}}: unsupported at token ${at}`);
  };
  const truthy = (value: Value) => value !== null && value !== "" && value !== false && value !== 0;
  const primary = (): Value => {
    const token = tokens[at++] ?? fail();
    if (token === "!") return !truthy(primary());
    if (token === "(") {
      const value = or();
      if (tokens[at++] !== ")") fail();
      return value;
    }
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (!token.startsWith("github.")) return fail();
    let value: unknown = github;
    for (const key of token.split(".").slice(1)) {
      value = isRecord(value) ? value[key] : undefined;
    }
    if (value === undefined) return null;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    return fail();
  };
  const equality = (): Value => {
    let value = primary();
    while (tokens[at] === "==" || tokens[at] === "!=") {
      const negate = tokens[at++] === "!=";
      const right = primary();
      value = (String(value).toLowerCase() === String(right).toLowerCase()) !== negate;
    }
    return value;
  };
  const and = (): Value => {
    let value = equality();
    while (tokens[at] === "&&") {
      at++;
      const right = equality();
      value = truthy(value) ? right : value;
    }
    return value;
  };
  const or = (): Value => {
    let value = and();
    while (tokens[at] === "||") {
      at++;
      const right = and();
      value = truthy(value) ? value : right;
    }
    return value;
  };
  const value = or();
  if (at !== tokens.length) fail();
  return value;
}

const push = (sha: string): GitHubContext => ({
  workflow: "ci",
  event_name: "push",
  ref: "refs/heads/main",
  sha,
  event: {},
});
const pullRequest = (sha: string): GitHubContext => ({
  workflow: "ci",
  event_name: "pull_request",
  ref: "refs/pull/7/merge",
  sha,
  event: { pull_request: { number: 7 } },
});

/** The step running the budget report action in `job`, if any. */
export function reportStep(job: Job | undefined): Step | undefined {
  return job?.steps?.find((step) =>
    step.uses?.startsWith("nickderobertis/onebudgetspec-github-action@"),
  );
}

/**
 * Every way the workflow could lose a push to main's budget history; empty when none. Each push
 * to main needs a concurrency group of its own at the workflow and at the `budgets` job, since a
 * shared group lets a later push replace a waiting one; a pull request's pushes share one, so its
 * superseded runs cancel and its comment writers queue. The `budgets` job must run on that push
 * with history saving left on.
 */
export function historyProblems(workflow: Workflow): string[] {
  const problems: string[] = [];
  const budgets = workflow.jobs.budgets;
  const levels: [string, Concurrency | undefined][] = [
    ["the workflow", workflow.concurrency],
    ["the budgets job", budgets?.concurrency],
  ];
  for (const [level, concurrency] of levels) {
    if (concurrency === undefined) {
      problems.push(`${level} has no concurrency group`);
      continue;
    }
    const group = (github: GitHubContext) => interpolate(concurrency.group, github);
    if (group(push("a".repeat(40))) === group(push("b".repeat(40)))) {
      problems.push(
        `${level} gives two pushes to main one concurrency group: '${concurrency.group}'`,
      );
    }
    if (group(pullRequest("a".repeat(40))) !== group(pullRequest("b".repeat(40)))) {
      problems.push(
        `${level} gives two pushes to one pull request two concurrency groups: '${concurrency.group}'`,
      );
    }
  }
  const onPush = workflow.on.push;
  const branches = isRecord(onPush) ? onPush.branches : undefined;
  if (!Array.isArray(branches) || !branches.includes("main")) {
    problems.push("the workflow does not run on a push to main");
  }
  if (
    budgets !== undefined &&
    /github\.event_name\s*==\s*'pull_request'|github\.event_name\s*!=\s*'push'/.test(
      budgets.if ?? "",
    )
  ) {
    problems.push("the budgets job does not run on a push to main");
  }
  const step = reportStep(budgets);
  if (step === undefined) {
    problems.push("the budgets job runs no onebudgetspec-github-action step");
  } else {
    if (step.with?.["collect-only"] !== undefined) {
      problems.push("the budgets job gives the action collect-only");
    }
    if (step.with?.["history-artifact-name"]?.trim() === "") {
      problems.push("the budgets job gives the action an empty history-artifact-name");
    }
  }
  return problems;
}
