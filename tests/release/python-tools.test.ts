// scripts/python-tools.mjs provisions a virtual environment once per pin set, and installs
// again after anything that leaves the environment short of its pins. The pin file here asks
// only for pip, which every new environment already holds, so pip resolves it offline.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensurePythonTools, venvPython } from "../../scripts/python-tools.mjs";
import { scratch } from "./support";

function setup(label: string) {
  const dir = scratch(label);
  const venv = join(dir, "venv");
  const requirements = join(dir, "pins.txt");
  writeFileSync(requirements, "pip\n");
  return { venv, requirements, stamp: join(venv, "installed-pins.txt") };
}

test("a new environment gets its pins and a stamp naming them", () => {
  const tools = setup("python-tools-new");
  ensurePythonTools(tools);
  expect(existsSync(venvPython(tools.venv))).toBe(true);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n");
});

test("a changed pin set installs again and moves the stamp", () => {
  const tools = setup("python-tools-changed");
  ensurePythonTools(tools);
  writeFileSync(tools.requirements, "pip\nsetuptools>=0; python_version < '3'\n");
  ensurePythonTools(tools);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\nsetuptools>=0; python_version < '3'\n");
});

test("an environment whose interpreter is gone is made again despite a current stamp", () => {
  const tools = setup("python-tools-removed");
  ensurePythonTools(tools);
  rmSync(venvPython(tools.venv));
  ensurePythonTools(tools);
  expect(existsSync(venvPython(tools.venv))).toBe(true);
});

test("a failed install refuses with a next action and leaves the stamp stale, so a rerun recovers", () => {
  const tools = setup("python-tools-failed");
  ensurePythonTools(tools);
  writeFileSync(tools.requirements, "./no-such-project\n");
  expect(() => ensurePythonTools(tools)).toThrow(
    /pip could not install .*pins\.txt: .*; check the pins there and network access to PyPI, then rerun/s,
  );
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n");
  writeFileSync(tools.requirements, "pip\n# recovered\n");
  ensurePythonTools(tools);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n# recovered\n");
});

test("a missing pin file is refused with what to restore", () => {
  const tools = setup("python-tools-no-pins");
  rmSync(tools.requirements);
  expect(() => ensurePythonTools(tools)).toThrow(
    /could not read .*pins\.txt \(ENOENT\); restore it from git, or fix its permissions/,
  );
});

test("an unreadable stamp is refused, saying to delete it so the next run installs", () => {
  const tools = setup("python-tools-bad-stamp");
  mkdirSync(tools.stamp, { recursive: true });
  expect(() => ensurePythonTools(tools)).toThrow(
    /could not read .*installed-pins\.txt \(EISDIR\); delete .* so the next run installs again/,
  );
});
