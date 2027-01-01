//! Taking an offline dispatcher or standalone session out of the workspace (docs/specs/session-workspace-removal.md): it
//! leaves the workspace file, and a dispatcher's files are put aside, so that a new dispatcher of its name starts without
//! them. Its conversation, which Claude Code keeps, is not touched.

use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::dispatcher::{Kind, started, worker_panes};
use crate::folder::resolved;
use crate::group::{group_key, roster};
use crate::hibernation::remove_mark;
use crate::tmux::Tmux;
use crate::workspace_file::{WorkspaceFile, utc_stamp};

/// Takes the dispatcher or standalone session `name` of the project with the key `key` out of the workspace kept in
/// `file`, whose sessions run in `tmux`. Errs while it or a worker of it runs, and when one of its files cannot be
/// written or moved, with everything as it was (session-workspace-removal::US-001/AC-08) but for a file that cannot be
/// moved back either, of which the error says where it is.
pub fn remove(
    file: &WorkspaceFile,
    tmux: &Tmux,
    key: &Path,
    name: &str,
    now: SystemTime,
) -> Result<(), String> {
    // Held until the end: no session can be started under the name before its files have gone as well.
    let opened = file.open()?;
    let saved = &opened.saved;
    let (Some((kind, session)), Some(project)) = (saved.session(key, name), saved.project(key))
    else {
        return Ok(());
    };
    let folder = resolved(&session.folder);
    let session_name = format!("{}.{name}", project.name);
    let runs = started(tmux)?
        .iter()
        .any(|running| running.project_key == key && running.name == name);
    if runs {
        return Err(format!("{name} 又在运行了。"));
    }
    // By the dispatcher's session name alone: the folder a worker's pool names is the one the dispatcher started in, and
    // what was the way to it then may lead elsewhere now.
    if worker_panes(tmux)?
        .iter()
        .any(|pane| pane.dispatcher == session_name)
    {
        return Err(format!("{name} 还有 worker 在运行。"));
    }
    let state = file.state();
    let group = group_key(&folder, &session_name);
    let slots = match kind {
        Kind::Dispatcher => roster(state, &folder, &session_name),
        Kind::Standalone => Vec::new(),
    };

    // Before anything is moved, as it is what needs the most room on the disk.
    let staged = opened.stage(&saved.without(key, name))?;
    let aside = state
        .join("removed")
        .join(format!("{group}-{}", utc_stamp(now)));
    let mut moved = Vec::new();
    let all_aside = match kind {
        Kind::Dispatcher => put_aside(state, &group, &aside, &mut moved),
        Kind::Standalone => Ok(()),
    };
    // The workspace file last, so that a session whose removal is cut short is still listed and can be removed again. When
    // this fails, what was written beside the file is gone afterwards, and its room is there for the way back.
    if let Err(error) = all_aside.and_then(|()| opened.replace(staged, now)) {
        return Err(if put_back(&moved) {
            error
        } else {
            format!("{error}；有文件没能放回原处，它们在 {}", aside.display())
        });
    }
    // A mark that stays says nothing while no session has its name, and goes before one is started under it.
    let _ = remove_mark(state, &folder, &session_name);
    for slot in slots {
        let _ = remove_mark(state, &folder, &format!("{session_name}.{}", slot.name));
    }
    Ok(())
}

/// A file's place before it was moved, and its place since.
type Moved = (PathBuf, PathBuf);

/// Moves what the state folder `state` holds for the pool of the key `key` into the folder `aside`
/// (docs/specs/session-workspace-removal.md, "A removed dispatcher's files") and adds each file it has moved to `moved`.
/// Errs at the first one that cannot be moved.
fn put_aside(state: &Path, key: &str, aside: &Path, moved: &mut Vec<Moved>) -> Result<(), String> {
    for (folder, name) in files_of(state, key)? {
        let from = state.join(&folder).join(&name);
        let to = aside.join(&folder).join(&name);
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(aside.join(&folder))
            .and_then(|()| fs::rename(&from, &to))
            .map_err(|error| format!("无法移动 {}：{error}", from.display()))?;
        moved.push((from, to));
    }
    Ok(())
}

/// Moves `moved` back in the order it went, and says whether all of it is back. When one file cannot go back, those of its
/// folder that follow stay with it: a board that is back without its log would lack its latest tasks.
fn put_back(moved: &[Moved]) -> bool {
    let mut left: Vec<Option<&Path>> = Vec::new();
    for (from, to) in moved {
        let folder = from.parent();
        if left.contains(&folder) || fs::rename(to, from).is_err() {
            left.push(folder);
        }
    }
    left.is_empty()
}

/// What the state folder `state` holds for the pool of the key `key`, by folder and name: each entry named after the key
/// in `groups` and in the folders whose names begin with `group-`. A board's log comes before the board, as SQLite would
/// read a log left behind into the next board of that name, and the roster, which names the workers, comes last.
fn files_of(state: &Path, key: &str) -> Result<Vec<(String, String)>, String> {
    let prefix = format!("{key}.");
    let mut files = Vec::new();
    for folder in names_in(state)? {
        let path = state.join(&folder);
        if (folder != "groups" && !folder.starts_with("group-")) || !path.is_dir() {
            continue;
        }
        let named = names_in(&path)?;
        files.extend(
            named
                .into_iter()
                .filter(|name| name.starts_with(&prefix))
                .map(|name| (folder.clone(), name)),
        );
    }
    files.sort_by(|(folder, name), (other_folder, other_name)| {
        folder.cmp(other_folder).then(other_name.cmp(name))
    });
    Ok(files)
}

/// The names of what is in `folder`.
fn names_in(folder: &Path) -> Result<Vec<String>, String> {
    fs::read_dir(folder)
        .and_then(|entries| {
            entries
                .map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned()))
                .collect()
        })
        .map_err(|error| format!("无法读取 {}：{error}", folder.display()))
}
