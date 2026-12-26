# Canonical command surface for this repo.
#
# Keep this list small and memorable. `just bootstrap` must work from a clean
# clone; `just check` is the full quality gate (it must fail on any issue, with
# no warnings-only mode). Every repo this skill stands up has an Nx project
# graph, so these recipes DELEGATE to the orchestrator — never a hand-rolled loop
# over packages. What a target *does* stays with the project that declares it
# (its own formatter, linter, test runner); the root only decides which projects
# run it.

# The merge base the affected tier keys off, as it arrives from the environment.
# Derive it EXPLICITLY: Nx's implicit default is not deterministic across a
# shallow CI checkout. CI exports NX_BASE (e.g. with `nx-set-shas`); locally this
# falls back to the fork point from main. An empty NX_BASE counts as unset: ci.yml
# exports the pull request's base SHA, which is empty on a push to main.
_nx_base_input := if env("NX_BASE", "") == "" { "origin/main" } else { env("NX_BASE") }

# Validate that environment input at the boundary, before anything interpolates
# it into a command: a git ref or SHA is letters, digits and `. _ / -`, so a
# value carrying a quote, a `;`, or a `$(...)` is refused here rather than handed
# to a shell. Everything below uses `base`, never the raw input.
base := if _nx_base_input =~ '^[A-Za-z0-9._/-]+$' { _nx_base_input } else { error("NX_BASE must be a plain git ref or SHA — letters, digits and . _ / - only; got: " + _nx_base_input) }

# List available recipes.
default:
    @just --list

# The JavaScript workspace at its lockfile: what `bootstrap` installs first, and all a
# release job's npm build needs (`scripts/release.mjs`).
install-js:
    @bun install --frozen-lockfile --silent

# The browser the explorer's journeys drive: what `bootstrap` installs last.
install-browser:
    @cd apps/explorer-e2e && out="$(bunx playwright install {{ if env("CI", "") != "" { if os() == "linux" { "--with-deps " } else { "" } } else { "" } }}chromium 2>&1)" || { printf '%s\n' "$out" >&2; echo "install-browser: Playwright could not install Chromium (above); fix what it reports (on Linux CI its system libraries need sudo), then rerun just install-browser" >&2; exit 1; }

# Set up the project from a clean clone: each ecosystem's own workspace install — one
# lockfile per ecosystem, not one per project — then the pinned Python tools the wheel is
# built with and the browser the explorer's journeys drive. On a Linux CI runner the browser's
# system libraries are installed too (the runner's passwordless sudo); a contributor's
# machine provides its own. Every CI job that builds or tests runs this first.
bootstrap:
    @command -v bun >/dev/null 2>&1 || { echo "bootstrap: bun is required; install the version package.json's packageManager names" >&2; exit 1; }
    @command -v cargo >/dev/null 2>&1 || { echo "bootstrap: cargo is required; install rustup, which reads rust-toolchain.toml" >&2; exit 1; }
    @{{ quote(just_executable()) }} install-js
    @cargo fetch --locked --quiet
    @node scripts/python-tools.mjs
    @{{ quote(just_executable()) }} install-browser

# Full quality gate. Defaults to the AFFECTED tier: every target that this change
# can reach, and nothing else — the tier development and review run. `just check
# all` runs the BROADER tier instead: one full sweep over every project, at the
# single lifecycle point references/ci.md names (merge-to-main when the repo
# releases on merge; release-prep when it batches releases). The tier is a flag
# on this one command, never a second gate, so local and CI cannot drift.
# Formatting and type checking are gated here through each project's own `lint`
# and `typecheck` targets; the `&&` dependency runs `test-e2e` after the body at
# the same tier, so e2e is part of the gate rather than an opt-in extra.
#
# just resolves the tier, rather than a shell `if`, for two reasons: `just -n
# check` then prints the one command that will actually run, and a mistyped tier
# aborts instead of quietly buying the weaker tier.
check tier="affected": && (test-e2e tier) (budgets tier)
    {{ if tier == "all" { "bunx nx run-many" } else if tier == "affected" { "bunx nx affected --base=" + base } else { error("unknown tier '" + tier + "' — use 'affected' (the default) or 'all'") } }} -t lint typecheck test build {{ if os() == "linux" { "coverage" } else { "" } }}

# The full local gate, timed: the everyday gate plus the supply chain, run inside
# scripts/gate-time.sh, which records its wall clock to .gate-time.json and then checks
# `<name>-gate-time` (budgets.yaml, `host-variable`) against it — over its 30 minutes
# warns and still passes, a missing record or an invalid budgets file fails. No pre-push
# hook runs it: CI owns the gate, holding each job to its own `timeout-minutes`.
gate:
    @bash scripts/gate-time.sh just gate-body

gate-body: check supply-chain

# The supply-chain checks the CI `lint` job runs once, platform-independent: dependency
# licenses and advisories, the minimum supported Rust version, and unused Rust dependencies.
supply-chain:
    cargo deny --log-level error check
    RUSTFLAGS="-D warnings" cargo hack check --rust-version --workspace --all-targets --locked
    @out="$(cargo machete 2>&1)" || { printf '%s\n' "$out" >&2; echo "supply-chain: remove each unused dependency cargo machete lists above (or, if one is used in a way it cannot see, list it under [package.metadata.cargo-machete] ignored), then rerun just supply-chain" >&2; exit 1; }
    bun audit

# llmlint: ignore-block[external_service_suite_stays_out_of_the_affected_tier] The setup brief requires the install and staged-release journeys to run in the test-linux gate, which runs this recipe; they reach a registry only to fetch dependencies, as bootstrap does, and test no external service.
# What each CI test job runs on its platform: the tests, builds, e2e journeys and
# per-project budgets of the projects this change can reach. Formatting, linting and the
# supply chain run once, in the `lint` job, not again per platform. On Linux a Rust
# repository's `coverage` target merges each crate's cached LCOV report and enforces the floor
# (96 on the LCOV basis, references/languages/rust.md); other platforms measure no coverage.
# The explorer's budgets run on Linux alone too: they read telemetry its measured journeys
# record there and nowhere else (apps/explorer-e2e/playwright.config.ts). So does the component
# journeys' timed budget, whose history is Linux's.
ci-test:
    bunx nx affected --base={{base}} -t test build e2e budgets-host {{ if os() == "linux" { "budgets coverage" } else { "" } }}
    {{ if os() == "linux" { "" } else { "bunx nx affected --base=" + base + " --exclude=explorer-e2e,ui-e2e -t budgets" } }}
# llmlint: ignore-end[external_service_suite_stays_out_of_the_affected_tier]

# What each leg of a Rust repository's .github/workflows/rust-cache-warm.yml runs on a push to
# main: compile everything `ci-test` compiles on that platform and run nothing, so a pull request
# restores it. Each Rust project owns how, declaring `test-compile` as its `test` command compiling
# without running, under coverage instrumentation on Linux (references/languages/rust.md). A replayed task compiles nothing, so this never
# reads an Nx cache, and with no project declaring the target it refuses rather than warm nothing.
# No committed test: proving it means compiling every target uncached, which the warm workflow
# already does on each push to main, where a broken recipe fails that run.
ci-warm:
    @projects="$(bunx nx show projects --with-target test-compile 2>&1)" || { printf '%s\n' "$projects" >&2; echo "ci-warm: nx could not list the projects (above); fix the graph error it names, then rerun" >&2; exit 1; }; [ -n "$projects" ] || { echo "ci-warm: no project declares a test-compile target; add one beside each Rust project's test target (references/languages/rust.md)" >&2; exit 1; }
    bunx nx run-many --skip-nx-cache -t build test-compile coverage-build

# One phase of one release job (references/releasing.md): `just release <job> <phase>
# --tag <tag>`, where <job> is a build job of .github/workflows/release.yml (build-linux,
# build-linux-arm64, build-macos, build-windows) or `publish`, and <phase> is `build`,
# `publish`, `verify` or `available`. Each build job builds its platform's artifacts once,
# installs and runs those files, publishes them and verifies them from the registries.
# Positional, so a Windows path in `--root` or `--out` reaches the script as one argument
# with its backslashes, rather than re-split and unescaped by the recipe's shell.
[positional-arguments]
release job phase *args:
    @node scripts/release.mjs "$@"

# The test tier on its own, for iterating: the same `test` target the gate fans
# out over, scoped to the projects this change can reach. Each TypeScript project's
# `test` target holds its own coverage floor in its bunfig.toml; Rust coverage is held
# by the separate `coverage` target, which `check` and `ci-test` run on Linux.
test:
    bunx nx affected --base={{base}} -t test

# llmlint: ignore-block[external_service_suite_stays_out_of_the_affected_tier] The setup brief requires the install and staged-release journeys to run in the test-linux gate, which runs this recipe; they reach a registry only to fetch dependencies, as bootstrap does, and test no external service.
# Run the `e2e` targets — the browser and release journeys, which exercise the built
# artifacts the way users run them; the CLI journeys run under `test`, where coverage
# counts them. `check` runs this last, so e2e is gated on every change; run it alone while
# you iterate on that tier. Each e2e suite is a project of its own declaring an
# `e2e` target and depending only on what it tests, so the affected tier reaches
# it exactly when a change can (references/project-graph.md). Cover the primary
# happy path AND at least one meaningful failure/recovery path — not a smoke test.
test-e2e tier="affected":
    {{ if tier == "all" { "bunx nx run-many" } else if tier == "affected" { "bunx nx affected --base=" + base } else { error("unknown tier '" + tier + "' — use 'affected' (the default) or 'all'") } }} -t e2e
# llmlint: ignore-end[external_service_suite_stays_out_of_the_affected_tier]

# Lint (and type check) the projects this change can reach; fail on findings.
lint:
    bunx nx affected --base={{base}} -t lint typecheck

# Format the whole tree in place — formatting is not a "what changed" question,
# so this sweeps every project rather than the affected set.
format:
    bunx nx run-many -t format

# Upgrade dependencies, then re-run the full gate as the broader tier: an upgrade
# can reach any project, so the affected set would understate it.
upgrade:
    bun update
    cargo update
    @just check all

# Provision the dev toolchain for a session: ensure `just` (via uv, so a cloud
# session that ships the language runtime but not `just` can still run these
# recipes), verify the rest of the toolchain, then run setup-llmlint. Runs
# automatically via the Claude Code SessionStart hook; this is the manual entry
# point. Idempotent, no-ops in CI.
session-setup:
    ./scripts/session-setup.sh

# The repository-local llmlint (see the create-repo skill's references/llmlint.md).
# LLMLINT_ONEHARNESS_BIN keeps it on the `oneharness` it was installed with, which
# llmlint would otherwise trade for any `oneharness` found on PATH.
llmlint := justfile_directory() / ".tools/llmlint/bin/llmlint"
export LLMLINT_ONEHARNESS_BIN := justfile_directory() / ".tools/llmlint/bin/oneharness"

# Install/refresh the llmlint toolchain (oneharness + llmlint) into .tools/llmlint at
# the pinned release. Idempotent. Runs automatically via the SessionStart hook
# (through session-setup); this is the manual entry point for a plain terminal.
setup-llmlint:
    ./scripts/setup-llmlint.sh

# LLM-judge lint (llmlint) — the non-deterministic, harness-backed tier. Kept OUT
# of `check` on purpose: the gate stays deterministic and needs no model credential. Run it on
# demand locally over the configured set (or pass paths to narrow); config is the
# composed `llmlint.yml`. In a terminal run `just setup-llmlint` once first. See
# references/llmlint.md.
[positional-arguments]
lint-llm *paths:
    @[ -x {{quote(llmlint)}} ] || { echo "llmlint not installed at .tools/llmlint/bin/llmlint — run 'just setup-llmlint' (see references/llmlint.md)" >&2; exit 1; }
    {{quote(llmlint)}} "$@"

# Fast, deterministic llmlint gate — NO model calls, no harness credential. Runs
# every static check in one pass: config structure, `llmlint: ignore` directives
# name real rules, and edited versioned fragments bumped their `version:`. This is
# the cheap pre-flight CI runs before the model tier spends a harness call; run it
# locally before pushing a config edit. Pass `--diff-base origin/main` to scope the
# version-bump check to the branch's changes.
[positional-arguments]
lint-llm-validate *args:
    @[ -x {{quote(llmlint)}} ] || { echo "llmlint not installed at .tools/llmlint/bin/llmlint — run 'just setup-llmlint' (see references/llmlint.md)" >&2; exit 1; }
    {{quote(llmlint)}} validate "$@"

# llmlint scoped to the files this branch changed since it forked from main. A
# plain `--diff-base <ref>` uses three-dot/merge-base semantics (the `BASE...HEAD`
# fork-point range, not a diff against main's current tip), so no explicit
# `...HEAD` is needed. llmlint restricts the target set to the changed files
# (skipping empty diffs) and the judge to the changed lines, so a PR is judged on
# what it introduced. This is the blocking `llmlint` PR check; run it locally
# before pushing. BASE defaults to origin/main (fetch it first if your clone lacks
# it). Anything but a plain git ref or SHA is refused; every argument reaches llmlint
# positionally, never through the recipe's shell source.
[positional-arguments]
lint-llm-diff base="origin/main" *args:
    @[ -x {{quote(llmlint)}} ] || { echo "llmlint not installed at .tools/llmlint/bin/llmlint — run 'just setup-llmlint' (see references/llmlint.md)" >&2; exit 1; }
    @{{ if base =~ '^[A-Za-z0-9._/-]+$' { "" } else { error("--diff-base must be a plain git ref or SHA — letters, digits and . _ / - only; got: " + base) } }}base="$1"; shift; {{quote(llmlint)}} --diff --diff-base "$base" "$@"

# What ci.yml's `budgets` job prepares before its report, which runs every enforced
# budget a test job saved no result for: the JS workspace, and the build each such
# budget's command measures.
budget-report-prep: install-js
    @out="$(bunx nx run ui:build 2>&1)" || { printf '%s\n' "$out" >&2; echo "budget-report-prep: the ui build failed (above); fix it, then rerun just budget-report-prep" >&2; exit 1; }

# Record the telemetry the explorer's budgets read, where no journey has: a budget command in a
# checkout the `e2e` target never ran in, such as ci.yml's `budgets` job, runs it for itself.
explorer-telemetry: install-browser
    @out="$(bunx nx run explorer-e2e:e2e 2>&1)" || { printf '%s\n' "$out" >&2; echo "explorer-telemetry: the explorer's journeys failed (above); fix what they report, then rerun just explorer-telemetry" >&2; exit 1; }

# Record the telemetry the component library's timed budget reads, where its journeys have not
# run: that one journey alone, over a fresh build of the library.
summary-telemetry: install-browser
    @out="$(bunx nx run ui:build 2>&1 && cd packages/ui-e2e && bunx playwright test --config playwright.config.ts --project scale --no-deps 2>&1)" || { printf '%s\n' "$out" >&2; echo "summary-telemetry: the summaries' scale journey failed (above); fix what it reports, then rerun just summary-telemetry" >&2; exit 1; }

# The onebudgetspec budgets `check` runs at its tier: every domain's budget
# targets, then the root `budgets.yaml` (references/tools/onebudgetspec.md) —
# strictly, so it leaves out the `release-tail` budgets the release's `publish`
# job reports and the `host-variable` one `just gate` checks as a warning.
budgets tier="affected":
    {{ if tier == "all" { "bunx nx run-many" } else if tier == "affected" { "bunx nx affected --base=" + base } else { error("unknown tier '" + tier + "' — use 'affected' (the default) or 'all'") } }} -t budgets budgets-host
    [ ! -f budgets.yaml ] || bunx onebudgetspec check budgets.yaml --exclude-label release-tail --exclude-label host-variable
