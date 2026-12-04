//! A dispatcher's own roster, which the plugin's server keeps for a dispatcher the app started
//! (docs/specs/session-workspace.md, "A dispatcher's roster"): the app only reads it, to show the dispatcher's workers.

use std::path::Path;

use serde::Deserialize;
use sha2::{Digest, Sha256};

/// A slot of a dispatcher's roster, as far as the app uses it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slot {
    pub name: String,
    /// The process of the session the server opened for the slot, once Claude Code listed it.
    pub pid: Option<u32>,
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
    pid: Option<u32>,
    task: Option<String>,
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

/// The slots of the roster of the dispatcher that runs in `folder` under `session_name`, from the state folder `state`
/// (`~/.claude-session-pool`). A missing roster has no slots, and so does one that cannot be read or is not that
/// dispatcher's, as the server would refuse to use it.
pub fn roster(state: &Path, folder: &Path, session_name: &str) -> Vec<Slot> {
    let folder = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    let path = state
        .join("groups")
        .join(format!("{}.json", group_key(&folder, session_name)));
    let Some(file) = std::fs::read_to_string(path)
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
            pid: slot.pid,
            task: slot.task,
        })
        .collect()
}
