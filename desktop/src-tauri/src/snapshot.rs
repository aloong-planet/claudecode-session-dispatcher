//! What the window is told about the workspace's sessions.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::dispatcher::{Dispatcher, WorkerPane};
use crate::group::roster;
use crate::project::folder_name;
use crate::status::{Agents, SessionState};
use crate::transcript::Transcripts;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    Dispatcher,
    Worker,
}

/// A session as the window shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    id: String,
    kind: SessionKind,
    /// For a worker, the id of the dispatcher whose roster has its slot.
    dispatcher_id: Option<String>,
    project: String,
    project_key: PathBuf,
    /// The dispatcher's name, or the worker's slot name.
    name: String,
    folder: PathBuf,
    created: u64,
    /// Absent while Claude Code does not list the session.
    state: Option<SessionState>,
    title: String,
}

/// The dispatchers, each followed by its workers, as the window shows them (session-workspace::US-002/AC-02): each with
/// the state Claude Code lists for its process; a dispatcher titled by its latest prompt, or by its folder until it has
/// one, and a worker by its task name, or else as a dispatcher is. A dispatcher's workers are the tmux sessions of
/// `panes` that its pool opened; their task names come from its roster in the state folder `state`.
pub fn session_views(
    dispatchers: Vec<Dispatcher>,
    panes: &[WorkerPane],
    agents: &Agents,
    transcripts: &Transcripts,
    state: &Path,
) -> Vec<SessionView> {
    let mut views = Vec::new();
    for dispatcher in dispatchers {
        let session_name = format!("{}.{}", dispatcher.project, dispatcher.name);
        let workers = workers(
            &dispatcher,
            &session_name,
            panes,
            agents,
            transcripts,
            state,
        );
        let listed = dispatcher.pid.and_then(|pid| agents.by_pid(pid));
        let title = listed
            .as_ref()
            .and_then(|listed| transcripts.latest_prompt(&listed.session_id))
            .unwrap_or_else(|| folder_name(&dispatcher.folder));
        views.push(SessionView {
            title,
            kind: SessionKind::Dispatcher,
            dispatcher_id: None,
            state: listed.map(|listed| listed.state),
            id: dispatcher.id,
            project: dispatcher.project,
            project_key: dispatcher.project_key,
            name: dispatcher.name,
            folder: dispatcher.folder,
            created: dispatcher.created,
        });
        views.extend(workers);
    }
    views
}

/// The workers of `dispatcher`, which runs under `session_name`: the tmux sessions its pool marked as its own, by that
/// session name and its folder with symbolic links resolved
/// (docs/specs/session-workspace.md, "A worker's tmux session"), each with the state Claude Code lists for the process in it, in the order of
/// the roster's slots, and after them, oldest first, those whose slot the roster does not have, as while `open` waits
/// for the session to be idle. A slot without such a tmux session, whose session has ended, is not shown.
fn workers(
    dispatcher: &Dispatcher,
    session_name: &str,
    panes: &[WorkerPane],
    agents: &Agents,
    transcripts: &Transcripts,
    state: &Path,
) -> Vec<SessionView> {
    let slots = roster(state, &dispatcher.folder, session_name);
    let folder =
        std::fs::canonicalize(&dispatcher.folder).unwrap_or_else(|_| dispatcher.folder.clone());
    let place = |pane: &WorkerPane| {
        let in_roster = slots.iter().position(|slot| slot.name == pane.slot);
        (in_roster.unwrap_or(slots.len()), pane.created)
    };
    let mut own: Vec<&WorkerPane> = panes
        .iter()
        .filter(|pane| pane.dispatcher == session_name && pane.folder == folder)
        .collect();
    own.sort_by_key(|pane| place(pane));
    own.into_iter()
        .map(|pane| {
            let listed = pane.pid.and_then(|pid| agents.by_pid(pid));
            let task = slots
                .iter()
                .find(|slot| slot.name == pane.slot)
                .and_then(|slot| slot.task.clone());
            let title = task
                .or_else(|| {
                    listed
                        .as_ref()
                        .and_then(|listed| transcripts.latest_prompt(&listed.session_id))
                })
                .unwrap_or_else(|| folder_name(&dispatcher.folder));
            SessionView {
                id: pane.id.clone(),
                kind: SessionKind::Worker,
                dispatcher_id: Some(dispatcher.id.clone()),
                project: dispatcher.project.clone(),
                project_key: dispatcher.project_key.clone(),
                name: pane.slot.clone(),
                folder: dispatcher.folder.clone(),
                created: pane.created,
                state: listed.map(|listed| listed.state),
                title,
            }
        })
        .collect()
}
