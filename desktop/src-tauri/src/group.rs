//! A dispatcher's own roster, which the plugin's server keeps for a dispatcher the app started
//! (docs/specs/session-workspace.md, "A dispatcher's roster"): the app reads it, to show the dispatcher's workers, and
//! writes none; it puts the file aside, with the dispatcher's others, when the owner removes the dispatcher (removal.rs).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};

/// The folders in the state folder whose files name the pool they are of: its look record's and its roster's.
pub const NAMING: [&str; 2] = ["group-states", "groups"];

/// A slot of a dispatcher's roster, as far as the app uses it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slot {
    pub name: String,
    /// The task name the dispatcher gave the slot (session-workspace::REQ-002/AC-04).
    pub task: Option<String>,
}

#[derive(Deserialize)]
struct RosterFile {
    version: u32,
    directory: String,
    dispatcher: String,
    slots: Vec<SlotEntry>,
}

#[derive(Deserialize)]
struct SlotEntry {
    name: String,
    task: Option<String>,
}

/// What a roster and a look record both say of their pool.
#[derive(Deserialize)]
struct Pool {
    /// The folder the dispatcher was started in, its symbolic links resolved.
    directory: PathBuf,
    /// The dispatcher's session name.
    dispatcher: String,
}

/// The key of the files of the pool of the dispatcher that runs in `folder`, its symbolic links resolved, under the
/// session name `session_name`: the first 16 hexadecimal digits of the SHA-256 hash of the folder, a line feed and the
/// session name. The plugin computes the same key.
pub fn group_key(folder: &Path, session_name: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(folder.as_os_str().as_encoded_bytes());
    hash.update(b"\n");
    hash.update(session_name.as_bytes());
    hash.finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The folders, their symbolic links resolved, in which a dispatcher has run under `session_name`, as far as a roster or
/// a look record in the state folder `state` says so; one that cannot be read or is not in its form says nothing. A
/// pool's files stay named after its folder when the path its dispatcher was started with leads elsewhere.
pub fn pool_folders(state: &Path, session_name: &str) -> Vec<PathBuf> {
    NAMING
        .iter()
        .filter_map(|folder| fs::read_dir(state.join(folder)).ok())
        .flatten()
        .filter_map(|entry| fs::read_to_string(entry.ok()?.path()).ok())
        .filter_map(|text| serde_json::from_str::<Pool>(&text).ok())
        .filter(|pool| pool.dispatcher == session_name)
        .map(|pool| pool.directory)
        .collect()
}

/// The slots of the roster of the dispatcher that runs in `folder`, its symbolic links resolved, under `session_name`,
/// from the state folder `state` (`~/.claude-session-pool`). A missing roster has no slots, and so does one that cannot be
/// read or is not that dispatcher's, as the server would refuse to use it.
pub fn roster(state: &Path, folder: &Path, session_name: &str) -> Vec<Slot> {
    let path = state
        .join("groups")
        .join(format!("{}.json", group_key(folder, session_name)));
    let Some(file) = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<RosterFile>(&text).ok())
    else {
        return Vec::new();
    };
    if file.version != 1 || Path::new(&file.directory) != folder || file.dispatcher != session_name
    {
        return Vec::new();
    }
    file.slots
        .into_iter()
        .map(|slot| Slot {
            name: slot.name,
            task: slot.task,
        })
        .collect()
}
