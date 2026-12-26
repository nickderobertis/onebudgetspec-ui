//! `onebudgetspec-ui export`, run as a person runs it, over the fixture host every history test
//! of this repository reads: what it writes is held to the released `onebudgetspec history
//! export` over the same history, and read by the library's own static source.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, Output};

use serde_json::{Value, json};

mod support;

use support::{Fixture, SHOP, SITE, onebudgetspec, same, workspace};

/// `program` with `args` in `fixture`'s directory and environment.
fn run(program: impl AsRef<std::ffi::OsStr>, fixture: &Fixture, args: &[&str]) -> Output {
    Command::new(program)
        .args(args)
        .current_dir(fixture.root.path())
        .env_remove("ONEBUDGETSPEC_CONFIG")
        .envs(fixture.environment())
        .output()
        .unwrap()
}

fn export(fixture: &Fixture, args: &[&str]) -> Output {
    let args: Vec<&str> = std::iter::once("export")
        .chain(args.iter().copied())
        .collect();
    run(
        assert_cmd::cargo::cargo_bin("onebudgetspec-ui"),
        fixture,
        &args,
    )
}

/// `export --out OUT` with `args`, which succeeds; the files it wrote.
#[track_caller]
fn exported(fixture: &Fixture, out: &str, args: &[&str]) -> BTreeMap<String, Value> {
    let output = export(fixture, &[&["--out", out], args].concat());
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    files(&fixture.root.path().join(out))
}

/// Every file under `directory`, parsed, by its path inside it.
fn files(directory: &Path) -> BTreeMap<String, Value> {
    let mut found = BTreeMap::new();
    let mut folders = vec![directory.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let name = path.strip_prefix(directory).unwrap();
                let name = name.to_str().unwrap().replace('\\', "/");
                found.insert(
                    name,
                    serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap(),
                );
            }
        }
    }
    found
}

/// `document` without the time it was taken: when it was answered, and the end of its window.
fn untimed(mut document: Value) -> Value {
    if let Some(object) = document.as_object_mut() {
        object.remove("observed_at");
    }
    if let Some(window) = document.get_mut("window").and_then(Value::as_object_mut) {
        window.remove("until");
    }
    document
}

/// Each exported repository, in order.
fn units(files: &BTreeMap<String, Value>) -> Vec<&str> {
    files["index.json"]["units"]
        .as_array()
        .unwrap()
        .iter()
        .map(|unit| unit["unit"].as_str().unwrap())
        .collect()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn the_export_is_the_released_command_lines_and_the_static_source_reads_it() {
    let fixture = Fixture::new();
    let output = export(&fixture, &["--out", "mine"]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "exported 84 budgets of 2 repositories to mine\n"
    );
    let theirs = run(
        onebudgetspec(),
        &fixture,
        &["history", "export", "--out", "theirs"],
    );
    assert!(theirs.status.success(), "{theirs:?}");

    let mine = files(&fixture.root.path().join("mine"));
    let theirs = files(&fixture.root.path().join("theirs"));
    assert!(mine.len() > 84, "{} files", mine.len());
    assert_eq!(
        mine.keys().collect::<Vec<_>>(),
        theirs.keys().collect::<Vec<_>>()
    );
    for (name, document) in mine {
        let released = untimed(theirs[&name].clone());
        assert!(same(&untimed(document), &released), "{name} differs");
    }

    // llmlint: ignore[shared_internals_are_a_project_not_a_reach_in] The reader the export is for, run as a program and never linked: this project's inputs name it, so a change to it selects this journey, and an edge on `ui` would run every test here on every component's change.
    let reader = workspace().join("packages/ui/src/data/static.ts");
    let script = format!(
        "import {{ readFileSync }} from 'node:fs';
         const {{ createStaticSource }} = await import({reader});
         const fetch = async (url) => new Response(readFileSync(url));
         const source = createStaticSource({{ baseUrl: {out}, fetch }});
         const {{ totals, rows }} = await source.list({{ limit: 1000 }});
         const {{ unit, file, id }} = rows.find((row) => row.id === 'ttfb-ms');
         const {{ points }} = await source.budget({{ unit, file, id, since: '2025-12-01' }});
         console.log(JSON.stringify([totals.budgets, rows.length, points.length > 0]));",
        reader = json!(reader),
        out = json!(fixture.root.path().join("mine")),
    );
    let read = run("bun", &fixture, &["-e", &script]);
    assert!(read.status.success(), "{}", stderr(&read));
    assert_eq!(
        serde_json::from_slice::<Value>(&read.stdout).unwrap(),
        json!([84, 84, true])
    );
}

/// `file` of the fixture's host, rewritten by `edit`.
fn rewrite(fixture: &Fixture, file: &str, edit: impl FnOnce(&mut Value)) {
    let path = fixture.root.path().join("host").join(file);
    let mut document = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    edit(&mut document);
    std::fs::write(path, document.to_string()).unwrap();
}

#[test]
fn one_budget_is_counted_as_one_and_a_saved_file_left_out_is_named_with_its_reason() {
    const HISTORY: &str = "shop/files/history-f9aba7d3d1d8/budget-history.json";
    let fixture = Fixture::new();
    // The shop's history of its first budget alone: its catalog and each run's results name
    // budgets by their place in the list.
    rewrite(&fixture, HISTORY, |history| {
        history["budgets"].as_array_mut().unwrap().truncate(1);
        history["catalogs"] = json!([[0]]);
        for run in history["runs"].as_array_mut().unwrap() {
            run["results"].as_array_mut().unwrap().truncate(1);
        }
    });
    let whole = export(&fixture, &["--out", "site", SHOP]);
    assert_eq!(whole.status.code(), Some(0), "{whole:?}");
    assert_eq!(
        String::from_utf8_lossy(&whole.stdout),
        "exported 1 budget of 1 repository to site\n"
    );

    let damaged = Fixture::new();
    rewrite(&damaged, HISTORY, |history| {
        history["budgets"].as_array_mut().unwrap().truncate(1);
    });
    let output = export(&damaged, &["--out", "site", SHOP]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let index = &files(&damaged.root.path().join("site"))["index.json"];
    let [note] = index["notes"].as_array().unwrap().as_slice() else {
        panic!("one saved file was left out: {}", index["notes"]);
    };
    let note = note.as_str().unwrap();
    assert!(
        note.contains("a catalog names a budget that is not listed"),
        "{note}"
    );
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        format!("exported 0 budgets of 1 repository to site\nnote: {note}\n")
    );
}

#[test]
fn it_exports_the_repositories_named_else_the_settings_files_under_the_settings_given() {
    let fixture = Fixture::new();
    let named = exported(&fixture, "named", &[SHOP]);
    assert_eq!(units(&named), [SHOP]);

    // Another settings file, naming the shop alone, in place of the project's.
    let project = std::fs::read_to_string(fixture.root.path().join("onebudgetspec.yaml")).unwrap();
    let shop_alone = project.replace(&format!("  - repository: {SITE}\n"), "");
    std::fs::write(fixture.root.path().join("shop.yaml"), shop_alone).unwrap();
    let configured = exported(&fixture, "configured", &["--config", "shop.yaml"]);
    assert_eq!(units(&configured), [SHOP]);
    let over = exported(&fixture, "over", &["--config", "shop.yaml", SITE]);
    assert_eq!(units(&over), [SITE]);

    // With none named anywhere, the repository of the working directory.
    let unnamed = project.split("repositories:").next().unwrap();
    std::fs::write(fixture.root.path().join("unnamed.yaml"), unnamed).unwrap();
    let own = exported(&fixture, "own", &["--config", "unnamed.yaml"]);
    assert_eq!(units(&own), [SITE]);

    let set = exported(
        &fixture,
        "set",
        &["--set", "analysis.min_noise_ratio=9", SHOP],
    );
    let ratio = |files: &BTreeMap<String, Value>| {
        files["index.json"]["units"][0]["analysis"]["min_noise_ratio"]["value"].clone()
    };
    assert_eq!(ratio(&named), json!(3.0));
    assert_eq!(ratio(&set), json!(9.0));
    let changes = |files: &BTreeMap<String, Value>| {
        let rows = files["index.json"]["rows"].as_array().unwrap();
        rows.iter()
            .map(|row| row["changes"].as_array().unwrap().len())
            .sum::<usize>()
    };
    assert!(changes(&set) < changes(&named));
}

#[test]
fn a_result_saved_since_is_in_the_export_written_with_refresh() {
    let fixture = Fixture::new();
    let runs =
        |files: &BTreeMap<String, Value>| files["index.json"]["units"][0]["runs"].as_u64().unwrap();
    let before = runs(&exported(&fixture, "site", &[SITE]));
    fixture.advance("later-1");
    assert_eq!(runs(&exported(&fixture, "site", &[SITE])), before);
    assert_eq!(
        runs(&exported(&fixture, "site", &["--refresh", SITE])),
        before + 1
    );
}

#[test]
fn a_history_it_cannot_read_and_a_folder_it_cannot_write_exit_1_with_the_reason() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.root.path().join("host/fails.json"),
        json!([{"op": "entries"}]).to_string(),
    )
    .unwrap();
    let unread = export(&fixture, &["--out", "site", SITE]);
    assert_eq!(unread.status.code(), Some(1), "{unread:?}");
    assert!(
        stderr(&unread).contains("the host refused entries"),
        "{unread:?}"
    );
    assert!(unread.stdout.is_empty(), "{unread:?}");
    assert!(!fixture.root.path().join("site/index.json").exists());

    // The provider fails once: the same export then reads, and is stopped by its folder alone.
    std::fs::write(fixture.root.path().join("taken"), "a file").unwrap();
    let unwritten = export(&fixture, &["--out", "taken/site", SITE]);
    assert_eq!(unwritten.status.code(), Some(1), "{unwritten:?}");
    assert!(stderr(&unwritten).contains("cannot write"), "{unwritten:?}");
    assert!(stderr(&unwritten).contains("taken"), "{unwritten:?}");

    let unset = export(
        &fixture,
        &["--out", "site", "--set", "analysis.confidence=7"],
    );
    assert_eq!(unset.status.code(), Some(1), "{unset:?}");
    assert!(stderr(&unset).contains("analysis.confidence"), "{unset:?}");
}

#[test]
fn a_missing_out_and_a_blank_repository_are_usage_errors() {
    let fixture = Fixture::new();
    let missing = export(&fixture, &[SITE]);
    assert_eq!(missing.status.code(), Some(2), "{missing:?}");
    assert!(stderr(&missing).contains("--out"), "{missing:?}");
    let blank = export(&fixture, &["--out", "site", " "]);
    assert_eq!(blank.status.code(), Some(2), "{blank:?}");
    assert!(stderr(&blank).contains("empty repository"), "{blank:?}");
}
