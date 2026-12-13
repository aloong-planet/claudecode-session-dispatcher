//! Why an offline session is offline, and so whether a restore would bring it back (session-workspace::US-003/AC-09).

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;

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
            dispatcher_reason("atlas.dispatcher", conversation, transcripts, agents, false),
            reason,
            "{what}"
        );
    }
}

// session-workspace-idle-stop::US-001/AC-06, session-workspace-idle-stop::US-005/AC-01
#[test]
fn a_hibernated_dispatcher_is_without_a_conversation_only_when_its_transcript_holds_no_prompt_or_response()
 {
    // A prompt and its response, then more than the 512 KB of a transcript's end that its latest prompt is looked for in.
    let filler = format!(
        r#"{{"type":"attachment","content":"{}","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}}"#,
        "x".repeat(600 * 1024)
    );
    let long = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"custom-title","customTitle":"atlas.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"user","message":{"role":"user","content":"启动 2 个 worker"},"timestamp":"2026-12-13T09:00:00.000Z","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","lastPrompt":"启动 2 个 worker","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[]},"timestamp":"2026-12-13T09:00:05.000Z","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            &filler,
        ],
    );
    // A compaction's summary, then a response.
    let response_only = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"user","isCompactSummary":true,"message":{"role":"user","content":"summary"},"sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[]},"timestamp":"2026-12-13T09:00:05.000Z","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );
    // Only a compaction's summary and records that are not prompts or responses.
    let summary_only = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"custom-title","customTitle":"atlas.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"system","subtype":"compact_boundary","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"user","isCompactSummary":true,"message":{"role":"user","content":"summary"},"sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","lastPrompt":"assistant","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );
    // A transcript that cannot be read is taken to hold one, so that its conversation is resumed. (A read failing after
    // the file opened is not driven: no test can make it fail there.)
    let unreadable = transcripts_with(
        CONVERSATION,
        &[
            r#"{"type":"custom-title","customTitle":"atlas.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );
    let path = unreadable
        .0
        .path()
        .join("-Users-owner-CascadeProjects-agentshed")
        .join(format!("{CONVERSATION}.jsonl"));
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
    let none = Agents::parse("[]").unwrap();
    let named = Agents::parse(r#"[{"pid":61000,"cwd":"/elsewhere","kind":"interactive","sessionId":"7b0f2c1e-0000-4000-8000-000000000000","name":"atlas.dispatcher","status":"idle"}]"#).unwrap();
    let holding = Agents::parse(r#"[{"pid":61001,"cwd":"/elsewhere","kind":"interactive","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d","name":"other","status":"idle"}]"#).unwrap();

    // Not hibernated, the same long conversation has no latest prompt and is skipped.
    assert_eq!(
        dispatcher_reason(
            "atlas.dispatcher",
            Some(CONVERSATION),
            &long.1,
            &none,
            false
        ),
        Reason::NoConversation
    );
    for (what, conversation, transcripts, agents, reason) in [
        (
            "a prompt far from the transcript's end",
            Some(CONVERSATION),
            &long.1,
            &none,
            Reason::Restorable,
        ),
        (
            "only a response after a compaction's summary",
            Some(CONVERSATION),
            &response_only.1,
            &none,
            Reason::Restorable,
        ),
        (
            "a transcript that cannot be read",
            Some(CONVERSATION),
            &unreadable.1,
            &none,
            Reason::Restorable,
        ),
        (
            "only a compaction's summary",
            Some(CONVERSATION),
            &summary_only.1,
            &none,
            Reason::NoConversation,
        ),
        (
            "no conversation",
            None,
            &long.1,
            &none,
            Reason::NoConversation,
        ),
        (
            "no conversation, its session name taken",
            None,
            &long.1,
            &named,
            name_taken("atlas.dispatcher"),
        ),
        (
            "no prompt, its session name taken",
            Some(CONVERSATION),
            &summary_only.1,
            &named,
            name_taken("atlas.dispatcher"),
        ),
        (
            "its conversation held",
            Some(CONVERSATION),
            &long.1,
            &holding,
            Reason::ConversationHeld,
        ),
        (
            "no transcript",
            Some("7b0f2c1e-0000-4000-8000-00000000000f"),
            &long.1,
            &none,
            Reason::NoTranscript,
        ),
    ] {
        assert_eq!(
            dispatcher_reason("atlas.dispatcher", conversation, transcripts, agents, true),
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
