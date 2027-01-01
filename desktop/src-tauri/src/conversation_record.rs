//! The conversation records the keeper writes (docs/specs/session-workspace-idle-stop.md, "Conversation record"): in which
//! conversation it saw each dispatcher and standalone session last, also while the app was closed. The app goes by a
//! record where the keeper saw the session later than it did itself (docs/specs/session-workspace.md, "A dispatcher's
//! conversation"). The keeper writes them in src/conversations.ts; tests/fixtures/conversation-record.json holds what both
//! are tested against.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::group::group_key;
use crate::workspace_file::is_utc_time;

/// The conversation in which the keeper saw a session last.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub session_id: String,
    /// When, as `utc_time` gives a time.
    pub seen_at: String,
}

#[derive(Deserialize)]
struct Form {
    version: u32,
    name: String,
    folder: PathBuf,
    #[serde(flatten)]
    seen: Seen,
}

/// The conversation record of the session named `session_name` in `folder`, its symbolic links resolved, under the state
/// folder `state` (`~/.claude-session-pool`): keyed as the session's hibernation mark is.
pub fn record_path(state: &Path, folder: &Path, session_name: &str) -> PathBuf {
    state
        .join("conversations")
        .join(format!("{}.json", group_key(folder, session_name)))
}

/// What the conversation record of the session named `session_name` in `folder`, its symbolic links resolved, says: nothing
/// without the file, and nothing when it cannot be read or is not in its form, as one that names another session.
pub fn seen(state: &Path, folder: &Path, session_name: &str) -> Option<Seen> {
    let text = std::fs::read_to_string(record_path(state, folder, session_name)).ok()?;
    let form: Form = serde_json::from_str(&text).ok()?;
    let is_its_own = form.version == 1 && form.name == session_name && form.folder == folder;
    (is_its_own && is_utc_time(&form.seen.seen_at)).then_some(form.seen)
}
