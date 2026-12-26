//! Budget history and trends for onebudgetspec: the budget API another Rust server can mount
//! ([`api::BudgetApi`]), and the `onebudgetspec-ui` command line, whose `serve` answers that
//! API and the built-in page on one address and whose `export` writes the same history as
//! static files.
//!
//! The binary in `main.rs` is a thin shell over [`run`], so the parsing and the answers are
//! one tested surface whichever way the crate is reached.

use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::PathBuf;

use clap::{Args, Parser, Subcommand};

pub mod api;
mod export;
mod judged;
mod page;
mod serve;

pub use api::{ApiError, BudgetApi, BudgetApiBuilder, ErrorCode, Refreshed, UnitSource};

/// The version every artifact of one release carries: the crate's, which the wheel
/// and the npm package are moved to in lockstep.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The address `serve` answers on when not told: this host alone.
pub const DEFAULT_BIND: &str = "127.0.0.1:8737";

/// Budget history and trends for onebudgetspec.
#[derive(Debug, Parser)]
#[command(name = "onebudgetspec-ui", version = VERSION, about, long_about = None)]
pub struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Serve the budget explorer and its API on one address.
    Serve(ServeArgs),
    /// Write the history as static files, for a page with no server behind it.
    Export(ExportArgs),
}

/// Where `onebudgetspec`'s settings come from, beside the environment and its files.
#[derive(Debug, Args)]
struct SettingsArgs {
    /// Read this settings file in place of the user's and the project's.
    #[arg(long, value_name = "FILE")]
    config: Option<PathBuf>,
    /// Set any onebudgetspec setting, such as `--set analysis.confidence=0.99` (repeatable).
    #[arg(long = "set", value_name = "PATH=VALUE")]
    sets: Vec<String>,
}

/// `serve`'s arguments.
#[derive(Debug, Args)]
struct ServeArgs {
    /// The repositories to show, such as `owner/name`; the configured ones when none are
    /// given, else the working directory's own.
    // llmlint: ignore[invalid_states_unrepresentable] onebudgetspec owns what names a repository (`Unit::problem`), which `serve` asks before it builds anything; parsing it here too would be a second rule to keep in step.
    #[arg(value_name = "REPOSITORY")]
    repositories: Vec<String>,
    #[command(flatten)]
    settings: SettingsArgs,
    /// The address to answer on; a port of 0 picks a free one.
    #[arg(long, value_name = "ADDRESS", default_value = DEFAULT_BIND)]
    bind: SocketAddr,
}

/// `export`'s arguments.
#[derive(Debug, Args)]
struct ExportArgs {
    /// The directory to write; an earlier export there is replaced.
    #[arg(long, value_name = "DIR")]
    out: PathBuf,
    /// The repositories to export, such as `owner/name`; the configured ones when none are
    /// given, else the working directory's own.
    // llmlint: ignore[invalid_states_unrepresentable] `named` holds each to onebudgetspec's own rule as it is parsed, and its `ExportQuery` takes the text.
    #[arg(value_name = "REPOSITORY", value_parser = named)]
    repositories: Vec<String>,
    /// Look for newer results first.
    #[arg(long)]
    refresh: bool,
    #[command(flatten)]
    settings: SettingsArgs,
}

/// A repository's name, by onebudgetspec's own rule of what names one.
fn named(text: &str) -> Result<String, String> {
    match UnitSource::new(text).problem() {
        Some(problem) => Err(problem),
        None => Ok(text.to_owned()),
    }
}

/// The standard stream an [`Outcome`]'s text is printed on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    /// Standard output: an answer the caller asked for.
    Stdout,
    /// Standard error: a diagnostic.
    Stderr,
}

/// What one invocation ended with: the text to print, where to print it, and the
/// process exit code.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The exit code: 0 for success and for `--help`/`--version`, 1 when serving or exporting
    /// failed, 2 for a usage error.
    pub code: i32,
    /// The text to print.
    pub text: String,
    /// The stream `text` is printed on.
    pub stream: Stream,
}

/// Parse `args` (the program name first) and answer the invocation.
///
/// `--help` and `--version` answer on standard output with code 0; an unknown argument
/// answers with clap's usage error on standard error and code 2. `serve` answers until the
/// process is interrupted or terminated, printing the address it answers on first, and then
/// answers with code 0, or with code 1 and the reason when it could not serve. `export` answers
/// with code 0 once its files are written, or with code 1 and the reason when history could not
/// be read or written.
pub fn run<I, T>(args: I) -> Outcome
where
    I: IntoIterator<Item = T>,
    T: Into<OsString> + Clone,
{
    match Cli::try_parse_from(args) {
        Ok(Cli { command: None }) => Outcome {
            code: 0,
            text: format!(
                "onebudgetspec-ui {VERSION}\nServe the explorer with `onebudgetspec-ui serve`, or \
                 write it as files with `onebudgetspec-ui export --out DIR`; `onebudgetspec-ui --help` says more.\n"
            ),
            stream: Stream::Stdout,
        },
        Ok(Cli {
            command: Some(Command::Serve(args)),
        }) => match serve::serve(serve::Serving {
            repositories: args.repositories,
            config: args.settings.config,
            sets: args.settings.sets,
            bind: args.bind,
        }) {
            Ok(()) => Outcome {
                code: 0,
                text: String::new(),
                stream: Stream::Stderr,
            },
            Err(reason) => failure(&reason),
        },
        Ok(Cli {
            command: Some(Command::Export(args)),
        }) => match export::export(export::Exporting {
            out: args.out,
            repositories: args.repositories,
            refresh: args.refresh,
            config: args.settings.config,
            sets: args.settings.sets,
        }) {
            Ok(text) => Outcome {
                code: 0,
                text,
                stream: Stream::Stdout,
            },
            Err(reason) => failure(&reason),
        },
        Err(error) => Outcome {
            code: error.exit_code(),
            text: error.render().to_string(),
            stream: if error.use_stderr() {
                Stream::Stderr
            } else {
                Stream::Stdout
            },
        },
    }
}

/// A command that could not do what it was asked, and why.
fn failure(reason: &str) -> Outcome {
    Outcome {
        code: 1,
        text: format!("onebudgetspec-ui: {reason}\n"),
        stream: Stream::Stderr,
    }
}

#[cfg(test)]
mod tests {
    use super::{Stream, VERSION, run};

    #[test]
    fn version_names_the_crate_version() {
        let outcome = run(["onebudgetspec-ui", "--version"]);
        assert_eq!(outcome.code, 0);
        assert_eq!(outcome.stream, Stream::Stdout);
        assert_eq!(outcome.text, format!("onebudgetspec-ui {VERSION}\n"));
    }

    #[test]
    fn an_unknown_flag_is_a_usage_error() {
        let outcome = run(["onebudgetspec-ui", "--frobnicate"]);
        assert_eq!(outcome.code, 2);
        assert_eq!(outcome.stream, Stream::Stderr);
        assert!(outcome.text.contains("--frobnicate"), "{}", outcome.text);
    }

    #[test]
    fn no_arguments_points_at_serve_and_help() {
        let outcome = run(["onebudgetspec-ui"]);
        assert_eq!(outcome.code, 0);
        assert!(outcome.text.contains("serve"), "{}", outcome.text);
        assert!(outcome.text.contains("--help"), "{}", outcome.text);
    }

    #[test]
    fn a_bind_that_is_no_address_is_a_usage_error() {
        let outcome = run(["onebudgetspec-ui", "serve", "--bind", "here"]);
        assert_eq!(outcome.code, 2);
        assert!(outcome.text.contains("--bind"), "{}", outcome.text);
    }
}
