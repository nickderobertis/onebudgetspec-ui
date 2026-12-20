// CI splits the gate in two: the `lint` job runs `just lint` once, and each test job runs
// `just ci-test` on its platform. Between them they must run every Nx target `just check`
// runs, so a target added to the local gate cannot go unrun on a pull request.
import { expect, test } from "bun:test";
import { readWorkflow, root } from "./workflow-contract";

/** The Nx targets `just <recipe>` would run, read from its dry run. */
function targets(recipe: string): Set<string> {
  const run = Bun.spawnSync(["just", "-n", recipe], { cwd: root, stdout: "pipe", stderr: "pipe" });
  // `just -n` prints the commands it would run on stderr.
  const printed = `${run.stdout.toString()}${run.stderr.toString()}`;
  if (run.exitCode !== 0)
    throw new Error(`just -n ${recipe} failed: ${printed}; run it to see why`);
  return new Set(
    printed
      .split("\n")
      .filter((line) => line.startsWith("bunx nx "))
      .flatMap((line) => line.split(" -t ")[1]?.trim().split(/\s+/) ?? []),
  );
}

test("the lint and test jobs' recipes together run every target the local gate runs", () => {
  const ci = new Set([...targets("lint"), ...targets("ci-test")]);
  const missing = [...targets("check")].filter((target) => !ci.has(target));
  expect(missing).toEqual([]);
});

test("the lint job runs `just lint` and each test job `just ci-test`", () => {
  const jobs = readWorkflow().jobs;
  const runs = (job: string) => (jobs[job]?.steps ?? []).map((step) => step.run?.trim());
  expect(runs("lint")).toContain("just lint");
  for (const job of ["test-linux", "test-windows", "test-macos"]) {
    expect(runs(job)).toContain("just ci-test");
  }
});
