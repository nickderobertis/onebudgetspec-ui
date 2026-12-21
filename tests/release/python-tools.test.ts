// scripts/python-tools.mjs provisions a virtual environment once per pin set, and installs
// again when its pins change, its install was interrupted or its interpreter is gone; a
// stamped environment is trusted otherwise (see installPythonToolsOnce). The pin file here asks
// only for pip, which every new environment already holds, so pip resolves it offline.
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostPython, installPythonToolsOnce, venvPython } from "../../scripts/python-tools.mjs";
import { root, run, scratch, WINDOWS } from "./support";

function setup(label: string) {
  const dir = scratch(label);
  const venv = join(dir, "venv");
  const requirements = join(dir, "pins.txt");
  writeFileSync(requirements, "pip\n");
  return { venv, requirements, stamp: join(venv, "installed-pins.txt") };
}

test("a new environment gets its pins and a stamp naming them", () => {
  const tools = setup("python-tools-new");
  installPythonToolsOnce(tools);
  expect(existsSync(venvPython(tools.venv))).toBe(true);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n");
});

test("an environment already holding its pins is left alone: pip is not run again", () => {
  const tools = setup("python-tools-current");
  installPythonToolsOnce(tools);
  // With pip gone, a second install could only fail; returning cleanly shows none was tried.
  const removed = run(venvPython(tools.venv), [
    "-m",
    "pip",
    "uninstall",
    "--yes",
    "--quiet",
    "pip",
  ]);
  expect(removed.status).toBe(0);
  expect(() => installPythonToolsOnce(tools)).not.toThrow();
  expect(run(venvPython(tools.venv), ["-m", "pip", "--version"]).status).not.toBe(0);
});

test("a changed pin set installs again and moves the stamp", () => {
  const tools = setup("python-tools-changed");
  installPythonToolsOnce(tools);
  writeFileSync(tools.requirements, "pip\nsetuptools>=0; python_version < '3'\n");
  installPythonToolsOnce(tools);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\nsetuptools>=0; python_version < '3'\n");
});

test("an environment whose interpreter is gone is made again despite a current stamp", () => {
  const tools = setup("python-tools-removed");
  installPythonToolsOnce(tools);
  rmSync(venvPython(tools.venv));
  installPythonToolsOnce(tools);
  expect(existsSync(venvPython(tools.venv))).toBe(true);
});

test("a failed install refuses with a next action and leaves the stamp stale, so a rerun recovers", () => {
  const tools = setup("python-tools-failed");
  installPythonToolsOnce(tools);
  writeFileSync(tools.requirements, "./no-such-project\n");
  expect(() => installPythonToolsOnce(tools)).toThrow(
    /pip could not install .*pins\.txt: .*; check the pins there and network access to PyPI, then rerun/s,
  );
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n");
  writeFileSync(tools.requirements, "pip\n# recovered\n");
  installPythonToolsOnce(tools);
  expect(readFileSync(tools.stamp, "utf8")).toBe("pip\n# recovered\n");
});

test("a missing pin file is refused with what to restore", () => {
  const tools = setup("python-tools-no-pins");
  rmSync(tools.requirements);
  expect(() => installPythonToolsOnce(tools)).toThrow(
    /could not read .*pins\.txt \(ENOENT\); restore it from git, or fix its permissions/,
  );
});

test("an unreadable stamp is refused, saying to delete it so the next run installs", () => {
  const tools = setup("python-tools-bad-stamp");
  mkdirSync(tools.stamp, { recursive: true });
  expect(() => installPythonToolsOnce(tools)).toThrow(
    /could not read .*installed-pins\.txt \(EISDIR\); delete .* so the next run installs again/,
  );
});

test("an environment that cannot be made is refused with Python's reason and what to check", () => {
  const { requirements } = setup("python-tools-blocked");
  const blocker = join(scratch("python-tools-blocker"), "a-file");
  writeFileSync(blocker, "not a directory\n");
  expect(() => installPythonToolsOnce({ venv: join(blocker, "venv"), requirements })).toThrow(
    `could not create a virtual environment at ${join(blocker, "venv")}`,
  );
});

/**
 * hostPython run in a fresh process whose PATH is only `bin`, so which interpreter it picks
 * is decided by what that directory holds.
 */
function pickWith(bin: string) {
  const module = join(root, "scripts", "python-tools.mjs");
  return run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { hostPython } = await import(${JSON.stringify(module)}); process.stdout.write(hostPython().join(" "));`,
    ],
    root,
    { PATH: bin },
  );
}

/** A `python3` on PATH that reports a Python older than 3.9. */
function oldPython(bin: string) {
  writeFileSync(join(bin, "python3"), "#!/bin/sh\necho False\n");
  chmodSync(join(bin, "python3"), 0o755);
}

test.skipIf(WINDOWS)(
  "a python3 older than 3.9 is passed over for a python that is new enough",
  () => {
    const bin = scratch("python-tools-old-python3");
    oldPython(bin);
    const [real, ...args] = hostPython();
    const resolved = run("sh", ["-c", `command -v ${real}`]).stdout.trim();
    writeFileSync(join(bin, "python"), `#!/bin/sh\nexec ${resolved} ${args.join(" ")} "$@"\n`);
    chmodSync(join(bin, "python"), 0o755);
    expect(pickWith(bin)).toEqual({ status: 0, stdout: "python", stderr: "" });
  },
);

test.skipIf(WINDOWS)("no Python new enough on PATH is refused with what to install", () => {
  const bin = scratch("python-tools-no-python");
  oldPython(bin);
  const refused = pickWith(bin);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain(
    "no Python 3.9 or newer is on PATH (tried python3 and python); install Python 3.9+ and rerun",
  );
});

test.skipIf(WINDOWS)(
  "a venv failure Python reports only on stdout is refused with that reason",
  () => {
    // Debian's Python without python3-venv explains the failure on stdout, not stderr.
    const bin = scratch("python-tools-venv-stdout");
    writeFileSync(
      join(bin, "python3"),
      '#!/bin/sh\ncase "$*" in *sys.version_info*) echo True ;; *) echo "ensurepip is not available"; exit 1 ;; esac\n',
    );
    chmodSync(join(bin, "python3"), 0o755);
    const module = join(root, "scripts", "python-tools.mjs");
    const venv = join(scratch("python-tools-venv-stdout-target"), "venv");
    const refused = run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { createVenv } = await import(${JSON.stringify(module)}); createVenv(${JSON.stringify(venv)});`,
      ],
      root,
      { PATH: bin },
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(
      `could not create a virtual environment at ${venv}: ensurepip is not available`,
    );
  },
);
