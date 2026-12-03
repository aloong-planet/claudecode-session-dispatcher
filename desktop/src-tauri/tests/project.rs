//! Which project a chosen folder belongs to.

use std::fs;
use std::path::Path;
use std::process::Command;

use session_workspace::project::{Project, ProjectKind, resolve_project};

const GIT: &str = "git";

fn git(dir: &Path, args: &[&str]) {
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

// session-workspace::REQ-001/AC-02
#[test]
fn a_folder_outside_git_is_its_own_project_and_stays_without_git() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir(&notes).unwrap();

    let project = resolve_project(Path::new(GIT), &notes);

    assert_eq!(
        project,
        Project {
            name: "notes".into(),
            key: fs::canonicalize(&notes).unwrap(),
            kind: ProjectKind::Plain
        }
    );
    assert!(!notes.join(".git").exists());
}

// session-workspace::REQ-001/AC-01
#[test]
fn every_worktree_of_a_repository_belongs_to_the_project_named_after_its_main_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let atlas = dir.path().join("atlas");
    fs::create_dir(&atlas).unwrap();
    git(&atlas, &["init", "-q", "-b", "main"]);
    git(
        &atlas,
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
    let worktree = dir.path().join("wt").join("search-fix");
    git(
        &atlas,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "search-fix",
            worktree.to_str().unwrap(),
        ],
    );
    let subdirectory = worktree.join("src");
    fs::create_dir(&subdirectory).unwrap();
    let expected = Project {
        name: "atlas".into(),
        key: fs::canonicalize(&atlas).unwrap(),
        kind: ProjectKind::Git,
    };

    for folder in [&atlas, &worktree, &subdirectory] {
        assert_eq!(
            resolve_project(Path::new(GIT), folder),
            expected,
            "resolved from {}",
            folder.display()
        );
    }
}
