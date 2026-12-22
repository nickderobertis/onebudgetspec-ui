// The fixture history's own cleanup, as the journeys that serve it rely on: a command line it
// started is still running when the test ends, and its folder goes only once that command line
// has exited, waited for, or stopped after the grace period.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FixtureHistory, SITE } from "./fixtures/history";

setDefaultTimeout(60_000);

const RELEASE = "released";
let history: FixtureHistory | undefined;

afterEach(() => {
  history?.dispose();
  history = undefined;
});

/** A fresh history whose provider holds its first request of every op until `RELEASE` exists. */
function held(): FixtureHistory {
  const fixture = new FixtureHistory();
  writeFileSync(
    join(fixture.host, "holds.json"),
    JSON.stringify(
      ["workspace", "entries", "entry", "commits"].map((op) => ({ op, until: RELEASE })),
    ),
  );
  return fixture;
}

/** The pid of the provider once it reports holding a request. */
async function holding(fixture: FixtureHistory): Promise<number> {
  for (;;) {
    const log = join(fixture.host, "requests.jsonl");
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    for (const line of lines) {
      // Each field is checked below before it is used.
      const entry = JSON.parse(line) as { held?: unknown; pid?: unknown };
      if (typeof entry.held === "string" && typeof entry.pid === "number") return entry.pid;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("settle waits for a command line still running, and the folder goes only after it exits", async () => {
  history = held();
  const run = history.run(["history", "list", "--unit", SITE, "--json"]);
  const provider = await holding(history);
  const settled = history.settle(60_000);
  // The command line is answered only once settle is already waiting on it.
  writeFileSync(join(history.host, RELEASE), "");
  await settled;
  // The command line waits on its provider, so once settle is done neither is running.
  expect(alive(provider)).toBe(false);
  expect((await run).code).toBe(0);
  expect(existsSync(history.root)).toBe(true);
  history.dispose();
  expect(existsSync(history.root)).toBe(false);
});

test("settle stops a command line still running after the grace period, with what it started", async () => {
  history = held();
  const run = history.run(["history", "list", "--unit", SITE, "--json"]);
  const provider = await holding(history);
  await history.settle(100);
  // Stopped, not answered: it failed, and the provider it started, still holding, went with it.
  expect((await run).code).not.toBe(0);
  expect(existsSync(join(history.host, RELEASE))).toBe(false);
  // Windows ends a stopped tree a moment after taskkill returns; a bounded wait, then a failure.
  const deadline = Date.now() + 5_000;
  while (alive(provider) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  expect(alive(provider)).toBe(false);
  expect(existsSync(history.root)).toBe(true);
  history.dispose();
  expect(existsSync(history.root)).toBe(false);
});
