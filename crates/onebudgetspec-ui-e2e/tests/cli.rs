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
fn no_arguments_points_at_serve_export_and_help() {
    binary()
        .assert()
        .success()
        .stdout(predicate::str::contains("onebudgetspec-ui serve"))
        .stdout(predicate::str::contains(
            "onebudgetspec-ui export --out DIR",
        ))
        .stdout(predicate::str::contains("onebudgetspec-ui --help"));
}

/// The binary as a plain process, for a test that hands it its own stdout.
fn process() -> std::process::Command {
    std::process::Command::new(assert_cmd::cargo::cargo_bin("onebudgetspec-ui"))
}

/// Output that cannot be written is a failure, never a silent success: `/dev/full`
/// refuses every write with "no space left on device".
#[cfg(target_os = "linux")]
#[test]
fn output_that_cannot_be_written_fails_naming_the_cause() {
    let full = std::fs::OpenOptions::new()
        .write(true)
        .open("/dev/full")
        .expect("Linux provides /dev/full");
    let output = process()
        .arg("--version")
        .stdout(full)
        .output()
        .expect("the binary runs");
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("could not write its output"), "{stderr}");
}

/// A reader that has already gone closes the pipe before the binary writes; the
/// program it fed stopped reading on purpose, so this is no failure.
#[test]
fn a_closed_pipe_is_not_a_failure() {
    let (reader, writer) = std::io::pipe().expect("an anonymous pipe");
    drop(reader);
    let output = process()
        .arg("--help")
        .stdout(writer)
        .output()
        .expect("the binary runs");
    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
}
