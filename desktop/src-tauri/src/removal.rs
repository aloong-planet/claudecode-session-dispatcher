//! Taking an offline dispatcher or standalone session out of the workspace (docs/specs/session-workspace-removal.md): it
//! leaves the workspace file, and a dispatcher's files are put aside, so that a new dispatcher of its name starts without
//! them. Its conversation, which Claude Code keeps, is not touched.

use std::collections::BTreeSet;
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::conversation_record::record_path;
use crate::dispatcher::{Kind, started, worker_panes};
use crate::folder::resolved;
use crate::group::{NAMING, group_key, pool_folders, roster};
use crate::hibernation::mark_path;
use crate::seen_record;
use crate::tmux::Tmux;
use crate::utc::utc_stamp;
use crate::workspace_file::WorkspaceFile;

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
    let session_name = format!("{}.{name}", project.name);
    let runs = started(tmux)?
        .iter()
        .any(|running| running.project_key == key && running.name == name);
    if runs {
        return Err(format!("{name} 又在运行了。"));
    }
    let state = file.state();
    let folder = resolved(&session.folder);
    // The folders its files, marks and conversation records are named after.
    let mut folders = BTreeSet::from([folder.clone()]);
    let mut files = Vec::new();
    if kind == Kind::Dispatcher {
        // A pool is the dispatcher's by its session name, whatever its folder: that is the one the dispatcher started in,
        // and what was the way to it then may lead elsewhere now. When a dispatcher of another project has the same
        // session name, as `b.c` of the project `a` and `c` of `a.b` have, only what has the folder as well is this one's.
        let is_shared = saved.dispatchers.iter().any(|held| {
            held.project != key
                && saved.project(&held.project).is_some_and(|project| {
                    format!("{}.{}", project.name, held.name) == session_name
                })
        });
        let is_own = |pool: &Path| !is_shared || pool == folder;
        if worker_panes(tmux)?
            .iter()
            .any(|pane| pane.dispatcher == session_name && is_own(&pane.folder))
        {
            return Err(format!("{name} 还有 worker 在运行。"));
        }
        let named = pool_folders(state, &session_name);
        folders.extend(named.into_iter().filter(|pool| is_own(pool)));
        files = files_of(state, &folders, &session_name)?;
    }
    let notes = notes_of(state, &folders, &session_name);

    // Before anything is moved, as it is what needs the most room on the disk.
    let staged = opened.stage(&saved.without(key, name))?;
    let aside = state.join("removed").join(format!(
        "{}-{}",
        group_key(&folder, &session_name),
        utc_stamp(now)
    ));
    let mut moved = Vec::new();
    // The workspace file last, so that a session whose removal is cut short is still listed and can be removed again. When
    // this fails, what was written beside the file is gone afterwards, and its room is there for the way back.
    let done =
        put_aside(state, files, &aside, &mut moved).and_then(|()| opened.replace(staged, now));
    if let Err(error) = done {
        return Err(if put_back(&moved) {
            error
        } else {
            format!("{error}；有文件没能放回原处，它们在 {}", aside.display())
        });
    }
    for note in notes {
        // One that stays says nothing while no session has its name. A mark goes before one is started under it, a
        // conversation record is older than that one's start, and a seen record than the end of its first turn.
        let _ = fs::remove_file(note);
    }
    Ok(())
}

/// Where the notes are that the keeper and the app keep of the session `session_name` and of the workers that its roster
/// names, for each of `folders`: their hibernation marks, its conversation record and its seen record.
fn notes_of(state: &Path, folders: &BTreeSet<PathBuf>, session_name: &str) -> Vec<PathBuf> {
    let mut notes = Vec::new();
    for folder in folders {
        notes.push(mark_path(state, folder, session_name));
        notes.push(record_path(state, folder, session_name));
        notes.push(seen_record::record_path(state, folder, session_name));
        for slot in roster(state, folder, session_name) {
            let worker = format!("{session_name}.{}", slot.name);
            notes.push(mark_path(state, folder, &worker));
        }
    }
    notes
}

/// A file's place before it was moved, and its place since.
type Moved = (PathBuf, PathBuf);

/// Moves `files`, each given by its folder in the state folder `state` and its name, into the folder `aside`
/// (docs/specs/session-workspace-removal.md, "A removed dispatcher's files") and adds each file it has moved to `moved`.
/// Errs at the first one that cannot be moved.
fn put_aside(
    state: &Path,
    files: Vec<(String, String)>,
    aside: &Path,
    moved: &mut Vec<Moved>,
) -> Result<(), String> {
    for (folder, name) in files {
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

/// What the state folder `state` holds for the pools that the dispatcher `session_name` has in `folders`, by folder and
/// name: each entry named after the key of one of them in `groups` and in the folders whose names begin with `group-`. A
/// board's log comes before the board, as SQLite would read a log left behind into the next board of that name, and what
/// names a pool's folder and its workers comes last, so that a removal cut short finds the rest when it is done again.
fn files_of(
    state: &Path,
    folders: &BTreeSet<PathBuf>,
    session_name: &str,
) -> Result<Vec<(String, String)>, String> {
    let prefixes: Vec<String> = folders
        .iter()
        .map(|folder| format!("{}.", group_key(folder, session_name)))
        .collect();
    let is_of_them = |name: &String| prefixes.iter().any(|prefix| name.starts_with(prefix));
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
                .filter(is_of_them)
                .map(|name| (folder.clone(), name)),
        );
    }
    let names_the_pool = |folder: &String| NAMING.contains(&folder.as_str());
    files.sort_by(|(folder, name), (other_folder, other_name)| {
        names_the_pool(folder)
            .cmp(&names_the_pool(other_folder))
            .then(folder.cmp(other_folder))
            .then(other_name.cmp(name))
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
