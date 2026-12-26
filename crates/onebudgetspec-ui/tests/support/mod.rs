//! What this crate's journeys share: the fixture host every history test of this repository
//! reads, copied fresh beside an empty cache, and the released `onebudgetspec` to compare with.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};

pub const SITE: &str = "example.test/acme/site";
pub const SHOP: &str = "example.test/acme/shop";

pub fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A fresh copy of the fixture host and an empty host cache, configured as the command line's
/// journeys configure them.
pub struct Fixture {
    pub root: tempfile::TempDir,
}

impl Fixture {
    pub fn new() -> Self {
        Self::with_settings("")
    }

    pub fn with_settings(extra: &str) -> Self {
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

    pub fn environment(&self) -> Vec<(String, String)> {
        let path = |name: &str| self.root.path().join(name).display().to_string();
        vec![
            ("ONEBUDGETSPEC_CACHE_DIR".into(), path("cache")),
            ("HOME".into(), path("home")),
            ("XDG_CONFIG_HOME".into(), path("xdg")),
            ("APPDATA".into(), path("xdg")),
            ("LOCALAPPDATA".into(), path("home")),
        ]
    }

    /// Move the site's host to `later`, a later state of it the fixture holds.
    pub fn advance(&self, later: &str) {
        std::fs::write(
            self.root.path().join("host/repositories.json"),
            json!({SITE: later, SHOP: "shop"}).to_string(),
        )
        .unwrap();
    }
}

/// The stand-in provider's command line over the host in `root`.
pub fn provider_command(root: &Path) -> Vec<String> {
    // llmlint: ignore[shared_internals_are_a_project_not_a_reach_in] A fixture, not implementation: this project's inputs name it, so a change to it selects these tests, and an edge on `ui` would run them on every component's change.
    let provider = workspace().join("packages/ui/test/fixtures/provider.mjs");
    let paths = [provider, root.join("host")].map(|path| path.display().to_string());
    std::iter::once("node".to_owned()).chain(paths).collect()
}

pub fn copy(from: &Path, to: &Path) {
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
pub fn onebudgetspec() -> PathBuf {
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

/// Whether two documents say the same: equal but for the last bits of a figure, which a
/// binary built with other optimisations may round otherwise.
pub fn same(left: &Value, right: &Value) -> bool {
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
