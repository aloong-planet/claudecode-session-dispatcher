//! Finding the tools the workspace needs: tmux and claude when the app is launched from Finder, whose PATH lacks
//! Homebrew's directories (session-workspace::US-001/AC-01), and which of tmux, Claude Code, Node and Git are missing
//! (session-workspace::US-001/AC-02).

mod common;

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::write_executable;
use session_workspace::tools::{Found, SearchPath, Tool};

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

/// A search path of `dirs` only: the login shell in `dir` fails, so it adds nothing.
fn search_path_of(dir: &Path, dirs: &[&Path]) -> SearchPath {
    let shell = dir.join("failing-login-shell");
    write_executable(&shell, "#!/bin/sh\nexit 1\n");
    let joined = std::env::join_paths(dirs).unwrap();
    SearchPath::discover(&shell, &joined, Duration::from_secs(10))
}

#[test]
fn each_tool_missing_from_the_search_path_is_named_missing() {
    for (present, missing) in [
        (&["claude", "node", "git"][..], &[Tool::Tmux][..]),
        (&["tmux", "node", "git"], &[Tool::Claude]),
        (&["tmux", "claude", "git"], &[Tool::Node]),
        (&["tmux", "claude", "node", "git"], &[]),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        fs::create_dir(&bin).unwrap();
        for name in present {
            write_executable(&bin.join(name), "#!/bin/sh\n");
        }
        let at = |name: &str| present.contains(&name).then(|| bin.join(name));

        let found = Found::search(
            &search_path_of(dir.path(), &[&bin]),
            &dir.path().join("no-stand-in"),
            None,
        );

        assert_eq!(
            found,
            Found {
                tmux: at("tmux"),
                claude: at("claude"),
                node: at("node"),
                git: at("git"),
            },
            "with {present:?}"
        );
        assert_eq!(found.missing(), missing, "with {present:?}");
    }
}

/// docs/specs/session-workspace.md, Implementation Decisions, "Git on macOS".
#[test]
fn the_macos_stand_in_for_git_counts_only_while_the_developer_folder_holds_git() {
    let dir = tempfile::tempdir().unwrap();
    let system = dir.path().join("usr-bin");
    fs::create_dir(&system).unwrap();
    let stand_in = system.join("git");
    write_executable(&stand_in, "#!/bin/sh\nexit 1\n");
    let tools = dir.path().join("CommandLineTools");
    fs::create_dir_all(tools.join("usr").join("bin")).unwrap();
    write_executable(&tools.join("usr").join("bin").join("git"), "#!/bin/sh\n");
    // A folder the developer folder link still names after the tools were removed.
    let removed = dir.path().join("RemovedTools");
    fs::create_dir(&removed).unwrap();
    let homebrew = dir.path().join("homebrew-bin");
    fs::create_dir(&homebrew).unwrap();
    write_executable(&homebrew.join("git"), "#!/bin/sh\n");
    // Another path to the stand-in, as a link in /usr/local/bin would be.
    let linked = dir.path().join("local-bin");
    fs::create_dir(&linked).unwrap();
    std::os::unix::fs::symlink(&stand_in, linked.join("git")).unwrap();

    let cases: [(&[&Path], Option<&Path>, Option<PathBuf>); 6] = [
        (&[&system], Some(&tools), Some(stand_in.clone())),
        (&[&system], Some(&removed), None),
        (&[&system], None, None),
        (&[&system, &homebrew], None, Some(homebrew.join("git"))),
        (&[&system, &homebrew], Some(&tools), Some(stand_in.clone())),
        (&[&linked, &system], Some(&removed), None),
    ];
    for (dirs, developer_dir, git) in cases {
        let found = Found::search(&search_path_of(dir.path(), dirs), &stand_in, developer_dir);

        assert_eq!(found.git, git, "on {dirs:?} with {developer_dir:?}");
    }
}
