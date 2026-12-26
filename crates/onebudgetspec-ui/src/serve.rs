//! `onebudgetspec-ui serve`: the API under `/api/` and the built-in page under `/`, on one
//! address.

use std::io::Write as _;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use axum::Router;
use onebudgetspec_core::config::{self, Sources};
use onebudgetspec_core::history::Unit;

use crate::api::BudgetApi;

/// The variable that shortens or lengthens how long after a unit's last look a refresh sends
/// nothing remote, in whole seconds; [`crate::api::QUIET`] when unset. A journey that steps a
/// browser's clock through an hour sets it to 0, since the server's clock does not step.
pub const QUIET_ENV: &str = "ONEBUDGETSPEC_UI_QUIET_SECONDS";

/// What `serve` was asked.
pub(crate) struct Serving {
    // llmlint: ignore[invalid_states_unrepresentable] As typed: `serve` turns each into onebudgetspec's `Unit` first, refusing those `Unit::problem` does.
    pub repositories: Vec<String>,
    pub config: Option<PathBuf>,
    pub sets: Vec<String>,
    pub bind: SocketAddr,
}

/// Serve until interrupted or terminated; why it could not, when it could not.
pub(crate) fn serve(serving: Serving) -> Result<(), String> {
    let sources = sources(serving.sets, serving.config)?;
    let configuration = config::resolve(&sources).map_err(|e| refused(&e))?;
    let mut builder = BudgetApi::builder().config(sources);
    if !serving.repositories.is_empty() {
        let configured = &configuration.history().repositories;
        let units: Vec<Unit> = serving
            .repositories
            .iter()
            .map(|name| {
                configured
                    .iter()
                    .find(|unit| unit.repository == *name)
                    .cloned()
                    .unwrap_or_else(|| Unit::new(name.clone()))
            })
            .collect();
        if let Some(problem) = units.iter().find_map(Unit::problem) {
            return Err(format!(
                "{problem}\nnext: name each repository as OWNER/NAME"
            ));
        }
        builder = builder.units(move || units.clone());
    }
    if let Some(text) = std::env::var_os(QUIET_ENV) {
        let seconds = text
            .to_str()
            .and_then(|text| text.parse::<u64>().ok())
            .ok_or_else(|| {
                format!("{QUIET_ENV} must be a whole number of seconds; unset it for the default")
            })?;
        builder = builder.quiet(Duration::from_secs(seconds));
    }
    let api = builder.build().map_err(|error| {
        format!(
            "{}\nnext: fix what it names, then run serve again",
            error.message()
        )
    })?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("could not start the server's runtime: {error}"))?;
    runtime.block_on(answer(api, serving.bind))
}

/// Where every setting comes from: this process, its flags the last word.
pub(crate) fn sources(sets: Vec<String>, config: Option<PathBuf>) -> Result<Sources, String> {
    Sources::from_process(sets, config).map_err(|error| refused(&error))
}

/// A setting refused, and what to do about it.
pub(crate) fn refused(error: &config::ConfigError) -> String {
    format!(
        "{error}\nnext: fix the setting it names; `onebudgetspec config show` prints the settings in force"
    )
}

async fn answer(api: BudgetApi, bind: SocketAddr) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind(bind).await.map_err(|error| {
        format!("could not listen on {bind}: {error}\nnext: pick another address with --bind, such as 127.0.0.1:0")
    })?;
    let address = listener
        .local_addr()
        .map_err(|error| format!("could not read the address listened on: {error}"))?;
    let count = api.unit_sources().len();
    let mut stdout = std::io::stdout();
    // The one line a person or a script reads the address from; a closed pipe is no failure.
    let _ = writeln!(
        stdout,
        "onebudgetspec-ui: serving {count} {} at http://{address}/",
        if count == 1 {
            "repository"
        } else {
            "repositories"
        }
    );
    let _ = stdout.flush();
    // llmlint: ignore[authorization_enforced_server_side] A one-person local server with no accounts: it binds this host alone unless `--bind` says otherwise, and the README says to put authentication in front before others can reach it.
    let app = Router::new()
        .nest("/api", api.router())
        .merge(crate::page::router());
    axum::serve(listener, app)
        .with_graceful_shutdown(stopped())
        .await
        .map_err(|error| format!("the server stopped: {error}"))
}

/// Resolves once the process is interrupted, or on Unix terminated.
async fn stopped() {
    let interrupted = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    {
        let Ok(mut terminated) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        else {
            return interrupted.await;
        };
        tokio::select! {
            () = interrupted => {}
            _ = terminated.recv() => {}
        }
    }
    #[cfg(not(unix))]
    interrupted.await;
}
