# onebudgetspec-ui

Budget history and trends for [onebudgetspec](https://github.com/nickderobertis/onebudgetspec):
see across every repository which budgets got worse, by how much against their own noise, and
which commit most likely did it. Three pieces, each usable alone:

- **`onebudgetspec-ui serve`**, a dashboard and its read API in one binary.
- **The `onebudgetspec-ui` crate**, the same API as a router to mount in your own Rust server.
- **[`@onebudgetspec/ui`](packages/ui)**, the React components, over that API or exported files.

Every figure is onebudgetspec's own: the page, the API and `onebudgetspec history` give the same
documents for the same question.

## Run it for a set of repositories

```sh
cargo install onebudgetspec-ui     # or: pip install onebudgetspec-ui-cli
export GH_TOKEN="$(gh auth token)" # or GITHUB_TOKEN; needs actions: read and contents: read
onebudgetspec-ui serve github.com/owner/name github.com/owner/other
```

It prints the address it answers on, <http://127.0.0.1:8737> unless `--bind` names another.
GitHub is reached through [onevcs](https://github.com/nickderobertis/onevcs), which runs the
GitHub CLI: have `gh` installed, and a token that can read every repository named.

To name the repositories once, list them in `onebudgetspec.yaml` where you run it, or in the file
`--config` names, and give none on the command line. With neither, it shows the repository of the
working directory.

```yaml
repositories:
  - repository: github.com/owner/name
  - repository: github.com/owner/other
    base_ref: trunk # default: main
```

Every onebudgetspec setting works as it does there: a file, an `ONEBUDGETSPEC_` variable, or
`--set analysis.confidence=0.99`, the last one winning. Each repository is judged by the settings
its own saved results state unless a variable or `--set` says otherwise, and the page shows each
value and where it came from.

Pages answer from a cache that every onebudgetspec program on the host shares. Newer results are
looked for when a page opens, when you come back to it after ten minutes, and when you press
"Look for newer results"; never on a timer. A look that finds nothing new is not charged against
GitHub's request limit.

The server has no login of its own. It answers only this host by default; put your own
authentication in front before binding it to an address others can reach.

## What a repository has to provide

- **A budgets file**, as [onebudgetspec](https://github.com/nickderobertis/onebudgetspec#the-budgets-file)
  describes.
- **One CI job** that checks it on pull requests and on pushes to the base branch, and saves two
  artifacts: `budget-results`, each run's own results, and on the base branch
  `budget-history-rolling`, what `onebudgetspec history roll` writes: every base push since the
  last compact history, or a new compact history once enough have passed. The
  [GitHub action](https://github.com/nickderobertis/onebudgetspec-github-action#what-a-repository-has-to-provide)
  is such a job.

New base pushes then cost two requests, however many there were. A repository whose job saves
`budget-results` alone, or an earlier release's `budget-history`, is read too, at a few requests
more.

A repository whose history cannot be given whole, because more base pushes follow its last compact
history than `checkpoints.fold_limit` allows or because GitHub's listing stopped short, is shown as
unavailable with the reason, never as empty or partly filled. Its next saved compact history brings
it back.

### Why measure in CI

A budget is judged against its own noise: a change counts once it stands clear of how much the
figure usually moves. Every measurement on the same pinned runner keeps that noise small, so a real
regression shows within a few commits and is traced to one of them. Figures from laptops, or from
machines under changing load, are noisier; the same regression then takes longer to show, or never
does. CI also measures every commit, and a commit nobody measured can never be the one suspected.

With no CI, one quiet machine serves instead: run `onebudgetspec check --record --when-load-below N`
there and name its folder.

```yaml
repositories:
  - repository: github.com/owner/name
    measurements: { from: folder, path: /srv/budget-results }
```

## Mount the API in your own server

Add the crate without its default features, which only choose the binary's allocator:

```sh
cargo add onebudgetspec-ui --no-default-features
```

`BudgetApi::router` answers `/units`, `/list`, `/tree`, `/budget`, `/shifts`, `/change` and
`POST /refresh`, relative to wherever it is nested:

```rust
use axum::Router;
use onebudgetspec_ui::BudgetApi;

fn app() -> Result<Router, onebudgetspec_ui::ApiError> {
    // Settings come from this process's environment and working directory, as the binary's do;
    // `.config`, `.units`, `.cache` and `.provider` each replace one source of them.
    let budgets = BudgetApi::builder().build()?;
    Ok(Router::new().nest("/budgets/api", budgets.router()))
}
```

Each route's parameters and errors are in the
[crate's documentation](https://docs.rs/onebudgetspec-ui). The router adds no authentication: wrap
it in your server's own. In the browser, read it with
`createHttpSource({ baseUrl: "/budgets/api" })` from [`@onebudgetspec/ui`](packages/ui).

## Build a static site from an export

`onebudgetspec-ui export` writes the history as files, which the explorer reads with no server
behind it. It takes the repositories, settings and token `serve` does. In a checkout of this
repository, build the page, export beside it, and name the export's folder in the page:

```sh
pip install onebudgetspec-ui-cli # or: cargo install onebudgetspec-ui
just bootstrap
bunx nx run explorer:build
cp -r apps/explorer/dist site
export GH_TOKEN="$(gh auth token)"
onebudgetspec-ui export --refresh --out site/history github.com/owner/name github.com/owner/other
sed -i.bak 's|name="onebudgetspec-export" content=""|name="onebudgetspec-export" content="history/"|' site/index.html
```

Any static host can serve `site/`. The files are those `onebudgetspec history export` writes;
that command, which needs a provider program installed, can also add a pull request with
`--change github.com/owner/name:pull/12`. A static site is as new as its last export, so run this
on a schedule or after each push. It exits 1, with the reason, when a history cannot be read or
written, and 2 for a wrong argument.

Inside a page of your own, use `createStaticSource({ baseUrl: "/history" })` instead. Its budgets
can be grouped into your site's own pages and measures, with the worst pages of each measure and
one page's figures as cards: see
[units and dimensions](packages/ui#your-units-and-dimensions).

## Write a cache program

By default the cache is a directory on the host. To share one between machines, name a program in
`onebudgetspec.yaml`:

```yaml
cache: { command: [node, /opt/budget-cache.mjs, /mnt/shared/budget-cache] }
```

It is started once per request, reads one JSON object on standard input and writes one on standard
output. Keys and values mean nothing to it; values are base64.

| Request                                   | Answer                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `{"op":"get","key"}`                      | `{"value"}`, or `{}` when it holds none                                |
| `{"op":"put","key","value"}`              | `{}`                                                                   |
| `{"op":"claim","key","seconds","claim"?}` | `{"state":"granted","claim"}`, `{"state":"held"}` or `{"state":"unsupported"}` |
| `{"op":"release","key","claim"}`          | `{}`                                                                   |

A claim says one program is fetching what belongs under a key, so the others wait for it. A cache
may answer every claim with `unsupported`: every answer stays right, and two programs that want the
same result at the same moment may each fetch it. This is a whole one:

<!-- cache-program: crates/onebudgetspec-ui/tests/api.rs runs it -->

```js
// budget-cache.mjs DIRECTORY: a cache in DIRECTORY, with no claims.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
const { op, key, value } = JSON.parse(readFileSync(0, "utf8"));
const known = ["get", "put", "claim", "release"].includes(op) && typeof key === "string";
if (!directory || !known || (op === "put" && typeof value !== "string")) {
  process.stderr.write("budget-cache: give a DIRECTORY, and one cache request on standard input\n");
  process.exit(1);
}
mkdirSync(directory, { recursive: true });
const file = join(directory, createHash("sha256").update(key).digest("hex"));
// Windows refuses for a moment to replace a file another process is reading; try again.
const replace = (from, to) => {
  for (let tries = 1; ; tries += 1) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (tries === 100 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
};

let answer = {};
if (op === "get" && existsSync(file)) {
  answer = { value: readFileSync(file, "utf8") };
} else if (op === "put") {
  writeFileSync(`${file}.${process.pid}`, value);
  replace(`${file}.${process.pid}`, file); // whole or not at all
} else if (op === "claim") {
  answer = { state: "unsupported" };
}
process.stdout.write(JSON.stringify(answer));
```

onebudgetspec's own documentation has
[one that offers claims](https://github.com/nickderobertis/onebudgetspec#writing-a-cache-program).
In Rust, implement `onebudgetspec_core::history::cache::Cache`, where only `get` and `put` are
required, and pass it to `BudgetApi::builder().cache(...)`.

## Develop

`just bootstrap` sets up a clean clone and `just check` is the full gate; [AGENTS.md](AGENTS.md)
has the rest.
