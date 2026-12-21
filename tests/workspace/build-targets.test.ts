// scripts/release.mjs builds each platform's wheel for the Rust target its BUILD_JOBS entry
// names, and release.yml installs the toolchain for a target per job: the two lists are kept
// by hand, so a job building for a target its runner never installed fails only at release.
import { expect, test } from "bun:test";
import { BUILD_JOBS } from "../../scripts/release.mjs";
import { readWorkflow, type Workflow } from "./workflow-contract";

/** The Rust target each job of `workflow` installs, by job name. */
function installedTargets(workflow: Workflow): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(workflow.jobs).map(([name, job]) => [
      name,
      (job.steps ?? [])
        .filter((step) => step.uses?.startsWith("actions-rust-lang/setup-rust-toolchain@"))
        .map((step) => step.with?.target ?? "")
        .filter(Boolean),
    ]),
  );
}

test("every build job installs exactly the Rust target scripts/release.mjs builds it for", () => {
  const installed = installedTargets(readWorkflow("release.yml"));
  for (const [job, { target }] of Object.entries(BUILD_JOBS)) {
    expect({ job, targets: installed[job] }).toEqual({ job, targets: [target] });
  }
});
