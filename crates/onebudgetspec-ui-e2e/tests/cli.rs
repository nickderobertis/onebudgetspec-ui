//! The compiled binary, run as a user runs it: arguments in, exit code and output out.

use assert_cmd::Command;
use predicates::prelude::predicate;

fn binary() -> Command {
    Command::cargo_bin("onebudgetspec-ui").expect("cargo built the onebudgetspec-ui binary")
}

#[test]
fn version_prints_the_crate_version_and_succeeds() {
    binary()
        .arg("--version")
        .assert()
        .success()
        .stdout(format!("onebudgetspec-ui {}\n", env!("CARGO_PKG_VERSION")))
        .stderr("");
}

#[test]
fn help_describes_the_command_and_its_flags() {
    binary()
        .arg("--help")
        .assert()
        .success()
        .stdout(predicate::str::contains(
            "Budget history and trends for onebudgetspec",
        ))
        .stdout(predicate::str::contains("--version"))
        .stdout(predicate::str::contains("Usage: onebudgetspec-ui"));
}

#[test]
fn an_unknown_flag_fails_with_usage_on_stderr() {
    binary()
        .arg("--frobnicate")
        .assert()
        .code(2)
        .stdout("")
        .stderr(predicate::str::contains(
            "unexpected argument '--frobnicate'",
        ))
        .stderr(predicate::str::contains("Usage: onebudgetspec-ui"));
}

#[test]
fn no_arguments_points_at_help() {
    binary()
        .assert()
        .success()
        .stdout(predicate::str::contains("run `onebudgetspec-ui --help`"));
}
