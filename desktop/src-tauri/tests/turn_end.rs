//! How the last turn of a conversation ended, as its transcript says (docs/specs/session-workspace-waiting.md, "The end of a
//! turn", "A turn that was cut off").

mod common;

use common::transcripts_with;
use serde::Deserialize;
use serde_json::{Value, json};
use session_workspace::turn_end::TurnEnd;

/// A conversation with a transcript.
const CONVERSATION: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";

/// What tests/session-workspace-idle-stop.test.ts holds the keeper against as well.
#[derive(Deserialize)]
struct Cases {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    started: String,
    records: Vec<Value>,
    end: Option<End>,
}

#[derive(Debug, PartialEq, Deserialize)]
struct End {
    at: String,
    how: String,
}

fn told(end: Option<TurnEnd>) -> Option<End> {
    end.map(|TurnEnd { at, how }| End {
        at,
        how: json!(how).as_str().unwrap().to_string(),
    })
}

/// The end of the last turn of a conversation whose transcript holds `records`, in a session started at `started`.
fn end_in(records: &[Value], started: &str) -> Option<End> {
    let lines: Vec<String> = records.iter().map(Value::to_string).collect();
    let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
    let (_root, transcripts) = transcripts_with(CONVERSATION, &lines);
    told(transcripts.turn_end(CONVERSATION, started))
}

#[test]
fn a_turn_has_ended_with_a_response_an_error_or_its_session_as_the_keeper_finds_it() {
    let fixture = include_str!("../../../tests/fixtures/turn-ends.json");
    let cases: Cases = serde_json::from_str(fixture).unwrap();
    assert!(!cases.cases.is_empty());
    for case in cases.cases {
        assert_eq!(
            end_in(&case.records, &case.started),
            case.end,
            "{}",
            case.name
        );
    }
}

#[test]
fn a_turns_end_is_found_however_far_from_the_transcripts_end_it_is() {
    let response = |text: String| json!({"type": "assistant", "timestamp": "2027-01-02T02:00:20.000Z", "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}});
    let note = json!({"type": "attachment", "text": "记".repeat(100_000)});
    let notes = |count: usize| vec![note.clone(); count];
    let started = "2027-01-02T02:00:00.000Z";
    let end = Some(End {
        at: "2027-01-02T02:00:20.000Z".into(),
        how: "done".into(),
    });
    // Larger itself than what is read at first, and before what is.
    let large = response("长".repeat(1_000_000));
    assert_eq!(end_in(&[large], started), end);
    let far = [vec![response("好了。".into())], notes(5)].concat();
    assert_eq!(end_in(&far, started), end);
    assert_eq!(end_in(&notes(5), started), None);
}

// The failure row "A session's transcript cannot be found, opened or read"
#[test]
fn nothing_is_known_of_a_turn_whose_transcript_cannot_be_found_or_read() {
    let (root, transcripts) = transcripts_with(CONVERSATION, &[]);
    let started = "2027-01-02T02:00:00.000Z";
    let other = "7b0f2c1e-0000-4000-8000-00000000000f";
    assert_eq!(transcripts.turn_end(other, started), None);
    // A folder in the transcript's place.
    let unreadable = root
        .path()
        .join("-Users-owner-work-atlas")
        .join(format!("{other}.jsonl"));
    std::fs::create_dir(unreadable).unwrap();
    assert_eq!(transcripts.turn_end(other, started), None);
}
