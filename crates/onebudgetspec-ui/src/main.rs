//! The `onebudgetspec-ui` binary: prints what [`onebudgetspec_ui::run`] answers.

use std::io::{ErrorKind, Write};
use std::process::ExitCode;

use onebudgetspec_ui::Stream;

/// glibc keeps what onebudgetspec's many short threads free in an arena for each, so a server
/// asked about one window after another would grow by hundreds of megabytes; this gives it back.
#[cfg(all(feature = "jemalloc", target_os = "linux", target_env = "gnu"))]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

fn main() -> ExitCode {
    let outcome = onebudgetspec_ui::run(std::env::args_os());
    let written = match outcome.stream {
        Stream::Stdout => std::io::stdout().write_all(outcome.text.as_bytes()),
        Stream::Stderr => std::io::stderr().write_all(outcome.text.as_bytes()),
    };
    match written {
        // A closed pipe (`onebudgetspec-ui --help | head -1`) is not this program's failure.
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::BrokenPipe => {}
        Err(error) => {
            let _ = writeln!(
                std::io::stderr(),
                "onebudgetspec-ui: could not write its output: {error}; check the destination \
                 it was redirected to has space and is writable"
            );
            return ExitCode::FAILURE;
        }
    }
    ExitCode::from(u8::try_from(outcome.code).unwrap_or(1))
}
