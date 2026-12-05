//! Why an offline session is offline, and so whether Restore all would bring it back (session-workspace::US-003/AC-09).

mod common;

use common::transcripts_with;
use serde_json::json;
use session_workspace::group_command::SlotJudgement;
use session_workspace::offline::{Reason, dispatcher_reason, worker_reason};
use session_workspace::status::Agents;

const CONVERSATION: &str = "400bebc4-82ae-49b9-8ec6-b721a6e4998d";

fn judged(verdict: &str, transcript: Option<bool>) -> SlotJudgement {
    serde_json::from_value(json!({
        "name": "worker-01", "sessionName": "atlas.dispatcher.worker-01", "verdict": verdict,
        "sessionId": CONVERSATION, "transcript": transcript,
    }))
    .unwrap()
}

fn name_taken(session_name: &str) -> Reason {
    Reason::NameTaken {
        session_name: session_name.to_string(),
    }
}

// session-workspace::US-003/AC-09
#[test]
fn an_offline_worker_has_the_reason_its_group_restore_would_give() {
    for (verdict, transcript, reason) in [
        ("no entry", None, Reason::EmptySlot),
        ("no work", None, Reason::EmptySlot),
        ("ended by recycle", None, Reason::EmptySlot),
        ("not gone", None, name_taken("atlas.dispatcher.worker-01")),
        ("name taken", None, name_taken("atlas.dispatcher.worker-01")),
        ("conversation held", None, Reason::ConversationHeld),
        ("no look record", None, Reason::NoTranscript),
        ("restore", Some(false), Reason::NoTranscript),
        ("restore", Some(true), Reason::Restorable),
        ("a verdict of a later plugin", None, Reason::Restorable),
    ] {
        assert_eq!(
            worker_reason(Some(&judged(verdict, transcript)), None),
            reason,
            "{verdict} {transcript:?}"
        );
    }
    // One the plugin could not judge.
    assert_eq!(worker_reason(None, None), Reason::Restorable);
}

// session-workspace::US-003/AC-09, session-workspace::US-003/AC-05
#[test]
fn a_worker_that_would_be_restored_waits_for_an_offline_dispatcher_that_would_not() {
    let restorable = judged("restore", Some(true));
    for dispatcher in [
        Reason::NoConversation,
        name_taken("atlas.dispatcher"),
        Reason::ConversationHeld,
        Reason::NoTranscript,
    ] {
        assert_eq!(
            worker_reason(Some(&restorable), Some(&dispatcher)),
            Reason::DispatcherNotRestorable,
            "{dispatcher:?}"
        );
    }
    assert_eq!(
        worker_reason(Some(&restorable), Some(&Reason::Restorable)),
        Reason::Restorable
    );
    // A worker that would not be restored keeps its own reason.
    assert_eq!(
        worker_reason(
            Some(&judged("no work", None)),
            Some(&Reason::NoConversation)
        ),
        Reason::EmptySlot
    );
}

// session-workspace::US-003/AC-04, session-workspace::US-003/AC-09
#[test]
fn an_offline_dispatcher_is_skipped_without_a_conversation_and_otherwise_has_the_reason_it_cannot_be_resumed()
 {
    let prompted = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"custom-title","customTitle":"atlas.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","lastPrompt":"启动 2 个 worker","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );
    let unprompted = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"custom-title","customTitle":"atlas.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );
    let none = Agents::parse("[]").unwrap();
    let named = Agents::parse(r#"[{"pid":61000,"cwd":"/elsewhere","kind":"interactive","sessionId":"7b0f2c1e-0000-4000-8000-000000000000","name":"atlas.dispatcher","status":"idle"}]"#).unwrap();
    let holding = Agents::parse(r#"[{"pid":61001,"cwd":"/elsewhere","kind":"interactive","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d","name":"other","status":"idle"}]"#).unwrap();

    for (what, conversation, transcripts, agents, reason) in [
        (
            "no conversation",
            None,
            &prompted.1,
            &none,
            Reason::NoConversation,
        ),
        (
            "a conversation without a prompt",
            Some(CONVERSATION),
            &unprompted.1,
            &named,
            Reason::NoConversation,
        ),
        (
            "its session name taken",
            Some(CONVERSATION),
            &prompted.1,
            &named,
            name_taken("atlas.dispatcher"),
        ),
        (
            "its conversation held",
            Some(CONVERSATION),
            &prompted.1,
            &holding,
            Reason::ConversationHeld,
        ),
        (
            "no transcript",
            Some("7b0f2c1e-0000-4000-8000-00000000000f"),
            &prompted.1,
            &none,
            Reason::NoTranscript,
        ),
        (
            "a conversation it can resume",
            Some(CONVERSATION),
            &prompted.1,
            &none,
            Reason::Restorable,
        ),
    ] {
        assert_eq!(
            dispatcher_reason("atlas.dispatcher", conversation, transcripts, agents),
            reason,
            "{what}"
        );
    }
}

// session-workspace::US-003/AC-09
#[test]
fn the_window_is_told_each_reason_by_its_code() {
    assert_eq!(
        serde_json::to_value([
            name_taken("atlas.dispatcher"),
            Reason::DispatcherNotRestorable
        ])
        .unwrap(),
        json!([{"code": "nameTaken", "sessionName": "atlas.dispatcher"}, {"code": "dispatcherNotRestorable"}])
    );
}
