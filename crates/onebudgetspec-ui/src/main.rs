//! The `onebudgetspec-ui` binary: prints what [`onebudgetspec_ui::run`] answers.

use std::io::Write;
use std::process::ExitCode;

fn main() -> ExitCode {
    let outcome = onebudgetspec_ui::run(std::env::args_os());
    // A closed pipe (`onebudgetspec-ui --help | head -1`) is not this program's failure.
    let _ = if outcome.to_stderr {
        std::io::stderr().write_all(outcome.text.as_bytes())
    } else {
        std::io::stdout().write_all(outcome.text.as_bytes())
    };
    ExitCode::from(u8::try_from(outcome.code).unwrap_or(1))
}
