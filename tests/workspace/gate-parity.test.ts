// CI splits the gate in two: the `lint` job runs `just lint` once, and each test job runs
// `just ci-test` on its platform. Between them they must run every Nx target `just check`
// runs, so a target added to the local gate cannot go unrun on a pull request. The targets that
// measure run alone there.
import { expect, test } from "bun:test";
import { readWorkflow, root } from "./workflow-contract";

/** The Nx commands `just <recipe>` would run, read from its dry run. */
function nxCommands(recipe: string): string[] {
  const run = Bun.spawnSync(["just", "-n", recipe], { cwd: root, stdout: "pipe", stderr: "pipe" });
  // `just -n` prints the commands it would run on stderr.
  const printed = `${run.stdout.toString()}${run.stderr.toString()}`;
  if (run.exitCode !== 0)
    throw new Error(`just -n ${recipe} failed: ${printed}; run it to see why`);
  return printed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("bunx nx "));
}

/** The Nx targets `just <recipe>` would run. */
function targets(recipe: string): Set<string> {
  return new Set(
    nxCommands(recipe).flatMap((command) => command.split(" -t ")[1]?.split(/\s+/) ?? []),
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Each task of the plan `nx --graph=stdout` printed, by its name. */
function plannedTasks(printed: string): Record<string, unknown> {
  const document: unknown = JSON.parse(printed);
  const plan = isRecord(document) ? document.tasks : undefined;
  const tasks = isRecord(plan) ? plan.tasks : undefined;
  if (!isRecord(tasks) || Object.keys(tasks).length === 0) {
    throw new Error("nx --graph=stdout is not the shape this test reads; check the nx version");
  }
  return tasks;
}

/** Each task `just ci-test` would run here on a change that reaches every project, by its name. */
function ciTasks(): Record<string, unknown> {
  const plans = nxCommands("ci-test").map((command) => {
    const args = command.replace(/ affected --base=\S*/, " run-many").split(/\s+/);
    const run = Bun.spawnSync([...args, "--graph=stdout"], {
      cwd: root,
      env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true", NX_TUI: "false" },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (run.exitCode !== 0) throw new Error(`${args.join(" ")} failed: ${run.stderr.toString()}`);
    return plannedTasks(run.stdout.toString());
  });
  return Object.assign({}, ...plans);
}

// The explorer's and the component package's journeys time pages for the budgets that follow, and
// the release journeys build the binary twice against a clock: beside another target each
// measures the runner. Pages are held to their time on Linux alone, where its history is kept;
// the component package's size is checked on every platform.
test("budgets of a page's time run on Linux alone, and nothing else runs beside what measures", () => {
  const tasks = ciTasks();
  const alone = Object.entries(tasks)
    .filter(([, task]) => isRecord(task) && task.parallelism === false)
    .map(([name]) => name);
  const measured = process.platform === "linux" ? ["explorer-e2e:budgets", "ui-e2e:budgets"] : [];
  expect(alone.sort()).toEqual(
    [...measured, "explorer-e2e:e2e", "release-e2e:e2e", "ui-e2e:e2e"].sort(),
  );
  expect(Object.keys(tasks)).toContain("ui:budgets");
});
