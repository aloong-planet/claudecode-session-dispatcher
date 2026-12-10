//! Which project a chosen folder belongs to.
//!
//! Gap: a repository folder whose path holds a line break is taken for a plain folder, as Git answers one path per
//! line; no case covers it.

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use common::{GIT, git, repository};
use session_workspace::project::{Placement, Project, ProjectKind, place, resolve_project};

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
    repository(&atlas, &[]);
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

// session-workspace::REQ-001/AC-01
#[test]
fn a_repository_whose_git_directory_is_kept_elsewhere_is_named_after_its_own_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let atlas = dir.path().join("atlas");
    repository(&atlas, &[]);
    for (name, origin) in [
        ("lib", dir.path().join("lib")),
        ("other", dir.path().join("other")),
    ] {
        repository(&origin, &[]);
        git(
            &atlas,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "-q",
                origin.to_str().unwrap(),
                &format!("vendor/{name}"),
            ],
        );
    }
    let lib = atlas.join("vendor").join("lib");
    let lib_worktree = dir.path().join("wt").join("lib-fix");
    git(
        &lib,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "fix",
            lib_worktree.to_str().unwrap(),
        ],
    );
    let harbor = dir.path().join("harbor");
    let store = dir.path().join("store").join("harbor.git");
    fs::create_dir(dir.path().join("store")).unwrap();
    repository(&harbor, &["--separate-git-dir", store.to_str().unwrap()]);
    let other = atlas.join("vendor").join("other");

    for (folder, name, checkout) in [
        (&lib, "lib", &lib),
        (&other, "other", &other),
        (&lib_worktree, "lib", &lib),
        (&harbor, "harbor", &harbor),
    ] {
        assert_eq!(
            resolve_project(Path::new(GIT), folder),
            Project {
                name: name.into(),
                key: fs::canonicalize(checkout).unwrap(),
                kind: ProjectKind::Git,
            },
            "resolved from {}",
            folder.display()
        );
    }
}

// session-workspace::REQ-001/AC-01, session-workspace::REQ-001/AC-03
#[test]
fn a_project_keeps_its_sidebar_name_and_a_new_one_is_numbered_past_the_names_taken() {
    let atlas = || Project {
        name: "atlas".into(),
        key: PathBuf::from("/work/atlas"),
        kind: ProjectKind::Git,
    };
    let in_sidebar = |entries: &[(&str, &str)]| -> Vec<(PathBuf, String)> {
        entries
            .iter()
            .map(|(key, name)| (PathBuf::from(key), name.to_string()))
            .collect()
    };
    /// The sidebar by key and name, then the name, whether it joins and the name it is numbered for.
    type Case = (
        &'static [(&'static str, &'static str)],
        &'static str,
        bool,
        Option<&'static str>,
    );
    let cases: [Case; 5] = [
        (&[("/play/notes", "notes")], "atlas", false, None),
        (
            &[("/play/atlas", "atlas"), ("/work/atlas", "atlas-2")],
            "atlas-2",
            true,
            None,
        ),
        (&[("/play/atlas", "atlas")], "atlas-2", false, Some("atlas")),
        (
            &[("/play/atlas", "atlas"), ("/old/atlas", "atlas-2")],
            "atlas-3",
            false,
            Some("atlas"),
        ),
        (
            &[("/play/atlas", "atlas"), ("/old/atlas", "atlas-3")],
            "atlas-2",
            false,
            Some("atlas"),
        ),
    ];

    for (sidebar, name, joins, renamed_from) in cases {
        assert_eq!(
            place(atlas(), &in_sidebar(sidebar)),
            Placement {
                project: Project {
                    name: name.into(),
                    ..atlas()
                },
                joins,
                renamed_from: renamed_from.map(String::from),
            },
            "in a sidebar of {sidebar:?}"
        );
    }
}
