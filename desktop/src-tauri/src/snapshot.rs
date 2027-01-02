//! What the window is told about the workspace's sessions.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::activity::last_turn_ended_at;
use crate::dispatcher::{Dispatcher, Kind, WorkerPane, started, worker_panes};
use crate::folder::resolved;
use crate::group::{Slot, group_key, roster};
use crate::group_command::SlotJudgement;
use crate::hibernation::read_mark;
use crate::offline::{Reason, dispatcher_reason, hibernated_can_start, worker_reason};
use crate::project::folder_name;
use crate::restore::{GroupPlan, OfflineDispatcher, OfflineWorker, Plan, Scope};
use crate::seen_record::SeenRecords;
use crate::status::{Agents, ListedSession, SessionState};
use crate::tmux::Tmux;
use crate::transcript::Transcripts;
use crate::turn_end::How;
use crate::utc::utc_time;
use crate::workspace_file::{Began, Saved, SavedDispatcher, SavedProject};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    Dispatcher,
    Worker,
    Standalone,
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
    /// The name of the dispatcher or standalone session, or the worker's slot name.
    name: String,
    folder: PathBuf,
    /// When the session started, in seconds since the epoch: the creation of its tmux session or, for a worker whose
    /// session was replaced in it, that moment; 0 for an offline one (session-workspace::US-002/AC-02).
    created: u64,
    /// Absent while Claude Code does not list the session.
    state: Option<SessionState>,
    /// What a waiting session waits for, in Claude Code's words, where it says so (docs/specs/session-workspace.md,
    /// "Session state").
    waiting_for: Option<String>,
    /// For a dispatcher and its workers, the key that names the dispatcher's task board in board messages
    /// (docs/specs/task-board.md, "Board messages").
    board: Option<String>,
    /// For a worker, the task name its slot has in the roster (session-workspace::REQ-002/AC-04).
    task: Option<String>,
    /// The latest prompt of the session's conversation. Until there is one, a dispatcher and a standalone session have
    /// their folder's name and a worker nothing; a worker has it only while Claude Code lists it as busy or waiting, as
    /// the window shows it at no other time (session-workspace::US-002/AC-18).
    title: Option<String>,
    /// For a worker Claude Code lists as idle, when the last turn of its conversation ended, as its activity record says
    /// (session-workspace::US-002/AC-10).
    turn_ended_at: Option<String>,
    /// For a running dispatcher or standalone session that has stopped since the owner saw it last, how its turn ended
    /// (session-workspace-waiting::US-008/AC-01).
    unseen: Option<How>,
    /// Why the session is offline, while no tmux session of the app's server runs it (session-workspace::US-003/AC-08).
    offline: Option<Reason>,
    /// For an offline session that has a hibernation mark in its form, what the mark says
    /// (session-workspace-idle-stop::US-002/AC-01).
    hibernated: Option<Hibernated>,
    /// The group of the dispatcher, or of the worker's dispatcher.
    #[serde(skip)]
    group: Group,
    /// For an offline dispatcher or standalone session, its conversation ("A dispatcher's conversation").
    #[serde(skip)]
    conversation: Option<String>,
}

/// What the window is told of a hibernated session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hibernated {
    /// The hibernation timeout in hours under which the keeper hibernated it (session-workspace-idle-stop::US-002/AC-02).
    after_hours: u32,
}

impl Hibernated {
    /// The hibernation of the offline session named `session_name` in `folder`, its symbolic links resolved: none
    /// without a mark in its form under the state folder `state`.
    fn of(state: &Path, folder: &Path, session_name: &str) -> Option<Hibernated> {
        read_mark(state, folder, session_name).map(|mark| Hibernated {
            after_hours: mark.after_hours,
        })
    }
}

/// The running sessions as one refresh of the window finds them.
pub struct Observed {
    pub began: Began,
    pub agents: Agents,
    /// The dispatchers and standalone sessions of the app's server.
    pub running: Vec<Dispatcher>,
    /// The tmux sessions of the app's server in which a dispatcher's pool opened a worker.
    pub panes: Vec<WorkerPane>,
}

/// Reads the sessions Claude Code lists, none while `claude` is not found, as no session has a state then
/// (session-workspace-creation::US-001/AC-08), and only after them the tmux sessions of the app's server `tmux`. A pool
/// that replaces a worker's session notes the new start in tmux before it ends the session, so a worker whose session
/// the listing lacks for that reason is read with that start, and is starting (session-workspace::US-002/AC-02). Read
/// the other way round, it could have the start of the session that has ended, and would show as waiting for the owner.
pub fn observe(tmux: &Tmux, claude: Option<&Path>) -> Result<Observed, String> {
    let began = Began::now();
    let agents = match claude {
        Some(claude) => Agents::read(claude)?,
        None => Agents::default(),
    };
    Ok(Observed {
        began,
        agents,
        running: started(tmux)?,
        panes: worker_panes(tmux)?,
    })
}

/// What the listing reads beside the dispatchers.
pub struct Sources<'a> {
    /// The tmux sessions of the app's server in which a dispatcher's pool opened a worker.
    pub panes: &'a [WorkerPane],
    pub agents: &'a Agents,
    pub transcripts: &'a Transcripts,
    pub seen: &'a SeenRecords,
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

/// The dispatchers, each followed by its workers, and after them the standalone sessions, as the window shows them:
/// every dispatcher of `saved`, the workspace file, in its order, running as a dispatcher of `running` or else offline,
/// and after them any of `running` it does not hold (session-workspace::US-002/AC-01, session-workspace::US-003/AC-08);
/// then the standalone sessions likewise, each listed and offline as a dispatcher is
/// (session-workspace::US-006/AC-06, session-workspace::US-006/AC-07). Each running session has the state Claude
/// Code lists for its process; each offline one the reason it is offline, for which `judge` is asked once, about the
/// groups with a slot no tmux session runs (session-workspace::US-003/AC-09).
pub fn session_views(
    running: Vec<Dispatcher>,
    saved: &Saved,
    sources: &Sources,
    judge: impl FnOnce(&[Group]) -> Judged,
) -> Vec<SessionView> {
    let unlisted = unlisted_conversations(&running, saved, sources.agents);
    let (dispatchers, standalone): (Vec<Dispatcher>, Vec<Dispatcher>) = running
        .into_iter()
        .partition(|session| session.kind == Kind::Dispatcher);
    let listed: Vec<Listed> = in_order(dispatchers, &saved.dispatchers, saved)
        .into_iter()
        .map(|session| match session {
            Found::Running(dispatcher) => {
                let folder = dispatcher.folder.clone();
                let (view, session_name) =
                    running_view(dispatcher, SessionKind::Dispatcher, sources);
                listed_dispatcher(view, session_name, &folder, sources.state)
            }
            Found::Offline(held, project) => {
                let (view, session_name) =
                    offline_view(held, project, SessionKind::Dispatcher, sources, &unlisted);
                listed_dispatcher(view, session_name, &held.folder, sources.state)
            }
        })
        .collect();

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
    views.extend(
        in_order(standalone, &saved.sessions, saved)
            .into_iter()
            .map(|session| match session {
                Found::Running(session) => {
                    running_view(session, SessionKind::Standalone, sources).0
                }
                Found::Offline(held, project) => {
                    offline_view(held, project, SessionKind::Standalone, sources, &unlisted).0
                }
            }),
    );
    views
}

/// A session of one kind as the listing finds it: running, or held by the workspace file and not running.
enum Found<'a> {
    Running(Dispatcher),
    Offline(&'a SavedDispatcher, &'a SavedProject),
}

/// The sessions of one kind in the listing's order: each of `held`, those the workspace file `saved` holds, in its
/// order, running as one of `running` or else offline, then, oldest first, those of `running` it does not hold.
fn in_order<'a>(
    mut running: Vec<Dispatcher>,
    held: &'a [SavedDispatcher],
    saved: &'a Saved,
) -> Vec<Found<'a>> {
    let mut found = Vec::new();
    for held in held {
        if let Some(at) = running
            .iter()
            .position(|session| session.project_key == held.project && session.name == held.name)
        {
            found.push(Found::Running(running.remove(at)));
        } else if let Some(project) = saved.project(&held.project) {
            found.push(Found::Offline(held, project));
        }
    }
    running.sort_by_key(|session| session.created);
    found.extend(running.into_iter().map(Found::Running));
    found
}

/// The conversations of those of `running` that Claude Code does not list, as one that waits at a start-up question: the
/// ones `saved` has of them, which `Agents::holds` cannot tell.
fn unlisted_conversations<'a>(
    running: &[Dispatcher],
    saved: &'a Saved,
    agents: &Agents,
) -> HashSet<&'a str> {
    let conversation = |session: &Dispatcher| {
        let (_, held) = saved.session(&session.project_key, &session.name)?;
        let own = session.pid.and_then(|pid| agents.conversation(pid));
        let in_background = || agents.in_background(held.background.as_deref()?);
        let is_listed = own.or_else(in_background).is_some();
        held.session_id.as_deref().filter(|_| !is_listed)
    };
    running.iter().filter_map(conversation).collect()
}

/// The view and the session name of the dispatcher or standalone session `held` of `project`, which no tmux session
/// of the app's server runs. `unlisted` are the conversations of sessions that run without being listed.
fn offline_view(
    held: &SavedDispatcher,
    project: &SavedProject,
    kind: SessionKind,
    sources: &Sources,
    unlisted: &HashSet<&str>,
) -> (SessionView, String) {
    let session_name = format!("{}.{}", project.name, held.name);
    let conversation = held.session_id.clone();
    let resolved = resolved(&held.folder);
    let hibernated = Hibernated::of(sources.state, &resolved, &session_name);
    let reason = dispatcher_reason(
        &session_name,
        conversation.as_deref(),
        sources.transcripts,
        sources.agents,
        hibernated.is_some(),
    );
    let is_held = conversation
        .as_deref()
        .is_some_and(|own| unlisted.contains(own));
    let reason = match reason {
        Reason::Restorable if is_held => Reason::ConversationHeld,
        reason => reason,
    };
    let title = conversation
        .as_deref()
        .and_then(|conversation| sources.transcripts.latest_prompt(conversation))
        .unwrap_or_else(|| folder_name(&held.folder));
    let view = SessionView {
        hibernated,
        id: offline_id(&held.project, &held.name, None),
        kind,
        dispatcher_id: None,
        project: project.name.clone(),
        project_key: held.project.clone(),
        name: held.name.clone(),
        folder: held.folder.clone(),
        created: 0,
        state: None,
        waiting_for: None,
        board: None,
        task: None,
        title: Some(title),
        turn_ended_at: None,
        unseen: None,
        offline: Some(reason),
        group: Group::default(),
        conversation,
    };
    (view, session_name)
}

/// The id of the offline dispatcher or standalone session `name` of the project with the key `key`, whose names the
/// two kinds share, or of the offline worker of its slot `slot`. It names the session whether or not its dispatcher
/// runs, so that the window knows it again once a restore has brought its dispatcher back.
fn offline_id(key: &Path, name: &str, slot: Option<&str>) -> String {
    let id = format!("offline\u{1f}{}\u{1f}{name}", key.display());
    match slot {
        Some(slot) => format!("{id}\u{1f}{slot}"),
        None => id,
    }
}

/// The view and the session name of a dispatcher or standalone session that runs in a tmux session of the app's server.
fn running_view(
    dispatcher: Dispatcher,
    kind: SessionKind,
    sources: &Sources,
) -> (SessionView, String) {
    let session_name = format!("{}.{}", dispatcher.project, dispatcher.name);
    let listed = dispatcher.pid.and_then(|pid| sources.agents.by_pid(pid));
    let title = listed
        .as_ref()
        .and_then(|listed| sources.transcripts.latest_prompt(&listed.session_id))
        .unwrap_or_else(|| folder_name(&dispatcher.folder));
    let view = SessionView {
        board: None,
        task: None,
        title: Some(title),
        turn_ended_at: None,
        unseen: unseen(&dispatcher, &session_name, listed.as_ref(), sources),
        kind,
        dispatcher_id: None,
        state: listed.as_ref().map(|listed| listed.state),
        waiting_for: listed.and_then(|listed| listed.waiting_for),
        id: dispatcher.id,
        project: dispatcher.project,
        project_key: dispatcher.project_key,
        name: dispatcher.name,
        folder: dispatcher.folder,
        created: dispatcher.created,
        offline: None,
        hibernated: None,
        group: Group::default(),
        conversation: None,
    };
    (view, session_name)
}

/// How the turn ended of the running dispatcher or standalone session `session`, which Claude Code lists as `listed`,
/// while the owner has not seen that it has (docs/specs/session-workspace-waiting.md, "The end of a turn", "A turn that was
/// cut off"). A session found without a seen record gets one, whatever its state, so that its next turn's end is unseen.
fn unseen(
    session: &Dispatcher,
    session_name: &str,
    listed: Option<&ListedSession>,
    sources: &Sources,
) -> Option<How> {
    let folder = resolved(&session.folder);
    let seen_at = sources
        .seen
        .of_running(&folder, session_name, SystemTime::now());
    let listed = listed.filter(|listed| listed.state == SessionState::Idle)?;
    let started = utc_time(UNIX_EPOCH + Duration::from_secs(session.created));
    let end = sources.transcripts.turn_end(&listed.session_id, &started)?;
    seen_at.is_none_or(|seen| end.at > seen).then_some(end.how)
}

fn listed_dispatcher(
    mut view: SessionView,
    session_name: String,
    folder: &Path,
    state: &Path,
) -> Listed {
    let resolved = resolved(folder);
    view.group = (resolved.clone(), session_name.clone());
    view.board = Some(group_key(&resolved, &session_name));
    Listed {
        slots: roster(state, &resolved, &session_name),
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
    // A hibernated dispatcher that can be started is brought back before the workers a restore sets out for
    // (session-workspace-idle-stop::REQ-002/AC-02), so that they are judged as under one a restore would bring back.
    let dispatcher_reason = match (&base.hibernated, &base.offline) {
        (Some(_), Some(reason)) if hibernated_can_start(reason) => Some(&Reason::Restorable),
        (_, reason) => reason.as_ref(),
    };
    // The worker of the slot `name`, with nothing said of its session yet.
    let worker = |id: String, name: &str| SessionView {
        id,
        kind: SessionKind::Worker,
        dispatcher_id: Some(base.id.clone()),
        project: base.project.clone(),
        project_key: base.project_key.clone(),
        name: name.to_string(),
        folder: base.folder.clone(),
        created: 0,
        state: None,
        waiting_for: None,
        board: base.board.clone(),
        task: task_of(name),
        title: None,
        turn_ended_at: None,
        unseen: None,
        offline: None,
        hibernated: None,
        group: base.group.clone(),
        conversation: None,
    };
    let running = |pane: &WorkerPane| {
        let listed = pane.pid.and_then(|pid| sources.agents.by_pid(pid));
        let (title, turn_ended_at) = match &listed {
            Some(listed) if listed.state == SessionState::Idle => {
                (None, last_turn_ended_at(sources.state, &listed.session_id))
            }
            Some(listed) => (sources.transcripts.latest_prompt(&listed.session_id), None),
            None => (None, None),
        };
        SessionView {
            created: pane.started,
            state: listed.as_ref().map(|listed| listed.state),
            waiting_for: listed.and_then(|listed| listed.waiting_for),
            title,
            turn_ended_at,
            ..worker(pane.id.clone(), &pane.slot)
        }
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
        views.push(SessionView {
            offline: Some(worker_reason(judgement, dispatcher_reason)),
            hibernated: Hibernated::of(
                sources.state,
                &dispatcher.folder,
                &format!("{}.{}", dispatcher.session_name, slot.name),
            ),
            ..worker(
                offline_id(&base.project_key, &base.name, Some(&slot.name)),
                &slot.name,
            )
        });
    }
    views.extend(
        own.into_iter()
            .filter(|pane| !dispatcher.slots.iter().any(|slot| slot.name == pane.slot))
            .map(running),
    );
    views
}

/// What a restore of `scope` sets out from (session-workspace::US-003/AC-11): each group it covers with an offline
/// session, in the listing's order of `views`, with its offline dispatcher and workers and their reasons, and the
/// offline standalone sessions it covers with theirs. Hibernated sessions are left out
/// (session-workspace-idle-stop::REQ-002/AC-01), but for a hibernated dispatcher under which a worker that is not
/// hibernated is one a restore would bring back (session-workspace-idle-stop::REQ-002/AC-02). 启动 sets out from its
/// dispatcher or standalone session alone, hibernated or not (session-workspace-idle-stop::US-005/AC-01).
pub fn plan(views: &[SessionView], scope: &Scope) -> Plan {
    let offline = |view: &SessionView, reason: &Reason| OfflineDispatcher {
        id: view.id.clone(),
        project: view.project.clone(),
        key: view.project_key.clone(),
        name: view.name.clone(),
        folder: view.folder.clone(),
        conversation: view.conversation.clone(),
        reason: reason.clone(),
        hibernated: view.hibernated.is_some(),
    };
    let mut groups: Vec<(String, GroupPlan)> = Vec::new();
    let mut standalone = Vec::new();
    for view in views {
        let started = scope.starts(&view.project_key, &view.name);
        match view.kind {
            SessionKind::Dispatcher if started => {
                if let Some(reason) = &view.offline {
                    let (folder, session_name) = view.group.clone();
                    groups.push((
                        String::new(),
                        GroupPlan {
                            folder,
                            session_name,
                            dispatcher: Some(offline(view, reason)),
                            workers: Vec::new(),
                        },
                    ));
                }
            }
            SessionKind::Dispatcher => {
                // A worker whose dispatcher's group is not taken is left out with it.
                if !scope.covers_pool(&view.project_key, &view.name) {
                    continue;
                }
                let dispatcher = view.offline.as_ref().map(|reason| offline(view, reason));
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
                let (Some(reason), Some(dispatcher), None) =
                    (&view.offline, &view.dispatcher_id, &view.hibernated)
                else {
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
            SessionKind::Standalone => {
                let covered = scope.covers_standalone(&view.project_key, &view.name)
                    && view.hibernated.is_none();
                if !(started || covered) {
                    continue;
                }
                standalone.extend(view.offline.as_ref().map(|reason| offline(view, reason)));
            }
        }
    }
    // A project's or pool's restore brings a hibernated dispatcher back only before a worker it sets out for; 启动's group
    // has no id.
    for (id, group) in &mut groups {
        let wanted = group
            .workers
            .iter()
            .any(|worker| worker.reason == Reason::Restorable);
        let hibernated = group
            .dispatcher
            .as_ref()
            .is_some_and(|dispatcher| dispatcher.hibernated);
        if !id.is_empty() && hibernated && !wanted {
            group.dispatcher = None;
        }
    }
    Plan {
        groups: groups
            .into_iter()
            .map(|(_, group)| group)
            .filter(|group| group.dispatcher.is_some() || !group.workers.is_empty())
            .collect(),
        standalone,
    }
}
