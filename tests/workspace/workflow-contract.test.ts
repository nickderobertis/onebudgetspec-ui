import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  contractProblems,
  type Governance,
  historyProblems,
  parseWorkflow,
  REQUIRED,
  readGovernance,
  readWorkflow,
  reportStep,
  root,
  type Workflow,
} from "./workflow-contract";

test("governance requires exactly the five checks, not up to date with main", () => {
  expect(readGovernance()).toEqual({ required_checks: REQUIRED, strict: false });
});

test("every required check is a pull-request job of ci.yml, and every such job is required", () => {
  expect(contractProblems(readGovernance(), readWorkflow())).toEqual([]);
});

test("the lint job runs the llmlint judge over the change, with its credential", () => {
  const steps = readWorkflow().jobs.lint?.steps ?? [];
  const judge = steps.find((step) => step.run?.includes("just lint-llm-diff origin/main"));
  expect(judge?.run).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  expect(steps.some((step) => step.run?.includes("just lint-llm-validate"))).toBe(true);
  expect(Object.keys(readWorkflow().jobs)).not.toContain("llmlint");
});

// setup-llmlint exits 0 when it cannot install, so without uv the judge only fails later,
// as a validate step that finds no llmlint.
test("the lint job installs uv at its pin before it installs llmlint", () => {
  const steps = readWorkflow().jobs.lint?.steps ?? [];
  const uv = steps.findIndex((step) => step.uses?.startsWith("astral-sh/setup-uv@"));
  const llmlint = steps.findIndex((step) => step.run === "just setup-llmlint");
  expect(uv).toBeGreaterThanOrEqual(0);
  expect(uv).toBeLessThan(llmlint);
  expect(steps[uv]?.with?.version).toMatch(/^\$\{\{ steps\.pins\.outputs\.uv \}\}$/);
  const pins = readFileSync(join(root, ".github/ci-tool-versions"), "utf8");
  expect(pins).toMatch(/^uv=\d+\.\d+\.\d+$/m);
});

const workflow = (): Workflow => readWorkflow();
const governance = (required: string[]): Governance => ({
  required_checks: required,
  strict: false,
});

test("a required check the workflow does not run fails, naming it", () => {
  expect(contractProblems(governance([...REQUIRED, "llmlint"]), workflow())).toEqual([
    "governance requires 'llmlint', which no pull-request job of the workflow reports",
  ]);
});

test("a pull-request job governance does not require fails, naming it", () => {
  expect(
    contractProblems(governance(REQUIRED.filter((name) => name !== "test-macos")), workflow()),
  ).toEqual(["the workflow's pull-request job 'test-macos' is not a required check in governance"]);
});

test("a renamed job fails both ways", () => {
  const renamed = workflow();
  renamed.jobs["test-mac"] = renamed.jobs["test-macos"] ?? {};
  delete renamed.jobs["test-macos"];
  expect(contractProblems(governance(REQUIRED), renamed)).toEqual([
    "governance requires 'test-macos', which no pull-request job of the workflow reports",
    "the workflow's pull-request job 'test-mac' is not a required check in governance",
  ]);
});

test("a required job that only runs on push does not count as reporting", () => {
  const pushOnly = workflow();
  pushOnly.jobs.lint = { ...pushOnly.jobs.lint, if: "github.event_name == 'push'" };
  expect(contractProblems(governance(REQUIRED), pushOnly)).toEqual([
    "governance requires 'lint', which no pull-request job of the workflow reports",
  ]);
});

test("a workflow that is not the shape GitHub reads fails, naming the field", () => {
  expect(() => parseWorkflow("ci.yml", "on: [push]\njobs: {}\n")).toThrow(
    "ci.yml: on is not a mapping of events",
  );
  expect(() =>
    parseWorkflow("ci.yml", "on: {push: {}}\njobs:\n  lint:\n    steps:\n      - run: [1]\n"),
  ).toThrow("ci.yml: jobs.lint.steps[0].run is not a string");
});

/** `body` as a GitHub expression, `${{ body }}`. */
const ex = (body: string) => `\${{ ${body} }}`;

test("each push to main keeps its own run and saves the budgets history", () => {
  expect(historyProblems(workflow())).toEqual([]);
});

test("a workflow or budgets group by branch lets one push to main replace another, naming it", () => {
  const byBranch = workflow();
  const workflowGroup = `${ex("github.workflow")}-${ex("github.ref")}`;
  const budgetsGroup = `budget-report-${ex("github.event.pull_request.number || github.ref")}`;
  byBranch.concurrency = { group: workflowGroup };
  const budgets = byBranch.jobs.budgets ?? {};
  budgets.concurrency = { group: budgetsGroup };
  expect(historyProblems(byBranch)).toEqual([
    `the workflow gives two pushes to main one concurrency group: '${workflowGroup}'`,
    `the budgets job gives two pushes to main one concurrency group: '${budgetsGroup}'`,
  ]);
});

test("a group by commit alone splits a pull request's pushes, naming it", () => {
  const byCommit = workflow();
  const group = `${ex("github.workflow")}-${ex("github.sha")}`;
  byCommit.concurrency = { group };
  expect(historyProblems(byCommit)).toEqual([
    `the workflow gives two pushes to one pull request two concurrency groups: '${group}'`,
  ]);
});

test("a budgets job that skips the push or turns history saving off fails, naming it", () => {
  const off = workflow();
  const budgets = off.jobs.budgets ?? {};
  budgets.if = "github.event_name == 'pull_request'";
  const step = reportStep(budgets);
  if (step === undefined) throw new Error("ci.yml: the budgets job runs no report action");
  step.with = { ...step.with, "collect-only": "true", "history-artifact-name": "" };
  expect(historyProblems(off)).toEqual([
    "the budgets job does not run on a push to main",
    "the budgets job gives the action collect-only",
    "the budgets job gives the action an empty history-artifact-name",
  ]);
});
