//! Helpers shared by the integration tests.
#![allow(dead_code)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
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
