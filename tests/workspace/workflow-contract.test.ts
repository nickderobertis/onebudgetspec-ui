import { expect, test } from "bun:test";
import {
  contractProblems,
  type Governance,
  REQUIRED,
  readGovernance,
  readWorkflow,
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
