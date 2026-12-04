//! Finding tmux and claude when the app is launched from Finder, whose PATH lacks Homebrew's directories; supports
//! session-workspace::US-001/AC-01.

mod common;

use std::ffi::OsStr;
use std::fs;
use std::time::{Duration, Instant};

use common::write_executable;
use session_workspace::tools::SearchPath;

const MINIMAL_PATH: &str = "/usr/bin:/bin";

#[test]
fn tools_on_the_login_shell_path_are_found_with_a_minimal_process_path() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("homebrew-bin");
    fs::create_dir(&bin).unwrap();
    write_executable(&bin.join("tmux"), "#!/bin/sh\n");
    write_executable(&bin.join("claude"), "#!/bin/sh\n");
    // A login shell that greets the owner before running the command it is given, with a PATH its profile set up.
    let shell = dir.path().join("login-shell");
    write_executable(
        &shell,
        &format!(
            "#!/bin/sh\necho 'Last login: Tue Dec  2 09:12:44 on ttys004'\nfor arg; do command=$arg; done\n\
             PATH='{}:/usr/bin:/bin'; export PATH\nexec /bin/sh -c \"$command\"\n",
            bin.display()
        ),
    );

    let path = SearchPath::discover(&shell, OsStr::new(MINIMAL_PATH), Duration::from_secs(10));

    assert_eq!(path.find("tmux"), Some(bin.join("tmux")));
    assert_eq!(path.find("claude"), Some(bin.join("claude")));
}

#[test]
fn a_failing_login_shell_leaves_the_process_path() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("process-bin");
    fs::create_dir(&bin).unwrap();
    write_executable(&bin.join("tmux"), "#!/bin/sh\n");
    let shell = dir.path().join("login-shell");
    write_executable(
        &shell,
        "#!/bin/sh\necho 'zsh: command not found: brew' >&2\nexit 1\n",
    );
    let process_path = format!("{}:{MINIMAL_PATH}", bin.display());

    let path = SearchPath::discover(&shell, OsStr::new(&process_path), Duration::from_secs(10));

    assert_eq!(path.find("tmux"), Some(bin.join("tmux")));
    assert_eq!(path.find("claude"), None);
}

#[test]
fn a_login_shell_that_never_finishes_is_abandoned_after_the_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("process-bin");
    fs::create_dir(&bin).unwrap();
    write_executable(&bin.join("tmux"), "#!/bin/sh\n");
    let shell = dir.path().join("login-shell");
    write_executable(&shell, "#!/bin/sh\nsleep 30\n");
    let process_path = format!("{}:{MINIMAL_PATH}", bin.display());

    let started = Instant::now();
    let path = SearchPath::discover(
        &shell,
        OsStr::new(&process_path),
        Duration::from_millis(300),
    );

    assert!(
        started.elapsed() < Duration::from_secs(5),
        "waited {:?}",
        started.elapsed()
    );
    assert_eq!(path.find("tmux"), Some(bin.join("tmux")));
}
