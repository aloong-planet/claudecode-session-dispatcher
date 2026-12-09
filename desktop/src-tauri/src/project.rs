//! The project a folder belongs to: the main checkout of its Git repository, or the folder itself outside Git.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// The main checkout's folder name, or the folder's own name. The sidebar may give the project another name, which
    /// `place` finds.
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

/// Where a dispatcher started in a folder goes in the sidebar: its project, under the name the sidebar gives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    #[serde(flatten)]
    pub project: Project,
    /// Whether a project with this key is in the sidebar already, so that the dispatcher joins it.
    pub joins: bool,
    /// The name another project of the sidebar already has, when this one is numbered for it.
    pub renamed_from: Option<String>,
}

/// Places `project` in a sidebar whose dispatchers belong to the projects `sidebar` lists by key and name
/// (session-workspace::REQ-001/AC-01, session-workspace::REQ-001/AC-03): a project in the sidebar keeps the name it has
/// there; a new one takes its own name, or `<name>-<n>` with the smallest unused `n` from 2 when another project has
/// that name.
pub fn place(mut project: Project, sidebar: &[(PathBuf, String)]) -> Placement {
    if let Some((_, name)) = sidebar.iter().find(|(key, _)| *key == project.key) {
        project.name = name.clone();
        return Placement {
            project,
            joins: true,
            renamed_from: None,
        };
    }
    let taken = |name: &str| sidebar.iter().any(|(_, other)| other == name);
    if !taken(&project.name) {
        return Placement {
            project,
            joins: false,
            renamed_from: None,
        };
    }
    let own = project.name.clone();
    project.name = (2..)
        .map(|n| format!("{own}-{n}"))
        .find(|name| !taken(name))
        .expect("an unused number");
    Placement {
        project,
        joins: false,
        renamed_from: Some(own),
    }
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

/// The repository's main checkout. Every worktree has a Git directory of its own, and a linked worktree's sits inside
/// the common one that all of them share. The common directory names its work tree when Git records it there, as for a
/// submodule; otherwise the main checkout is the folder holding a common directory named `.git`. Git does not record
/// the main checkout of a common directory kept elsewhere (`git init --separate-git-dir`), and a linked worktree of
/// one is given the folder holding that directory.
fn main_checkout(git: &Path, folder: &Path) -> Option<PathBuf> {
    let [own_dir, common_dir, work_tree] = rev_parse(
        git,
        folder,
        ["--git-dir", "--git-common-dir", "--show-toplevel"],
    )?;
    if own_dir == common_dir {
        return Some(work_tree);
    }
    rev_parse(git, &common_dir, ["--show-toplevel"])
        .map(|[recorded]| recorded)
        .or_else(|| common_dir.parent().map(Path::to_path_buf))
}

/// The absolute paths `git rev-parse` gives for `queries` in `folder`, one line each; none outside a work tree.
fn rev_parse<const N: usize>(
    git: &Path,
    folder: &Path,
    queries: [&str; N],
) -> Option<[PathBuf; N]> {
    let output = Command::new(git)
        .arg("-C")
        .arg(folder)
        .args(["rev-parse", "--path-format=absolute"])
        .args(queries)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    text.lines()
        .map(PathBuf::from)
        .collect::<Vec<_>>()
        .try_into()
        .ok()
}

/// A folder's name as the sidebar shows it.
pub fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}
