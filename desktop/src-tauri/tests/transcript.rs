//! A conversation's latest prompt, read from transcripts shaped like Claude Code's (2.1.327): records of many types,
//! `last-prompt` records without a prompt before the first one, an `explicit` variant, and a last line still being
//! written; and the conversation of a dispatcher, found by the session name its transcript bears.

mod common;

use std::fs;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use common::transcripts_with;
use serde_json::json;
use session_workspace::transcript::Transcripts;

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

/// Records shaped like those Claude Code 2.1.327 writes into the transcript of a session started as `title`, which
/// later turns are given `titles` in turn: the name again and again, as `custom-title` and `agent-name` records.
fn named_transcript(session: &str, titles: &[&str]) -> String {
    let mut records = Vec::new();
    for (turn, title) in titles.iter().enumerate() {
        records.push(json!({"type": "custom-title", "customTitle": title, "sessionId": session}));
        records.push(json!({"type": "agent-name", "agentName": title, "sessionId": session}));
        records.push(json!({"type": "user", "message": {"role": "user", "content": "go"}, "uuid": format!("u{turn}")}));
        records.push(json!({"type": "last-prompt", "lastPrompt": "go", "leafUuid": format!("u{turn}"), "sessionId": session}));
    }
    records.iter().map(|record| format!("{record}\n")).collect()
}

/// Writes `text` as the transcript of conversation `session` in the folder `folder` of `root`, last modified `age`
/// seconds before 2026-12-05 00:00 UTC.
fn write_transcript(root: &Path, folder: &str, session: &str, text: &str, age: u64) {
    fs::create_dir_all(root.join(folder)).unwrap();
    let path = root.join(folder).join(format!("{session}.jsonl"));
    fs::write(&path, text).unwrap();
    let modified = UNIX_EPOCH + Duration::from_secs(1_796_428_800 - age);
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
}

// docs/specs/session-workspace.md, "A dispatcher's conversation"
#[test]
fn a_dispatcher_conversation_is_the_newest_in_its_folder_whose_last_title_is_its_session_name() {
    const OLDER: &str = "11111111-1111-4111-8111-111111111111";
    const NEWER: &str = "22222222-2222-4222-8222-222222222222";
    const RENAMED: &str = "33333333-3333-4333-8333-333333333333";
    const WORKER: &str = "44444444-4444-4444-8444-444444444444";
    let root = tempfile::tempdir().unwrap();
    // The folder of /Users/owner/work/my_app.v2 beta, as Claude Code names it.
    let folder = "-Users-owner-work-my-app-v2-beta";
    write_transcript(
        root.path(),
        folder,
        OLDER,
        &named_transcript(OLDER, &["atlas.dispatcher"]),
        400,
    );
    write_transcript(
        root.path(),
        folder,
        NEWER,
        &named_transcript(NEWER, &["atlas.dispatcher", "atlas.dispatcher"]),
        300,
    );
    write_transcript(
        root.path(),
        folder,
        RENAMED,
        &named_transcript(RENAMED, &["atlas.dispatcher", "atlas.renamed"]),
        200,
    );
    write_transcript(
        root.path(),
        folder,
        WORKER,
        &named_transcript(WORKER, &["atlas.dispatcher.worker-01"]),
        100,
    );
    // Another folder's transcript, though newer and named so, is not the dispatcher's.
    write_transcript(
        root.path(),
        "-Users-owner-work-other",
        "55555555-5555-4555-8555-555555555555",
        &named_transcript(
            "55555555-5555-4555-8555-555555555555",
            &["atlas.dispatcher"],
        ),
        0,
    );
    let transcripts = Transcripts::new(root.path().to_path_buf());
    let dispatcher_folder = Path::new("/Users/owner/work/my_app.v2 beta");

    assert_eq!(
        transcripts
            .named_conversation(dispatcher_folder, "atlas.dispatcher", UNIX_EPOCH, |_| false)
            .as_deref(),
        Some(NEWER)
    );
    // One that is out of the question leaves the next, and one that is not later than the time given is none.
    assert_eq!(
        transcripts
            .named_conversation(
                dispatcher_folder,
                "atlas.dispatcher",
                UNIX_EPOCH,
                |conversation| conversation == NEWER
            )
            .as_deref(),
        Some(OLDER)
    );
    let modified = transcripts.modified(NEWER).unwrap();
    assert_eq!(
        transcripts.named_conversation(dispatcher_folder, "atlas.dispatcher", modified, |_| false),
        None
    );
    assert_eq!(
        transcripts
            .named_conversation(dispatcher_folder, "atlas.renamed", UNIX_EPOCH, |_| false)
            .as_deref(),
        Some(RENAMED)
    );
    assert_eq!(
        transcripts.named_conversation(dispatcher_folder, "atlas.lead", UNIX_EPOCH, |_| false),
        None
    );
}

// docs/specs/session-workspace.md, "A dispatcher's conversation"
#[test]
fn a_dispatcher_conversation_is_found_by_its_folder_with_symbolic_links_resolved_also_once_that_is_gone()
 {
    let root = tempfile::tempdir().unwrap();
    let places = tempfile::tempdir().unwrap();
    let real = places.path().join("atlas");
    fs::create_dir(&real).unwrap();
    let link = places.path().join("atlas-link");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    // A temporary folder's resolved path holds only letters, digits, `/`, `.` and `_`.
    let resolved = fs::canonicalize(&real).unwrap();
    let named = resolved.to_str().unwrap().replace(['/', '.', '_'], "-");
    write_transcript(
        root.path(),
        &named,
        SESSION,
        &named_transcript(SESSION, &["atlas.dispatcher"]),
        0,
    );
    let transcripts = Transcripts::new(root.path().to_path_buf());

    let found = || transcripts.named_conversation(&link, "atlas.dispatcher", UNIX_EPOCH, |_| false);
    assert_eq!(found().as_deref(), Some(SESSION));
    fs::remove_dir(&real).unwrap();
    assert_eq!(found().as_deref(), Some(SESSION));
}
