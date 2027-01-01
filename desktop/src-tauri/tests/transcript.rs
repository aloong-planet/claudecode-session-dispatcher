//! A conversation's latest prompt, read from transcripts shaped like Claude Code's (2.1.327): records of many types,
//! `last-prompt` records without a prompt before the first one, an `explicit` variant, and a last line still being
//! written; and the moves to the background, read from ones shaped like those of 2.1.354.

mod common;

use common::transcripts_with;
use session_workspace::transcript::Move;

const SESSION: &str = "400bebc4-82ae-49b9-8ec6-b721a6e4998d";

// session-workspace::US-002/AC-18
#[test]
fn a_conversation_shows_the_prompt_it_was_given_last() {
    let (_root, transcripts) = transcripts_with(
        SESSION,
        &[
            r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"custom-title","customTitle":"agentshed.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"user","message":{"role":"user","content":"hi"},"uuid":"u1"}"#,
            r#"{"type":"last-prompt","lastPrompt":"hi","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"你好"}]},"uuid":"a2"}"#,
            r#"{"type":"last-prompt","explicit":true,"leafUuid":"a2","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","lastPrompt":"启动 2 个 worker\n先看票 01","leafUuid":"u2","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"好的"#,
        ],
    );

    assert_eq!(
        transcripts.latest_prompt(SESSION).as_deref(),
        Some("启动 2 个 worker\n先看票 01")
    );
}

// session-workspace::US-002/AC-18
#[test]
fn a_conversation_without_a_prompt_or_a_transcript_shows_none() {
    let (_root, transcripts) = transcripts_with(
        SESSION,
        &[
            r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"custom-title","customTitle":"agentshed.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        ],
    );

    assert_eq!(transcripts.latest_prompt(SESSION), None);
    assert_eq!(
        transcripts.latest_prompt("7b0f2c1e-0000-4000-8000-000000000000"),
        None
    );
}

// docs/specs/session-workspace.md, "A session moved to the background"
#[test]
fn a_conversation_tells_where_the_sessions_went_on_that_were_moved_from_it_to_the_background() {
    let (_root, transcripts) = transcripts_with(
        SESSION,
        &[
            r#"{"type":"user","message":{"role":"user","content":"what does \"continued-in\" mean?"},"uuid":"u1"}"#,
            r#"{"type":"continued-in","timestamp":"2027-01-01T08:13:30.431Z","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d","continuedInSessionId":"0b6e629e-743c-4768-b152-e9e6b782244e"}"#,
            r#"{"type":"last-prompt","lastPrompt":"hi","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
            r#"{"type":"user","message":{"role":"user","content":"go on"},"uuid":"u2"}"#,
            r#"{"type":"continued-in","timestamp":"2027-01-01T09:00:00.000Z","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d","continuedInSessionId":"75846c9d-a00f-4b41-a196-6763a0b3a690"}"#,
            // In forms that Claude Code does not write today.
            r#"{"type":"continued-in","timestamp":"yesterday","continuedInSessionId":"c6882693-358a-4174-a119-b8340828ac32"}"#,
            r#"{"type":"continued-in","timestamp":"2027-01-01T09:00:00.000Z"}"#,
            r#"{"type":"continued-in","timestamp":"2027-01-01T09:30"#,
        ],
    );

    let moves = [
        (
            "0b6e629e-743c-4768-b152-e9e6b782244e",
            "2027-01-01T08:13:30.431Z",
        ),
        (
            "75846c9d-a00f-4b41-a196-6763a0b3a690",
            "2027-01-01T09:00:00.000Z",
        ),
    ]
    .map(|(to, at)| Move {
        to: to.to_string(),
        at: at.to_string(),
    });
    assert_eq!(transcripts.moves(SESSION), moves);
    assert_eq!(
        transcripts.moves("7b0f2c1e-0000-4000-8000-000000000000"),
        []
    );
}
