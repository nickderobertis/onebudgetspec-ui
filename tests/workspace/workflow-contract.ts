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
}

export interface Job {
  if?: string;
  steps?: Step[];
}

export interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

export function readGovernance(): Governance {
  return JSON.parse(readFileSync(join(root, ".github/governance.json"), "utf8"));
}

export function readWorkflow(name = "ci.yml"): Workflow {
  return Bun.YAML.parse(readFileSync(join(root, ".github/workflows", name), "utf8")) as Workflow;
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
