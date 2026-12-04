//! What the window is told about the workspace's sessions.

use std::path::PathBuf;

use serde::Serialize;

use crate::dispatcher::Dispatcher;
use crate::project::folder_name;
use crate::status::{Agents, SessionState};
use crate::transcript::Transcripts;

/// A session as the window shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    id: String,
    project: String,
    project_key: PathBuf,
    name: String,
    folder: PathBuf,
    created: u64,
    /// Absent while Claude Code does not list the session.
    state: Option<SessionState>,
    title: String,
}

/// The dispatchers as the window shows them (session-workspace::US-002/AC-02): each with the state Claude Code lists
/// for its process, and titled by its latest prompt, or by its folder until it has one.
pub fn session_views(
    dispatchers: Vec<Dispatcher>,
    agents: &Agents,
    transcripts: &Transcripts,
) -> Vec<SessionView> {
    dispatchers
        .into_iter()
        .map(|dispatcher| {
            let listed = dispatcher.pid.and_then(|pid| agents.by_pid(pid));
            let title = listed
                .as_ref()
                .and_then(|listed| transcripts.latest_prompt(&listed.session_id))
                .unwrap_or_else(|| folder_name(&dispatcher.folder));
            SessionView {
                title,
                state: listed.map(|listed| listed.state),
                id: dispatcher.id,
                project: dispatcher.project,
                project_key: dispatcher.project_key,
                name: dispatcher.name,
                folder: dispatcher.folder,
                created: dispatcher.created,
            }
        })
        .collect()
}
