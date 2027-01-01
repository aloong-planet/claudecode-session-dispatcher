//! Reading the keeper's conversation records (docs/specs/session-workspace-idle-stop.md, "Conversation record").

use std::fs;
use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};
use session_workspace::conversation_record::{Seen, record_path, seen};

/// What tests/session-workspace-idle-stop.test.ts holds the keeper's writer against.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Written {
    name: String,
    folder: String,
    session_id: String,
    seen_at: String,
    file: String,
    text: String,
}

fn written() -> Written {
    let fixture = include_str!("../../../tests/fixtures/conversation-record.json");
    serde_json::from_str(fixture).unwrap()
}

#[test]
fn a_record_is_read_as_the_keeper_writes_it_and_there_is_none_of_a_session_without_one() {
    let written = written();
    let state = tempfile::tempdir().unwrap();
    let path = state.path().join(&written.file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, &written.text).unwrap();

    let folder = Path::new(&written.folder);
    assert_eq!(
        seen(state.path(), folder, &written.name),
        Some(Seen {
            session_id: written.session_id,
            seen_at: written.seen_at,
        })
    );
    assert_eq!(seen(state.path(), folder, "atlas.d2"), None);
}

// The failure row "The keeper cannot tell whether a conversation has a transcript, or cannot write a conversation record; or a
// record cannot be read or is not in its form"
#[test]
fn a_record_that_cannot_be_read_or_is_not_in_its_form_says_nothing() {
    let written = written();
    let state = tempfile::tempdir().unwrap();
    let folder = Path::new(&written.folder);
    let path = record_path(state.path(), folder, &written.name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let with = |key: &str, value: Value| {
        let mut record: Value = serde_json::from_str(&written.text).unwrap();
        record[key] = value;
        record.to_string()
    };
    for (what, text) in [
        ("not JSON", "{".to_string()),
        ("a list", "[]".to_string()),
        ("another version", with("version", json!(2))),
        ("another session's name", with("name", json!("atlas.d2"))),
        (
            "another folder",
            with("folder", json!("/Users/someone/other")),
        ),
        ("no conversation", with("sessionId", Value::Null)),
        (
            "a time as a number",
            with("seenAt", json!(1_798_768_812_345_u64)),
        ),
        // It would not sort among the others.
        (
            "a time without milliseconds",
            with("seenAt", json!("2027-01-01T02:00:12Z")),
        ),
        (
            "a time that is not in UTC",
            with("seenAt", json!("2027-01-01T10:00:12+08:0")),
        ),
    ] {
        fs::write(&path, text).unwrap();
        assert_eq!(seen(state.path(), folder, &written.name), None, "{what}");
    }

    // A folder in the file's place, which cannot be read as a file.
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert_eq!(seen(state.path(), folder, &written.name), None);
}
