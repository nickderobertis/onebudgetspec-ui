// The Rust cache families are named twice: the warm workflow prunes each one, and the
// cache-headroom budget counts each one's newest copy. A family in one and not the other
// either goes uncounted or is counted in full as if it were never pruned.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkflow, root } from "./workflow-contract";

/** Every `--family <prefix>` a command names, in order. */
const families = (command: string[]): string[] =>
  command.flatMap((arg, at) => (arg === "--family" ? [command[at + 1] ?? ""] : []));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function headroomCommand(): string[] {
  const parsed: unknown = Bun.YAML.parse(readFileSync(join(root, "budgets.yaml"), "utf8"));
  const budgets = isRecord(parsed) ? parsed.budgets : undefined;
  if (!Array.isArray(budgets)) throw new Error("budgets.yaml: budgets is not a list; restore it");
  const headroom: unknown = budgets.find(
    (budget: unknown) => isRecord(budget) && budget.id === "onebudgetspec-ui-cache-headroom",
  );
  const command = isRecord(headroom) ? headroom.command : undefined;
  if (!Array.isArray(command) || !command.every((arg) => typeof arg === "string")) {
    throw new Error(
      "budgets.yaml: onebudgetspec-ui-cache-headroom has no command list; restore it",
    );
  }
  return command;
}

test("the headroom budget counts exactly the families the warm workflow prunes", () => {
  const pruned = Object.values(readWorkflow("rust-cache-warm.yml").jobs).flatMap((job) =>
    (job.steps ?? []).flatMap((step) =>
      step.run?.includes("scripts/actions-cache-prune.mjs")
        ? families(step.run.trim().split(/\s+/))
        : [],
    ),
  );
  expect(pruned.length).toBeGreaterThan(0);
  expect(families(headroomCommand()).sort()).toEqual(pruned.sort());
});
