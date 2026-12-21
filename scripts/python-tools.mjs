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

/** The repository's own tools environment, provisioned by {@link installPythonToolsOnce}. */
export const TOOLS_VENV = join(root, ".tools", "python");

/** @returns {never} */
function fail(problem, next) {
  const error = new Error(`python-tools: ${problem}; ${next}`);
  error.quiet = true;
  throw error;
}

/**
 * The host's Python 3.9 or newer, as the command and leading arguments that run it.
 * @returns {[string, ...string[]]}
 */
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
    // venv reports some failures (ensurepip missing, for one) on stdout rather than stderr.
    const said = [made.stderr, made.stdout].map((text) => text?.trim()).filter(Boolean);
    const cause =
      said.join("\n") || made.error?.message || `${command} exited with status ${made.status}`;
    fail(
      `could not create a virtual environment at ${venv}: ${cause}`,
      "check that the Python on PATH ships its venv module (Debian: apt install python3-venv)",
    );
  }
}

function readText(path, next) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return fail(`could not read ${path} (${error.code ?? error.message})`, next);
  }
}

/** The pin file {@link installPythonToolsOnce} installs by default. */
export const TOOLS_PINS = join(root, "scripts", "python-tools.txt");

/**
 * Install the pins of `requirements` into `venv` once per pin set: a stamp beside the
 * interpreter records the set pip last installed, and a run that finds both trusts it and
 * installs nothing. The stamp is written only after pip succeeds, so a changed pin, an
 * interrupted install or a removed interpreter installs again; a tool removed by hand from a
 * stamped environment does not, so delete .tools/python to start that environment over.
 */
export function installPythonToolsOnce({ venv = TOOLS_VENV, requirements = TOOLS_PINS } = {}) {
  const pins = readText(requirements, "restore it from git, or fix its permissions");
  const stamp = join(venv, "installed-pins.txt");
  const python = venvPython(venv);
  const current =
    existsSync(stamp) && readText(stamp, `delete ${stamp} so the next run installs again`);
  if (existsSync(python) && current === pins) return;
  if (!existsSync(python)) createVenv(venv);
  const installed = spawnSync(
    python,
    ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-r", requirements],
    { cwd: root, encoding: "utf8" },
  );
  if (installed.status !== 0) {
    fail(
      `pip could not install ${requirements}: ${installed.stderr || installed.error?.message}`,
      "check the pins there and network access to PyPI, then rerun",
    );
  }
  writeFileSync(stamp, pins);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    installPythonToolsOnce();
  } catch (error) {
    process.stderr.write(
      error.quiet
        ? `${error.message}\n`
        : `${error.stack}\npython-tools: this is a bug in scripts/python-tools.mjs; delete .tools/python, rerun \`just bootstrap\`, and report the trace above if it recurs\n`,
    );
    process.exit(1);
  }
}
