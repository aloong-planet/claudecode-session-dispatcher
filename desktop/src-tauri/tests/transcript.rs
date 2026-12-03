//! A conversation's latest prompt, read from transcripts shaped like Claude Code's (2.1.327): records of many types,
//! `last-prompt` records without a prompt before the first one, an `explicit` variant, and a last line still being
//! written.

use std::fs;

use session_workspace::transcript::Transcripts;

const SESSION: &str = "400bebc4-82ae-49b9-8ec6-b721a6e4998d";

fn transcripts_with(records: &[&str]) -> (tempfile::TempDir, Transcripts) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("-Users-owner-CascadeProjects-agentshed")).unwrap();
    fs::create_dir(root.path().join("-Users-owner-work-atlas")).unwrap();
    let mut text = records.join("\n");
    text.push('\n');
    fs::write(
        root.path()
            .join("-Users-owner-CascadeProjects-agentshed")
            .join(format!("{SESSION}.jsonl")),
        text,
    )
    .unwrap();
    let transcripts = Transcripts::new(root.path().to_path_buf());
    (root, transcripts)
}

// session-workspace::US-002/AC-02
#[test]
fn a_conversation_shows_the_prompt_it_was_given_last() {
    let (_root, transcripts) = transcripts_with(&[
        r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"custom-title","customTitle":"agentshed.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"user","message":{"role":"user","content":"hi"},"uuid":"u1"}"#,
        r#"{"type":"last-prompt","lastPrompt":"hi","leafUuid":"u1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"你好"}]},"uuid":"a2"}"#,
        r#"{"type":"last-prompt","explicit":true,"leafUuid":"a2","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"last-prompt","lastPrompt":"启动 2 个 worker\n先看票 01","leafUuid":"u2","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"好的"#,
    ]);

    assert_eq!(
        transcripts.latest_prompt(SESSION).as_deref(),
        Some("启动 2 个 worker\n先看票 01")
    );
}

// session-workspace::US-002/AC-02: the row then shows the folder name.
#[test]
fn a_conversation_without_a_prompt_or_a_transcript_shows_none() {
    let (_root, transcripts) = transcripts_with(&[
        r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"custom-title","customTitle":"agentshed.dispatcher","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
        r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"400bebc4-82ae-49b9-8ec6-b721a6e4998d"}"#,
    ]);

    assert_eq!(transcripts.latest_prompt(SESSION), None);
    assert_eq!(
        transcripts.latest_prompt("7b0f2c1e-0000-4000-8000-000000000000"),
        None
    );
}
