//! Embeds the built explorer page into the binary, so `onebudgetspec-ui serve` needs nothing
//! beside it. The page is read from `ONEBUDGETSPEC_UI_PAGE` when set, else from `page/` beside
//! this manifest (where a packaged crate carries it), else from the workspace's
//! `apps/explorer/dist`. With none built, a page saying how to build it stands in.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs};

// No committed test builds the crate once per place a page can come from: each is a rebuild of
// the whole binary, over a minute, for a three-line choice. The workspace's page is proven by every
// explorer journey, and the packaged `page/` by the install journeys, which refuse a wheel that
// serves the page saying it was not built.
fn main() {
    println!("cargo::rerun-if-env-changed=ONEBUDGETSPEC_UI_PAGE");
    let manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap_or_default());
    let candidates = [
        env::var_os("ONEBUDGETSPEC_UI_PAGE").map(PathBuf::from),
        Some(manifest.join("page")),
        Some(manifest.join("../../apps/explorer/dist")),
    ];
    for candidate in candidates.iter().flatten() {
        println!("cargo::rerun-if-changed={}", candidate.display());
    }
    let page = candidates
        .into_iter()
        .flatten()
        .find(|directory| directory.join("index.html").is_file());
    let mut files = Vec::new();
    if let Some(page) = &page {
        collect(page, page, &mut files);
    }
    files.sort();
    let mut source =
        String::from("/// Every file of the built page, by its path from the page's root.\n");
    source.push_str("pub(crate) static FILES: &[(&str, &[u8])] = &[\n");
    for (name, path) in &files {
        let _ = writeln!(
            source,
            "    ({name:?}, include_bytes!({:?})),",
            path.display().to_string()
        );
    }
    source.push_str("];\n");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap_or_default());
    if let Err(error) = fs::write(out.join("page.rs"), source) {
        println!("cargo::error=could not write the embedded page's index: {error}");
    }
}

/// Every file under `directory`, by its `/`-separated path from `root`.
fn collect(root: &Path, directory: &Path, files: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(root, &path, files);
        } else if let Ok(relative) = path.strip_prefix(root) {
            let name = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let absolute = fs::canonicalize(&path).unwrap_or(path);
            files.push((name, absolute));
        }
    }
}
