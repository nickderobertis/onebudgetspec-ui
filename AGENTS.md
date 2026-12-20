# AGENTS.md

Durable instructions for humans and agents working in this repo. Write for a
future maintainer, not as a session log. Put deterministic steps in scripts and
keep this file for constraints, tradeoffs, and judgment.

> Keep this file terse — it is always-loaded context, so its length is a
> standing tax on every session's budget. Add a line only if it is relevant to a
> future task **and** the task wouldn't surface it anyway (a failing gate,
> `just --list`, the code, or a linked doc); state the rule or intent, and leave
> mechanisms, tool/rule-IDs, and inventories of what a tool already shows to
> their source of truth — link it, don't restate it. Rules cleanly scoped to a
> folder go in a nested `AGENTS.md` (e.g. `tests/AGENTS.md`); content that is
> neither always relevant nor cleanly scoped to one folder goes in a reference
> doc (e.g. under `docs/`) linked from here, not inlined.

> `CLAUDE.md` is a symlink to this file (`ln -s AGENTS.md CLAUDE.md`) so the two
> never drift. Edit `AGENTS.md` only.

## What this repo is

Budget history and trends for onebudgetspec: the `onebudgetspec-ui` crate and binary
(`crates/onebudgetspec-ui`, also shipped as the `onebudgetspec-ui-cli` wheels), the
`@onebudgetspec/ui` React library others embed (`packages/ui`), the standalone browser app the
binary will serve (`apps/explorer`), and that app's browser journeys (`apps/explorer-e2e`).

## Two standing goals on every task

The user drives product features and their request is the priority — but carry
two goals into *every* task. When either is the lowest-error path to what the
user asked, fold it into the same task without asking first; surface the rest as
follow-ups (see "After the main task").

1. **Engineer the context for next time.** Make the next agent (and you) see
   more for less: realistic end-to-end tests that exercise what the user
   actually sees — especially when they report a bug existing tests missed —
   scripts and skills that automate repetitive steps and shrink their output to
   signal, and terse `AGENTS.md` notes capturing what the code doesn't make
   obvious.
2. **Engineer the codebase and environment.** Be the engineer the user isn't:
   prioritize the technical initiatives that keep the codebase clean,
   maintainable, and repeatable, and keep environment setup automated and
   consistent (`just bootstrap` from a clean clone). Strict quality gates plus
   local/CI parity (same checks, same pinned toolchain) make results
   repeatable — not "works on my machine." A clean base and a reproducible
   environment are usually how the user's feature ships with a low error rate.

## Stack and composition

Built with the create-repo skill (dero-skills v1.63.0). Its composer takes one shape per
run, so the plan was composed three times — `--shape library`, `--shape cli` and
`--shape react`, each with `--language rust --language typescript --releasing` — and the
references below are their union; the CI/CD shape is `compose_repo_plan.py --ci-cd . --language rust --name onebudgetspec-ui`.

- **Product shape:** library (`@onebudgetspec/ui`, and the crate's library), cli (the
  `onebudgetspec-ui` binary) and react (the explorer app, which pulls in web-app).
- **Language(s):** rust, typescript; bash only in the skill's copied scripts.
- **References composed:** base.md, project-graph.md, shapes/library.md, shapes/cli.md, shapes/web-app.md, shapes/react.md, languages/rust.md, languages/typescript.md, intersections/rust-cli.md, ci.md, llmlint.md, releasing.md, tools/onebudgetspec.md
- **Projects in the graph:** `onebudgetspec-ui` (the crate), `onebudgetspec-ui-e2e` (its
  CLI journeys against the built binary, an unpublished crate so a change elsewhere never
  reruns them), `ui` (the npm package), `explorer` (depends on `ui`), `explorer-e2e`
  (Playwright against `explorer`'s production build, a project of its own so only a change
  that reaches the app starts a browser), `release-e2e` (`tests/release`: the install and
  staged-release journeys, depending on the crate, `ui` and the root scripts),
  `workspace` (`tests/workspace`: the workflow contract, release declaration and graph
  tests), the root `onebudgetspec-ui-coverage` (the merged Rust coverage floor) and the
  composer's `report-job`. `tests/workspace/workspace-graph.test.ts` holds the edges, and
  every project's `lint` runs `scripts/check-boundaries.mjs`, which holds its `type:` tag's
  allowed dependencies and its `src/features/` import direction.
- **Excluded, and why:** asdf/direnv — `rust-toolchain.toml`, `package.json`'s
  `packageManager` and `.github/ci-tool-versions` already pin the toolchain. The skill's
  `--visual-docs` lane — nothing here needs a screenshot gallery yet. An npm launcher for
  the binary and a desktop app — the wheels and the crate are its install surfaces. No
  invariant is excluded.

## Command surface

Use the `just` recipes; do not hand-roll equivalent commands. Each one
delegates to the Nx project graph (`nx affected` / `nx run-many`) rather than
looping over projects, and each project declares what its own targets do.

- `just bootstrap` — set up from a clean clone: bun and cargo dependencies, the pinned
  Python tools (`.tools/python`, from `scripts/python-tools.txt`) and Playwright's Chromium.
- `just check` — full quality gate (format, lint, type check, tests incl. e2e, the Rust
  coverage floor on Linux, budgets), run as the **affected tier** keyed off an explicitly
  derived merge base. `just check all` is the **broader tier**, a full sweep.
- `just test` / `just lint` / `just format` / `just test-e2e` — individual gate steps.
- `just upgrade` — upgrade dependencies, then re-run the gate as a full sweep.
- `just release <job> <phase> --tag vX.Y.Z` — one phase of one job of
  `.github/workflows/release.yml` (`scripts/release.mjs` documents them).
- `just lint-llm` / `just lint-llm-diff` / `just lint-llm-validate` — the LLM-judge tier
  (llmlint, config in `llmlint.yml`), separate from `check`; `lint-llm-diff` is the
  blocking, diff-scoped judge the CI `lint` job runs. `just setup-llmlint` installs it at
  the `.github/ci-tool-versions` pin into `.tools/llmlint/`; `just session-setup` is what
  the `SessionStart` hook runs.

## Commits, releases, and merging

- **Squash-merge only, via PR, with auto-merge.** Merge commits and rebase-merging are
  disabled, so one PR is one squash commit whose subject is the PR title and whose body is
  the PR description. Queue a PR with `gh pr merge --auto --squash`; merged head branches
  are deleted. Admins may bypass in a break-glass.
- **Exactly five checks are required:** `lint` (which runs the llmlint judge),
  `test-linux`, `test-windows`, `test-macos` and `budgets`, not required to be up to date
  with `main` — recorded in `.github/governance.json` and held to `ci.yml`'s jobs by
  `tests/workspace/workflow-contract.test.ts`. A renamed or added CI job changes both.
- **The broader gate tier runs at release-prep**, on the release PR: release-plz is a
  release-PR driver, so merge-to-main stays on the affected tier and the tag re-gates
  nothing.
- **PRs follow the template.** `.github/pull_request_template.md`: a terse **What** and
  **Why**, which become the squash commit body.
- **Releases.** Conventional Commits drive release-plz.yml: `scripts/release-select.mjs`
  picks one lockstep version for every published manifest and opens the release PR, which
  auto-merges once green; merging it tags `vX.Y.Z` and cuts the GitHub Release, which runs
  release.yml. Pre-1.0 bump policy: `feat` → minor, `feat!`/`BREAKING CHANGE` → minor,
  `fix`/`perf`/`refactor`/`build` → patch, other types release nothing. Nobody hand-edits a
  version, hand-tags or hand-dispatches a publish.
- **One version, three artifacts, crate last.** `release-targets.toml` declares
  `pypi:onebudgetspec-ui-cli` (each platform build job's wheel), `npm:@onebudgetspec/ui`
  and `crate:onebudgetspec-ui`; the `publish` job runs once every wheel is on PyPI,
  checks the staged npm package, wheel and crate carry one version, and publishes npm
  then the crate, so a crate at a version means the other two exist.
- **v0.0.0 is a placeholder.** Every manifest starts at 0.0.0; release-plz tags v0.0.0 on
  the first push to `main`, and every release phase for it exits 0 having published
  nothing. The first `feat` after it proposes 0.1.0, the first real release.

## Invariants (non-negotiable)

- The quality gate is strict: no warnings-only mode. A diagnostic is either an
  error or suppressed with a documented, tracked rationale.
- **Tests are realistic, not mocked, and complete, not minimal.** E2E drives the
  real artifact across real boundaries. Proof is proportionate to the change per
  the [create-repo base rules](https://github.com/nickderobertis/dero-skills/blob/main/skills/bootstrap/create-repo/assets/llmlint/base.llmlint.yml),
  the authoritative criterion including its one-off and stated-cost exemptions
  (see "Tests are context engineering").
- Validate all external / IO inputs at trust boundaries.
- Keep the artifact portable across the supported platform matrix.
- **Security is gate-level.** Do not commit secrets, credentials, PII, or
  customer data (values live in a secret store, referenced by name); keep every
  grant — the agent allowlist, the CI token, service roles — least-privilege.

## Scripts and output are context

- Every script you add should be quiet on success — a single line or nothing.
- On failure, print the exact error and a concrete suggested next action.
- Treat all command output as context the next agent has to read: maximize
  signal, minimize noise.

## Tests are context engineering

This is an agent-driven repo: the test suite is the *only* QA loop — no human
clicks through features — so it is how you and the next agent see whether things
work. Realism and coverage are a rule, not a preference (see Invariants).

- **Never mock the layer under test.** An "e2e" that mocks the network, files,
  subprocess, or the entry point proves the mock, not the product. Drive the real
  artifact across real boundaries the way a user does (CLI as a subprocess
  asserting exit code/stdout/stderr; a real local server/DB; real temp files).
  Mock only a genuinely external third party you can't run, and say which.
- **A green mocked suite is worse than none** — false confidence the next agent
  builds on, breaking in production where no human watches.
- **A test driving the real `gh` at a fake host, or with no token for its target,
  sets `DBUS_SESSION_BUS_ADDRESS=disabled:`.** Otherwise `gh` asks the keyring, and on
  Linux that leaves a session bus daemon behind ([the triggers, the remedy and the trap](https://github.com/nickderobertis/dero-skills/blob/main/skills/bootstrap/create-repo/references/ci.md#tests-that-drive-the-real-gh)).
  Tests only: a developer whose login lives in a keyring needs the bus for a real `gh` call.
- **Done means complete, not minimal:** for journeys owing e2e under
  the criterion linked in Invariants, cover happy path *and*
  failure/recovery — not one smoke test.
- **Coverage is a floor, not the target:** line coverage is satisfiable with
  mocks that prove nothing. Chase real journeys; let the number follow.
- **The suite is the source of truth for what's covered:** changes land with the
  proportional proof required by the criterion linked in Invariants.
  Name a journey here only when it is a non-obvious contract the suite alone
  wouldn't make clear — don't mirror the test list.
- **A cost figure is a budget, never a test assertion; a wall-clock bound never tells two behaviours apart** (wait on the event). Time-feature contracts, exact counts, absent operations and product-enforced limits stay test assertions.
  A budget is an outcome the product owner tracks, finer figures its reported breakdown ([when a requirement is a budget](https://github.com/nickderobertis/dero-skills/blob/main/skills/bootstrap/create-repo/references/tools/onebudgetspec.md#when-is-a-requirement-a-budget)).

## Keeping the allowlist current

- The agent command allowlist lives in `.claude/settings.json`; the tool
  enforces it, so this file does not restate "follow the allowlist."
- Your job is to keep it current: when a new routine command becomes part of the
  normal build/test/release workflow, add it to the allowlist instead of
  re-approving it every session. Keep it narrow — prefer allowlists over deny
  lists, and leave dangerous operations out unless they are genuinely required.

## Conventions

- Rust: one Cargo workspace (root `Cargo.toml`, one `Cargo.lock`); members inherit
  `[workspace.package]`, whose `version` is the lockstep version.
- TypeScript: one bun workspace and `bun.lock`; siblings depend on each other with
  `workspace:*`. Biome formats and lints; `tsc` type-checks each project.
- Rust coverage is merged across units and held at 96 on the LCOV basis; each TypeScript
  project with tests holds 95% lines in its own `bunfig.toml`.
- Release journeys stage in a scratch copy of the checkout (`tests/release/AGENTS.md`).

## After the main task: refine and hand off

After completing the user's requested task, act on the two standing goals above:
look for ways to make future work easier and propose follow-ups — but only ones
that are materially helpful, and note each one's likely impact:

- **Scripts** — a repeatable step you did by hand that should be automated.
- **`AGENTS.md`** — a constraint, gotcha, or decision worth recording here.
- **Skills** — guidance general enough to belong in a shared skill.
- **Other context** — tests, fixtures, or docs that would improve visibility.

Skip busywork. If nothing is materially helpful, say so and stop.

## Budget reports

Approved budget thresholds alone decide failures: the required `budgets` check goes
red only on an ordinary budget verdict, and the budget stays the requirement. CI
artifacts retain the base branch's recent measurements for informational comparison,
and each report states their provenance, retention and coverage. A stored measurement
is never a line to hold.

A row shows the figure its project's `budgets` target saved in `test-linux`, or a figure
this job measured. A budget labelled `not-measured-on-pr` has no row and one line counts it:
a pull request cannot measure it or move its figure, and its check elsewhere is unchanged. A
base push takes the merged pull request's figures, so a pull request's value and its baseline
are one measurement.

1. When a performance problem appears that a failing budget check does not already identify (for example a CI timeout), read the PR report first through `onevcs change comments` or the host PR view. If the failing check already identifies it, skip the duplicate read. Read earlier PR comments and job results when several changes may contribute.
2. Never time base versus branch on a shared host. Profile to investigate, and use CI comparisons through the repository's existing publication path.
3. When reading a report or seeing a failing budget check, fix the regression as part of the work. For an adverse change of at least one standard deviation shown in a report being read (a `max` budget rising, a `min` budget falling), make the change cheaper or make room in existing code, profiling to find where. Improvements show numbers without flags, in a row's history too, and are no reason to optimize further, and other figures need no work. Informational flags do not fail a check or start other work.
4. Stay inside existing budgets. Make room for new tests and code by speeding up existing work; never raise limits or timeouts.
5. Suspect the current change first when something degrades, before intermittent slowness or the outside world.
