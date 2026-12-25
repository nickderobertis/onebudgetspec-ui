//! The budget API over the fixture host every history test of this repository reads
//! (`packages/ui/test/fixtures/host`, written by onebudgetspec's own seeded generator), asked
//! the way each caller asks it: through its routes, through the router mounted under another
//! server's path, by calling the library, and by the released `onebudgetspec` command line over
//! the same cache. Nothing is mocked: the provider is the stand-in program the command line's
//! own journeys use, and the cache is the host cache in a temporary directory.

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use onebudgetspec_core::config::Sources;
use onebudgetspec_core::history::cache::{Cache, CacheError, ClaimState, HostCache, Mark, Program};
use onebudgetspec_core::history::provider::{
    CommitListing, CommitsQuery, Downloaded, EntriesQuery, Listing, ProgramProvider, Provider,
    ProviderError, Workspace,
};
use onebudgetspec_core::history::{
    ChangeQuery, ChangeRowsQuery, DEFAULT_RESULTS_ARTIFACT, ListQuery, Unit,
};
use onebudgetspec_core::{Direction, judge};
use onebudgetspec_ui::{BudgetApi, ErrorCode};
use serde_json::{Value, json};
use tower::ServiceExt;

const SITE: &str = "example.test/acme/site";
const SHOP: &str = "example.test/acme/shop";
const UNTIL: &str = "2026-01-09T06:00:00Z";
const PULL_HEAD: &str = "1212121212121212121212121212121212121212";
/// The site's newest base commit held, which a landed change is asked about by.
const LANDED: &str = "c10dd77ba61b5f6d6ccef5b26ba2af35e3257127";

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A fresh copy of the fixture host and an empty host cache, configured as the command line's
/// journeys configure them.
struct Fixture {
    root: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self::with_settings("")
    }

    fn with_settings(extra: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        copy(
            &workspace().join("packages/ui/test/fixtures/host"),
            &root.path().join("host"),
        );
        for name in ["cache", "home", "xdg"] {
            std::fs::create_dir_all(root.path().join(name)).unwrap();
        }
        let settings = format!(
            "provider: {}\ncache: {{from: host}}\nrepositories:\n  - repository: {SITE}\n  - repository: {SHOP}\n{extra}",
            json!(provider_command(root.path()))
        );
        std::fs::write(root.path().join("onebudgetspec.yaml"), settings).unwrap();
        Self { root }
    }

    /// The fixture's provider, for a test to wrap.
    fn provider(&self) -> ProgramProvider {
        ProgramProvider::new(Program::new(provider_command(self.root.path())).unwrap())
    }

    fn environment(&self) -> Vec<(String, String)> {
        let path = |name: &str| self.root.path().join(name).display().to_string();
        vec![
            ("ONEBUDGETSPEC_CACHE_DIR".into(), path("cache")),
            ("HOME".into(), path("home")),
            ("XDG_CONFIG_HOME".into(), path("xdg")),
            ("APPDATA".into(), path("xdg")),
            ("LOCALAPPDATA".into(), path("home")),
        ]
    }

    fn sources(&self, sets: &[&str]) -> Sources {
        let mut sources = Sources::new(self.root.path());
        sources.environment = self.environment();
        sources.sets = sets.iter().map(|set| (*set).to_owned()).collect();
        sources
    }

    fn api(&self) -> BudgetApi {
        BudgetApi::builder()
            .config(self.sources(&[]))
            .build()
            .unwrap()
    }

    /// Move the site's host to `later`, a later state of it the fixture holds.
    fn advance(&self, later: &str) {
        std::fs::write(
            self.root.path().join("host/repositories.json"),
            json!({SITE: later, SHOP: "shop"}).to_string(),
        )
        .unwrap();
    }

    /// List two base pushes after the site's newest compact file, each saved as its results
    /// alone, as pushes between two checkpoints are.
    fn push_twice_without_a_checkpoint(&self) {
        let site = self.root.path().join("host/site");
        let read = |path: PathBuf| -> Vec<Value> {
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
        };
        let commits = self.root.path().join("host/later-2/commits.json");
        let listed = site.join("artifacts/budget-results.json");
        let mut results = read(listed.clone());
        for commit in read(commits.clone())[..2].iter().rev() {
            let sha = commit["sha"].as_str().unwrap();
            results.insert(
                0,
                json!({
                    "key": format!("results-{sha}"),
                    "ref": "main",
                    "head_sha": sha,
                    "created_at": commit["committed_at"],
                }),
            );
        }
        std::fs::copy(commits, site.join("commits.json")).unwrap();
        std::fs::write(listed, json!(results).to_string()).unwrap();
    }

    /// Save the site's newest base push as its rolling entry, written by the released
    /// `onebudgetspec history roll` as a base push's own job writes it.
    fn roll_the_newest_push(&self) {
        let site = self.root.path().join("host/site");
        let read = |name: &str| -> Value {
            serde_json::from_slice(&std::fs::read(site.join(name)).unwrap()).unwrap()
        };
        let newest = read("commits.json")[0].clone();
        let sha = newest["sha"].as_str().unwrap();
        // The push's own run: the saved change's, had it been measured on the base commit.
        let mut run = read("files/results-pull-12/budget-run.json");
        run["head_sha"] = newest["sha"].clone();
        run["run_id"] = json!("base-run");
        let own = self.root.path().join("own-run.json");
        std::fs::write(&own, run.to_string()).unwrap();
        let entry = site.join("files/rolling-newest");
        // Its own cache: a push runs in CI, not beside the reader.
        let cache = self.root.path().join("ci-cache").display().to_string();
        let output = Command::new(onebudgetspec())
            .args(["history", "roll", "--unit", SITE, "--run"])
            .arg(&own)
            .arg("--out")
            .arg(&entry)
            .current_dir(self.root.path())
            .envs(self.environment())
            .env("ONEBUDGETSPEC_CACHE_DIR", cache)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "history roll: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        std::fs::write(
            site.join("artifacts/budget-history-rolling.json"),
            json!([{
                "key": "rolling-newest", "ref": "main", "head_sha": sha,
                "created_at": newest["committed_at"],
            }])
            .to_string(),
        )
        .unwrap();
    }

    /// Save another result of the change `feature/twelve`, on the head `head`.
    fn save_a_result_of_the_change(&self, head: &str) {
        let site = self.root.path().join("host/site");
        let listed = site.join("artifacts/budget-results.json");
        let mut results: Vec<Value> =
            serde_json::from_slice(&std::fs::read(&listed).unwrap()).unwrap();
        results.insert(
            0,
            json!({
                "key": "results-again", "ref": "feature/twelve", "head_sha": head,
                "created_at": "2026-01-09T08:00:00Z",
            }),
        );
        std::fs::write(listed, json!(results).to_string()).unwrap();
        let saved = site.join("files/results-pull-12/budget-run.json");
        let mut run: Value = serde_json::from_slice(&std::fs::read(saved).unwrap()).unwrap();
        run["head_sha"] = json!(head);
        let files = site.join("files/results-again");
        std::fs::create_dir_all(&files).unwrap();
        std::fs::write(files.join("budget-run.json"), run.to_string()).unwrap();
    }

    /// Have the saved change measure `actual` for the higher-is-better budget `id`, still
    /// within its limit.
    fn measure_on_the_change(&self, id: &str, actual: f64) {
        let saved = self
            .root
            .path()
            .join("host/site/files/results-pull-12/budget-run.json");
        let mut run: Value = serde_json::from_slice(&std::fs::read(&saved).unwrap()).unwrap();
        let result = run["results"]["results"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|result| result["id"] == id)
            .unwrap();
        let threshold = result["threshold"].as_f64().unwrap();
        let (verdict, headroom, percent) = judge(Direction::Min, threshold, actual);
        result["actual"] = json!(actual);
        result["verdict"] = json!(verdict);
        result["headroom"] = json!(headroom);
        result["headroom_percent"] = json!(percent);
        std::fs::write(saved, run.to_string()).unwrap();
    }

    /// What the provider was asked so far, each request as its `op` and artifact or key.
    fn asked(&self) -> Vec<String> {
        std::fs::read_to_string(self.root.path().join("host/requests.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter_map(|line| {
                let what = [&line["artifact"], &line["key"]];
                let what = what.into_iter().find_map(Value::as_str).unwrap_or_default();
                Some(format!("{} {what}", line["op"].as_str()?))
            })
            .collect()
    }

    /// The released command line's JSON answer to `args`, over this fixture's cache.
    fn cli(&self, args: &[&str]) -> Value {
        let (code, answer, stderr) = self.cli_ending(args);
        assert_eq!(code, 0, "onebudgetspec {args:?}: {stderr}");
        answer
    }

    /// The command line's exit status, JSON answer and standard error for `args`.
    fn cli_ending(&self, args: &[&str]) -> (i32, Value, String) {
        let mut command = Command::new(onebudgetspec());
        command
            .args(args)
            .arg("--json")
            .current_dir(self.root.path())
            .env_remove("ONEBUDGETSPEC_CONFIG");
        for (name, value) in self.environment() {
            command.env(name, value);
        }
        let output = command.output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        let answer = serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|error| panic!("onebudgetspec {args:?}: {error}: {stderr}"));
        (output.status.code().unwrap(), answer, stderr)
    }
}

/// The stand-in provider's command line over the host in `root`.
fn provider_command(root: &Path) -> Vec<String> {
    // llmlint: ignore[shared_internals_are_a_project_not_a_reach_in] A fixture, not implementation: this project's inputs name it, so a change to it selects these tests, and an edge on `ui` would run them on every component's change.
    let provider = workspace().join("packages/ui/test/fixtures/provider.mjs");
    let paths = [provider, root.join("host")].map(|path| path.display().to_string());
    std::iter::once("node".to_owned()).chain(paths).collect()
}

fn copy(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

/// The released `onebudgetspec` the workspace installed, found by its own launcher.
fn onebudgetspec() -> PathBuf {
    let launcher = workspace().join("node_modules/@onebudgetspec/cli/lib/launcher.js");
    let script = format!(
        "const l=require({launcher:?});const r=require('module').createRequire(require.resolve({package:?}));const f=l.locate(process.platform,process.arch,r.resolve);if(!f.binary){{console.error(f.message);process.exit(1)}}process.stdout.write(f.binary)",
        launcher = launcher.display().to_string(),
        package = workspace()
            .join("node_modules/@onebudgetspec/cli/package.json")
            .display()
            .to_string(),
    );
    let found = Command::new("node").args(["-e", &script]).output().unwrap();
    assert!(
        found.status.success(),
        "the released onebudgetspec is not installed; run `just bootstrap`: {}",
        String::from_utf8_lossy(&found.stderr)
    );
    PathBuf::from(String::from_utf8(found.stdout).unwrap())
}

/// `uri` asked of `router`: its status and JSON body.
async fn ask(router: &Router, method: &str, uri: &str, body: &str) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::from(body.to_owned()))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        panic!(
            "{uri} answered {status} with no JSON: {}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, value)
}

async fn get(router: &Router, uri: &str) -> Value {
    let (status, body) = ask(router, "GET", uri, "").await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    body
}

/// Whether two documents say the same: equal but for the last bits of a figure, which a
/// binary built with other optimisations may round otherwise.
fn same(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => {
            let (left, right) = (left.as_f64().unwrap(), right.as_f64().unwrap());
            (left - right).abs() <= 1e-9 * left.abs().max(right.abs()).max(1.0)
        }
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len() && left.iter().zip(right).all(|(l, r)| same(l, r))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .all(|(key, value)| right.get(key).is_some_and(|other| same(value, other)))
        }
        _ => left == right,
    }
}

#[track_caller]
fn assert_same(left: &Value, right: &Value, what: &str) {
    assert!(same(left, right), "{what}: {left}\n!=\n{right}");
}

/// `document` without when it was answered, which differs between any two answers.
fn settled(mut document: Value) -> Value {
    if let Some(object) = document.as_object_mut() {
        object.remove("observed_at");
    }
    document
}

/// Each question as a route asks it and as the command line does, in the window from
/// 2025-12-20 to [`UNTIL`] for every route that takes one.
fn questions() -> Vec<(String, String)> {
    let site = SITE.replace('/', "%2F");
    let shop = SHOP.replace('/', "%2F");
    let windowed = [
        ("list?", String::new()),
        (
            &format!("list?unit={site}&search=ms&") as &str,
            format!(" --unit {SITE} --search ms"),
        ),
        (
            &format!("list?unit={site}&label=lab&label=size&"),
            format!(" --unit {SITE} --label lab --label size"),
        ),
        (
            "list?label=lab&search=lcp&state=worse&state=better&sort=name&limit=2&",
            " --label lab --search lcp --state worse --state better --sort name --limit 2".into(),
        ),
        (
            "list?path=pages%2Fblog&cursor=2&limit=3&",
            " --path pages/blog --cursor 2 --limit 3".into(),
        ),
        (&format!("tree?unit={site}&"), format!(" --unit {SITE}")),
        (
            &format!("tree?unit={site}&path=pages&search=ms&"),
            format!(" --unit {SITE} --path pages --search ms"),
        ),
        (
            &format!("tree?unit={site}&path=pages&label=lab&search=t&"),
            format!(" --unit {SITE} --path pages --label lab --search t"),
        ),
        (
            &format!("budget?unit={site}&file=pages%2Fhome%2Fbudgets.yaml&id=lcp-ms&"),
            format!(" --unit {SITE} --file pages/home/budgets.yaml lcp-ms"),
        ),
        (
            &format!("shifts?unit={site}&unit={shop}&"),
            format!(" --unit {SITE} --unit {SHOP}"),
        ),
    ]
    .map(|(route, flags)| (route.to_owned(), flags));
    let mut questions: Vec<(String, String)> = windowed
        .into_iter()
        .map(|(route, flags)| {
            let verb = route.split('?').next().unwrap_or_default().to_owned();
            (
                format!("{route}since=2025-12-20&until={UNTIL}"),
                format!("history {verb}{flags} --since 2025-12-20 --until {UNTIL}"),
            )
        })
        .collect();
    questions.push((
        format!("change?unit={site}&ref=pull%2F11&commit={LANDED}&state=worse&limit=3"),
        format!("history change --unit {SITE} --commit {LANDED} --state worse --limit 3 pull/11"),
    ));
    questions.push((
        format!("change?unit={site}&ref=pull%2F12&head={PULL_HEAD}&search=ms&sort=name"),
        format!("history change --unit {SITE} --head {PULL_HEAD} --search ms --sort name pull/12"),
    ));
    questions
}

/// Each route, the router mounted under another server's path and the command line give the
/// same document for the same question and window.
#[tokio::test(flavor = "multi_thread")]
async fn every_route_mounted_or_not_answers_as_the_command_line_does() {
    let fixture = Fixture::new();
    let api = fixture.api();
    let router = api.router();
    let mounted = Router::new().nest("/tools/budgets/api", api.router());
    // The first question about each unit fetches it once; every later one reads the cache.
    api.refresh(&[]).await.unwrap();
    let site = SITE.replace('/', "%2F");
    for (route, args) in questions() {
        let args: Vec<&str> = args.split(' ').collect();
        let expected = settled(fixture.cli(&args));
        let answer = settled(get(&router, &format!("/{route}")).await);
        assert_same(&answer, &expected, &format!("/{route}"));
        let through = settled(get(&mounted, &format!("/tools/budgets/api/{route}")).await);
        assert_eq!(through, answer, "mounted /{route}");
    }
    // `/units` is the list with no rows: every unit and its totals.
    let mut expected = settled(fixture.cli(&["history", "list", "--limit", "1", "--until", UNTIL]));
    expected["rows"] = json!([]);
    expected.as_object_mut().unwrap().remove("next_cursor");
    let units = settled(get(&router, &format!("/units?until={UNTIL}")).await);
    assert_same(&units, &expected, "/units");
    // The library answers what the route does, without HTTP.
    let mut change = ChangeRowsQuery::new(SITE, ChangeQuery::new("pull/12").head(PULL_HEAD));
    change.search = Some("ms".into());
    let direct = serde_json::to_value(api.change(change).await.unwrap()).unwrap();
    assert_eq!(
        settled(direct),
        settled(
            get(
                &router,
                &format!("/change?unit={site}&ref=pull%2F12&head={PULL_HEAD}&search=ms")
            )
            .await
        )
    );
}

/// A change worsening a lower-is-better and a higher-is-better budget places both on the worse
/// side of their baselines: `/change` answers a positive `position` whatever the direction.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_places_a_worse_budget_of_either_direction_past_its_baseline() {
    let fixture = Fixture::new();
    // The saved change already slows `tbt-ms`; it now draws fewer frames too.
    fixture.measure_on_the_change("frame-rate", 45.0);
    let router = fixture.api().router();
    let site = SITE.replace('/', "%2F");
    let route = format!("/change?unit={site}&ref=pull%2F12&head={PULL_HEAD}&state=worse");
    let change = get(&router, &route).await;
    for (id, direction) in [("tbt-ms", "max"), ("frame-rate", "min")] {
        let row = change["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap_or_else(|| panic!("{id} is not worse: {change}"));
        assert_eq!(row["direction"], direction, "{row}");
        assert!(row["position"].as_f64().unwrap() > 1.0, "{row}");
    }
}

/// An unknown unit, a bad cursor and a malformed query each give the documented error.
#[tokio::test(flavor = "multi_thread")]
async fn refused_questions_give_the_documented_error() {
    let fixture = Fixture::new();
    let router = fixture.api().router();
    let site = SITE.replace('/', "%2F");
    let refused = [
        ("GET", "/list?unit=someone%2Felse", "", 404, "unknown_unit"),
        ("GET", "/tree?unit=someone%2Felse", "", 404, "unknown_unit"),
        (
            "POST",
            "/refresh",
            r#"{"units": ["someone/else"]}"#,
            404,
            "unknown_unit",
        ),
        ("GET", "/list?cursor=page-two", "", 400, "bad_cursor"),
        (
            "GET",
            &format!("/list?cursor=9999&until={UNTIL}"),
            "",
            400,
            "bad_cursor",
        ),
        ("GET", "/list?colour=red", "", 400, "bad_query"),
        ("GET", "/list?sort=size", "", 400, "bad_query"),
        ("GET", "/list?sort=name&sort=change", "", 400, "bad_query"),
        ("GET", "/list?state=wonderful", "", 400, "bad_query"),
        ("GET", "/list?limit=0", "", 400, "bad_query"),
        ("GET", "/list?since=yesterday", "", 400, "bad_query"),
        (
            "GET",
            "/list?since=2026-01-09&until=2026-01-01",
            "",
            400,
            "bad_query",
        ),
        ("GET", "/tree", "", 400, "bad_query"),
        ("GET", "/tree?unit=a&colour=red", "", 400, "bad_query"),
        ("GET", "/budget?colour=red", "", 400, "bad_query"),
        ("GET", "/change?colour=red", "", 400, "bad_query"),
        ("GET", "/units?colour=red", "", 400, "bad_query"),
        ("GET", "/shifts?colour=red", "", 400, "bad_query"),
        ("GET", &format!("/budget?unit={site}"), "", 400, "bad_query"),
        ("GET", &format!("/change?unit={site}"), "", 400, "bad_query"),
        ("POST", "/refresh", "[1, 2]", 400, "bad_query"),
        ("POST", "/refresh?units=all", "", 400, "bad_query"),
        (
            "GET",
            &format!("/budget?unit={site}&id=no-such-budget&until={UNTIL}"),
            "",
            404,
            "not_found",
        ),
        ("GET", "/everything", "", 404, "no_route"),
        ("GET", "/refresh", "", 405, "no_route"),
        ("POST", "/list", "", 405, "no_route"),
    ];
    for (method, uri, body, status, code) in refused {
        let (answered, document) = ask(&router, method, uri, body).await;
        assert_eq!(answered.as_u16(), status, "{method} {uri}: {document}");
        assert_eq!(
            document["error"]["code"], code,
            "{method} {uri}: {document}"
        );
        assert!(
            document["error"]["message"]
                .as_str()
                .is_some_and(|message| !message.is_empty()),
            "{method} {uri}: {document}"
        );
    }
}

/// A unit with more base pushes after its newest checkpoint than the settings fold is
/// unavailable, by the reason the command line gives, in every document and refused by
/// `/budget`; the other unit is answered as ever.
#[tokio::test(flavor = "multi_thread")]
async fn a_history_past_the_fold_limit_is_unavailable_as_the_command_line_says() {
    let fixture = Fixture::with_settings("checkpoints: {every: 1, fold_limit: 1}\n");
    fixture.push_twice_without_a_checkpoint();
    let api = fixture.api();
    let router = api.router();
    api.refresh(&[]).await.unwrap();
    let site = SITE.replace('/', "%2F");

    let list = get(&router, &format!("/list?until={UNTIL}")).await;
    let past = &list["units"][0]["past_fold_limit"];
    assert_eq!(
        (&past["after_checkpoint"], &past["fold_limit"]),
        (&json!(2), &json!(1)),
        "{}",
        list["units"][0]
    );
    assert_eq!(list["units"][0]["totals"]["budgets"], 0);
    assert!(list["units"][1].get("past_fold_limit").is_none());
    let answered: BTreeSet<&str> = list["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["unit"].as_str())
        .collect();
    assert_eq!(answered, BTreeSet::from([SHOP]));
    for (route, args) in [
        ("list?".to_owned(), "history list".to_owned()),
        (
            format!("tree?unit={site}&"),
            format!("history tree --unit {SITE}"),
        ),
        ("shifts?".to_owned(), "history shifts".to_owned()),
    ] {
        let args = format!("{args} --until {UNTIL}");
        let args: Vec<&str> = args.split(' ').collect();
        let answer = settled(get(&router, &format!("/{route}until={UNTIL}")).await);
        assert_same(&answer, &settled(fixture.cli(&args)), &route);
        assert!(answer.to_string().contains("past_fold_limit"), "{answer}");
    }

    let asked = format!("/budget?unit={site}&file=pages%2Fhome%2Fbudgets.yaml&id=lcp-ms");
    let (status, refused) = ask(&router, "GET", &asked, "").await;
    let (code, said, _) = fixture.cli_ending(&[
        "history",
        "budget",
        "--unit",
        SITE,
        "--file",
        "pages/home/budgets.yaml",
        "lcp-ms",
    ]);
    assert_eq!((status.as_u16(), code), (503, 2), "{refused}");
    assert_eq!(refused["error"]["code"], "history_unavailable");
    assert_eq!(refused["error"]["message"], said["reason"]);
}

/// The fixture's provider, its listing of the results artifact stopped short of one base push.
struct CutShort(ProgramProvider);

impl Provider for CutShort {
    fn workspace(&self, directory: &Path) -> Result<Workspace, ProviderError> {
        self.0.workspace(directory)
    }

    fn entries(&self, query: &EntriesQuery) -> Result<Listing, ProviderError> {
        let whole = self.0.entries(query)?;
        if query.artifact != DEFAULT_RESULTS_ARTIFACT {
            return Ok(whole);
        }
        let reached = whole.entries.into_iter().skip(1).collect();
        Ok(Listing::new(reached, false, None, whole.cost))
    }

    fn entry(&self, unit: &str, key: &str, output: &Path) -> Result<Downloaded, ProviderError> {
        self.0.entry(unit, key, output)
    }

    fn commits(&self, query: &CommitsQuery) -> Result<CommitListing, ProviderError> {
        self.0.commits(query)
    }
}

/// A unit whose listing of base pushes stopped short is unavailable for that reason, in the
/// list and in a change judged against it, and never answered from the part listed.
#[tokio::test(flavor = "multi_thread")]
async fn a_history_whose_listing_stopped_short_is_unavailable() {
    let fixture = Fixture::new();
    fixture.push_twice_without_a_checkpoint();
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .provider(CutShort(fixture.provider()))
        .build()
        .unwrap();
    let router = api.router();
    let site = SITE.replace('/', "%2F");
    let list = get(&router, &format!("/list?unit={site}&until={UNTIL}")).await;
    assert!(
        list["units"][0]["listing_incomplete"].is_object(),
        "{}",
        list["units"][0]
    );
    assert_eq!(list["rows"], json!([]));
    let change = get(
        &router,
        &format!("/change?unit={site}&ref=pull%2F12&head={PULL_HEAD}"),
    )
    .await;
    assert_eq!(change["state"], "unavailable", "{change}");
    assert!(change["listing_incomplete"].is_object(), "{change}");
    assert_eq!(change["rows"], json!([]));
}

/// A refresh sends nothing remote within the quiet time of the last, and says which units a
/// look found newer results for.
#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_reports_what_changed_and_keeps_quiet_after_a_look() {
    let fixture = Fixture::new();
    let api = fixture.api();
    let first = api.refresh(&[]).await.unwrap();
    assert!(first.requests > 0, "{first:?}");
    let again = api.refresh(&[SITE.to_owned()]).await.unwrap();
    assert_eq!(
        (again.requests, again.charged, again.changed.len()),
        (0, 0, 0)
    );

    let eager = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    let unchanged = eager.refresh(&[SITE.to_owned()]).await.unwrap();
    assert!(unchanged.changed.is_empty(), "{unchanged:?}");
    let unchanged = eager.refresh(&[SITE.to_owned()]).await.unwrap();
    assert!(unchanged.changed.is_empty(), "{unchanged:?}");
    fixture.advance("later-1");
    let found = eager
        .refresh(&[SITE.to_owned(), SHOP.to_owned()])
        .await
        .unwrap();
    assert_eq!(found.changed, vec![SITE.to_owned()], "{found:?}");

    let router = eager.router();
    let (status, body) = ask(&router, "POST", "/refresh", "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["changed"], json!([]), "{body}");
}

/// A repository whose base pushes save rolling entries is read from one listing, which holds no
/// change's result: once a change of it is asked about, a refresh lists those too, so a result
/// saved since is found by the refresh and the question itself asks for nothing but it.
#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_looks_for_the_results_of_a_change_beside_a_rolling_history() {
    let fixture = Fixture::new();
    fixture.roll_the_newest_push();
    let before = fixture.asked().len();
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    let router = api.router();
    let site = [SITE.to_owned()];
    let since = |mark: usize| fixture.asked().split_off(mark);
    api.refresh(&site).await.unwrap();
    assert_eq!(
        since(before),
        ["entries budget-history-rolling", "entry rolling-newest"]
    );

    // Neither a refused question nor one about the base branch names a change to look for.
    let of_site = format!("/change?unit={}", SITE.replace('/', "%2F"));
    let (status, _) = ask(&router, "GET", &format!("{of_site}&ref=%20"), "").await;
    assert!(status.is_client_error(), "{status}");
    get(&router, &format!("{of_site}&ref=main")).await;
    let mark = fixture.asked().len();
    api.refresh(&site).await.unwrap();
    assert_eq!(since(mark), ["entries budget-history-rolling"]);

    let asked = format!("{of_site}&ref=feature%2Ftwelve");
    let change = get(&router, &asked).await;
    assert_eq!(change["head"], PULL_HEAD, "{change}");

    // Nothing new: the refresh looks at both listings, and the question after it at none.
    let mark = fixture.asked().len();
    let looked = api.refresh(&site).await.unwrap();
    assert_eq!((looked.changed.len(), looked.charged), (0, 0), "{looked:?}");
    let both = ["entries budget-history-rolling", "entries budget-results"];
    assert_eq!(since(mark), both);
    get(&router, &asked).await;
    assert_eq!(since(mark), both);

    let again = "3434343434343434343434343434343434343434";
    fixture.save_a_result_of_the_change(again);
    let held = get(&router, &asked).await;
    assert_eq!(held["head"], PULL_HEAD, "{held}");
    assert_eq!(since(mark), both);
    let looked = api.refresh(&site).await.unwrap();
    assert_eq!(looked.changed, site, "{looked:?}");
    let change = get(&router, &asked).await;
    assert_eq!(change["head"], again, "{change}");
}

/// The fixture's provider, refusing to list the results artifact while `refusing`.
struct ResultsRefused {
    provider: ProgramProvider,
    refusing: Arc<AtomicBool>,
}

impl Provider for ResultsRefused {
    fn workspace(&self, directory: &Path) -> Result<Workspace, ProviderError> {
        self.provider.workspace(directory)
    }

    fn entries(&self, query: &EntriesQuery) -> Result<Listing, ProviderError> {
        if query.artifact == DEFAULT_RESULTS_ARTIFACT && self.refusing.load(Ordering::SeqCst) {
            return Err(ProviderError::new("the host refused the results"));
        }
        self.provider.entries(query)
    }

    fn entry(&self, unit: &str, key: &str, output: &Path) -> Result<Downloaded, ProviderError> {
        self.provider.entry(unit, key, output)
    }

    fn commits(&self, query: &CommitsQuery) -> Result<CommitListing, ProviderError> {
        self.provider.commits(query)
    }
}

/// A refresh that finds newer base results and then cannot list a change's says why it failed,
/// and the next one that can says the repository changed, though it finds nothing newer itself.
#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_that_could_not_list_a_changes_results_says_what_changed_once_it_can() {
    let fixture = Fixture::new();
    fixture.roll_the_newest_push();
    let host = fixture.root.path().join("host");
    let refusing = Arc::new(AtomicBool::new(false));
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .provider(ResultsRefused {
            provider: fixture.provider(),
            refusing: Arc::clone(&refusing),
        })
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    let router = api.router();
    let asked = format!(
        "/change?unit={}&ref=feature%2Ftwelve",
        SITE.replace('/', "%2F")
    );
    get(&router, &asked).await;

    // The same push measured again: a newer rolling entry.
    let listed = host.join("site/artifacts/budget-history-rolling.json");
    let files = host.join("site/files");
    copy(&files.join("rolling-newest"), &files.join("rolling-again"));
    let entries = std::fs::read_to_string(&listed).unwrap();
    std::fs::write(&listed, entries.replace("rolling-newest", "rolling-again")).unwrap();
    refusing.store(true, Ordering::SeqCst);
    let only_site = json!({"units": [SITE]}).to_string();
    // The second finds nothing newer itself, and what the first found is still to be said.
    for _ in 0..2 {
        let (status, failed) = ask(&router, "POST", "/refresh", &only_site).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{failed}");
        let said = failed["error"]["message"].as_str().unwrap();
        assert!(said.contains("the host refused the results"), "{failed}");
    }

    refusing.store(false, Ordering::SeqCst);
    let site = [SITE.to_owned()];
    let looked = api.refresh(&site).await.unwrap();
    assert_eq!((looked.charged, looked.changed), (0, site.to_vec()));
    let again = api.refresh(&site).await.unwrap();
    assert_eq!(again.changed, Vec::<String>::new());

    // A look that fails the same way with nothing newer found leaves nothing to say.
    refusing.store(true, Ordering::SeqCst);
    let (status, failed) = ask(&router, "POST", "/refresh", &only_site).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{failed}");
    refusing.store(false, Ordering::SeqCst);
    let after = api.refresh(&site).await.unwrap();
    assert_eq!(after.changed, Vec::<String>::new());
    let change = get(&router, &asked).await;
    assert_eq!(change["head"], PULL_HEAD, "{change}");
}

/// A repository measured on one quiet host: a refresh says it changed once `check --record` has
/// added a run to its folder, and not when nothing was added.
#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_of_a_folders_repository_finds_each_recorded_run_once() {
    let fixture = Fixture::new();
    let folder = fixture.root.path().join("recorded");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(
        fixture.root.path().join("budgets.yaml"),
        "schema_version: 1\nbudgets:\n  - {id: files, description: Files, measure: elapsed, \
         command: [node, --version], unit: seconds, direction: max, threshold: 60}\n",
    )
    .unwrap();
    let repositories = format!(
        "repositories={}",
        json!([{"repository": SITE, "measurements": {"from": "folder", "path": folder}}])
    );
    let commits: Vec<Value> = serde_json::from_slice(
        &std::fs::read(fixture.root.path().join("host/site/commits.json")).unwrap(),
    )
    .unwrap();
    let record = |at: usize| {
        std::fs::write(
            fixture.root.path().join("host/workspace.json"),
            json!({"clean": true, "head_ref": "main", "head_sha": commits[at]["sha"], "repository": SITE})
                .to_string(),
        )
        .unwrap();
        fixture.cli(&["check", "budgets.yaml", "--record", "--set", &repositories]);
    };
    record(1);
    let api = BudgetApi::builder()
        .config(fixture.sources(&[&repositories]))
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    api.refresh(&[]).await.unwrap();
    assert_eq!(
        api.refresh(&[]).await.unwrap().changed,
        Vec::<String>::new()
    );
    record(0);
    assert_eq!(api.refresh(&[]).await.unwrap().changed, [SITE]);
    assert_eq!(
        api.refresh(&[]).await.unwrap().changed,
        Vec::<String>::new()
    );
    let list = get(&api.router(), "/list").await;
    assert_eq!(list["units"][0]["runs"], 2, "{}", list["units"][0]);
}

/// The README's cache program, written into `directory` as it stands there.
fn readme_cache_program(directory: &Path) -> PathBuf {
    // Git checks text out with CRLF line ends on Windows.
    let readme = std::fs::read_to_string(workspace().join("README.md"))
        .unwrap()
        .replace("\r\n", "\n");
    let (_, after) = readme.split_once("<!-- cache-program").unwrap();
    let (_, program) = after.split_once("```js\n").unwrap();
    let (program, _) = program.split_once("\n```").unwrap();
    let script = directory.join("budget-cache.mjs");
    std::fs::write(&script, program).unwrap();
    script
}

/// The README's cache program offers no claims, every answer is the one the host cache gives,
/// and what one program stored the next reads with no request.
#[tokio::test(flavor = "multi_thread")]
async fn the_readme_cache_program_serves_every_answer_without_claims() {
    let fixture = Fixture::new();
    let script = readme_cache_program(fixture.root.path());
    let shared = fixture.root.path().join("shared");
    let cache = format!("cache={}", json!({"command": ["node", script, shared]}));
    let build = || {
        BudgetApi::builder()
            .config(fixture.sources(&[&cache]))
            .build()
            .unwrap()
    };
    let list = format!("/list?until={UNTIL}");
    let first = build();
    assert!(first.refresh(&[]).await.unwrap().requests > 0);
    let answer = settled(get(&first.router(), &list).await);
    assert!(!answer["rows"].as_array().unwrap().is_empty(), "{answer}");
    // The two caches looked at different moments, so each unit's `refreshed_at` differs.
    let expected = settled(get(&fixture.api().router(), &list).await);
    for part in ["totals", "rows"] {
        assert_same(&answer[part], &expected[part], part);
    }

    let asked = || std::fs::read_to_string(fixture.root.path().join("host/requests.jsonl"));
    let before = asked().unwrap();
    let second = settled(get(&build().router(), &list).await);
    assert_same(&second, &answer, &list);
    assert_eq!(asked().unwrap(), before, "the second program asked again");
}

/// A value another process is reading when a newer one is put, which Windows refuses to replace
/// until the reader lets go: the README's cache program still stores the newer one.
#[test]
fn the_readme_cache_program_replaces_a_value_being_read() {
    let root = tempfile::tempdir().unwrap();
    let script = readme_cache_program(root.path());
    let shared = root.path().join("shared");
    let ask = |request: Value| {
        let mut child = Command::new("node")
            .args([&script, &shared])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(request.to_string().as_bytes()).unwrap();
        child
    };
    let answer = |child: Child| -> Value {
        let output = child.wait_with_output().unwrap();
        let said = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{said}");
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let held = || -> Vec<PathBuf> {
        let entries = std::fs::read_dir(&shared).unwrap();
        entries.map(|entry| entry.unwrap().path()).collect()
    };
    answer(ask(json!({"op": "put", "key": "k", "value": "b2xk"})));
    let reader = std::fs::File::open(&held()[0]).unwrap();
    let mut putting = ask(json!({"op": "put", "key": "k", "value": "bmV3"}));
    // Read on until the newer value is written beside the old one, about to replace it.
    while held().len() == 1 && putting.try_wait().unwrap().is_none() {
        std::thread::sleep(Duration::from_millis(1));
    }
    std::thread::sleep(Duration::from_millis(100));
    drop(reader);
    assert_eq!(answer(putting), json!({}));
    let read = answer(ask(json!({"op": "get", "key": "k"})));
    assert_eq!(read, json!({"value": "bmV3"}));
    assert_eq!(held().len(), 1, "nothing left beside the value");
}

/// Units given to the builder are the ones answered for; settings come from the sources.
#[tokio::test(flavor = "multi_thread")]
async fn the_builder_takes_units_settings_and_a_provider() {
    let fixture = Fixture::new();
    let only_site = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .units(|| vec![Unit::new(SITE)])
        .build()
        .unwrap();
    assert_eq!(only_site.unit_sources(), vec![Unit::new(SITE)]);
    let mut query = ListQuery::new();
    query.units = vec![SHOP.to_owned()];
    let refused = only_site.list(query).await.unwrap_err();
    assert_eq!(refused.code(), ErrorCode::UnknownUnit);
    assert!(
        refused.to_string().starts_with("unknown_unit: no unit"),
        "{refused}"
    );

    let invalid = BudgetApi::builder()
        .config(fixture.sources(&["analysis.confidence=2"]))
        .build()
        .unwrap_err();
    assert_eq!(invalid.code(), ErrorCode::Settings);
    assert!(
        invalid.message().contains("analysis.confidence"),
        "{invalid}"
    );

    // A setting given as a flag wins over the project file, and every answer states it.
    let judged = BudgetApi::builder()
        .config(fixture.sources(&["analysis.min_noise_ratio=4"]))
        .build()
        .unwrap();
    let units = judged.units(None, None).await.unwrap();
    let analysis = serde_json::to_value(&units.units[0].analysis).unwrap();
    assert_eq!(
        analysis["min_noise_ratio"],
        json!({"value": 4.0, "layer": "flag", "name": "analysis.min_noise_ratio"})
    );

    // A provider and a cache given to the builder are the ones asked; with no repository
    // configured, the provider names the working directory's.
    let unconfigured = Fixture::new();
    std::fs::write(unconfigured.root.path().join("onebudgetspec.yaml"), "{}\n").unwrap();
    let given = BudgetApi::builder()
        .config(unconfigured.sources(&[]))
        .provider(unconfigured.provider())
        .cache(HostCache::new(unconfigured.root.path().join("cache")))
        .build()
        .unwrap();
    assert_eq!(given.unit_sources(), vec![Unit::new(SITE)]);
    assert!(format!("{given:?}").starts_with("BudgetApi"));
    let listed = given.units(None, None).await.unwrap();
    assert_eq!(listed.units[0].unit, SITE);

    // The linked onevcs provider asks only about a repository it can name on its host.
    let linked = Fixture::with_settings("");
    std::fs::write(
        linked.root.path().join("onebudgetspec.yaml"),
        format!("repositories:\n  - repository: {SITE}\n"),
    )
    .unwrap();
    let onevcs = BudgetApi::builder()
        .config(linked.sources(&[]))
        .build()
        .unwrap();
    let failed = onevcs.units(None, None).await.unwrap_err();
    assert_eq!(failed.code(), ErrorCode::History);
    assert!(failed.message().contains("onevcs"), "{failed}");
    let failed = onevcs.refresh(&[]).await.unwrap_err();
    assert_eq!(failed.code(), ErrorCode::History, "{failed}");
}

/// The host cache, counting how many reads are under way at once and the most there were.
#[derive(Clone)]
struct Watched {
    cache: Arc<HostCache>,
    reading: Arc<AtomicUsize>,
    most: Arc<AtomicUsize>,
    reads: Arc<AtomicUsize>,
}

impl Watched {
    fn over(cache: HostCache) -> Self {
        Self {
            cache: Arc::new(cache),
            reading: Arc::new(AtomicUsize::new(0)),
            most: Arc::new(AtomicUsize::new(0)),
            reads: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl Cache for Watched {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, CacheError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        let now = self.reading.fetch_add(1, Ordering::SeqCst) + 1;
        self.most.fetch_max(now, Ordering::SeqCst);
        // Long enough that two questions asked together would overlap here.
        std::thread::sleep(Duration::from_millis(20));
        let read = self.cache.get(key);
        self.reading.fetch_sub(1, Ordering::SeqCst);
        read
    }

    fn put(&self, key: &str, value: &[u8]) -> Result<(), CacheError> {
        self.cache.put(key, value)
    }

    fn claim(
        &self,
        key: &str,
        seconds: u64,
        claim: Option<&Mark>,
    ) -> Result<ClaimState, CacheError> {
        self.cache.claim(key, seconds, claim)
    }

    fn release(&self, key: &str, claim: &Mark) -> Result<(), CacheError> {
        self.cache.release(key, claim)
    }
}

/// A question of one unit is answered the same whichever way its cache is read: the host cache a
/// budget at a time, or a cache of another kind a whole value at a time. Asked first of an empty
/// host cache it fetches the unit once, and the questions after it, of one unit or of every
/// one, find that held.
#[tokio::test]
async fn one_units_questions_answer_alike_from_the_host_cache_and_another() {
    let fixture = Fixture::new();
    let host = || HostCache::new(fixture.root.path().join("cache"));
    let api = |builder: onebudgetspec_ui::BudgetApiBuilder| {
        let sources = fixture.sources(&[]);
        builder.config(sources).build().unwrap().router()
    };
    let from_host = api(BudgetApi::builder().cache(host()));
    let from_another = api(BudgetApi::builder().cache(Watched::over(host())));

    let site = SITE.replace('/', "%2F");
    let one_unit = [
        format!("/list?unit={site}&until={UNTIL}"),
        format!("/tree?unit={site}&until={UNTIL}"),
        format!("/budget?unit={site}&file=pages%2Fhome%2Fbudgets.yaml&id=lcp-ms&until={UNTIL}"),
        format!("/shifts?unit={site}&until={UNTIL}"),
    ];
    let first = get(&from_host, &one_unit[0]).await;
    assert!(!first["rows"].as_array().unwrap().is_empty(), "{first}");
    let fetched = fixture.asked();
    assert!(!fetched.is_empty(), "an empty cache answered unasked");
    for uri in &one_unit {
        assert_same(
            &settled(get(&from_host, uri).await),
            &settled(get(&from_another, uri).await),
            uri,
        );
    }
    assert_eq!(fixture.asked(), fetched, "a held unit was fetched again");

    let every = get(&from_host, &format!("/units?until={UNTIL}")).await;
    let site_totals = every["units"]
        .as_array()
        .unwrap()
        .iter()
        .find(|unit| unit["unit"] == SITE)
        .unwrap_or_else(|| panic!("no {SITE} in {every}"));
    assert_eq!(site_totals["totals"], first["totals"]);
}

/// Questions a page sends together, and a refresh beside them, read histories one at a time,
/// so the server holds one question's histories however many arrive at once; each still gets
/// its answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn questions_asked_together_read_one_at_a_time() {
    let fixture = Fixture::new();
    let watched = Watched::over(HostCache::new(fixture.root.path().join("cache")));
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .cache(watched.clone())
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    let router = api.router();
    // Fill the cache first: only one-unit questions follow, each reading one unit's history.
    get(&router, &format!("/units?until={UNTIL}")).await;
    watched.most.store(0, Ordering::SeqCst);

    let site = SITE.replace('/', "%2F");
    let shop = SHOP.replace('/', "%2F");
    let uris = [
        format!("/tree?unit={site}&until={UNTIL}"),
        format!("/tree?unit={shop}&until={UNTIL}"),
        format!("/list?unit={site}&until={UNTIL}"),
        format!("/list?unit={shop}&search=ms&until={UNTIL}"),
        format!("/budget?unit={site}&file=pages%2Fhome%2Fbudgets.yaml&id=lcp-ms&until={UNTIL}"),
        format!("/shifts?unit={shop}&until={UNTIL}"),
    ];
    let mut asked = tokio::task::JoinSet::new();
    for uri in uris {
        let router = router.clone();
        asked.spawn(async move { get(&router, &uri).await });
    }
    let refresh = api.clone();
    asked.spawn(async move {
        refresh.refresh(&[SITE.to_owned()]).await.unwrap();
        Value::Null
    });
    let mut answered = 0;
    while let Some(answer) = asked.join_next().await {
        answer.unwrap();
        answered += 1;
    }
    assert_eq!(answered, 7);
    assert_eq!(watched.most.load(Ordering::SeqCst), 1);
}

/// The host cache watched, filled, and an API over it that looks whenever it is asked to.
async fn watched_api(fixture: &Fixture) -> (Watched, BudgetApi) {
    let watched = Watched::over(HostCache::new(fixture.root.path().join("cache")));
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .cache(watched.clone())
        .quiet(Duration::ZERO)
        .build()
        .unwrap();
    api.units(None, None).await.unwrap();
    watched.most.store(0, Ordering::SeqCst);
    (watched, api)
}

/// Give up on `asked` while it reads the cache, as a client that hangs up does.
async fn give_up_while_reading(watched: &Watched, asked: tokio::task::JoinHandle<()>) {
    give_up_while(&watched.reading, asked).await;
}

/// Give up on `asked` once `busy` counts something of it under way.
async fn give_up_while(busy: &AtomicUsize, asked: tokio::task::JoinHandle<()>) {
    while busy.load(Ordering::SeqCst) == 0 {
        assert!(!asked.is_finished(), "it ended before it was given up on");
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    asked.abort();
    assert!(asked.await.unwrap_err().is_cancelled());
}

/// A question or a refresh whose client hung up keeps its turn until it ends, and the next
/// question waits for it, so the server never holds two histories.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_a_client_gave_up_on_still_keeps_its_turn_until_it_ends() {
    let fixture = Fixture::new();
    let (watched, api) = watched_api(&fixture).await;
    let router = api.router();
    let shop = format!("/tree?unit={}&until={UNTIL}", SHOP.replace('/', "%2F"));
    for _ in 0..5 {
        let left = router.clone();
        let uri = format!("/tree?unit={}&until={UNTIL}", SITE.replace('/', "%2F"));
        let question = tokio::spawn(async move {
            get(&left, &uri).await;
        });
        give_up_while_reading(&watched, question).await;
        get(&router, &shop).await;

        let left = api.clone();
        let refresh = tokio::spawn(async move {
            left.refresh(&[SITE.to_owned()]).await.unwrap();
        });
        give_up_while_reading(&watched, refresh).await;
        get(&router, &shop).await;
    }
    assert_eq!(watched.most.load(Ordering::SeqCst), 1);
}

/// The fixture's provider, counting how many requests are under way at once and the most there
/// were: what tells whether two questions read together over the host cache itself.
struct Counted {
    provider: ProgramProvider,
    asking: Arc<AtomicUsize>,
    most: Arc<AtomicUsize>,
}

impl Counted {
    fn during<T>(&self, request: impl FnOnce(&ProgramProvider) -> T) -> T {
        let now = self.asking.fetch_add(1, Ordering::SeqCst) + 1;
        self.most.fetch_max(now, Ordering::SeqCst);
        let answer = request(&self.provider);
        self.asking.fetch_sub(1, Ordering::SeqCst);
        answer
    }
}

impl Provider for Counted {
    fn workspace(&self, directory: &Path) -> Result<Workspace, ProviderError> {
        self.during(|provider| provider.workspace(directory))
    }

    fn entries(&self, query: &EntriesQuery) -> Result<Listing, ProviderError> {
        self.during(|provider| provider.entries(query))
    }

    fn entry(&self, unit: &str, key: &str, output: &Path) -> Result<Downloaded, ProviderError> {
        self.during(|provider| provider.entry(unit, key, output))
    }

    fn commits(&self, query: &CommitsQuery) -> Result<CommitListing, ProviderError> {
        self.during(|provider| provider.commits(query))
    }
}

/// A question of one unit over the host cache itself, given up on while it fetches that unit,
/// keeps its turn until it ends: the next question waits for it and is answered, and what the
/// one given up on fetched is kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_question_given_up_on_over_the_host_cache_keeps_its_turn_until_it_ends() {
    let fixture = Fixture::new();
    let (asking, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let api = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .provider(Counted {
            provider: fixture.provider(),
            asking: Arc::clone(&asking),
            most: Arc::clone(&most),
        })
        .build()
        .unwrap();
    let router = api.router();
    let tree = |unit: &str| format!("/tree?unit={}&until={UNTIL}", unit.replace('/', "%2F"));

    let (left, uri) = (router.clone(), tree(SITE));
    let question = tokio::spawn(async move {
        get(&left, &uri).await;
    });
    give_up_while(&asking, question).await;
    let next = get(&router, &tree(SHOP)).await;
    assert_eq!(next["unit"], SHOP);
    assert_eq!(most.load(Ordering::SeqCst), 1);

    let fetched = fixture.asked();
    let again = get(&router, &tree(SITE)).await;
    assert!(!again["children"].as_array().unwrap().is_empty(), "{again}");
    assert_eq!(fixture.asked(), fetched, "what was fetched was not kept");
}

/// A question whose client hung up stops at its next read of the cache, so the page opened next
/// waits for a read rather than for a whole answer nobody wants.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_question_given_up_on_reads_no_further() {
    let fixture = Fixture::new();
    let (watched, api) = watched_api(&fixture).await;
    let router = api.router();
    let list = format!("/list?until={UNTIL}");
    let next = format!("/tree?unit={}&until={UNTIL}", SHOP.replace('/', "%2F"));
    let reads = |since: usize| watched.reads.load(Ordering::SeqCst) - since;
    let mark = reads(0);
    get(&router, &list).await;
    let whole = reads(mark);
    let mark = reads(0);
    get(&router, &next).await;
    let of_next = reads(mark);

    let mark = reads(0);
    let left = router.clone();
    let asked = list.clone();
    let question = tokio::spawn(async move {
        get(&left, &asked).await;
    });
    give_up_while_reading(&watched, question).await;
    // The next question has its turn only once the one given up on has ended.
    get(&router, &next).await;
    let of_left = reads(mark) - of_next;
    assert!(of_left < whole, "{of_left} reads of {whole}");
    // Given up on, it left nothing behind: asked again, it is answered.
    get(&router, &list).await;
}

/// Two refreshes of one repository at once: one looks, the other finds it just looked at, and
/// together they send what one refresh alone does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refreshes_that_overlap_look_once() {
    let alone = Fixture::new();
    let alone = alone.api().refresh(&[SITE.to_owned()]).await.unwrap();
    assert_eq!(alone.changed, vec![SITE.to_owned()]);

    let fixture = Fixture::new();
    let api = fixture.api();
    let units = [SITE.to_owned()];
    let (first, second) = tokio::join!(api.refresh(&units), api.refresh(&units));
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(
        [first.changed, second.changed].concat(),
        vec![SITE.to_owned()]
    );
    // Each says what was sent while it waited, so neither says more than the one look sent.
    assert_eq!(first.requests.max(second.requests), alone.requests);
    assert_eq!(first.charged.max(second.charged), alone.charged);
}

/// The changed budgets an overview lists beneath its open regressions.
const OTHER_CHANGES: &str = "&state=fixed&state=accepted&state=better&limit=25";

/// Lists of one window: every filter, order and page, of one unit, of the other and of both.
fn lists() -> Vec<String> {
    let (site, shop) = (SITE.replace('/', "%2F"), SHOP.replace('/', "%2F"));
    [
        String::new(),
        "&search=ms".into(),
        format!("&unit={site}"),
        format!("&unit={site}&limit=3"),
        format!("&unit={site}&limit=3&cursor=3"),
        format!("&unit={site}&sort=name"),
        format!("&unit={site}&sort=name&limit=2&cursor=1"),
        format!("&unit={site}&label=lab&search=lcp&state=worse&state=better"),
        format!("&unit={site}&state=worse&limit=1"),
        format!("&unit={site}&search=no-budget-is-called-this"),
        format!("&unit={shop}"),
        format!("&unit={site}&search=ms"),
        format!("&unit={shop}&unit={site}&limit=4"),
        format!("&unit={site}&path=pages"),
        format!("&unit={site}&path=pages&sort=name&search=ms"),
        format!("&unit={shop}&unit={shop}"),
        "&state=worse&limit=2".into(),
        "&state=worse&limit=2&cursor=2".into(),
        OTHER_CHANGES.into(),
        format!("{OTHER_CHANGES}&state=worse&state=better"),
        format!("&unit={shop}&unit={site}&state=worse"),
        format!("&unit={shop}&unit={shop}&state=better"),
        "&state=worse&search=ms".into(),
        "&state=worse&state=normal".into(),
        "&state=better&sort=name".into(),
    ]
    .into()
}

/// Every one of [`lists`] answered by `warm` as by an API that keeps no judged row, its cache not
/// being the host's own, over the same files, each naming only the units asked about.
async fn assert_lists_as_unjudged(fixture: &Fixture, warm: &Router, window: &str) {
    let unjudged = BudgetApi::builder()
        .config(fixture.sources(&[]))
        .cache(Watched::over(HostCache::new(
            fixture.root.path().join("cache"),
        )))
        .build()
        .unwrap()
        .router();
    for question in lists() {
        let uri = format!("/list?{window}{question}");
        let answer = settled(get(warm, &uri).await);
        assert_same(&answer, &settled(get(&unjudged, &uri).await), &uri);
        let named: BTreeSet<&str> = [SITE, SHOP]
            .into_iter()
            .filter(|unit| {
                !question.contains("unit=") || question.contains(&unit.replace('/', "%2F"))
            })
            .collect();
        for row in answer["rows"].as_array().unwrap() {
            assert!(
                named.contains(row["unit"].as_str().unwrap()),
                "{uri}: {row}"
            );
        }
    }
}

/// The rows a unit's list judged answer the lists of it after that as judging them anew does,
/// without reading its history again, and never a list of another unit or window. So do the
/// changed ones an overview's list judged of several units.
#[tokio::test]
async fn a_units_later_lists_answer_from_its_judged_rows_alone_and_no_other_units_do() {
    let fixture = Fixture::new();
    let warm = fixture.api().router();
    let window = format!("until={UNTIL}");
    assert_lists_as_unjudged(&fixture, &warm, &window).await;
    assert_lists_as_unjudged(&fixture, &warm, "until=2026-01-03T00:00:00Z").await;

    let site = format!("&unit={}", SITE.replace('/', "%2F"));
    get(&warm, &format!("/list?{window}{site}")).await;
    get(&warm, &format!("/list?{window}&state=worse&limit=12")).await;
    // Each unit's derived history gone, only an answer that reads it writes it again.
    let values = fixture.root.path().join("cache/layout-1/values");
    let derived = || -> Vec<PathBuf> {
        std::fs::read_dir(&values)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.to_string_lossy().contains("derived"))
            .collect()
    };
    assert_eq!(derived().len(), 2);
    for path in derived() {
        std::fs::remove_file(path).unwrap();
    }
    let mut asked = 0;
    for question in lists() {
        if question.contains(&site) && question.matches("unit=").count() == 1 {
            get(&warm, &format!("/list?{window}{question}")).await;
            asked += 1;
        }
    }
    assert!(asked > 5, "{asked}");
    // An overview's second list is of the changed budgets its first one judged.
    get(&warm, &format!("/list?{window}{OTHER_CHANGES}")).await;
    assert_eq!(derived(), Vec::<PathBuf>::new());
    let shop = SHOP.replace('/', "%2F");
    get(&warm, &format!("/list?{window}&unit={shop}")).await;
    assert_eq!(derived().len(), 1);
}

/// Judged rows never outlive the history they were judged from: newer results this API's own
/// look found, or another program's over the same cache, are in the next list, while a look that
/// found nothing leaves the rows standing and says when it was made.
#[tokio::test]
async fn a_history_that_changed_is_judged_again() {
    let fixture = Fixture::new();
    let api = || {
        BudgetApi::builder()
            .config(fixture.sources(&[]))
            .quiet(Duration::ZERO)
            .build()
            .unwrap()
    };
    let (own, another) = (api(), api());
    let window = "since=2025-12-20&until=2026-02-01T00:00:00Z";
    let uri = format!(
        "/list?{window}&limit=1000&unit={}",
        SITE.replace('/', "%2F")
    );
    let before = get(&own.router(), &uri).await;
    let runs = |list: &Value| list["units"][0]["runs"].clone();
    let refreshed_at = |list: &Value| list["units"][0]["refreshed_at"].clone();

    let unchanged = own.refresh(&[SITE.to_owned()]).await.unwrap();
    assert!(unchanged.changed.is_empty(), "{unchanged:?}");
    let looked = get(&own.router(), &uri).await;
    assert_eq!(looked["rows"], before["rows"]);
    assert_ne!(refreshed_at(&looked), refreshed_at(&before));

    fixture.advance("later-1");
    assert_eq!(
        own.refresh(&[SITE.to_owned()]).await.unwrap().changed,
        [SITE]
    );
    let after = get(&own.router(), &uri).await;
    assert_ne!(runs(&after), runs(&before));
    assert_lists_as_unjudged(&fixture, &own.router(), window).await;

    fixture.advance("later-2");
    assert_eq!(
        another.refresh(&[SITE.to_owned()]).await.unwrap().changed,
        [SITE]
    );
    assert_ne!(runs(&get(&own.router(), &uri).await), runs(&after));
    assert_lists_as_unjudged(&fixture, &own.router(), window).await;
}

/// Judged rows never outlive the settings they were judged by, though the project file where the
/// server stands states the same setting, which no repository is judged by. The shop's saved
/// results state none of their own.
#[tokio::test]
async fn settings_that_changed_judge_again() {
    let fixture = Fixture::with_settings("analysis: {min_noise_ratio: 3}\n");
    let user = fixture.root.path().join("xdg/onebudgetspec");
    std::fs::create_dir_all(&user).unwrap();
    let state = |ratio: u32| {
        std::fs::write(
            user.join("config.yaml"),
            format!("analysis: {{min_noise_ratio: {ratio}}}\n"),
        )
        .unwrap();
    };
    let window = format!("until={UNTIL}");
    let uri = format!(
        "/list?{window}&limit=1000&unit={}",
        SHOP.replace('/', "%2F")
    );
    let warm = fixture.api().router();
    state(3);
    let before = get(&warm, &uri).await;
    state(50);
    let after = get(&warm, &uri).await;
    assert_ne!(after["rows"], before["rows"]);
    assert_lists_as_unjudged(&fixture, &warm, &window).await;
}
