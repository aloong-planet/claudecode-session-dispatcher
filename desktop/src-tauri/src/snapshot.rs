//! What the window is told about the workspace's sessions.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::dispatcher::{Dispatcher, WorkerPane};
use crate::group::{Slot, roster};
use crate::group_command::SlotJudgement;
use crate::offline::{Reason, dispatcher_reason, worker_reason};
use crate::project::folder_name;
use crate::restore::{GroupPlan, OfflineDispatcher, OfflineWorker};
use crate::status::{Agents, SessionState};
use crate::transcript::Transcripts;
use crate::workspace_file::Saved;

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
    /// Why the session is offline, while no tmux session of the app's server runs it (session-workspace::US-003/AC-08).
    offline: Option<Reason>,
    /// The group of the dispatcher, or of the worker's dispatcher.
    #[serde(skip)]
    group: Group,
    /// For an offline dispatcher, its conversation ("A dispatcher's conversation").
    #[serde(skip)]
    conversation: Option<String>,
}

/// What the listing reads beside the dispatchers.
pub struct Sources<'a> {
    /// The tmux sessions of the app's server in which a dispatcher's pool opened a worker.
    pub panes: &'a [WorkerPane],
    pub agents: &'a Agents,
    pub transcripts: &'a Transcripts,
    /// The state folder, `~/.claude-session-pool`, which holds the dispatchers' rosters.
    pub state: &'a Path,
}

/// A dispatcher's group: its folder, its symbolic links resolved, and its session name.
pub type Group = (PathBuf, String);

/// How the plugin judged the slots of the groups it was asked about; a group it could not judge is absent.
pub type Judged = HashMap<Group, Vec<SlotJudgement>>;

/// A dispatcher of the listing, running or offline.
struct Listed {
    view: SessionView,
    session_name: String,
    /// Its folder, with its symbolic links resolved.
    folder: PathBuf,
    slots: Vec<Slot>,
}

/// The dispatchers, each followed by its workers, as the window shows them: every dispatcher of `saved`, the workspace
/// file, in its order, running as a dispatcher of `running` or else offline, and after them any of `running` it does not
/// hold (session-workspace::US-002/AC-01, session-workspace::US-003/AC-08). Each running session has the state Claude
/// Code lists for its process; each offline one the reason it is offline, for which `judge` is asked once, about the
/// groups with a slot no tmux session runs (session-workspace::US-003/AC-09). A dispatcher is titled by the latest prompt
/// of its conversation, or by its folder until it has one, and a worker by its task name, or else as a dispatcher is
/// (session-workspace::US-002/AC-02).
pub fn session_views(
    running: Vec<Dispatcher>,
    saved: &Saved,
    sources: &Sources,
    judge: impl FnOnce(&[Group]) -> Judged,
) -> Vec<SessionView> {
    let mut running = running;
    let mut listed: Vec<Listed> = Vec::new();
    for held in &saved.dispatchers {
        if let Some(at) = running.iter().position(|dispatcher| {
            dispatcher.project_key == held.project && dispatcher.name == held.name
        }) {
            listed.push(running_dispatcher(running.remove(at), sources));
        } else if let Some(project) = saved.project(&held.project) {
            let session_name = format!("{}.{}", project.name, held.name);
            // "A dispatcher's conversation"
            let conversation = sources
                .transcripts
                .named_conversation(&held.folder, &session_name)
                .or_else(|| held.session_id.clone());
            let reason = dispatcher_reason(
                &session_name,
                conversation.as_deref(),
                sources.transcripts,
                sources.agents,
            );
            let title = conversation
                .as_deref()
                .and_then(|conversation| sources.transcripts.latest_prompt(conversation))
                .unwrap_or_else(|| folder_name(&held.folder));
            let view = SessionView {
                id: offline_id(&held.project, &held.name, None),
                kind: SessionKind::Dispatcher,
                dispatcher_id: None,
                project: project.name.clone(),
                project_key: held.project.clone(),
                name: held.name.clone(),
                folder: held.folder.clone(),
                created: 0,
                state: None,
                title,
                offline: Some(reason),
                group: Group::default(),
                conversation,
            };
            listed.push(listed_dispatcher(
                view,
                session_name,
                &held.folder,
                sources.state,
            ));
        }
    }
    running.sort_by_key(|dispatcher| dispatcher.created);
    listed.extend(
        running
            .into_iter()
            .map(|dispatcher| running_dispatcher(dispatcher, sources)),
    );

    let mut unrun: Vec<Group> = Vec::new();
    for dispatcher in &listed {
        let group = (dispatcher.folder.clone(), dispatcher.session_name.clone());
        let runs = |slot: &Slot| {
            sources
                .panes
                .iter()
                .any(|pane| is_of(pane, &group) && pane.slot == slot.name)
        };
        if !dispatcher.slots.iter().all(runs) && !unrun.contains(&group) {
            unrun.push(group);
        }
    }
    let judged = if unrun.is_empty() {
        Judged::new()
    } else {
        judge(&unrun)
    };

    let mut views = Vec::new();
    for dispatcher in listed {
        let workers = workers(&dispatcher, sources, &judged);
        views.push(dispatcher.view);
        views.extend(workers);
    }
    views
}

/// The id of the offline dispatcher `name` of the project with the key `key`, or of the offline worker of its slot
/// `slot`. It names the session whether or not its dispatcher runs, so that the window knows it again once Restore all
/// has brought its dispatcher back.
fn offline_id(key: &Path, name: &str, slot: Option<&str>) -> String {
    let id = format!("offline\u{1f}{}\u{1f}{name}", key.display());
    match slot {
        Some(slot) => format!("{id}\u{1f}{slot}"),
        None => id,
    }
}

/// A dispatcher that runs in a tmux session of the app's server.
fn running_dispatcher(dispatcher: Dispatcher, sources: &Sources) -> Listed {
    let session_name = format!("{}.{}", dispatcher.project, dispatcher.name);
    let listed = dispatcher.pid.and_then(|pid| sources.agents.by_pid(pid));
    let title = listed
        .as_ref()
        .and_then(|listed| sources.transcripts.latest_prompt(&listed.session_id))
        .unwrap_or_else(|| folder_name(&dispatcher.folder));
    let folder = dispatcher.folder.clone();
    let view = SessionView {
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
        offline: None,
        group: Group::default(),
        conversation: None,
    };
    listed_dispatcher(view, session_name, &folder, sources.state)
}

fn listed_dispatcher(
    mut view: SessionView,
    session_name: String,
    folder: &Path,
    state: &Path,
) -> Listed {
    let resolved = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    view.group = (resolved.clone(), session_name.clone());
    Listed {
        slots: roster(state, folder, &session_name),
        folder: resolved,
        session_name,
        view,
    }
}

/// Whether the tmux session `pane` is one the pool of `group` marked as its own, by the dispatcher's session name and its
/// folder with symbolic links resolved (docs/specs/session-workspace.md, "A worker's tmux session").
fn is_of(pane: &WorkerPane, (folder, session_name): &Group) -> bool {
    pane.dispatcher == *session_name && pane.folder == *folder
}

/// The workers of `dispatcher` (docs/specs/session-workspace.md, "A worker's tmux session"): each slot of its roster in
/// the roster's order, with the tmux sessions that run it or else offline, then, oldest first, the tmux sessions its pool
/// marked whose slot the roster does not have, as while `open` waits for the session to be idle.
fn workers(dispatcher: &Listed, sources: &Sources, judged: &Judged) -> Vec<SessionView> {
    let group = (dispatcher.folder.clone(), dispatcher.session_name.clone());
    let mut own: Vec<&WorkerPane> = sources
        .panes
        .iter()
        .filter(|pane| is_of(pane, &group))
        .collect();
    own.sort_by_key(|pane| pane.created);
    let task_of = |slot: &str| {
        dispatcher
            .slots
            .iter()
            .find(|candidate| candidate.name == slot)
            .and_then(|candidate| candidate.task.clone())
    };
    let base = &dispatcher.view;
    let view = |id: String, name: &str, created: u64, state, title, offline| SessionView {
        id,
        kind: SessionKind::Worker,
        dispatcher_id: Some(base.id.clone()),
        project: base.project.clone(),
        project_key: base.project_key.clone(),
        name: name.to_string(),
        folder: base.folder.clone(),
        created,
        state,
        title,
        offline,
        group: base.group.clone(),
        conversation: None,
    };
    let running = |pane: &WorkerPane| {
        let listed = pane.pid.and_then(|pid| sources.agents.by_pid(pid));
        let title = task_of(&pane.slot)
            .or_else(|| {
                listed
                    .as_ref()
                    .and_then(|listed| sources.transcripts.latest_prompt(&listed.session_id))
            })
            .unwrap_or_else(|| folder_name(&base.folder));
        view(
            pane.id.clone(),
            &pane.slot,
            pane.created,
            listed.map(|listed| listed.state),
            title,
            None,
        )
    };
    let mut views = Vec::new();
    for slot in &dispatcher.slots {
        let runs: Vec<&&WorkerPane> = own.iter().filter(|pane| pane.slot == slot.name).collect();
        if !runs.is_empty() {
            views.extend(runs.into_iter().map(|pane| running(pane)));
            continue;
        }
        let judgement = judged
            .get(&group)
            .and_then(|slots| slots.iter().find(|judged| judged.name == slot.name));
        let reason = worker_reason(judgement, base.offline.as_ref());
        let title = task_of(&slot.name)
            .or_else(|| {
                judgement
                    .and_then(|judged| judged.session_id.as_deref())
                    .and_then(|conversation| sources.transcripts.latest_prompt(conversation))
            })
            .unwrap_or_else(|| folder_name(&base.folder));
        views.push(view(
            offline_id(&base.project_key, &base.name, Some(&slot.name)),
            &slot.name,
            0,
            None,
            title,
            Some(reason),
        ));
    }
    views.extend(
        own.into_iter()
            .filter(|pane| !dispatcher.slots.iter().any(|slot| slot.name == pane.slot))
            .map(running),
    );
    views
}

/// What Restore all sets out from: each group with an offline session, in the listing's order of `views`, with its
/// offline dispatcher and workers and their reasons.
pub fn plan(views: &[SessionView]) -> Vec<GroupPlan> {
    let mut groups: Vec<(String, GroupPlan)> = Vec::new();
    for view in views {
        match view.kind {
            SessionKind::Dispatcher => {
                let dispatcher = view.offline.as_ref().map(|reason| OfflineDispatcher {
                    id: view.id.clone(),
                    project: view.project.clone(),
                    key: view.project_key.clone(),
                    name: view.name.clone(),
                    folder: view.folder.clone(),
                    conversation: view.conversation.clone(),
                    reason: reason.clone(),
                });
                let (folder, session_name) = view.group.clone();
                groups.push((
                    view.id.clone(),
                    GroupPlan {
                        folder,
                        session_name,
                        dispatcher,
                        workers: Vec::new(),
                    },
                ));
            }
            SessionKind::Worker => {
                let (Some(reason), Some(dispatcher)) = (&view.offline, &view.dispatcher_id) else {
                    continue;
                };
                if let Some((_, group)) = groups.iter_mut().find(|(id, _)| id == dispatcher) {
                    group.workers.push(OfflineWorker {
                        id: view.id.clone(),
                        slot: view.name.clone(),
                        reason: reason.clone(),
                    });
                }
            }
        }
    }
    groups
        .into_iter()
        .map(|(_, group)| group)
        .filter(|group| group.dispatcher.is_some() || !group.workers.is_empty())
        .collect()
}
