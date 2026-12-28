//! What a crate linking `onebudgetspec-ui` as a library compiles, declared as the READMEs say to.

use std::path::{Path, PathBuf};
use std::process::Command;

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The `cargo add` command `readme` gives a library consumer, as its arguments.
fn declaration(readme: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(readme).unwrap();
    let command = text
        .lines()
        .find_map(|line| line.strip_prefix("cargo add onebudgetspec-ui"))
        .unwrap_or_else(|| panic!("{} gives no cargo add command", readme.display()));
    command.split_whitespace().map(str::to_owned).collect()
}

/// Run cargo in `directory`, answering what it printed.
fn cargo(directory: &Path, args: &[&str]) -> String {
    let output = Command::new(env!("CARGO"))
        .args(args)
        .current_dir(directory)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "cargo {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

/// Every package a new crate compiles on Linux once `flags` declare this one as its dependency.
/// It starts from the workspace's lockfile, so it resolves what is already downloaded.
fn compiled(flags: &[String]) -> Vec<String> {
    let consumer = tempfile::tempdir().unwrap();
    let root = consumer.path();
    std::fs::create_dir(root.join("src")).unwrap();
    std::fs::write(root.join("src/lib.rs"), "").unwrap();
    std::fs::write(
        root.join("Cargo.toml"),
        "[package]\nname = \"consumer\"\nversion = \"0.0.0\"\nedition = \"2024\"\n",
    )
    .unwrap();
    std::fs::copy(workspace().join("Cargo.lock"), root.join("Cargo.lock")).unwrap();
    let mut add = vec!["add", "--quiet", "--offline", "onebudgetspec-ui"];
    add.extend(["--path", env!("CARGO_MANIFEST_DIR")]);
    add.extend(flags.iter().map(String::as_str));
    cargo(root, &add);
    let target = "x86_64-unknown-linux-gnu";
    let tree = ["tree", "--offline", "--edges", "normal", "--prefix", "none"];
    cargo(root, &[&tree[..], &["--target", target]].concat())
        .lines()
        .filter_map(|line| line.split_whitespace().next().map(str::to_owned))
        .collect()
}

fn has(packages: &[String], name: &str) -> bool {
    packages.iter().any(|package| package == name)
}

#[test]
fn a_library_consumer_compiles_no_jemalloc() {
    for readme in ["README.md", "crates/onebudgetspec-ui/README.md"] {
        let packages = compiled(&declaration(&workspace().join(readme)));
        assert!(has(&packages, "onebudgetspec-core"), "{packages:?}");
        for allocator in ["tikv-jemallocator", "tikv-jemalloc-sys"] {
            assert!(!has(&packages, allocator), "{readme}: {packages:?}");
        }
    }
}

/// The default features are what `cargo install` builds the binary with.
#[test]
fn the_default_features_carry_the_binary_allocator() {
    assert!(has(&compiled(&[]), "tikv-jemallocator"));
}
