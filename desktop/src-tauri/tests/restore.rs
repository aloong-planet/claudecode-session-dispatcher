//! A restore: the order in which it brings sessions back, the standalone sessions after the groups, the sessions it tells
//! the window it has still to finish with, and the label of each session it leaves offline
//! (session-workspace::US-003/AC-03 to AC-07), with its steps on tmux, Claude Code and the plugin stood in for; how long
//! it waits for a restored dispatcher (session-workspace::US-003/AC-05); and that stopping it, as the app does when it
//! ends, ends the plugin's command before it brings back further slots.
//!
//! What it is given and its steps are covered elsewhere: the sessions a project's, a pool's or a standalone session's
//! restore sets out from by `tests/snapshot.rs`, starting a dispatcher by `tests/dispatcher.rs`, the plugin's restore by
//! the plugin's own tests, the window's queue of restores (session-workspace::US-003/AC-11) by the window's tests, and
//! restores on the app's own tmux server by the end-to-end suite.
//!
//! Not covered: that the app's end reaches that stop, and that the sessions brought back before it keep running. Both
//! need the app closed while the plugin restores, which the end-to-end suite does not do. Nor a dispatcher changing its
//! roster while a restore brings back its workers (the spec's failure modes): it needs the dispatcher's own plugin and
//! the plugin's command acting on one roster at the same moment, which no case can arrange. Nor that the app's command
//! holds a second restore until the first ends: the window never starts one while another runs, and the command needs
//! the app's own state, which no case builds.

mod common;

use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use common::write_executable;
use serde_json::json;
use session_workspace::group_command::{GroupCommand, Restoring, SlotRestore, stop};
use session_workspace::offline::Reason;
use session_workspace::restore::{
    Failure, GroupPlan, OfflineDispatcher, OfflineWorker, Plan, Progress, Scope, Steps, restore,
    wait_until_ready,
};
use session_workspace::status::SessionState;

fn offline_dispatcher(id: &str, reason: Reason) -> OfflineDispatcher {
    OfflineDispatcher {
        id: id.into(),
        project: "atlas".into(),
        key: "/work/atlas".into(),
        name: id.into(),
        folder: "/work/atlas".into(),
        conversation: Some(format!("conversation of {id}")),
        reason,
        hibernated: false,
    }
}

fn worker(id: &str, reason: Reason) -> OfflineWorker {
    OfflineWorker {
        id: id.into(),
        slot: id.rsplit('/').next().unwrap().into(),
        reason,
    }
}

fn group(
    session_name: &str,
    dispatcher: Option<OfflineDispatcher>,
    workers: Vec<OfflineWorker>,
) -> GroupPlan {
    GroupPlan {
        folder: PathBuf::from("/work/atlas"),
        session_name: session_name.into(),
        dispatcher,
        workers,
    }
}

/// Steps that record what they are asked to do and do what `dispatchers` and `workers` say.
struct StoodIn {
    asked: Vec<String>,
    /// The outcome for each dispatcher; one not named is restored.
    dispatchers: Vec<(&'static str, Failure)>,
    /// The outcome for each slot, by its group's session name and its name; one not named is restored.
    workers: Vec<((&'static str, &'static str), Failure)>,
    /// The group whose plugin command fails before it acts on any slot.
    broken: Option<&'static str>,
    /// Whether Node is there to run the plugin.
    node: bool,
}

impl Steps for StoodIn {
    fn restores_groups(&self) -> bool {
        self.node
    }

    fn restore_standalone(&mut self, session: &OfflineDispatcher) -> Result<(), Failure> {
        self.asked.push(format!("standalone {}", session.id));
        match self.dispatchers.iter().find(|(id, _)| *id == session.id) {
            Some((_, failure)) => Err(failure.clone()),
            None => Ok(()),
        }
    }

    fn restore_dispatcher(&mut self, dispatcher: &OfflineDispatcher) -> Result<(), Failure> {
        self.asked.push(format!("dispatcher {}", dispatcher.id));
        match self.dispatchers.iter().find(|(id, _)| *id == dispatcher.id) {
            Some((_, failure)) => Err(failure.clone()),
            None => Ok(()),
        }
    }

    fn restore_workers(
        &mut self,
        _folder: &Path,
        session_name: &str,
        slots: &[String],
        each: &mut dyn FnMut(&str, Result<(), Failure>),
    ) -> Result<(), String> {
        self.asked
            .push(format!("workers of {session_name}: {}", slots.join(" ")));
        if self.broken == Some(session_name) {
            return Err("Node could not run the plugin's command".to_string());
        }
        for slot in slots {
            let outcome = match self
                .workers
                .iter()
                .find(|((group, name), _)| *group == session_name && name == slot)
            {
                Some((_, failure)) => Err(failure.clone()),
                None => Ok(()),
            };
            each(slot, outcome);
        }
        Ok(())
    }
}

// session-workspace::US-003/AC-03, session-workspace::US-003/AC-04, session-workspace::US-003/AC-05,
// session-workspace::US-003/AC-07
#[test]
fn a_restore_brings_back_each_group_dispatcher_first_defers_the_workers_of_one_that_fails_and_labels_those_it_leaves_offline()
 {
    let name_taken = Reason::NameTaken {
        session_name: "atlas.lead.w1".into(),
    };
    let groups = vec![
        // An offline dispatcher brought back, then its worker with work; the others it only counts.
        group(
            "atlas.one",
            Some(offline_dispatcher("one", Reason::Restorable)),
            vec![
                worker("one/w1", Reason::Restorable),
                worker("one/w2", Reason::EmptySlot),
                worker("one/w3", Reason::NoTranscript),
            ],
        ),
        // An offline dispatcher that is not ready in time: its worker waits.
        group(
            "atlas.two",
            Some(offline_dispatcher("two", Reason::Restorable)),
            vec![worker("two/w1", Reason::Restorable)],
        ),
        // A running dispatcher, whose worker the plugin refuses, and another it brings back.
        group(
            "atlas.lead",
            None,
            vec![
                worker("lead/w1", Reason::Restorable),
                worker("lead/w2", Reason::Restorable),
            ],
        ),
        // A dispatcher that is skipped, with a worker that waits for it.
        group(
            "atlas.three",
            Some(offline_dispatcher("three", Reason::NoConversation)),
            vec![worker("three/w1", Reason::DispatcherNotRestorable)],
        ),
        // A running dispatcher whose plugin command fails.
        group(
            "atlas.four",
            None,
            vec![worker("four/w1", Reason::Restorable)],
        ),
        // An offline dispatcher whose name a live session answers to.
        group(
            "atlas.five",
            Some(offline_dispatcher("five", name_taken.clone())),
            vec![],
        ),
    ];
    let plan = Plan {
        groups,
        standalone: vec![],
    };
    let mut steps = StoodIn {
        asked: Vec::new(),
        dispatchers: vec![("two", Failure::NotReady)],
        workers: vec![(
            ("atlas.lead", "w1"),
            Failure::Refused {
                reason: name_taken.clone(),
            },
        )],
        broken: Some("atlas.four"),
        node: true,
    };
    let mut progress = Vec::new();

    let result = restore(&plan, &mut steps, &mut |seen: Progress| {
        progress.push(seen.pending)
    });

    assert_eq!(
        steps.asked,
        [
            "dispatcher one",
            "workers of atlas.one: w1",
            "dispatcher two",
            "workers of atlas.lead: w1 w2",
            "workers of atlas.four: w1",
        ]
    );
    // Each it set out to bring back, until it has finished with it.
    let set_out = [
        "one", "one/w1", "two", "two/w1", "lead/w1", "lead/w2", "four/w1",
    ];
    assert_eq!(
        progress,
        (0..=7)
            .map(|done| set_out[done..].to_vec())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "left": [
                {"id": "one/w2", "label": "skipped", "failure": null},
                {"id": "one/w3", "label": "failed", "failure": null},
                {"id": "two", "label": "failed", "failure": {"code": "notReady"}},
                {"id": "two/w1", "label": "failed", "failure": {"code": "deferred"}},
                {"id": "lead/w1", "label": "failed", "failure": {"code": "refused", "reason": {"code": "nameTaken", "sessionName": "atlas.lead.w1"}}},
                {"id": "three", "label": "skipped", "failure": null},
                {"id": "three/w1", "label": "failed", "failure": null},
                {"id": "four/w1", "label": "failed", "failure": {"code": "error", "text": "Node could not run the plugin's command"}},
                {"id": "five", "label": "failed", "failure": null},
            ],
        })
    );
}

// session-workspace::US-006/AC-07, session-workspace::US-003/AC-07
#[test]
fn a_restore_brings_back_the_standalone_sessions_after_every_group_and_labels_them_as_it_labels_dispatchers()
 {
    let name_taken = Reason::NameTaken {
        session_name: "atlas.s4".into(),
    };
    let plan = Plan {
        groups: vec![
            // An offline dispatcher that is not ready in time, which keeps back its worker and no standalone session.
            group(
                "atlas.one",
                Some(offline_dispatcher("one", Reason::Restorable)),
                vec![worker("one/w1", Reason::Restorable)],
            ),
            group(
                "atlas.lead",
                None,
                vec![worker("lead/w1", Reason::Restorable)],
            ),
        ],
        standalone: vec![
            offline_dispatcher("s1", Reason::Restorable),
            offline_dispatcher("s2", Reason::NoConversation),
            offline_dispatcher("s3", Reason::NoTranscript),
            // Refused as it is started: a live session answers to its name by then.
            offline_dispatcher("s4", Reason::Restorable),
            offline_dispatcher("s5", Reason::Restorable),
            offline_dispatcher("s6", Reason::ConversationHeld),
        ],
    };
    let mut steps = StoodIn {
        asked: Vec::new(),
        dispatchers: vec![
            ("one", Failure::NotReady),
            (
                "s4",
                Failure::Refused {
                    reason: name_taken.clone(),
                },
            ),
        ],
        workers: vec![],
        broken: None,
        node: true,
    };
    let mut progress = Vec::new();

    let result = restore(&plan, &mut steps, &mut |seen: Progress| {
        progress.push(seen.pending)
    });

    assert_eq!(
        steps.asked,
        [
            "dispatcher one",
            "workers of atlas.lead: w1",
            "standalone s1",
            "standalone s4",
            "standalone s5",
        ]
    );
    let set_out = ["one", "one/w1", "lead/w1", "s1", "s4", "s5"];
    assert_eq!(
        progress,
        (0..=6)
            .map(|done| set_out[done..].to_vec())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "left": [
                {"id": "one", "label": "failed", "failure": {"code": "notReady"}},
                {"id": "one/w1", "label": "failed", "failure": {"code": "deferred"}},
                {"id": "s2", "label": "skipped", "failure": null},
                {"id": "s3", "label": "failed", "failure": null},
                {"id": "s4", "label": "failed", "failure": {"code": "refused", "reason": {"code": "nameTaken", "sessionName": "atlas.s4"}}},
                {"id": "s6", "label": "failed", "failure": null},
            ],
        })
    );
}

// session-workspace-creation::US-006/AC-05
#[test]
fn without_node_a_restore_brings_back_the_standalone_sessions_only_and_labels_the_groups_sessions_as_not_brought_back()
 {
    let plan = Plan {
        groups: vec![
            group(
                "atlas.one",
                Some(offline_dispatcher("one", Reason::Restorable)),
                vec![
                    worker("one/w1", Reason::Restorable),
                    worker("one/w2", Reason::EmptySlot),
                ],
            ),
            group(
                "atlas.lead",
                None,
                vec![worker("lead/w1", Reason::Restorable)],
            ),
        ],
        standalone: vec![offline_dispatcher("s1", Reason::Restorable)],
    };
    let mut steps = StoodIn {
        asked: Vec::new(),
        dispatchers: vec![],
        workers: vec![],
        broken: None,
        node: false,
    };
    let mut progress = Vec::new();

    let result = restore(&plan, &mut steps, &mut |seen: Progress| {
        progress.push(seen.pending)
    });

    assert_eq!(steps.asked, ["standalone s1"]);
    assert_eq!(progress, [vec!["s1"], vec![]]);
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "left": [
                {"id": "one", "label": "failed", "failure": null},
                {"id": "one/w1", "label": "failed", "failure": null},
                {"id": "one/w2", "label": "skipped", "failure": null},
                {"id": "lead/w1", "label": "failed", "failure": null},
            ],
        })
    );
}

// session-workspace::US-003/AC-09
#[test]
fn a_slot_the_plugin_refuses_has_the_reason_the_app_words_and_otherwise_the_plugin_text() {
    // As the plugin's command prints it.
    let slot = |outcome: &str, refusal: Option<&str>| -> SlotRestore {
        serde_json::from_value(json!({
            "name": "worker-01", "outcome": outcome, "refusal": refusal,
            "text": "A window was opened for \"worker-01\", but its session was not idle after 60 seconds.",
        }))
        .unwrap()
    };
    let refused = |reason: Reason| Err(Failure::Refused { reason });
    for (outcome, refusal, expected) in [
        ("restored", None, Ok(())),
        ("not restored", Some("name taken"), refused(Reason::NameTaken { session_name: "atlas.dispatcher.worker-01".into() })),
        ("not restored", Some("not gone"), refused(Reason::NameTaken { session_name: "atlas.dispatcher.worker-01".into() })),
        ("not restored", Some("conversation held"), refused(Reason::ConversationHeld)),
        ("not restored", Some("no transcript"), refused(Reason::NoTranscript)),
        ("not restored", Some("no look record"), refused(Reason::NoTranscript)),
        ("not restored", Some("no work"), refused(Reason::EmptySlot)),
        (
            "not restored",
            Some("a verdict of a later plugin"),
            Err(Failure::Error {
                text: "A window was opened for \"worker-01\", but its session was not idle after 60 seconds.".into(),
            }),
        ),
        (
            "not restored",
            None,
            Err(Failure::Error {
                text: "A window was opened for \"worker-01\", but its session was not idle after 60 seconds.".into(),
            }),
        ),
    ] {
        assert_eq!(slot(outcome, refusal).outcome("atlas.dispatcher"), expected, "{outcome} {refusal:?}");
    }
}

// session-workspace-removal::US-001/AC-04
#[test]
fn a_project_covers_all_its_sessions_and_every_other_scope_the_one_it_names() {
    let (atlas, harbor) = (PathBuf::from("/work/atlas"), PathBuf::from("/work/harbor"));
    let (key, name) = (atlas.clone(), "qa".to_string());
    let scopes = [
        Scope::Project { key: key.clone() },
        Scope::Pool {
            key: key.clone(),
            name: name.clone(),
        },
        Scope::Standalone {
            key: key.clone(),
            name: name.clone(),
        },
        Scope::Start { key, name },
    ];
    let covered = scopes.map(|scope| {
        [(&atlas, "qa"), (&atlas, "dispatcher"), (&harbor, "qa")]
            .map(|(key, name)| scope.covers(key, name))
    });
    let named = [true, false, false];
    assert_eq!(covered, [[true, true, false], named, named, named]);
}

fn hibernated(id: &str, reason: Reason) -> OfflineDispatcher {
    OfflineDispatcher {
        hibernated: true,
        ..offline_dispatcher(id, reason)
    }
}

// session-workspace-idle-stop::REQ-002/AC-02, session-workspace-idle-stop::US-005/AC-01: a hibernated dispatcher or
// standalone session the plan holds is brought back as any other the restore sets out for, a dispatcher before its
// workers, and one that is not brought back is labelled with why.
#[test]
fn a_restore_brings_back_the_hibernated_sessions_its_plan_holds_and_labels_one_it_does_not_bring_back()
 {
    let plan = Plan {
        groups: vec![group(
            "atlas.one",
            Some(hibernated("one", Reason::NoConversation)),
            vec![worker("one/w1", Reason::Restorable)],
        )],
        standalone: vec![
            hibernated("notes", Reason::Restorable),
            hibernated("held", Reason::ConversationHeld),
        ],
    };
    let mut steps = StoodIn {
        asked: Vec::new(),
        dispatchers: vec![(
            "held",
            Failure::Refused {
                reason: Reason::ConversationHeld,
            },
        )],
        workers: vec![],
        broken: None,
        node: true,
    };
    let mut progress = Vec::new();

    let result = restore(&plan, &mut steps, &mut |seen: Progress| {
        progress.push(seen.pending)
    });

    assert_eq!(
        steps.asked,
        [
            "dispatcher one",
            "workers of atlas.one: w1",
            "standalone notes",
            "standalone held"
        ]
    );
    assert_eq!(progress[0], ["one", "one/w1", "notes", "held"]);
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "left": [
                {"id": "held", "label": "failed", "failure": {"code": "refused", "reason": {"code": "conversationHeld"}}},
            ],
        })
    );
}

// session-workspace::US-003/AC-09: two sessions have one conversation once one of them has gone on with the other's.
#[test]
fn a_restore_starts_one_session_only_in_a_conversation_that_several_have() {
    let sharing = |id: &str, conversation: &str| OfflineDispatcher {
        conversation: Some(conversation.into()),
        ..offline_dispatcher(id, Reason::Restorable)
    };
    let plan = Plan {
        groups: vec![
            // Left running, so that it is in the conversation once it is ready.
            group("atlas.slow", Some(sharing("slow", "a")), vec![]),
            group(
                "atlas.second",
                Some(sharing("second", "a")),
                vec![worker("second/w1", Reason::Restorable)],
            ),
        ],
        standalone: vec![
            sharing("third", "a"),
            // It does not start, which leaves the conversation to the next one.
            sharing("broken", "b"),
            sharing("next", "b"),
            sharing("last", "b"),
            // Without a prompt or response in the conversation, it is started with a new one.
            OfflineDispatcher {
                conversation: Some("b".into()),
                ..hibernated("anew", Reason::NoConversation)
            },
        ],
    };
    let text = "tmux could not run".to_string();
    let mut steps = StoodIn {
        asked: Vec::new(),
        dispatchers: vec![
            ("slow", Failure::NotReady),
            ("broken", Failure::Error { text }),
        ],
        workers: vec![],
        broken: None,
        node: true,
    };

    let result = restore(&plan, &mut steps, &mut |_| {});

    assert_eq!(
        steps.asked,
        [
            "dispatcher slow",
            "standalone broken",
            "standalone next",
            "standalone anew"
        ]
    );
    let refused = json!({"code": "refused", "reason": {"code": "conversationHeld"}});
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "left": [
                {"id": "slow", "label": "failed", "failure": {"code": "notReady"}},
                {"id": "second", "label": "failed", "failure": refused},
                {"id": "second/w1", "label": "failed", "failure": {"code": "deferred"}},
                {"id": "third", "label": "failed", "failure": refused},
                {"id": "broken", "label": "failed", "failure": {"code": "error", "text": "tmux could not run"}},
                {"id": "last", "label": "failed", "failure": refused},
            ],
        })
    );
}

// session-workspace-idle-stop::US-001/AC-06: a dispatcher or standalone session is started resuming its own
// conversation, a hibernated one without a conversation with a new one, and any other is refused for its reason.
#[test]
fn a_session_is_started_in_its_conversation_or_hibernated_without_one_in_a_new_one_and_otherwise_refused()
 {
    const CONVERSATION: &str = "conversation of one";
    let held = Reason::ConversationHeld;
    let taken = Reason::NameTaken {
        session_name: "atlas.one".into(),
    };
    for (what, session, expected) in [
        (
            "restorable",
            offline_dispatcher("one", Reason::Restorable),
            Ok(Some(CONVERSATION)),
        ),
        (
            "hibernated and restorable",
            hibernated("one", Reason::Restorable),
            Ok(Some(CONVERSATION)),
        ),
        (
            "hibernated without a conversation",
            hibernated("one", Reason::NoConversation),
            Ok(None),
        ),
        (
            "hibernated without a transcript",
            hibernated("one", Reason::NoTranscript),
            Ok(None),
        ),
        (
            "hibernated, its conversation held",
            hibernated("one", held.clone()),
            Err(held.clone()),
        ),
        (
            "hibernated, its name taken",
            hibernated("one", taken.clone()),
            Err(taken.clone()),
        ),
        (
            "without a conversation",
            offline_dispatcher("one", Reason::NoConversation),
            Err(Reason::NoConversation),
        ),
        (
            "without a transcript",
            offline_dispatcher("one", Reason::NoTranscript),
            Err(Reason::NoTranscript),
        ),
    ] {
        let expected = expected.map_err(|reason| Failure::Refused { reason });
        assert_eq!(session.start_with(), expected, "{what}");
    }
}

// session-workspace::US-003/AC-05, session-workspace-idle-stop::US-001/AC-06
#[test]
fn a_restored_dispatcher_is_ready_once_listed_idle_in_its_conversation_or_started_anew_in_any_within_60_seconds()
 {
    const CONVERSATION: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";
    let other = "9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162";
    for (what, conversation, listed_at, listed, expected) in [
        (
            "idle at 20 s",
            Some(CONVERSATION),
            20,
            (SessionState::Idle, CONVERSATION),
            Ok(()),
        ),
        (
            "idle at 60 s",
            Some(CONVERSATION),
            60,
            (SessionState::Idle, CONVERSATION),
            Ok(()),
        ),
        (
            "idle only at 61 s",
            Some(CONVERSATION),
            61,
            (SessionState::Idle, CONVERSATION),
            Err(Failure::NotReady),
        ),
        (
            "busy throughout",
            Some(CONVERSATION),
            0,
            (SessionState::Busy, CONVERSATION),
            Err(Failure::NotReady),
        ),
        (
            "idle in another conversation",
            Some(CONVERSATION),
            0,
            (SessionState::Idle, other),
            Err(Failure::NotReady),
        ),
        (
            "started anew, idle in its new conversation",
            None,
            5,
            (SessionState::Idle, other),
            Ok(()),
        ),
        (
            "started anew, busy throughout",
            None,
            0,
            (SessionState::Busy, other),
            Err(Failure::NotReady),
        ),
    ] {
        let clock = Cell::new(Duration::ZERO);
        let outcome = wait_until_ready(
            conversation,
            || {
                (clock.get() >= Duration::from_secs(listed_at))
                    .then(|| (listed.0, listed.1.to_string()))
            },
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
        );
        assert_eq!(outcome, expected, "{what}");
    }
}

// session-workspace.md, the failure-mode row "The app is closed while a restore runs or waits"
#[test]
fn stopping_a_restore_ends_the_plugins_command_before_it_brings_back_further_slots() {
    let folder = tempfile::tempdir().unwrap();
    let node = folder.path().join("node");
    let slot = |name: &str| {
        json!({"name": name, "outcome": "restored", "text": format!("Restored {name}."), "refusal": null}).to_string()
    };
    // Says it restored worker-01, then takes 30 s before it says worker-02; its wait holds none of its output.
    write_executable(
        &node,
        &format!(
            "#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '{}'\nsleep 30 < /dev/null > /dev/null 2>&1\nprintf '%s\\n' '{}'\n",
            slot("worker-01"),
            slot("worker-02")
        ),
    );
    let command = GroupCommand::new(node, &folder.path().join("plugin"), "/usr/bin:/bin".into());
    let restoring = Restoring::default();
    let (handed, received) = mpsc::channel();
    let began = Instant::now();
    let running = {
        let restoring = Arc::clone(&restoring);
        thread::spawn(move || {
            command.restore(
                (Path::new("/work/atlas"), "atlas.dispatcher"),
                (Path::new("tmux"), "session-workspace-test"),
                &["worker-01".to_string(), "worker-02".to_string()],
                &restoring,
                |slot| handed.send(slot.name).unwrap(),
            )
        })
    };
    assert_eq!(
        received.recv_timeout(Duration::from_secs(10)).unwrap(),
        "worker-01"
    );

    stop(&restoring);

    assert_eq!(
        running.join().unwrap(),
        Err("The restore was stopped".to_string())
    );
    assert_eq!(
        received.try_iter().collect::<Vec<_>>(),
        Vec::<String>::new()
    );
    assert!(
        began.elapsed() < Duration::from_secs(20),
        "it waited {:?}",
        began.elapsed()
    );
}
