#!/usr/bin/env node
// Provisions .tools/python: a virtual environment holding the pinned tools of
// scripts/python-tools.txt, which builds the onebudgetspec-ui-cli wheel. `just bootstrap`
// runs it; so does every release job's build phase, which does not bootstrap.
//
// Usage: node scripts/python-tools.mjs   (idempotent; silent when already provisioned)
//
// Imported, it answers where a virtual environment keeps its interpreter and its scripts,
// which differ on Windows.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const WINDOWS = process.platform === "win32";

/** The directory of `venv` holding its interpreter and installed entry points. */
export function venvBin(venv) {
  return join(venv, WINDOWS ? "Scripts" : "bin");
}

/** The path of the installed entry point `name` inside `venv`. */
export function venvScript(venv, name) {
  return join(venvBin(venv), WINDOWS ? `${name}.exe` : name);
}

/** The interpreter of `venv`. */
export function venvPython(venv) {
  return venvScript(venv, "python");
}

/** The repository's own tools environment, provisioned by {@link ensurePythonTools}. */
export const TOOLS_VENV = join(root, ".tools", "python");

function fail(problem, next) {
  const error = new Error(`python-tools: ${problem}; ${next}`);
  error.quiet = true;
  throw error;
}

/** The host's Python 3.9 or newer, as the command and leading arguments that run it. */
export function hostPython() {
  const candidates = WINDOWS ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
  for (const [command, ...args] of candidates) {
    const probe = spawnSync(
      command,
      [...args, "-c", "import sys; print(sys.version_info >= (3, 9))"],
      { encoding: "utf8" },
    );
    if (probe.status === 0 && probe.stdout.trim() === "True") return [command, ...args];
  }
  return fail(
    "no Python 3.9 or newer is on PATH (tried python3 and python)",
    "install Python 3.9+ and rerun",
  );
}

/** Create `venv` with the host's Python, refusing with its output when that fails. */
export function createVenv(venv) {
  const [command, ...args] = hostPython();
  const made = spawnSync(command, [...args, "-m", "venv", venv], { encoding: "utf8" });
  if (made.status !== 0) {
    fail(
      `could not create a virtual environment at ${venv}: ${made.stderr || made.error?.message}`,
      "check that the Python on PATH ships its venv module (Debian: apt install python3-venv)",
    );
  }
}

/** Install the pinned tools into {@link TOOLS_VENV} unless that exact pin set is already there. */
export function ensurePythonTools() {
  const pins = readFileSync(join(root, "scripts", "python-tools.txt"), "utf8");
  const stamp = join(TOOLS_VENV, "installed-pins.txt");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === pins) return;
  if (!existsSync(venvPython(TOOLS_VENV))) createVenv(TOOLS_VENV);
  const installed = spawnSync(
    venvPython(TOOLS_VENV),
    [
      "-m",
      "pip",
      "install",
      "--quiet",
      "--disable-pip-version-check",
      "-r",
      "scripts/python-tools.txt",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (installed.status !== 0) {
    fail(
      `pip could not install scripts/python-tools.txt: ${installed.stderr || installed.error?.message}`,
      "check network access to PyPI and rerun",
    );
  }
  writeFileSync(stamp, pins);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    ensurePythonTools();
  } catch (error) {
    process.stderr.write(`${error.quiet ? error.message : error.stack}\n`);
    process.exit(1);
  }
}
