//! What the window is told about the workspace's sessions.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::dispatcher::{Dispatcher, Pane};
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
/// one, and a worker by its task name, or else as a dispatcher is. A dispatcher's workers are the slots of its roster in
/// the state folder `state` whose session runs in a tmux session of `panes`.
pub fn session_views(
    dispatchers: Vec<Dispatcher>,
    panes: &[Pane],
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

/// The workers of `dispatcher`, which runs under `session_name`, in the order of its roster. A slot's session is the
/// one Claude Code lists under the slot's session name in the dispatcher's folder (claude-session-pool::REQ-010/AC-02),
/// or, while it lists none, the process the roster records for the slot; a slot whose session no tmux session of the
/// app's server hosts is not shown.
fn workers(
    dispatcher: &Dispatcher,
    session_name: &str,
    panes: &[Pane],
    agents: &Agents,
    transcripts: &Transcripts,
    state: &Path,
) -> Vec<SessionView> {
    roster(state, &dispatcher.folder, session_name)
        .into_iter()
        .filter_map(|slot| {
            let pid = agents
                .live_pid_in(&format!("{session_name}.{}", slot.name), &dispatcher.folder)
                .or(slot.pid)?;
            let pane = panes.iter().find(|pane| pane.pid == Some(pid))?;
            let listed = agents.by_pid(pid);
            let title = slot
                .task
                .or_else(|| {
                    listed
                        .as_ref()
                        .and_then(|listed| transcripts.latest_prompt(&listed.session_id))
                })
                .unwrap_or_else(|| folder_name(&dispatcher.folder));
            Some(SessionView {
                id: pane.id.clone(),
                kind: SessionKind::Worker,
                dispatcher_id: Some(dispatcher.id.clone()),
                project: dispatcher.project.clone(),
                project_key: dispatcher.project_key.clone(),
                name: slot.name,
                folder: dispatcher.folder.clone(),
                created: pane.created,
                state: listed.map(|listed| listed.state),
                title,
            })
        })
        .collect()
}
