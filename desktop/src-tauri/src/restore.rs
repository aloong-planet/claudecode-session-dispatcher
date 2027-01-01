//! A restore of a project, a pool or a standalone session (session-workspace::US-003/AC-03 to AC-07, AC-11): each group
//! it covers in turn, its offline dispatcher resumed before its offline workers are brought back, then the offline
//! standalone sessions it covers (session-workspace::US-006/AC-07), and a label for each session that was offline when
//! it started and still is.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::offline::{Reason, hibernated_can_start};
use crate::status::SessionState;

/// What a restore covers (session-workspace::US-003/AC-11), by project key and name: a session's id changes as it starts
/// or ends.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Scope {
    /// A project's dispatchers, their workers and its standalone sessions.
    Project { key: PathBuf },
    /// The dispatcher `name` of the project and its workers.
    Pool { key: PathBuf, name: String },
    /// The standalone session `name` of the project.
    Standalone { key: PathBuf, name: String },
    /// The dispatcher or standalone session `name` of the project alone, without a dispatcher's workers: what 启动 of a
    /// hibernated one restores (session-workspace-idle-stop::US-005/AC-01).
    Start { key: PathBuf, name: String },
}

impl Scope {
    /// Whether it covers the dispatcher `name` of the project `key`, and with it the dispatcher's workers.
    pub fn covers_pool(&self, key: &Path, name: &str) -> bool {
        match self {
            Scope::Project { key: project } => project == key,
            Scope::Pool {
                key: project,
                name: pool,
            } => project == key && pool == name,
            Scope::Standalone { .. } | Scope::Start { .. } => false,
        }
    }

    /// Whether it covers the standalone session `name` of the project `key`.
    pub fn covers_standalone(&self, key: &Path, name: &str) -> bool {
        match self {
            Scope::Project { key: project } => project == key,
            Scope::Standalone {
                key: project,
                name: session,
            } => project == key && session == name,
            Scope::Pool { .. } | Scope::Start { .. } => false,
        }
    }

    /// Whether it covers the dispatcher or standalone session `name` of the project `key`.
    pub fn covers(&self, key: &Path, name: &str) -> bool {
        self.covers_pool(key, name) || self.covers_standalone(key, name) || self.starts(key, name)
    }

    /// Whether it is 启动 of the dispatcher or standalone session `name` of the project `key`.
    pub fn starts(&self, key: &Path, name: &str) -> bool {
        matches!(self, Scope::Start { key: project, name: session } if project == key && session == name)
    }
}

/// An offline dispatcher, or an offline standalone session, as a restore finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfflineDispatcher {
    pub id: String,
    pub project: String,
    pub key: PathBuf,
    pub name: String,
    /// The folder it was started in.
    pub folder: PathBuf,
    /// Its conversation ("A dispatcher's conversation").
    pub conversation: Option<String>,
    pub reason: Reason,
    /// Whether it is hibernated. A plan holds a hibernated one only where the restore sets out to bring it back
    /// (session-workspace-idle-stop::REQ-002).
    pub hibernated: bool,
}

impl OfflineDispatcher {
    /// Whether the restore sets out to bring it back: one a restore would bring back, or a hibernated one the plan holds.
    fn set_out(&self) -> bool {
        self.reason == Reason::Restorable || self.hibernated
    }

    /// The conversation it is started with: its own, resumed; none, for a new conversation, when it is hibernated
    /// without one (session-workspace-idle-stop::US-001/AC-06); refused for its reason otherwise.
    pub fn start_with(&self) -> Result<Option<&str>, Failure> {
        let refused = || Failure::Refused {
            reason: self.reason.clone(),
        };
        match (&self.reason, self.hibernated) {
            (Reason::Restorable, _) => self.conversation.as_deref().map(Some).ok_or_else(refused),
            (reason, true) if hibernated_can_start(reason) => Ok(None),
            _ => Err(refused()),
        }
    }
}

/// An offline worker as a restore finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfflineWorker {
    pub id: String,
    pub slot: String,
    pub reason: Reason,
}

/// A dispatcher's group with an offline session, as a restore finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupPlan {
    /// The dispatcher's folder, its symbolic links resolved, and its session name.
    pub folder: PathBuf,
    pub session_name: String,
    /// The dispatcher, while it is offline; none while it runs.
    pub dispatcher: Option<OfflineDispatcher>,
    pub workers: Vec<OfflineWorker>,
}

/// What a restore sets out from.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Plan {
    /// Each group with an offline session, in the listing's order.
    pub groups: Vec<GroupPlan>,
    /// The offline standalone sessions, in the listing's order.
    pub standalone: Vec<OfflineDispatcher>,
}

/// Why a restore did not bring back a session it set out to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum Failure {
    /// Its dispatcher was not brought back (session-workspace::US-003/AC-05).
    Deferred,
    /// It was refused for this reason.
    Refused { reason: Reason },
    /// A dispatcher that Claude Code did not list as idle within 60 seconds of its start.
    NotReady,
    /// The error's own text.
    Error { text: String },
}

/// The steps of a restore that reach tmux, Claude Code and the plugin.
pub trait Steps {
    /// Whether the groups' sessions can be brought back: they need Node, which runs the plugin, and a standalone
    /// session does not (session-workspace-creation::US-006/AC-05).
    fn restores_groups(&self) -> bool;

    /// Starts the standalone session `session`, resuming its conversation, and waits until Claude Code lists it as
    /// idle.
    fn restore_standalone(&mut self, session: &OfflineDispatcher) -> Result<(), Failure>;

    /// Starts `dispatcher`, resuming its conversation, and waits until Claude Code lists it as idle.
    fn restore_dispatcher(&mut self, dispatcher: &OfflineDispatcher) -> Result<(), Failure>;

    /// Has the plugin restore the slots `slots` of the group of the dispatcher that runs in `folder` under
    /// `session_name`, handing `each` each slot's outcome as soon as it is known; errs when the plugin acted on none.
    fn restore_workers(
        &mut self,
        folder: &Path,
        session_name: &str,
        slots: &[String],
        each: &mut dyn FnMut(&str, Result<(), Failure>),
    ) -> Result<(), String>;
}

/// How far a restore has got (session-workspace::US-003/AC-07): the ids of the sessions it set out to bring back and has
/// not finished with, in the order it brings them back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub pending: Vec<String>,
}

/// What a session still offline after a restore is labelled with (session-workspace::US-003/AC-07).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Label {
    Skipped,
    Failed,
}

/// A session that was offline when a restore started and still is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub id: String,
    pub label: Label,
    /// Why the restore did not bring it back, where it set out to.
    pub failure: Option<Failure>,
}

/// The result of a restore (session-workspace::US-003/AC-07).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RestoreResult {
    /// Each session of the plan still offline, in the plan's order.
    pub left: Vec<Left>,
}

/// Brings back each session of `plan` that a restore would bring back, group by group: an offline dispatcher before its
/// workers, which wait when it is not brought back, while other groups go on (session-workspace::US-003/AC-05); then
/// the standalone sessions (session-workspace::US-006/AC-07). While the steps cannot restore the groups, it sets out
/// to bring back the standalone sessions only, and the groups' sessions count as not brought back.
/// `progress` is told how far it has got before it starts and after each session it finishes with.
pub fn restore(
    plan: &Plan,
    steps: &mut impl Steps,
    progress: &mut impl FnMut(Progress),
) -> RestoreResult {
    let groups: &[GroupPlan] = if steps.restores_groups() {
        &plan.groups
    } else {
        &[]
    };
    let restorable_standalone = || plan.standalone.iter().filter(|session| session.set_out());
    // The sessions it sets out to bring back, in the order it brings them back.
    let mut pending: Vec<&str> = groups
        .iter()
        .flat_map(|group| {
            let dispatcher = group
                .dispatcher
                .iter()
                .filter(|dispatcher| dispatcher.set_out())
                .map(|dispatcher| dispatcher.id.as_str());
            let workers = group
                .workers
                .iter()
                .filter(|worker| worker.reason == Reason::Restorable)
                .map(|worker| worker.id.as_str());
            dispatcher.chain(workers)
        })
        .chain(restorable_standalone().map(|session| session.id.as_str()))
        .collect();
    progress(Progress {
        pending: pending.iter().map(|id| id.to_string()).collect(),
    });
    let mut outcomes: HashMap<&str, Result<(), Failure>> = HashMap::new();
    // The conversations it has started sessions in.
    let mut begun: HashSet<&str> = HashSet::new();
    for group in groups {
        let restorable: Vec<&OfflineWorker> = group
            .workers
            .iter()
            .filter(|worker| worker.reason == Reason::Restorable)
            .collect();
        let dispatcher_runs = match &group.dispatcher {
            None => true,
            Some(dispatcher) if dispatcher.set_out() => {
                let outcome = start(dispatcher, &mut begun, |dispatcher| {
                    steps.restore_dispatcher(dispatcher)
                });
                let runs = outcome.is_ok();
                outcomes.insert(&dispatcher.id, outcome);
                finish(&mut pending, &dispatcher.id, progress);
                runs
            }
            Some(_) => false,
        };
        if restorable.is_empty() {
            continue;
        }
        if !dispatcher_runs {
            for worker in restorable {
                outcomes.insert(&worker.id, Err(Failure::Deferred));
                finish(&mut pending, &worker.id, progress);
            }
            continue;
        }
        let slots: Vec<String> = restorable
            .iter()
            .map(|worker| worker.slot.clone())
            .collect();
        let mut each = |slot: &str, outcome: Result<(), Failure>| {
            if let Some(worker) = restorable.iter().find(|worker| worker.slot == slot)
                && !outcomes.contains_key(worker.id.as_str())
            {
                outcomes.insert(&worker.id, outcome);
                finish(&mut pending, &worker.id, progress);
            }
        };
        let finished = steps.restore_workers(&group.folder, &group.session_name, &slots, &mut each);
        // A slot the plugin gave no outcome for was not brought back.
        let text = finished
            .err()
            .unwrap_or_else(|| "the plugin's command gave no outcome for it".to_string());
        for worker in restorable {
            if !outcomes.contains_key(worker.id.as_str()) {
                outcomes.insert(&worker.id, Err(Failure::Error { text: text.clone() }));
                finish(&mut pending, &worker.id, progress);
            }
        }
    }
    for session in restorable_standalone() {
        let outcome = start(session, &mut begun, |session| {
            steps.restore_standalone(session)
        });
        outcomes.insert(&session.id, outcome);
        finish(&mut pending, &session.id, progress);
    }
    left(plan, &outcomes)
}

/// What `step` comes to for `session`, or its refusal when this restore has started another session in its conversation,
/// into which both would write. Claude Code's listing does not say so of one that is not ready yet. Adds the conversation
/// in which it starts to `begun`.
fn start<'a>(
    session: &'a OfflineDispatcher,
    begun: &mut HashSet<&'a str>,
    step: impl FnOnce(&OfflineDispatcher) -> Result<(), Failure>,
) -> Result<(), Failure> {
    let conversation = session.start_with().ok().flatten();
    if conversation.is_some_and(|conversation| begun.contains(conversation)) {
        return Err(Failure::Refused {
            reason: Reason::ConversationHeld,
        });
    }
    let outcome = step(session);
    // One that is not ready in time is left running (session-workspace::US-003/AC-05).
    if matches!(outcome, Ok(()) | Err(Failure::NotReady)) {
        begun.extend(conversation);
    }
    outcome
}

/// Takes `id` off `pending`, the sessions the restore has not finished with, and tells `progress`.
fn finish(pending: &mut Vec<&str>, id: &str, progress: &mut impl FnMut(Progress)) {
    pending.retain(|each| *each != id);
    progress(Progress {
        pending: pending.iter().map(|id| id.to_string()).collect(),
    });
}

/// Each session of `plan` still offline, from the `outcomes` of those the restore set out to bring back, labelled as
/// session-workspace::US-003/AC-07 says.
fn left(plan: &Plan, outcomes: &HashMap<&str, Result<(), Failure>>) -> RestoreResult {
    let of_groups = plan.groups.iter().flat_map(|group| {
        let dispatcher = group
            .dispatcher
            .iter()
            .map(|dispatcher| (dispatcher.id.as_str(), &dispatcher.reason));
        let workers = group
            .workers
            .iter()
            .map(|worker| (worker.id.as_str(), &worker.reason));
        dispatcher.chain(workers)
    });
    let standalone = plan
        .standalone
        .iter()
        .map(|session| (session.id.as_str(), &session.reason));
    let left = of_groups
        .chain(standalone)
        .filter_map(|(id, reason)| {
            let (label, failure) = match outcomes.get(id) {
                Some(Ok(())) => return None,
                Some(Err(failure)) => (Label::Failed, Some(failure.clone())),
                None => match reason {
                    Reason::EmptySlot | Reason::NoConversation => (Label::Skipped, None),
                    _ => (Label::Failed, None),
                },
            };
            Some(Left {
                id: id.to_string(),
                label,
                failure,
            })
        })
        .collect();
    RestoreResult { left }
}

/// How long a restored dispatcher has to be listed as idle (session-workspace::US-003/AC-05).
pub const READY_WITHIN: Duration = Duration::from_secs(60);
/// How often Claude Code's listing is read meanwhile.
const POLL: Duration = Duration::from_secs(1);

/// Waits until `listed` gives the restored dispatcher as idle in its conversation `conversation`, or in any while it was
/// started with a new one, for up to `READY_WITHIN` of the time `elapsed` measures since its start, sleeping with
/// `sleep` between reads.
pub fn wait_until_ready(
    conversation: Option<&str>,
    mut listed: impl FnMut() -> Option<(SessionState, String)>,
    elapsed: impl Fn() -> Duration,
    mut sleep: impl FnMut(Duration),
) -> Result<(), Failure> {
    loop {
        if let Some((SessionState::Idle, session_id)) = listed()
            && conversation.is_none_or(|conversation| session_id == conversation)
        {
            return Ok(());
        }
        if elapsed() >= READY_WITHIN {
            return Err(Failure::NotReady);
        }
        sleep(POLL);
    }
}
