//! `onebudgetspec-ui export`: the files `onebudgetspec history export` writes, through the
//! provider this binary links, so a static site needs no provider program installed.

use std::path::PathBuf;

use onebudgetspec_core::config;
use onebudgetspec_core::history::{self, ExportQuery, Reader};

use crate::api::configured_store;
use crate::serve::{refused, sources};

/// What `export` was asked.
pub(crate) struct Exporting {
    pub out: PathBuf,
    // llmlint: ignore[invalid_states_unrepresentable] Each was held to `Unit::problem` as it was parsed, and onebudgetspec's own `ExportQuery` takes the text.
    pub repositories: Vec<String>,
    pub refresh: bool,
    pub config: Option<PathBuf>,
    pub sets: Vec<String>,
}

/// Write the export; what was written, or why it could not be.
pub(crate) fn export(exporting: Exporting) -> Result<String, String> {
    let sources = sources(exporting.sets, exporting.config)?;
    let configuration = config::resolve(&sources).map_err(|error| refused(&error))?;
    let setup = configuration.history();
    let failed = |reason: &str| format!("{reason}\nnext: fix what it names, then run export again");
    let store = configured_store(setup, &sources).map_err(|error| failed(error.message()))?;
    let mut query = ExportQuery::new(exporting.out);
    query.units = exporting.repositories;
    query.refresh = exporting.refresh;
    let index = history::export(&Reader::new(&store, &sources, setup), &query)
        .map_err(|error| failed(&error.to_string()))?;
    let count = |count: usize, one: &str, many: &str| {
        format!("{count} {}", if count == 1 { one } else { many })
    };
    let mut text = vec![format!(
        "exported {} of {} to {}\n",
        count(index.rows.len(), "budget", "budgets"),
        count(index.units.len(), "repository", "repositories"),
        query.out.display()
    )];
    text.extend(index.notes.iter().map(|note| format!("note: {note}\n")));
    Ok(text.concat())
}
