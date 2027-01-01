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
use crate::snapshot::{Group, is_of};
use crate::tmux::Tmux;
use crate::workspace_file::{WorkspaceFile, utc_stamp};

/// Takes the dispatcher or standalone session `name` of the project with the key `key` out of the workspace kept in
/// `file`, whose sessions run in `tmux`. Errs while it or a worker of it runs, and when one of its files cannot be
/// written or moved, with everything as it was (session-workspace-removal::US-001/AC-08).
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
    let group: Group = (
        resolved(&session.folder),
        format!("{}.{name}", project.name),
    );
    let runs = started(tmux)?
        .iter()
        .any(|running| running.project_key == key && running.name == name);
    if runs {
        return Err(format!("{name} 又在运行了。"));
    }
    if worker_panes(tmux)?.iter().any(|pane| is_of(pane, &group)) {
        return Err(format!("{name} 还有 worker 在运行。"));
    }
    let (folder, session_name) = &group;
    let slots = match kind {
        Kind::Dispatcher => roster(file.state(), folder, session_name),
        Kind::Standalone => Vec::new(),
    };

    let moved = match kind {
        Kind::Dispatcher => put_aside(file.state(), &group_key(folder, session_name), now)?,
        Kind::Standalone => Vec::new(),
    };
    // Last, so that a session whose removal is cut short is still listed and can be removed again.
    if let Err(error) = opened.write(&saved.without(key, name)) {
        put_back(&moved);
        return Err(error);
    }
    // A mark that stays says nothing while no session has its name, and goes before one is started under it.
    let _ = remove_mark(file.state(), folder, session_name);
    for slot in slots {
        let _ = remove_mark(
            file.state(),
            folder,
            &format!("{session_name}.{}", slot.name),
        );
    }
    Ok(())
}

/// A file's place before it was moved, and its place since.
type Moved = (PathBuf, PathBuf);

/// Moves what the state folder `state` holds for the pool of the key `key` into a folder of its own under `removed`
/// (docs/specs/session-workspace-removal.md, "A removed dispatcher's files") and gives what it moved. Errs when one of it
/// cannot be moved, with the others back in their places.
fn put_aside(state: &Path, key: &str, now: SystemTime) -> Result<Vec<Moved>, String> {
    let aside = state
        .join("removed")
        .join(format!("{key}-{}", utc_stamp(now)));
    let mut moved = Vec::new();
    for (folder, name) in files_of(state, key)? {
        let from = state.join(&folder).join(&name);
        let to = aside.join(&folder).join(&name);
        let done = DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(aside.join(&folder))
            .and_then(|()| fs::rename(&from, &to));
        if let Err(error) = done {
            put_back(&moved);
            return Err(format!("无法移动 {}：{error}", from.display()));
        }
        moved.push((from, to));
    }
    Ok(moved)
}

/// Moves `moved` back, the last one first.
fn put_back(moved: &[Moved]) {
    for (from, to) in moved.iter().rev() {
        let _ = fs::rename(to, from);
    }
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
