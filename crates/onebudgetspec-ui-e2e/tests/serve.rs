//! `onebudgetspec-ui serve`, run as a person runs it: the built-in page and the API on one
//! address, over the fixture host every history test of this repository reads, through the
//! stand-in provider program the released command line's own journeys use.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use serde_json::{Value, json};

const SITE: &str = "example.test/acme/site";
const SHOP: &str = "example.test/acme/shop";

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A copy of the fixture host, an empty cache and a settings file naming both repositories.
struct Fixture {
    root: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        copy(
            &workspace().join("packages/ui/test/fixtures/host"),
            &root.path().join("host"),
        );
        for name in ["cache", "home", "xdg"] {
            std::fs::create_dir_all(root.path().join(name)).unwrap();
        }
        // llmlint: ignore[shared_internals_are_a_project_not_a_reach_in] A fixture, not implementation: this project's inputs name it, so a change to it selects these journeys, and an edge on `ui` would run them on every component's change.
        let provider = workspace().join("packages/ui/test/fixtures/provider.mjs");
        std::fs::write(
            root.path().join("onebudgetspec.yaml"),
            format!(
                "provider: {}\ncache: {{from: host}}\nrepositories:\n  - repository: {SITE}\n  - repository: {SHOP}\n",
                json!(["node", provider, root.path().join("host")])
            ),
        )
        .unwrap();
        Self { root }
    }

    /// The binary, in this fixture's directory, with no ambient onebudgetspec settings.
    fn command(&self) -> Command {
        let mut command = Command::new(assert_cmd::cargo::cargo_bin("onebudgetspec-ui"));
        let path = |name: &str| self.root.path().join(name);
        command
            .current_dir(self.root.path())
            .env_remove("ONEBUDGETSPEC_CONFIG")
            .env_remove("ONEBUDGETSPEC_UI_QUIET_SECONDS")
            .env("ONEBUDGETSPEC_CACHE_DIR", path("cache"))
            .env("HOME", path("home"))
            .env("XDG_CONFIG_HOME", path("xdg"));
        command
    }

    /// `serve` with `args`, once it has said where it answers.
    fn serve(&self, args: &[&str]) -> Served {
        let mut child = self
            .command()
            .arg("serve")
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let address = line
            .split("http://")
            .nth(1)
            .and_then(|rest| rest.strip_suffix("/\n"))
            .unwrap_or_else(|| panic!("serve said no address: {line:?}"))
            .to_owned();
        Served {
            child,
            address,
            line,
        }
    }
}

fn copy(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

/// A running server: stopped as a person stops it when dropped.
struct Served {
    child: Child,
    address: String,
    line: String,
}

impl Served {
    /// `method path` with `body`: the status, the headers and the body.
    fn ask(&self, method: &str, path: &str, body: &str) -> (u16, String, Vec<u8>) {
        let mut stream = TcpStream::connect(&self.address).unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            self.address,
            body.len()
        )
        .unwrap();
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).unwrap();
        let split = answer
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap();
        let head = String::from_utf8(answer[..split].to_vec()).unwrap();
        let status = head.split(' ').nth(1).unwrap().parse().unwrap();
        (status, head.to_lowercase(), answer[split + 4..].to_vec())
    }

    fn json(&self, method: &str, path: &str, body: &str) -> (u16, Value) {
        let (status, head, body) = self.ask(method, path, body);
        assert!(head.contains("content-type: application/json"), "{head}");
        (status, serde_json::from_slice(&body).unwrap())
    }

    /// Stop it with SIGTERM, as a service manager does; its exit status and stderr.
    #[cfg(unix)]
    fn stop(mut self) -> (Option<i32>, String) {
        let pid = self.child.id().to_string();
        assert!(
            Command::new("kill")
                .args(["-TERM", &pid])
                .status()
                .unwrap()
                .success()
        );
        let status = self.child.wait().unwrap();
        let mut stderr = String::new();
        self.child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        (status.code(), stderr)
    }
}

impl Drop for Served {
    /// Stopped as a service manager stops it, so it ends as it would there.
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(None)) {
            return;
        }
        #[cfg(unix)]
        let _ = Command::new("kill")
            .args(["-TERM", &self.child.id().to_string()])
            .status();
        #[cfg(not(unix))]
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn serve_answers_the_page_and_the_api_on_one_address() {
    let fixture = Fixture::new();
    let served = fixture.serve(&["--bind", "127.0.0.1:0"]);
    assert!(
        served
            .line
            .starts_with("onebudgetspec-ui: serving 2 repositories at http://127.0.0.1:"),
        "{}",
        served.line
    );
    let (status, head, page) = served.ask("GET", "/", "");
    assert_eq!(status, 200);
    assert!(head.contains("content-type: text/html"), "{head}");
    let page = String::from_utf8(page).unwrap();
    assert!(
        page.contains("<title>onebudgetspec explorer</title>"),
        "{page}"
    );
    // The page's own script, named by the page, is served beside it.
    if let Some(script) = page
        .split("src=\"./")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
    {
        let (status, head, _) = served.ask("GET", &format!("/{script}"), "");
        assert_eq!(status, 200, "{script}");
        assert!(head.contains("content-type: text/javascript"), "{head}");
        assert!(head.contains("immutable"), "{head}");
    }
    // HEAD answers as GET does, with no body.
    let (status, head, body) = served.ask("HEAD", "/", "");
    assert_eq!((status, body.len()), (200, 0));
    assert!(head.contains("content-type: text/html"), "{head}");
    let (status, _, _) = served.ask("GET", "/no-such-file.js", "");
    assert_eq!(status, 404);
    let (status, _, _) = served.ask("POST", "/", "");
    assert_eq!(status, 405);

    let (status, units) = served.json("GET", "/api/units?until=2026-01-09T06:00:00Z", "");
    assert_eq!(status, 200, "{units}");
    let named: Vec<&str> = units["units"]
        .as_array()
        .unwrap()
        .iter()
        .map(|unit| unit["unit"].as_str().unwrap())
        .collect();
    assert_eq!(named, [SITE, SHOP]);
    assert_eq!(units["rows"], json!([]));
    let (status, refused) = served.json("GET", "/api/list?unit=someone%2Felse", "");
    assert_eq!(
        (status, &refused["error"]["code"]),
        (404, &json!("unknown_unit"))
    );
    let (status, looked) = served.json("POST", "/api/refresh", "{}");
    assert_eq!(status, 200, "{looked}");
    // Asked again within a minute of the last look, a refresh sends nothing remote.
    let (_, again) = served.json("POST", "/api/refresh", "{}");
    assert_eq!(again, json!({"changed": [], "requests": 0, "charged": 0}));

    #[cfg(unix)]
    {
        let (code, stderr) = served.stop();
        assert_eq!(code, Some(0), "{stderr}");
    }
}

#[test]
fn repositories_named_on_the_command_line_are_the_ones_served() {
    let fixture = Fixture::new();
    let served = fixture.serve(&[SHOP, "--bind", "127.0.0.1:0"]);
    assert!(
        served.line.contains("serving 1 repository at"),
        "{}",
        served.line
    );
    let (_, units) = served.json("GET", "/api/units", "");
    assert_eq!(units["units"].as_array().unwrap().len(), 1, "{units}");
    assert_eq!(units["units"][0]["unit"], SHOP);
    let (status, _) = served.json("GET", "/api/tree?unit=example.test%2Facme%2Fsite", "");
    assert_eq!(status, 404);
    // A repository no setting names is served with every default.
    let other = fixture.serve(&["acme/other", "--bind", "127.0.0.1:0"]);
    assert!(
        other.line.contains("serving 1 repository at"),
        "{}",
        other.line
    );
}

#[test]
fn a_setting_given_with_set_wins_and_every_answer_states_it() {
    let fixture = Fixture::new();
    let served = fixture.serve(&["--set", "analysis.confidence=0.99", "--bind", "127.0.0.1:0"]);
    let (_, units) = served.json("GET", "/api/units", "");
    let confidence = &units["units"][0]["analysis"]["confidence"];
    assert_eq!(
        (&confidence["value"], &confidence["layer"]),
        (&json!(0.99), &json!("flag"))
    );
}

/// `--config` reads the file it names in place of the working directory's own settings.
#[test]
fn a_settings_file_given_with_config_is_read_in_place_of_the_directorys() {
    let fixture = Fixture::new();
    let own = std::fs::read_to_string(fixture.root.path().join("onebudgetspec.yaml")).unwrap();
    let given = own.replace(&format!("  - repository: {SITE}\n"), "");
    std::fs::write(
        fixture.root.path().join("given.yaml"),
        format!("{given}analysis: {{confidence: 0.98}}\n"),
    )
    .unwrap();
    let served = fixture.serve(&["--config", "given.yaml", "--bind", "127.0.0.1:0"]);
    let (_, units) = served.json("GET", "/api/units", "");
    assert_eq!(units["units"].as_array().unwrap().len(), 1, "{units}");
    assert_eq!(units["units"][0]["unit"], SHOP);

    let output = fixture
        .command()
        .args(["serve", "--config", "absent.yaml"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert!(stderr.contains("absent.yaml"), "{stderr}");
}

#[test]
fn a_quiet_time_of_zero_looks_again_at_every_refresh() {
    let fixture = Fixture::new();
    let mut command = fixture.command();
    command.env("ONEBUDGETSPEC_UI_QUIET_SECONDS", "0");
    let mut child = command
        .args(["serve", "--bind", "127.0.0.1:0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let served = Served {
        address: line
            .split("http://")
            .nth(1)
            .unwrap()
            .trim_end_matches("/\n")
            .to_owned(),
        child,
        line,
    };
    served.json("POST", "/api/refresh", "{}");
    let (_, again) = served.json("POST", "/api/refresh", "{}");
    assert!(again["requests"].as_u64().unwrap() > 0, "{again}");
}

/// Each refusal before serving names its cause and a next step, with status 1.
#[test]
fn serve_refuses_what_it_cannot_serve_with_a_next_step() {
    let fixture = Fixture::new();
    let refused = |args: &[&str], quiet: Option<&str>, says: &str| {
        let mut command = fixture.command();
        if let Some(quiet) = quiet {
            command.env("ONEBUDGETSPEC_UI_QUIET_SECONDS", quiet);
        }
        let output = command.arg("serve").args(args).output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(1), "{args:?}: {stderr}");
        assert!(stderr.contains(says), "{args:?}: {stderr}");
        assert!(
            stderr.contains("next:") || stderr.contains("unset it"),
            "{args:?}: {stderr}"
        );
    };
    refused(
        &["--set", "analysis.confidence=2"],
        None,
        "analysis.confidence",
    );
    refused(&["--set", "analysis"], None, "analysis");
    refused(&["   ", "--bind", "127.0.0.1:0"], None, "OWNER/NAME");
    refused(
        &["--bind", "127.0.0.1:0"],
        Some("soon"),
        "ONEBUDGETSPEC_UI_QUIET_SECONDS",
    );
    // An address already answered on.
    let served = fixture.serve(&["--bind", "127.0.0.1:0"]);
    refused(&["--bind", &served.address], None, "could not listen on");
    // No host cache directory: nothing in the environment names one.
    let output = fixture
        .command()
        .env_remove("ONEBUDGETSPEC_CACHE_DIR")
        .env_remove("HOME")
        .env_remove("XDG_CACHE_HOME")
        .env_remove("LOCALAPPDATA")
        .args(["serve", "--bind", "127.0.0.1:0"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert!(
        stderr.contains("the host cache has no directory"),
        "{stderr}"
    );
}
