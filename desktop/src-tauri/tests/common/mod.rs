//! Helpers shared by the integration tests.
#![allow(dead_code)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use session_workspace::transcript::Transcripts;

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
