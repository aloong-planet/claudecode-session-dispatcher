//! Restore all (session-workspace::US-003/AC-03 to AC-07): each group in turn, its offline dispatcher resumed before its
//! offline workers are brought back, then the offline standalone sessions (session-workspace::US-006/AC-07), and the
//! result counted over the sessions that were offline when it was chosen.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::offline::Reason;
use crate::status::SessionState;

/// An offline dispatcher, or an offline standalone session, as Restore all finds it.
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
}

/// An offline worker as Restore all finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfflineWorker {
    pub id: String,
    pub slot: String,
    pub reason: Reason,
}

/// A dispatcher's group with an offline session, as Restore all finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupPlan {
    /// The dispatcher's folder, its symbolic links resolved, and its session name.
    pub folder: PathBuf,
    pub session_name: String,
    /// The dispatcher, while it is offline; none while it runs.
    pub dispatcher: Option<OfflineDispatcher>,
    pub workers: Vec<OfflineWorker>,
}

/// What Restore all sets out from.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Plan {
    /// Each group with an offline session, in the listing's order.
    pub groups: Vec<GroupPlan>,
    /// The offline standalone sessions, in the listing's order.
    pub standalone: Vec<OfflineDispatcher>,
}

/// Why Restore all did not bring back a session it set out to.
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

/// The steps of Restore all that reach tmux, Claude Code and the plugin.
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

/// How far Restore all has got: the sessions it has finished with of those it set out to bring back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

/// What a session still offline after Restore all is labelled with (session-workspace::US-003/AC-07).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Label {
    Skipped,
    Failed,
}

/// A session that was offline when Restore all was chosen and still is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub id: String,
    pub label: Label,
    /// Why Restore all did not bring it back, where it set out to.
    pub failure: Option<Failure>,
}

/// The result of Restore all (session-workspace::US-003/AC-07), which counts once each session that was offline when it
/// was chosen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub dispatchers_restored: usize,
    pub standalone_restored: usize,
    pub workers_restored: usize,
    /// Those whose reason was that there is no conversation to bring back.
    pub skipped: usize,
    /// Those whose reason was that the conversation's transcript cannot be found.
    pub missing: usize,
    /// The others.
    pub failed: usize,
    pub left: Vec<Left>,
}

/// Brings back each session of `plan` that Restore all would bring back, group by group: an offline dispatcher before its
/// workers, which wait when it is not brought back, while other groups go on (session-workspace::US-003/AC-05); then
/// the standalone sessions (session-workspace::US-006/AC-07). While the steps cannot restore the groups, it sets out
/// to bring back the standalone sessions only, and the groups' sessions count as not brought back.
/// `progress` is told how far it has got before it starts and after each session it finishes with.
pub fn restore_all(
    plan: &Plan,
    steps: &mut impl Steps,
    progress: &mut impl FnMut(Progress),
) -> RestoreResult {
    let groups: &[GroupPlan] = if steps.restores_groups() {
        &plan.groups
    } else {
        &[]
    };
    let restorable_standalone = || {
        plan.standalone
            .iter()
            .filter(|session| session.reason == Reason::Restorable)
    };
    let total = restorable_standalone().count()
        + groups
            .iter()
            .map(|group| {
                let dispatcher = group
                    .dispatcher
                    .as_ref()
                    .is_some_and(|dispatcher| dispatcher.reason == Reason::Restorable);
                usize::from(dispatcher)
                    + group
                        .workers
                        .iter()
                        .filter(|worker| worker.reason == Reason::Restorable)
                        .count()
            })
            .sum::<usize>();
    let mut done = 0;
    progress(Progress { done, total });
    let mut outcomes: HashMap<&str, Result<(), Failure>> = HashMap::new();
    for group in groups {
        let restorable: Vec<&OfflineWorker> = group
            .workers
            .iter()
            .filter(|worker| worker.reason == Reason::Restorable)
            .collect();
        let dispatcher_runs = match &group.dispatcher {
            None => true,
            Some(dispatcher) if dispatcher.reason == Reason::Restorable => {
                let outcome = steps.restore_dispatcher(dispatcher);
                let runs = outcome.is_ok();
                outcomes.insert(&dispatcher.id, outcome);
                done += 1;
                progress(Progress { done, total });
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
                done += 1;
                progress(Progress { done, total });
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
                done += 1;
                progress(Progress { done, total });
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
                done += 1;
                progress(Progress { done, total });
            }
        }
    }
    for session in restorable_standalone() {
        outcomes.insert(&session.id, steps.restore_standalone(session));
        done += 1;
        progress(Progress { done, total });
    }
    count(plan, &outcomes)
}

/// What a session of the plan is.
#[derive(Clone, Copy)]
enum Counted {
    Dispatcher,
    Worker,
    Standalone,
}

/// The result over every session of `plan`, from the `outcomes` of those Restore all set out to bring back.
fn count(plan: &Plan, outcomes: &HashMap<&str, Result<(), Failure>>) -> RestoreResult {
    let mut result = RestoreResult {
        dispatchers_restored: 0,
        standalone_restored: 0,
        workers_restored: 0,
        skipped: 0,
        missing: 0,
        failed: 0,
        left: Vec::new(),
    };
    let of_groups = plan.groups.iter().flat_map(|group| {
        let dispatcher = group.dispatcher.iter().map(|dispatcher| {
            (
                Counted::Dispatcher,
                dispatcher.id.as_str(),
                &dispatcher.reason,
            )
        });
        let workers = group
            .workers
            .iter()
            .map(|worker| (Counted::Worker, worker.id.as_str(), &worker.reason));
        dispatcher.chain(workers)
    });
    let standalone = plan
        .standalone
        .iter()
        .map(|session| (Counted::Standalone, session.id.as_str(), &session.reason));
    for (what, id, reason) in of_groups.chain(standalone) {
        let (label, failure) = match outcomes.get(id) {
            Some(Ok(())) => {
                match what {
                    Counted::Dispatcher => result.dispatchers_restored += 1,
                    Counted::Worker => result.workers_restored += 1,
                    Counted::Standalone => result.standalone_restored += 1,
                }
                continue;
            }
            Some(Err(failure)) => {
                result.failed += 1;
                (Label::Failed, Some(failure.clone()))
            }
            None => match reason {
                Reason::EmptySlot | Reason::NoConversation => {
                    result.skipped += 1;
                    (Label::Skipped, None)
                }
                Reason::NoTranscript => {
                    result.missing += 1;
                    (Label::Failed, None)
                }
                _ => {
                    result.failed += 1;
                    (Label::Failed, None)
                }
            },
        };
        result.left.push(Left {
            id: id.to_string(),
            label,
            failure,
        });
    }
    result
}

/// How long a restored dispatcher has to be listed as idle (session-workspace::US-003/AC-05).
pub const READY_WITHIN: Duration = Duration::from_secs(60);
/// How often Claude Code's listing is read meanwhile.
const POLL: Duration = Duration::from_secs(1);

/// Waits until `listed` gives the restored dispatcher as idle in its conversation `conversation`, for up to
/// `READY_WITHIN` of the time `elapsed` measures since its start, sleeping with `sleep` between reads.
pub fn wait_until_ready(
    conversation: &str,
    mut listed: impl FnMut() -> Option<(SessionState, String)>,
    elapsed: impl Fn() -> Duration,
    mut sleep: impl FnMut(Duration),
) -> Result<(), Failure> {
    loop {
        if let Some((SessionState::Idle, session_id)) = listed()
            && session_id == conversation
        {
            return Ok(());
        }
        if elapsed() >= READY_WITHIN {
            return Err(Failure::NotReady);
        }
        sleep(POLL);
    }
}
