//! Writes one corpus the explorer's journeys read, from onebudgetspec's own seeded generator
//! (`onebudgetspec_core::testing`): `corpus <known|scale|requests> <out>`.
//!
//! - `<out>/github/stage-<n>.json`: what the GitHub stand-in answers at stage `n`, each
//!   repository's Actions artifact listings (their body and `ETag`) by artifact name and its
//!   base commits; a later stage holds one or more newer base commits, each having saved its
//!   own results and, as the repository's [`Saves`] says, the compact history file too.
//! - `<out>/github/archives/<id>.zip`: each artifact's archive, as Actions serves it.
//! - `<out>/cache/`: for `known` and `scale`, the host cache filled from stage 0 by this
//!   program, as another program sharing the host's cache would have filled it.
//! - `<out>/facts.json`: what the journeys address: the repositories, the end of the window
//!   the newest commit falls in, and each change saved.
//!
//! The corpora:
//!
//! - `known`: three repositories whose budgets cover every story a reader is shown: open
//!   regressions, one opened before the last week, fixes, improvements, a gradual change, a
//!   limit that changed, an unmeasured budget, labels and folders several deep. Stage 1 adds
//!   one base commit; stage 2 four more, over which the oldest open regression is fixed.
//!   `acme/site` saves those as results alone, which a reader folds; the others compact files.
//! - `scale`: ten times today's data: 20 repositories holding 10,000 budgets, 5,000 of them
//!   in one in folders 6 deep, 200 measured commits each, and one change with results for
//!   3,000 budgets.
//! - `requests`: 20 repositories that each save the compact file, 200 base commits each;
//!   stages 1 and 2 add one base commit to each.

use std::collections::BTreeMap;
use std::error::Error;
use std::fs;
use std::io::{Cursor, Write as _};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use onebudgetspec_core::Direction;
use onebudgetspec_core::history::cache::HostCache;
use onebudgetspec_core::history::provider::{
    CommitListing, CommitsQuery, Cost, Downloaded, EntriesQuery, ListedEntry, Listing, Provider,
    ProviderError, Workspace,
};
use onebudgetspec_core::history::{
    Commit, DEFAULT_HISTORY_ARTIFACT, DEFAULT_RESULTS_ARTIFACT, PACK_FILE, RUN_FILE, Store, Unit,
    change_result, pack_append, refresh,
};
use onebudgetspec_core::measured::{MeasuredRun, SavedAnalysis};
use onebudgetspec_core::testing::{BudgetScenario, Event, Generated, Scenario};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

type Failure = Box<dyn Error>;

/// The file marking a corpus not yet whole, removed once it is.
const PARTIAL: &str = ".partial";

/// One repository of a corpus: its history, how many base commits each stage holds, and the
/// change it saved, if any.
struct Repository {
    // llmlint: ignore[invalid_states_unrepresentable] The name onebudgetspec's generator gives its scenario, a `String` there, written by this program alone.
    slug: String,
    history: Generated,
    stages: Vec<usize>,
    saves: Saves,
    change: Option<Change>,
}

/// What a base push after stage 0 saves beside its own results, which every push saves.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Saves {
    /// The compact file too, as a repository whose `checkpoints.every` is 1 does.
    Checkpoints,
    /// Its results alone, as nine pushes in ten do at the default `checkpoints.every`: a
    /// reader folds them onto the newest compact file.
    Updates,
}

/// A pull request's saved result.
struct Change {
    // llmlint: ignore[invalid_states_unrepresentable] As onebudgetspec's own `Change` holds it, a `String`, from this program's own constants.
    reference: String,
    // llmlint: ignore[invalid_states_unrepresentable] A constant of this program's, written into one listing's JSON.
    branch: String,
    run: MeasuredRun,
}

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

/// `scenario` generated, its links pointing at GitHub as a GitHub repository's do, and each
/// run stating `analysis` when given.
fn generated(scenario: &Scenario, analysis: Option<&SavedAnalysis>) -> Generated {
    let mut history = scenario.generate();
    let slug = &scenario.repository;
    for commit in &mut history.base.commits {
        commit.url = Some(format!("https://github.com/{slug}/commit/{}", commit.sha));
    }
    for run in &mut history.runs {
        run.run.run_url = format!("https://github.com/{slug}/actions/runs/{}", run.run.run_id);
        run.analysis = analysis.cloned();
    }
    history
}

/// Every base commit `known` holds by its last stage.
const KNOWN_COMMITS: usize = 205;

/// The three repositories of `known`, each saving different settings.
fn known() -> Vec<Repository> {
    let stages = vec![200, 201, 205];
    let mut site_settings = SavedAnalysis::default();
    site_settings.min_noise_ratio = Some(3.5);
    let mut shop_settings = SavedAnalysis::default();
    shop_settings.confidence = Some(0.99);
    [
        (site(), Some(site_settings), Saves::Updates),
        (shop(), Some(shop_settings), Saves::Checkpoints),
        (docs(), None, Saves::Checkpoints),
    ]
    .into_iter()
    .map(|(scenario, settings, saves)| Repository {
        slug: scenario.repository.clone(),
        history: generated(&scenario, settings.as_ref()),
        stages: stages.clone(),
        saves,
        change: None,
    })
    .collect()
}

/// A site whose budgets are its pages', in folders up to four deep.
fn site() -> Scenario {
    let mut site = Scenario::new(71, KNOWN_COMMITS);
    site.repository = "acme/site".into();
    let home = "pages/home/budgets.yaml";
    let hero = "pages/home/hero/budgets.yaml";
    let blog = "pages/blog/budgets.yaml";
    let post = "pages/blog/post/budgets.yaml";
    let deep = "pages/docs/guide/deep/budgets.yaml";
    let shared = "shared/budgets.yaml";
    let mut lcp = budget("lcp-ms", home, &["lab"], 190.0, 4.0, "ms");
    lcp.events.push(Event::Shift { at: 150, by: 9.0 });
    lcp.samples = 5;
    lcp.threshold = 300.0;
    let mut fps = budget("frame-rate", home, &["lab"], 58.5, 0.5, "fps");
    fps.direction = Direction::Min;
    fps.threshold = 30.0;
    fps.events.push(Event::Shift { at: 185, by: -9.0 });
    // Opened long before the last week, and fixed over the commits stage 2 adds.
    let mut tbt = budget("tbt-ms", hero, &["lab"], 300.0, 5.0, "ms");
    tbt.events.push(Event::Shift { at: 20, by: 10.0 });
    tbt.events.push(Event::Fix { at: 201 });
    let mut cls = budget("cls", blog, &["field"], 10.0, 0.2, "score");
    cls.events.push(Event::Shift { at: 60, by: 10.0 });
    cls.events.push(Event::Fix { at: 120 });
    let mut js = budget("js-kib", post, &["size"], 400.0, 1.0, "kib");
    js.events.push(Event::Shift { at: 170, by: -10.0 });
    let mut images = budget("image-kib", post, &["size"], 800.0, 2.0, "kib");
    images.events.push(Event::Gradual {
        from: 100,
        commits: 50,
        by: -12.0,
    });
    let mut build = budget("build-seconds", shared, &["size"], 100.0, 1.0, "s");
    build.events.push(Event::Limit {
        at: 100,
        threshold: 260.0,
    });
    build.events.push(Event::Shift { at: 160, by: 8.0 });
    site.budgets = vec![lcp, fps, tbt, cls, js, images, build];
    let fillers = [
        ("fcp-ms", home, "lab", 120.0, 3.0, "ms"),
        ("hero-image-kib", hero, "size", 300.0, 1.5, "kib"),
        ("lcp-ms", blog, "lab", 210.0, 4.0, "ms"),
        ("comments-ms", post, "field", 90.0, 2.0, "ms"),
        ("ttfb-ms", deep, "field", 190.0, 4.0, "ms"),
        ("search-index-kib", deep, "size", 640.0, 3.0, "kib"),
        ("toc-ms", deep, "lab", 40.0, 1.0, "ms"),
        ("css-kib", shared, "size", 80.0, 0.4, "kib"),
        ("fonts-kib", shared, "size", 120.0, 0.6, "kib"),
        ("cold-start-ms", shared, "field", 900.0, 12.0, "ms"),
    ];
    for (id, file, label, mean, noise, unit) in fillers {
        site.budgets
            .push(budget(id, file, &[label], mean, noise, unit));
    }
    site
}

/// A shop, whose `lcp-ms` repeats the site's name.
fn shop() -> Scenario {
    let mut shop = Scenario::new(72, KNOWN_COMMITS);
    shop.repository = "acme/shop".into();
    let checkout = "pages/checkout/budgets.yaml";
    let cart = "pages/cart/budgets.yaml";
    let mut checkout_ms = budget("checkout-ms", checkout, &["field"], 600.0, 6.0, "ms");
    checkout_ms.events.push(Event::Shift { at: 130, by: 12.0 });
    let mut cart_kib = budget("cart-kib", cart, &["size"], 250.0, 1.0, "kib");
    cart_kib.events.push(Event::Shift { at: 175, by: -8.0 });
    shop.budgets = vec![
        checkout_ms,
        cart_kib,
        budget("lcp-ms", cart, &["lab"], 210.0, 3.0, "ms"),
        budget("payment-ms", checkout, &["field"], 350.0, 5.0, "ms"),
        budget(
            "bundle-kib",
            "shared/budgets.yaml",
            &["size"],
            512.0,
            2.0,
            "kib",
        ),
    ];
    shop
}

/// Documentation, one of whose budgets never measures, and whose pages' many regressions run
/// past the first screen.
fn docs() -> Scenario {
    let mut docs = Scenario::new(73, KNOWN_COMMITS);
    docs.repository = "acme/docs".into();
    let mut search = budget(
        "search-ms",
        "content/budgets.yaml",
        &["field"],
        80.0,
        2.0,
        "ms",
    );
    search.events.push(Event::Shift { at: 178, by: 7.0 });
    let mut links = budget(
        "link-check-seconds",
        "build/budgets.yaml",
        &["size"],
        30.0,
        1.0,
        "s",
    );
    links.failures = 1.0;
    docs.budgets = vec![
        search,
        links,
        budget(
            "pages-built",
            "build/budgets.yaml",
            &["size"],
            1200.0,
            0.0,
            "pages",
        ),
        budget(
            "build-seconds",
            "build/budgets.yaml",
            &["size"],
            45.0,
            0.8,
            "s",
        ),
        budget("lcp-ms", "content/budgets.yaml", &["lab"], 150.0, 3.0, "ms"),
    ];
    for page in 0..24_u32 {
        let mut slow = budget(
            &format!("page-{page:02}-ms"),
            "content/pages/budgets.yaml",
            &["field"],
            200.0 + f64::from(page) * 10.0,
            2.0,
            "ms",
        );
        slow.events.push(Event::Shift {
            at: 60 + 5 * page as usize,
            by: 6.0 + f64::from(page) * 0.25,
        });
        docs.budgets.push(slow);
    }
    docs
}

/// A repository of `count` budgets under `folders`, a few of them moving.
fn many(seed: u64, slug: &str, count: usize, folders: &dyn Fn(usize) -> String) -> Scenario {
    let mut scenario = Scenario::new(seed, 200);
    scenario.repository = slug.into();
    let labels = ["lab", "field", "size", "ci"];
    for index in 0..count {
        let mean = 50.0 + f64::from(u32::try_from(index % 97).unwrap_or(0)) * 7.0;
        let mut budget = budget(
            &format!("budget-{index:05}"),
            &format!("{}/budgets.yaml", folders(index)),
            &[labels[index % labels.len()]],
            mean,
            mean * 0.01,
            "ms",
        );
        match index % 50 {
            0 => budget.events.push(Event::Shift {
                at: 120 + index % 60,
                by: 8.0,
            }),
            1 => budget.events.push(Event::Shift {
                at: 150 + index % 40,
                by: -8.0,
            }),
            2 => budget.events.push(Event::Gradual {
                from: 100,
                commits: 60,
                by: 10.0,
            }),
            _ => {}
        }
        scenario.budgets.push(budget);
    }
    scenario
}

/// The 20 repositories of `scale`.
fn scale() -> Vec<Repository> {
    let deep = |index: usize| {
        format!(
            "services/svc-{}/area-{}/module-{}/part-{}/feature-{}",
            index % 5,
            index / 5 % 5,
            index / 25 % 4,
            index / 100 % 3,
            index / 300 % 2
        )
    };
    let mono = many(1000, "scale/monorepo", 5000, &deep);
    let history = generated(&mono, None);
    let change = pull_request(&history, 3000);
    let mut repositories = vec![Repository {
        slug: mono.repository.clone(),
        history,
        stages: vec![200],
        saves: Saves::Checkpoints,
        change: Some(change),
    }];
    let others: Vec<Repository> = std::thread::scope(|scope| {
        let generating: Vec<_> = (1..20_usize)
            .map(|number| {
                scope.spawn(move || {
                    let count = 5000 / 19 + usize::from(number <= 5000 % 19);
                    let shallow =
                        |index: usize| format!("apps/app-{}/area-{}", index % 6, index / 6 % 4);
                    let scenario = many(
                        1000 + number as u64,
                        &format!("scale/repo-{number:02}"),
                        count,
                        &shallow,
                    );
                    Repository {
                        slug: scenario.repository.clone(),
                        history: generated(&scenario, None),
                        stages: vec![200],
                        saves: Saves::Checkpoints,
                        change: None,
                    }
                })
            })
            .collect();
        generating
            .into_iter()
            .map(|handle| handle.join().expect("a repository generated"))
            .collect()
    });
    repositories.extend(others);
    repositories
}

/// The 20 repositories of `requests`: 200 base commits, one more at each later stage.
fn requests() -> Vec<Repository> {
    (1..=20_usize)
        .map(|number| {
            let shallow = |index: usize| format!("checks/area-{}", index % 3);
            let scenario = {
                let mut scenario = many(
                    2000 + number as u64,
                    &format!("fleet/repo-{number:02}"),
                    12,
                    &shallow,
                );
                scenario.commits = 202;
                scenario
            };
            Repository {
                slug: scenario.repository.clone(),
                history: generated(&scenario, None),
                stages: vec![200, 201, 202],
                saves: Saves::Checkpoints,
                change: None,
            }
        })
        .collect()
}

/// A pull request's result: the newest base run on its own head, keeping `keep` budgets, the
/// first of every hundred of them worse by twelve times its noise.
fn pull_request(history: &Generated, keep: usize) -> Change {
    let mut run = history.runs.last().expect("a measured run").clone();
    let newest = history.base.commits.first().expect("a base commit").clone();
    run.run.head_sha = format!("{:040x}", 0x7070_u64);
    run.run.run_id = "pull-7-run".into();
    run.run.run_url = format!(
        "https://github.com/{}/actions/runs/7",
        history.base.repository
    );
    run.run.completed_at = (newest.committed_at + Duration::hours(2)).to_rfc3339();
    run.run.catalog.truncate(keep);
    run.run.results.results.truncate(keep);
    for result in run.run.results.results.iter_mut().step_by(100) {
        if let Some(actual) = result.actual {
            let moved = actual * 1.15;
            let (verdict, headroom, percent) =
                onebudgetspec_core::judge(result.direction, result.threshold, moved);
            result.actual = Some(moved);
            result.verdict = verdict;
            result.headroom = Some(headroom);
            result.headroom_percent = percent;
        }
    }
    Change {
        reference: "pull/7".into(),
        branch: "feature/seven".into(),
        run,
    }
}

/// The compact history CI saved once `held` base commits had runs: every run up to them.
fn pack(history: &Generated, held: usize) -> Result<Vec<u8>, Failure> {
    let runs: Vec<MeasuredRun> = history
        .runs
        .iter()
        .zip(&history.measured)
        .filter(|(_, at)| **at < held)
        .map(|(run, _)| run.clone())
        .collect();
    let mut oldest_first = history.base.commits.clone();
    oldest_first.reverse();
    oldest_first.truncate(held);
    let packed = pack_append(None, &runs, &oldest_first)?;
    Ok(serde_json::to_vec(&packed.history)?)
}

/// `files` as the archive Actions serves for an artifact.
fn archive(files: &[(&str, &[u8])]) -> Result<Vec<u8>, Failure> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in files {
        writer.start_file(*name, options)?;
        writer.write_all(bytes)?;
    }
    Ok(writer.finish()?.into_inner())
}

/// One artifact as GitHub's REST API lists it.
fn artifact(
    id: u64,
    repository_id: u64,
    name: &str,
    size: usize,
    branch: &str,
    head_sha: &str,
    created_at: DateTime<Utc>,
) -> Value {
    json!({
        "id": id,
        "node_id": format!("MDg6QXJ0aWZhY3Q{id}"),
        "name": name,
        "size_in_bytes": size,
        "expired": false,
        "created_at": created_at,
        "updated_at": created_at,
        "expires_at": created_at + Duration::days(90),
        "workflow_run": {
            "id": 9_000_000 + id,
            "repository_id": repository_id,
            "head_repository_id": repository_id,
            "head_branch": branch,
            "head_sha": head_sha,
        },
    })
}

/// A listing as the stand-in serves it: its body, and the `ETag` of that body.
fn listing(artifacts: &[Value]) -> Value {
    let body = json!({"total_count": artifacts.len(), "artifacts": artifacts});
    let digest = Sha256::digest(body.to_string().as_bytes());
    let hex = digest.iter().fold(String::new(), |mut hex, byte| {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
        hex
    });
    json!({"etag": format!("W/\"{hex}\""), "body": body})
}

#[derive(Clone)]
/// What a stage holds of one repository: its listings by artifact name, its commits, and each archive's
/// files by artifact id.
struct Held {
    listings: BTreeMap<String, Value>,
    /// The base branch's commits, newest first.
    commits: Vec<Value>,
    files: BTreeMap<u64, Vec<(String, Vec<u8>)>>,
    newest: DateTime<Utc>,
}

/// Every stage of `repository`, the repository's number being `number`.
fn stages(repository: &Repository, number: u64) -> Result<Vec<Held>, Failure> {
    let mut history_artifacts: Vec<Value> = Vec::new();
    let mut files = BTreeMap::new();
    let mut held = Vec::new();
    let oldest_first: Vec<Commit> = repository
        .history
        .base
        .commits
        .iter()
        .rev()
        .cloned()
        .collect();
    let mut results_artifacts = Vec::new();
    let mut saved = 0;
    let mut change = match &repository.change {
        Some(change) => Some(change_artifact(change, number, &mut files)?),
        None => None,
    };
    for (stage, commits) in repository.stages.iter().enumerate() {
        // Every base push saves its own results. Those a compact file covers are listed as
        // GitHub lists them and never downloaded, so their archives are not written.
        for (run, at) in repository
            .history
            .runs
            .iter()
            .zip(&repository.history.measured)
        {
            if !(saved..*commits).contains(at) {
                continue;
            }
            let commit = &oldest_first[*at];
            let id = number * 10_000 + *at as u64 * 2;
            let bytes = serde_json::to_vec(run)?;
            results_artifacts.insert(
                0,
                artifact(
                    id,
                    number,
                    DEFAULT_RESULTS_ARTIFACT,
                    bytes.len(),
                    "main",
                    &commit.sha,
                    commit.committed_at + Duration::minutes(40),
                ),
            );
            if stage > 0 && repository.saves == Saves::Updates {
                files.insert(id, vec![(RUN_FILE.to_owned(), bytes)]);
            }
        }
        saved = *commits;
        if let Some(change) = change.take() {
            results_artifacts.insert(0, change);
        }
        let newest = &oldest_first[commits - 1];
        if stage == 0 || repository.saves == Saves::Checkpoints {
            let id = number * 10_000 + *commits as u64 * 2 + 1;
            let bytes = pack(&repository.history, *commits)?;
            history_artifacts.insert(
                0,
                artifact(
                    id,
                    number,
                    DEFAULT_HISTORY_ARTIFACT,
                    bytes.len(),
                    "main",
                    &newest.sha,
                    newest.committed_at + Duration::minutes(40),
                ),
            );
            files.insert(id, vec![(PACK_FILE.to_owned(), bytes)]);
        }
        let mut listings = BTreeMap::new();
        listings.insert(
            DEFAULT_HISTORY_ARTIFACT.to_owned(),
            listing(&history_artifacts),
        );
        listings.insert(
            DEFAULT_RESULTS_ARTIFACT.to_owned(),
            listing(&results_artifacts),
        );
        held.push(Held {
            listings,
            commits: oldest_first[..*commits].iter().rev().map(commit).collect(),
            files: files.clone(),
            newest: newest.committed_at,
        });
    }
    Ok(held)
}

/// `change`'s own results artifact, its archive put in `files`.
fn change_artifact(
    change: &Change,
    number: u64,
    files: &mut BTreeMap<u64, Vec<(String, Vec<u8>)>>,
) -> Result<Value, Failure> {
    let id = number * 10_000 + 9_000;
    let bytes = serde_json::to_vec(&change.run)?;
    let completed = DateTime::parse_from_rfc3339(&change.run.run.completed_at)?.with_timezone(&Utc);
    let listed = artifact(
        id,
        number,
        DEFAULT_RESULTS_ARTIFACT,
        bytes.len(),
        &change.branch,
        &change.run.run.head_sha,
        completed,
    );
    files.insert(id, vec![(RUN_FILE.to_owned(), bytes)]);
    Ok(listed)
}

/// One base commit as GitHub's REST API lists it.
fn commit(commit: &Commit) -> Value {
    json!({
        "sha": commit.sha,
        "html_url": commit.url,
        "parents": [],
        "commit": {
            "message": commit.summary,
            "author": {"name": commit.author, "date": commit.committed_at},
            "committer": {"name": commit.author, "date": commit.committed_at},
        },
    })
}

/// The provider a cache is filled from: a stage's listings and archives, as the stand-in
/// answers them through onevcs, at no cost.
struct Filled {
    held: Held,
}

impl Provider for Filled {
    fn workspace(&self, _: &Path) -> Result<Workspace, ProviderError> {
        Err(ProviderError::new("a corpus has no checkout"))
    }

    fn entries(&self, query: &EntriesQuery) -> Result<Listing, ProviderError> {
        let Some(listed) = self.held.listings.get(&query.artifact) else {
            return Ok(Listing::new(Vec::new(), true, None, Cost::default()));
        };
        let etag = listed["etag"].as_str().map(str::to_owned);
        if query.revision.is_some() && query.revision == etag {
            return Ok(Listing::unchanged(etag, Cost::default()));
        }
        let entries = listed["body"]["artifacts"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|artifact| {
                let at = |name: &str| {
                    artifact[name]
                        .as_str()
                        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
                        .map(|time| time.with_timezone(&Utc))
                        .unwrap_or_default()
                };
                let mut entry = ListedEntry::new(
                    artifact["id"].to_string(),
                    artifact["workflow_run"]["head_branch"]
                        .as_str()
                        .unwrap_or_default(),
                    artifact["workflow_run"]["head_sha"]
                        .as_str()
                        .unwrap_or_default(),
                    at("created_at"),
                );
                entry.expires_at = Some(at("expires_at"));
                entry
            })
            .collect();
        Ok(Listing::new(entries, true, etag, Cost::default()))
    }

    fn entry(&self, _: &str, key: &str, output: &Path) -> Result<Downloaded, ProviderError> {
        let files = key
            .parse::<u64>()
            .ok()
            .and_then(|id| self.held.files.get(&id))
            .ok_or_else(|| ProviderError::new(format!("no entry {key}")))?;
        for (name, bytes) in files {
            fs::write(output.join(name), bytes)
                .map_err(|error| ProviderError::new(error.to_string()))?;
        }
        Ok(Downloaded::new(
            files.iter().map(|(name, _)| name.clone()).collect(),
            Cost::default(),
        ))
    }

    fn commits(&self, _: &CommitsQuery) -> Result<CommitListing, ProviderError> {
        Ok(CommitListing::new(Vec::new(), true, Cost::default()))
    }
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), Failure> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, bytes)?;
    Ok(())
}

/// What writing one repository gave: its listings at each stage, the end of the window its
/// first stage's newest commit falls in, and its change, if any.
struct Written {
    stages: Vec<Value>,
    until: DateTime<Utc>,
    change: Option<Value>,
}

/// Write `repository`'s archives under `out`, and when `fill`, its part of the host cache.
fn write_repository(
    out: &Path,
    repository: &Repository,
    number: u64,
    fill: bool,
) -> Result<Written, Failure> {
    let held = stages(repository, number)?;
    for state in &held {
        for (id, files) in &state.files {
            let path = out.join("github/archives").join(format!("{id}.zip"));
            if !path.exists() {
                let borrowed: Vec<(&str, &[u8])> = files
                    .iter()
                    .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
                    .collect();
                write(&path, &archive(&borrowed)?)?;
            }
        }
    }
    if fill {
        let store = Store::new(
            Filled {
                held: held[0].clone(),
            },
            HostCache::new(out.join("cache")),
        )
        .with_notice(|_| {});
        let unit = Unit::new(repository.slug.clone());
        refresh(&store, std::slice::from_ref(&unit))?;
        if let Some(change) = &repository.change {
            change_result(&store, &unit, &change.run.run.head_sha)?;
        }
    }
    Ok(Written {
        stages: held
            .iter()
            .map(|state| json!({"listings": state.listings, "commits": state.commits}))
            .collect(),
        until: held[0].newest + Duration::hours(1),
        change: repository.change.as_ref().map(|change| {
            json!({
                "unit": repository.slug,
                "ref": change.reference,
                "head": change.run.run.head_sha,
                "results": change.run.run.results.results.len(),
            })
        }),
    })
}

fn main() -> Result<(), Failure> {
    let mut args = std::env::args().skip(1);
    let (Some(corpus), Some(out)) = (args.next(), args.next().map(PathBuf::from)) else {
        return Err(
            "usage: corpus <known|scale|requests> <out>; the out directory is replaced".into(),
        );
    };
    let (repositories, fill) = match corpus.as_str() {
        "known" => (known(), true),
        "scale" => (scale(), true),
        "requests" => (requests(), false),
        other => return Err(format!("no corpus {other:?}: give known, scale or requests").into()),
    };
    // Only a corpus, whole or cut short, is replaced: any other directory was named by mistake.
    if out.exists() {
        let held = fs::read_dir(&out)?.next().is_some();
        if held && !out.join("facts.json").is_file() && !out.join(PARTIAL).is_file() {
            return Err(format!(
                "{} holds something other than a corpus: name a new directory, or remove it",
                out.display()
            )
            .into());
        }
        fs::remove_dir_all(&out)?;
    }
    fs::create_dir_all(&out)?;
    fs::write(out.join(PARTIAL), "")?;
    let stage_count = repositories
        .iter()
        .map(|repository| repository.stages.len())
        .max()
        .unwrap_or(0);
    let mut states: Vec<BTreeMap<String, Value>> = vec![BTreeMap::new(); stage_count];
    let mut until = DateTime::<Utc>::MIN_UTC;
    let mut changes = Vec::new();
    // Compressing 200 archives a repository is most of the work, and no two repositories share any.
    let written: Vec<Result<Written, String>> = std::thread::scope(|scope| {
        let writing: Vec<_> = repositories
            .iter()
            .enumerate()
            .map(|(index, repository)| {
                let out = &out;
                scope.spawn(move || {
                    write_repository(out, repository, index as u64 + 1, fill)
                        .map_err(|error| format!("{}: {error}", repository.slug))
                })
            })
            .collect();
        writing
            .into_iter()
            .map(|handle| {
                handle
                    .join()
                    .unwrap_or_else(|_| Err("a repository's writer stopped".into()))
            })
            .collect()
    });
    for (repository, written) in repositories.iter().zip(written) {
        let written = written?;
        let last = written.stages.len() - 1;
        for (stage, state) in states.iter_mut().enumerate() {
            // A repository with fewer stages answers its last at every later one.
            state.insert(
                repository.slug.clone(),
                written.stages[stage.min(last)].clone(),
            );
        }
        until = until.max(written.until);
        changes.extend(written.change);
    }
    for (stage, repos) in states.iter().enumerate() {
        write(
            &out.join("github").join(format!("stage-{stage}.json")),
            serde_json::to_string(&json!({"repos": repos}))?.as_bytes(),
        )?;
    }
    let facts = json!({
        "corpus": corpus,
        "repositories": repositories.iter().map(|repository| &repository.slug).collect::<Vec<_>>(),
        "stages": stage_count,
        "until": until,
        "changes": changes,
    });
    write(
        &out.join("facts.json"),
        serde_json::to_string_pretty(&facts)?.as_bytes(),
    )?;
    fs::remove_file(out.join(PARTIAL))?;
    Ok(())
}
