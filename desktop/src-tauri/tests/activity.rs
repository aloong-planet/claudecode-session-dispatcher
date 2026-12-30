//! When a worker's last turn ended, as the app reads it from the activity record that the plugin's mod writes in the
//! worker's session (docs/specs/claude-session-pool-plugin.md, "State files").

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};
use session_workspace::activity::last_turn_ended_at;

const CONVERSATION: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";

/// A state folder with the record of `CONVERSATION` that the mod's own code writes when a turn starts at 09:00 and ends
/// five seconds later, and the record's path.
fn recorded() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugin/hooks/activity.ts");
    let one_turn = r#"
        import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
        import { dirname } from 'node:path';
        import { pathToFileURL } from 'node:url';
        const [source, home, id] = process.argv.slice(1);
        const { newActivity, turnEnded, turnStarted } = await import(pathToFileURL(source));
        let now = Date.parse('2026-12-30T09:00:00Z');
        const engine = {
          env: { get: async () => home },
          fs: {
            read: async (path) => readFileSync(path, 'utf8'),
            write: async (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); },
          },
          session: { id: async () => id, usage: async () => ({ context: {} }) },
          clock: { now: async () => now },
        };
        const activity = newActivity();
        await turnStarted(engine, activity);
        now += 5000;
        await turnEnded(engine, activity);
    "#;
    let made = Command::new("node")
        .args(["--input-type=module", "-e", one_turn])
        .arg(source)
        .arg(home.path())
        .arg(CONVERSATION)
        .output()
        .unwrap();
    assert!(
        made.status.success(),
        "{}",
        String::from_utf8_lossy(&made.stderr)
    );
    let state = home.path().join(".claude-session-pool");
    let path = state.join("activity").join(format!("{CONVERSATION}.json"));
    (home, state, path)
}

// session-workspace::US-002/AC-10, claude-session-pool-plugin::REQ-008/AC-02
#[test]
fn a_conversations_last_turn_ended_when_the_record_its_session_writes_says() {
    let (_home, state, path) = recorded();

    assert_eq!(
        last_turn_ended_at(&state, CONVERSATION).as_deref(),
        Some("2026-12-30T09:00:05.000Z")
    );
    // Another conversation has no record, and what is no session ID names none.
    assert_eq!(
        last_turn_ended_at(&state, "0c46968e-f033-4a32-bcc4-dcbcfe4040c6"),
        None
    );
    fs::copy(&path, state.join("outside.json")).unwrap();
    assert_eq!(last_turn_ended_at(&state, "../outside"), None);
}

// docs/specs/claude-session-pool-plugin.md, "State files": a record not in its form counts as absent.
#[test]
fn a_record_that_is_not_in_its_form_says_nothing() {
    let (_home, state, path) = recorded();
    let record: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let with = |key: &str, value: Value| {
        let mut changed = record.clone();
        changed[key] = value;
        changed.to_string()
    };
    let running = json!({"tool": "Bash", "startedAt": "2026-12-30T09:00:01.000Z"});
    fs::write(&path, with("toolCall", running)).unwrap();
    assert!(last_turn_ended_at(&state, CONVERSATION).is_some());

    for text in [
        with("version", json!(2)),
        with("sessionId", json!("0c46968e-f033-4a32-bcc4-dcbcfe4040c6")),
        with("writtenAt", json!("yesterday")),
        with("progressAt", Value::Null),
        with("turnRunning", json!("no")),
        with("worked", Value::Null),
        with("lastTurnEndedAt", json!(1798621205000_i64)),
        with("toolCall", json!({"tool": "Bash"})),
        // As one that is being written.
        record.to_string()[..40].to_string(),
        "[]".to_string(),
    ] {
        fs::write(&path, &text).unwrap();
        assert_eq!(last_turn_ended_at(&state, CONVERSATION), None, "{text}");
    }
}
