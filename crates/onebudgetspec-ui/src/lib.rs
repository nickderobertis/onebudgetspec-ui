//! The `onebudgetspec-ui` command line: what the binary parses and answers.
//!
//! The binary in `main.rs` is a thin shell over [`run`], so the parsing and the
//! answers are one tested surface whichever way the crate is reached.

use std::ffi::OsString;

use clap::Parser;

/// The version every artifact of one release carries: the crate's, which the wheel
/// and the npm package are moved to in lockstep.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Budget history and trends for onebudgetspec.
#[derive(Debug, Parser)]
#[command(name = "onebudgetspec-ui", version = VERSION, about, long_about = None)]
pub struct Cli {}

/// What one invocation ended with: the text to print, where to print it, and the
/// process exit code.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The exit code: 0 for success and for `--help`/`--version`, 2 for a usage error.
    pub code: i32,
    /// The text to print.
    pub text: String,
    /// Whether `text` goes to standard error rather than standard output.
    pub to_stderr: bool,
}

/// Parse `args` (the program name first) and answer the invocation.
///
/// `--help` and `--version` answer on standard output with code 0; an unknown
/// argument answers with clap's usage error on standard error and code 2.
pub fn run<I, T>(args: I) -> Outcome
where
    I: IntoIterator<Item = T>,
    T: Into<OsString> + Clone,
{
    match Cli::try_parse_from(args) {
        Ok(Cli {}) => Outcome {
            code: 0,
            text: format!(
                "onebudgetspec-ui {VERSION}\nNo command yet: run `onebudgetspec-ui --help`.\n"
            ),
            to_stderr: false,
        },
        Err(error) => Outcome {
            code: error.exit_code(),
            text: error.render().to_string(),
            to_stderr: error.use_stderr(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::{VERSION, run};

    #[test]
    fn version_names_the_crate_version() {
        let outcome = run(["onebudgetspec-ui", "--version"]);
        assert_eq!(outcome.code, 0);
        assert!(!outcome.to_stderr);
        assert_eq!(outcome.text, format!("onebudgetspec-ui {VERSION}\n"));
    }

    #[test]
    fn an_unknown_flag_is_a_usage_error() {
        let outcome = run(["onebudgetspec-ui", "--frobnicate"]);
        assert_eq!(outcome.code, 2);
        assert!(outcome.to_stderr);
        assert!(outcome.text.contains("--frobnicate"), "{}", outcome.text);
    }

    #[test]
    fn no_arguments_points_at_help() {
        let outcome = run(["onebudgetspec-ui"]);
        assert_eq!(outcome.code, 0);
        assert!(outcome.text.contains("--help"), "{}", outcome.text);
    }
}
