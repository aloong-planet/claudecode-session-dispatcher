//! Helpers shared by the integration tests.
#![allow(dead_code)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

use std::sync::Arc;

use session_workspace::dispatcher::Workspace;
use session_workspace::plugin::PluginCopy;
use session_workspace::status::Agents;
use session_workspace::tmux::Tmux;
use session_workspace::transcript::Transcripts;
use session_workspace::workspace_file::WorkspaceFile;

/// A projects folder like `~/.claude/projects`, with one folder per working directory, holding conversation
/// `session`'s transcript of `records`, one per line.
pub fn transcripts_with(session: &str, records: &[&str]) -> (tempfile::TempDir, Transcripts) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("-Users-owner-CascadeProjects-agentshed")).unwrap();
    fs::create_dir(root.path().join("-Users-owner-work-atlas")).unwrap();
    let mut text = records.join("\n");
    text.push('\n');
    fs::write(
        root.path()
            .join("-Users-owner-CascadeProjects-agentshed")
            .join(format!("{session}.jsonl")),
        text,
    )
    .unwrap();
    let transcripts = Transcripts::new(root.path().to_path_buf());
    (root, transcripts)
}

/// Writes `script` to `path` and makes it executable.
pub fn write_executable(path: &Path, script: &str) {
    fs::write(path, script).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// Polls `read` until it returns `Some`, failing the test after `limit`.
pub fn wait_for<T>(limit: Duration, what: &str, mut read: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(value) = read() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        sleep(Duration::from_millis(25));
    }
}

/// The Git the tests run, found on PATH.
pub const GIT: &str = "git";

/// Runs `git` in `dir` without the owner's Git configuration, failing the test when it fails.
pub fn git(dir: &Path, args: &[&str]) {
    let status = Command::new(GIT)
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed");
}

/// A repository at `path` with one empty commit on `main`, made with `git init` and the further `init` arguments.
pub fn repository(path: &Path, init: &[&str]) {
    fs::create_dir_all(path).unwrap();
    git(path, &[&["init", "-q", "-b", "main"], init].concat());
    git(
        path,
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "start",
        ],
    );
}

/// A listing of Claude Code's sessions with none in it.
pub fn no_sessions() -> Agents {
    Agents::parse("[]").unwrap()
}

/// A workspace on a tmux server of its own, which is shut down when the test ends. Its copy of the plugin is the folder
/// `plugin-copy`, the owner's user settings are `settings.json`, which is missing until a test writes it, and its state
/// folder, which holds the workspace file, is `state`.
pub struct TestWorkspace {
    pub workspace: Workspace,
    pub tmux: Tmux,
    pub tmux_bin: PathBuf,
    pub socket: String,
    pub dir: tempfile::TempDir,
    pub plugin: PluginCopy,
    pub saved: Arc<WorkspaceFile>,
    /// The board socket the workspace gives its dispatchers, `state/board.sock`; nothing listens on it.
    pub board_socket: PathBuf,
}

impl TestWorkspace {
    /// `claude` is the stand-in's script body; it runs in place of Claude Code.
    pub fn new(claude: &str) -> TestWorkspace {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        fs::create_dir(&bin).unwrap();
        write_executable(&bin.join("claude"), claude);
        // Stands in for the owner's login shell: drops the login and interactive flags and runs the rest with sh.
        write_executable(
            &bin.join("login-shell"),
            "#!/bin/sh\nshift 2\nexec /bin/sh \"$@\"\n",
        );
        let socket = format!(
            "session-workspace-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::var_os("PATH").unwrap();
        let tmux_bin = std::env::split_paths(&path)
            .map(|dir| dir.join("tmux"))
            .find(|bin| bin.is_file())
            .expect("tmux on PATH");
        let tmux = Tmux::new(tmux_bin.clone(), socket.clone(), path);
        let plugin = PluginCopy {
            dir: dir.path().join("plugin-copy"),
            user_settings: dir.path().join("settings.json"),
        };
        fs::create_dir(&plugin.dir).unwrap();
        let saved = Arc::new(WorkspaceFile::new(&dir.path().join("state")));
        let workspace = Workspace::new(
            tmux.clone(),
            bin.join("login-shell"),
            bin.join("claude"),
            PathBuf::from(GIT),
            plugin.clone(),
            Arc::clone(&saved),
            dir.path().join("state").join("board.sock"),
        );
        let board_socket = dir.path().join("state").join("board.sock");
        TestWorkspace {
            workspace,
            tmux,
            tmux_bin,
            socket,
            dir,
            plugin,
            saved,
            board_socket,
        }
    }

    /// A workspace on the same server and with the same workspace file, as the app has after it is opened again.
    pub fn reopened(&self) -> Workspace {
        let bin = self.dir.path().join("bin");
        Workspace::new(
            self.tmux.clone(),
            bin.join("login-shell"),
            bin.join("claude"),
            PathBuf::from(GIT),
            self.plugin.clone(),
            Arc::new(WorkspaceFile::new(&self.dir.path().join("state"))),
            self.board_socket.clone(),
        )
    }

    /// Two repositories both named `atlas`, in `play/` and `work/`, and a linked worktree of the second in
    /// `wt/atlas-fix`.
    pub fn two_atlases(&self) -> [PathBuf; 3] {
        let play = self.dir.path().join("play").join("atlas");
        let work = self.dir.path().join("work").join("atlas");
        let worktree = self.dir.path().join("wt").join("atlas-fix");
        repository(&play, &[]);
        repository(&work, &[]);
        git(
            &work,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "fix",
                worktree.to_str().unwrap(),
            ],
        );
        [play, work, worktree].map(|folder| fs::canonicalize(folder).unwrap())
    }

    /// What tmux prints for `args` on the app's server, without the line break at its end.
    pub fn tmux_command(&self, args: &[&str]) -> String {
        let output = Command::new(&self.tmux_bin)
            .args(["-L", &self.socket])
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "tmux {args:?}: {output:?}");
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_string()
    }

    pub fn end(&self, id: &str) {
        self.tmux_command(&["kill-session", "-t", id]);
    }

    pub fn folder(&self, name: &str) -> PathBuf {
        let folder = self.dir.path().join(name);
        fs::create_dir(&folder).unwrap();
        fs::canonicalize(folder).unwrap()
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let tmux = |args: &[&str]| {
            Command::new(&self.tmux_bin)
                .args(["-L", &self.socket])
                .args(args)
                .output()
        };
        let socket_path = tmux(&["display-message", "-p", "#{socket_path}"]).ok();
        let _ = tmux(&["kill-server"]);
        // tmux leaves the socket file behind.
        if let Some(output) = socket_path {
            let _ = fs::remove_file(String::from_utf8_lossy(&output.stdout).trim_end());
        }
    }
}
