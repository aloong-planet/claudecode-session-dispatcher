//! The project a folder belongs to: the main checkout of its Git repository, or the folder itself outside Git.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// The sidebar name: the main checkout's folder name, or the folder's own name.
    pub name: String,
    /// What makes two folders the same project: the main checkout's path, or the folder's own path.
    pub key: PathBuf,
    pub kind: ProjectKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectKind {
    Git,
    Plain,
}

/// The project `folder` belongs to, asking `git` about it. Nothing is written to the folder.
pub fn resolve_project(git: &Path, folder: &Path) -> Project {
    let folder = fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    match main_checkout(git, &folder) {
        Some(checkout) => Project {
            name: folder_name(&checkout),
            key: checkout,
            kind: ProjectKind::Git,
        },
        None => Project {
            name: folder_name(&folder),
            key: folder,
            kind: ProjectKind::Plain,
        },
    }
}

/// The main checkout is the folder holding the repository's common `.git` directory, which every worktree shares.
fn main_checkout(git: &Path, folder: &Path) -> Option<PathBuf> {
    let output = Command::new(git)
        .arg("-C")
        .arg(folder)
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let common_dir = PathBuf::from(
        String::from_utf8(output.stdout)
            .ok()?
            .trim_end_matches('\n'),
    );
    common_dir.parent().map(Path::to_path_buf)
}

fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}
