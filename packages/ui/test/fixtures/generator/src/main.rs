//! Writes the fixture host every history test of `@onebudgetspec/ui` asks the released
//! `onebudgetspec` about, through the stand-in provider beside it (`../provider.mjs`), from
//! onebudgetspec's own seeded generator (`onebudgetspec_core::testing`).
//!
//! `cargo run --release -- ../host` writes:
//!
//! - `host/<repository>/`: each repository's commits, its compact history saved at the
//!   newest commit held at first, and the site's unlanded pull request `pull/12`;
//! - `host/later-1/` and `host/later-2/`: the site's compact history one and two base
//!   commits later, each a later result a refresh finds;
//! - `host/repositories.json` and `host/workspace.json`, as the provider reads them.
//!
//! The site's budgets cover every story a reader must understand: a sudden, a gradual and an
//! unmeasured-range change in both directions, a fix, an acceptance, a change from 0, changes
//! of unit and of command and one changed back, a removal, a rename that left a budget
//! learning, one never measured, one not commit related, replays, samples and links.

use std::error::Error;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use onebudgetspec_core::Direction;
use onebudgetspec_core::history::{Commit, PACK_FILE, RUN_FILE, pack_append};
use onebudgetspec_core::measured::{BudgetExtras, Extras, Link, MeasuredRun, SavedAnalysis};
use onebudgetspec_core::testing::{
    BudgetScenario, Event, Generated, ReplayTimes, Replays, Scenario,
};
use serde_json::{Value, json};

/// The repository whose budgets are a site's pages.
const SITE: &str = "example.test/acme/site";
/// A second repository, so that a name repeats across units.
const SHOP: &str = "example.test/acme/shop";
/// Every base commit the site will have once both later results arrive.
const SITE_COMMITS: usize = 200;
/// The site's newest commit held at first; `later-1` and `later-2` add one each.
const SITE_HELD: usize = SITE_COMMITS - 3;
/// The budget with a link of its own, and that link.
const DASHBOARD: &str = "dashboard-ms";
const DASHBOARD_URL: &str = "https://example.test/dashboards/dashboard-ms";
/// The pull request's head, which no base history holds.
pub const PULL_HEAD: &str = "1212121212121212121212121212121212121212";

fn budget(
    id: &str,
    file: &str,
    labels: &[&str],
    mean: f64,
    noise: f64,
    unit: &str,
) -> BudgetScenario {
    let mut budget = BudgetScenario::new(id, mean, noise);
    budget.file = file.into();
    budget.unit = unit.into();
    budget.labels = labels.iter().map(|label| (*label).to_owned()).collect();
    budget.threshold = (mean * 2.0).max(1.0);
    budget
}

/// The site's budget files, one per folder its moving budgets live in.
const HOME: &str = "pages/home/budgets.yaml";
const HERO: &str = "pages/home/hero/budgets.yaml";
const BLOG: &str = "pages/blog/budgets.yaml";
const POST: &str = "pages/blog/post/budgets.yaml";
const DOCS: &str = "pages/docs/budgets.yaml";
const DEEP: &str = "pages/docs/guide/deep/budgets.yaml";
const SHARED: &str = "shared/budgets.yaml";

/// The site's budgets whose value moved: shifts, fixes, gradual changes and remeasurements.
fn site_moving() -> Vec<BudgetScenario> {
    let mut budgets = Vec::new();
    let mut lcp = budget("lcp-ms", HOME, &["lab"], 190.0, 4.0, "ms");
    lcp.events.push(Event::Shift { at: 150, by: 9.0 });
    lcp.samples = 5;
    lcp.link = true;
    lcp.threshold = 300.0;
    budgets.push(lcp);

    let mut fps = budget("frame-rate", HOME, &["lab"], 58.5, 0.5, "fps");
    fps.direction = Direction::Min;
    fps.threshold = 30.0;
    fps.events.push(Event::Shift { at: 185, by: -9.0 });
    budgets.push(fps);

    let mut tbt = budget("tbt-ms", HERO, &["lab"], 300.0, 5.0, "ms");
    tbt.events.push(Event::Shift { at: 60, by: 10.0 });
    tbt.events.push(Event::Fix { at: 120 });
    budgets.push(tbt);

    let mut cls = budget("cls", BLOG, &["field"], 10.0, 0.2, "score");
    cls.threshold = 12.0;
    cls.events.push(Event::Shift { at: 80, by: 10.0 });
    cls.events.push(Event::Limit {
        at: 90,
        threshold: 30.0,
    });
    budgets.push(cls);

    let mut js = budget("js-kib", POST, &["size"], 400.0, 1.0, "kib");
    js.events.push(Event::Gradual {
        from: 90,
        commits: 60,
        by: 12.0,
    });
    budgets.push(js);

    let mut images = budget("image-kib", POST, &["size"], 800.0, 2.0, "kib");
    images.events.push(Event::Gradual {
        from: 100,
        commits: 50,
        by: -12.0,
    });
    budgets.push(images);

    let mut ttfb = budget("ttfb-ms", DOCS, &["field"], 190.0, 4.0, "ms");
    ttfb.events.push(Event::Shift { at: 190, by: -11.0 });
    budgets.push(ttfb);

    let mut requests = budget("requests", DEEP, &[], 0.0, 0.0, "requests");
    requests.threshold = 10.0;
    requests.figures = (0..SITE_COMMITS)
        .map(|at| if at < 170 { 0.0 } else { 3.0 })
        .collect();
    budgets.push(requests);

    let mut score = budget("score", DOCS, &["field"], 90.0, 0.5, "points");
    score.direction = Direction::Min;
    score.threshold = 50.0;
    score.events.push(Event::Shift { at: 70, by: -8.0 });
    score.events.push(Event::Unit {
        at: 110,
        unit: "ratio".into(),
        factor: 0.01,
    });
    budgets.push(score);

    let mut build = budget("build-seconds", DOCS, &["size"], 100.0, 1.0, "s");
    build.events.push(Event::Shift { at: 60, by: 8.0 });
    build.events.push(Event::Command {
        at: 115,
        command: vec![
            "node".into(),
            "measure-v2.js".into(),
            "build-seconds".into(),
        ],
    });
    budgets.push(build);

    let mut flip = budget("render-ms", DOCS, &["lab"], 400.0, 3.0, "ms");
    flip.events.push(Event::Shift { at: 50, by: 8.0 });
    flip.events.push(Event::Unit {
        at: 100,
        unit: "s".into(),
        factor: 0.001,
    });
    flip.events.push(Event::Unit {
        at: 140,
        unit: "ms".into(),
        factor: 1.0,
    });
    budgets.push(flip);

    let mut heap = budget("heap-mib", SHARED, &["field"], 300.0, 2.0, "mib");
    heap.commit_related = false;
    heap.events.push(Event::Shift { at: 160, by: 8.0 });
    budgets.push(heap);

    let mut old = budget("old-metric", SHARED, &[], 10.0, 0.2, "s");
    old.events.push(Event::Shift { at: 120, by: 9.0 });
    old.events.push(Event::Remove { at: 160 });
    budgets.push(old);

    let mut up = budget("gap-up-ms", BLOG, &["lab"], 120.0, 2.0, "ms");
    up.events.push(Event::Shift { at: 181, by: 9.0 });
    budgets.push(up);

    let mut down = budget("gap-down-ms", BLOG, &["lab"], 140.0, 2.0, "ms");
    down.events.push(Event::Shift { at: 181, by: -9.0 });
    budgets.push(down);
    budgets
}

/// The site's budgets each standing for one state a reader has to understand.
fn site_states() -> Vec<BudgetScenario> {
    let mut budgets = Vec::new();
    let mut cached = budget("cache-hit-ms", HOME, &["lab"], 50.0, 1.0, "ms");
    cached.replays = Some(Replays::new(0.3, ReplayTimes::Same));
    budgets.push(cached);

    let mut renamed = budget("first-paint-ms", BLOG, &["lab"], 800.0, 5.0, "ms");
    renamed.events.push(Event::Rename {
        at: 195,
        id: "first-contentful-paint-ms".into(),
    });
    budgets.push(renamed);

    let mut broken = budget("broken-ms", DOCS, &[], 70.0, 1.0, "ms");
    broken.failures = 1.0;
    budgets.push(broken);

    budgets.push(budget(
        "dependency-count",
        SHARED,
        &["size"],
        42.0,
        0.0,
        "deps",
    ));

    // A step at 0 with no spread, whose noise is the floor of the value it is held against.
    let mut errors = budget("errors", SHARED, &["size"], 4.0, 0.0, "errors");
    errors.threshold = 10.0;
    errors.figures = (0..SITE_COMMITS)
        .map(|at| if at < 10 { 4.0 } else { 0.0 })
        .collect();
    budgets.push(errors);

    // A value so far from a tight newest step that its position is capped.
    let mut spike = budget("spike-kib", SHARED, &["size"], 1.0, 0.0, "kib");
    spike.threshold = 50_000.0;
    spike.figures = (0..SITE_COMMITS)
        .map(|at| if at < 10 { 20_000.0 } else { 1.0 })
        .collect();
    budgets.push(spike);

    // A budget with a link of its own, whose results link to their own trace, or to the very
    // address of the budget's link, or to nothing (set after generation, below).
    budgets.push(budget(DASHBOARD, SHARED, &["field"], 250.0, 2.0, "ms"));
    budgets
}

/// Steady budgets filling nested folders, so folders hold many and lists page.
fn site_steady() -> Vec<BudgetScenario> {
    let mut budgets = Vec::new();
    let folders = [
        "pages/home/budgets.yaml",
        "pages/home/hero/budgets.yaml",
        "pages/home/footer/budgets.yaml",
        "pages/blog/budgets.yaml",
        "pages/blog/post/budgets.yaml",
        "pages/blog/post/comments/budgets.yaml",
        "pages/docs/budgets.yaml",
        "pages/docs/guide/budgets.yaml",
        "pages/docs/guide/deep/budgets.yaml",
        "shared/budgets.yaml",
    ];
    let labels = ["lab", "field", "size"];
    for index in 0..60_usize {
        let file = folders[index % folders.len()];
        let label = labels[index % labels.len()];
        let mean = 100.0 + f64::from(u32::try_from(index).unwrap_or(0)) * 3.0;
        budgets.push(budget(
            &format!("metric-{index:02}-ms"),
            file,
            &[label],
            mean,
            1.5,
            "ms",
        ));
    }
    budgets
}

fn site() -> Generated {
    let mut scenario = Scenario::new(21, SITE_COMMITS);
    scenario.repository = SITE.into();
    scenario.unmeasured = (176..=180).collect();
    let mut budgets = site_moving();
    budgets.extend(site_states());
    budgets.extend(site_steady());
    scenario.budgets = budgets;
    let mut generated = scenario.generate();
    let budget_link = Link::new(DASHBOARD_URL, "dashboard").expect("an http link");
    for (run, at) in generated.runs.iter_mut().zip(&generated.measured) {
        let mut own = BudgetExtras::default();
        own.link = Some(budget_link.clone());
        run.set_budget_extras(SHARED, DASHBOARD, own);
        let mut extras = Extras::default();
        extras.link = match at % 3 {
            0 => Some(
                Link::new(format!("https://example.test/traces/{at}"), "trace")
                    .expect("an http link"),
            ),
            1 => Some(budget_link.clone()),
            _ => None,
        };
        run.set_extras(SHARED, DASHBOARD, extras);
    }
    let mut stated = SavedAnalysis::default();
    stated.min_noise_ratio = Some(3.5);
    for run in &mut generated.runs {
        run.analysis = Some(stated.clone());
    }
    generated
}

fn shop() -> Generated {
    let cart = "pages/cart/budgets.yaml";
    let mut scenario = Scenario::new(33, 60);
    scenario.repository = SHOP.into();
    let mut lcp = budget("lcp-ms", cart, &["lab"], 210.0, 3.0, "ms");
    lcp.events.push(Event::Shift { at: 40, by: 8.0 });
    let checkout = budget("checkout-ms", cart, &["field"], 600.0, 6.0, "ms");
    let mut bundle = budget(
        "bundle-kib",
        "shared/budgets.yaml",
        &["size"],
        250.0,
        1.0,
        "kib",
    );
    bundle.events.push(Event::Shift { at: 45, by: -8.0 });
    scenario.budgets = vec![lcp, checkout, bundle];
    scenario.generate()
}

/// The compact history CI saved at commit `at`: every run up to it.
fn pack_at(history: &Generated, at: usize) -> Result<Vec<u8>, Box<dyn Error>> {
    let runs: Vec<MeasuredRun> = history
        .runs
        .iter()
        .zip(&history.measured)
        .filter(|(_, measured)| **measured <= at)
        .map(|(run, _)| run.clone())
        .collect();
    let mut oldest_first = history.base.commits.clone();
    oldest_first.reverse();
    oldest_first.truncate(at + 1);
    let packed = pack_append(None, &runs, &oldest_first)?;
    Ok(serde_json::to_vec(&packed.history)?)
}

/// The base branch's commits up to `at`, newest first, as the provider lists them.
fn commits_up_to(history: &Generated, at: usize) -> Value {
    let mut oldest_first: Vec<Commit> = history.base.commits.clone();
    oldest_first.reverse();
    oldest_first.truncate(at + 1);
    let newest_first: Vec<&Commit> = oldest_first.iter().rev().collect();
    Value::Array(
        newest_first
            .iter()
            .enumerate()
            .map(|(index, commit)| {
                json!({
                    "sha": commit.sha, "summary": commit.summary, "author": commit.author,
                    "committed_at": commit.committed_at, "url": commit.url,
                    "parents": newest_first.get(index + 1).map(|parent| vec![parent.sha.clone()]).unwrap_or_default(),
                })
            })
            .collect(),
    )
}

/// Write `bytes` to `path`, creating the directories above it.
fn write_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, bytes)
}

fn write_json(path: &Path, value: &Value) -> io::Result<()> {
    let mut text = serde_json::to_string_pretty(value)?;
    text.push('\n');
    write_file(path, text.as_bytes())
}

fn entry(key: &str, branch: &str, head: &str, created_at: DateTime<Utc>) -> Value {
    json!({"key": key, "ref": branch, "head_sha": head, "created_at": created_at, "expired": false})
}

/// One state directory of the provider: commits, listings and each entry's files.
struct Host {
    directory: PathBuf,
    history: Vec<Value>,
    results: Vec<Value>,
}

impl Host {
    fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            history: Vec::new(),
            results: Vec::new(),
        }
    }

    fn file(&self, key: &str, name: &str, bytes: &[u8]) -> io::Result<()> {
        write_file(&self.directory.join("files").join(key).join(name), bytes)
    }

    /// The compact history saved at commit `at`, listed newest entry first; its file is
    /// written only when `saved`, since the provider downloads the newest entry alone.
    fn history_at(
        &mut self,
        history: &Generated,
        at: usize,
        saved: bool,
    ) -> Result<Value, Box<dyn Error>> {
        let newest = history.commit(at).clone();
        let key = format!("history-{}", &newest.sha[..12]);
        if saved {
            self.file(&key, PACK_FILE, &pack_at(history, at)?)?;
        }
        let listed = entry(
            &key,
            &history.base.base_ref,
            &newest.sha,
            newest.committed_at + Duration::minutes(40),
        );
        self.history.insert(0, listed.clone());
        Ok(listed)
    }

    fn finish(&self, commits: &Value) -> io::Result<()> {
        write_json(&self.directory.join("commits.json"), commits)?;
        write_json(
            &self.directory.join("artifacts/budget-history.json"),
            &Value::Array(self.history.clone()),
        )?;
        if !self.results.is_empty() {
            write_json(
                &self.directory.join("artifacts/budget-results.json"),
                &Value::Array(self.results.clone()),
            )?;
        }
        Ok(())
    }
}

/// The pull request's run: the site's newest held run on its own head, the hero's blocking
/// time worse by 12 times its noise and the docs' first byte faster by 10.
fn pull_request(history: &Generated) -> MeasuredRun {
    let mut pull = history
        .run_at(SITE_HELD)
        .expect("the newest held run")
        .clone();
    pull.run.head_sha = PULL_HEAD.into();
    pull.run.run_id = "pull-12-run".into();
    pull.run.run_url = "https://example.test/acme/site/actions/runs/12".into();
    pull.run.completed_at =
        (history.commit(SITE_HELD).committed_at + Duration::hours(2)).to_rfc3339();
    move_result(&mut pull, "tbt-ms", 60.0);
    move_result(&mut pull, "ttfb-ms", -40.0);
    pull
}

fn move_result(run: &mut MeasuredRun, id: &str, by: f64) {
    let result = run
        .run
        .results
        .results
        .iter_mut()
        .find(|result| result.id == id)
        .expect("the budget's result");
    let value = result.actual.expect("a value") + by;
    let (verdict, headroom, percent) =
        onebudgetspec_core::judge(result.direction, result.threshold, value);
    result.verdict = verdict;
    result.actual = Some(value);
    result.headroom = Some(headroom);
    result.headroom_percent = percent;
}

/// Refuse to replace `out` unless it is a directory named `host` that is missing, empty or
/// already a fixture host, so a mistyped argument never deletes anything else.
fn check_out(out: &Path) -> Result<(), String> {
    if out.file_name().and_then(|name| name.to_str()) != Some("host") {
        return Err(format!(
            "refusing to replace {}: the fixture host's directory is named `host`; pass ../host",
            out.display()
        ));
    }
    let Ok(mut entries) = fs::read_dir(out) else {
        return Ok(());
    };
    if entries.next().is_none() || out.join("repositories.json").is_file() {
        return Ok(());
    }
    Err(format!(
        "refusing to replace {}: it holds files but no repositories.json, so it is not a fixture host",
        out.display()
    ))
}

fn main() -> Result<(), Box<dyn Error>> {
    let out = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "../host".into()));
    check_out(&out)?;
    match fs::remove_dir_all(&out) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let site = site();
    let shop = shop();

    let mut site_host = Host::new(out.join("site"));
    site_host.history_at(&site, SITE_HELD, true)?;
    let pull = pull_request(&site);
    let completed = site.commit(SITE_HELD).committed_at + Duration::hours(2);
    site_host.file(
        "results-pull-12",
        RUN_FILE,
        &serde_json::to_vec_pretty(&pull)?,
    )?;
    site_host.results.push(entry(
        "results-pull-12",
        "feature/twelve",
        PULL_HEAD,
        completed,
    ));
    site_host.finish(&commits_up_to(&site, SITE_HELD))?;

    // Each later state is the whole site directory as it stands once that result is saved.
    for (name, at) in [("later-1", SITE_HELD + 1), ("later-2", SITE_HELD + 2)] {
        let mut later = Host::new(out.join(name));
        later.results.clone_from(&site_host.results);
        later.file(
            "results-pull-12",
            RUN_FILE,
            &serde_json::to_vec_pretty(&pull)?,
        )?;
        for held in SITE_HELD..=at {
            later.history_at(&site, held, held == at)?;
        }
        later.finish(&commits_up_to(&site, at))?;
    }

    let mut shop_host = Host::new(out.join("shop"));
    shop_host.history_at(&shop, shop.base.commits.len() - 1, true)?;
    shop_host.finish(&commits_up_to(&shop, shop.base.commits.len() - 1))?;

    write_json(
        &out.join("repositories.json"),
        &json!({SITE: "site", SHOP: "shop"}),
    )?;
    write_json(
        &out.join("workspace.json"),
        &json!({"repository": SITE, "head_sha": PULL_HEAD, "head_ref": "feature/twelve", "clean": true}),
    )?;
    Ok(())
}
