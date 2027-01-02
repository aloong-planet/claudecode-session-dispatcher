//! When the owner saw a session last (docs/specs/session-workspace-waiting.md, "Seen record"), and which sessions the window
//! is told are unseen.

mod common;

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use common::transcripts_with;
use serde::Deserialize;
use serde_json::{Value, json};
use session_workspace::dispatcher::{Dispatcher, Kind, WorkerPane};
use session_workspace::seen_record::{SeenRecords, record_path};
use session_workspace::snapshot::{Sources, session_views};
use session_workspace::status::Agents;
use session_workspace::transcript::Transcripts;
use session_workspace::utc::{time_of, utc_time};
use session_workspace::workspace_file::Saved;

/// The conversation of the sessions here.
const CONVERSATION: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";

/// What tests/session-workspace-idle-stop.test.ts holds the keeper's reader against.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Written {
    name: String,
    folder: String,
    seen_at: String,
    file: String,
    text: String,
}

fn written() -> Written {
    let fixture = include_str!("../../../tests/fixtures/seen-record.json");
    serde_json::from_str(fixture).unwrap()
}

#[test]
fn a_record_is_written_as_the_keeper_reads_it_and_read_by_the_app_started_again() {
    let written = written();
    let state = tempfile::tempdir().unwrap();
    let folder = Path::new(&written.folder);
    let seen = time_of(&written.seen_at).unwrap();
    SeenRecords::new(state.path()).saw(folder, &written.name, seen);

    let text = fs::read_to_string(state.path().join(&written.file)).unwrap();
    assert_eq!(text, written.text);
    let later = seen + Duration::from_secs(60);
    let reopened = SeenRecords::new(state.path());
    assert_eq!(
        reopened.of_running(folder, &written.name, later),
        Some(written.seen_at)
    );
}

/// A dispatcher or standalone session of `kind` in `folder`, which Claude Code lists in `CONVERSATION`, as the app finds it
/// with its seen records under `state`.
struct Scene<'a> {
    kind: Kind,
    folder: &'a Path,
    transcripts: &'a Transcripts,
    state: &'a Path,
}

impl Scene<'_> {
    const PID: u32 = 37993;

    /// What the window is told of the session, and of a worker in the same conversation, listed in `status`: how the turn
    /// ended that the owner has not seen, null without one.
    fn unseen(&self, seen: &SeenRecords, status: &str) -> Vec<Value> {
        let session = Dispatcher {
            kind: self.kind,
            id: "$1".into(),
            project: "atlas".into(),
            project_key: self.folder.into(),
            name: "d1".into(),
            folder: self.folder.into(),
            pid: Some(Scene::PID),
            created: 1_798_855_200,
        };
        let listed = |pid: u32| json!({"pid": pid, "sessionId": CONVERSATION, "status": status});
        let agents = json!([listed(Scene::PID), listed(50001)]).to_string();
        let worker = WorkerPane {
            id: "$2".into(),
            pid: Some(50001),
            created: session.created,
            started: session.created,
            dispatcher: "atlas.d1".into(),
            folder: self.folder.into(),
            slot: "worker-01".into(),
        };
        let sources = Sources {
            panes: &[worker],
            agents: &Agents::parse(&agents).unwrap(),
            transcripts: self.transcripts,
            seen,
            state: self.state,
        };
        let views = session_views(vec![session], &Saved::default(), &sources, |_| {
            panic!("asked to judge")
        });
        let views = json!(views);
        let unseen = |view: &Value| view["unseen"].clone();
        views.as_array().unwrap().iter().map(unseen).collect()
    }
}

/// The time `minutes` from now, as Claude Code writes it in a transcript.
fn minutes_from_now(minutes: i64) -> String {
    let by = Duration::from_secs(60 * minutes.unsigned_abs());
    let now = SystemTime::now();
    utc_time(if minutes < 0 { now - by } else { now + by })
}

/// The transcript of a conversation whose turn ended with a response at `at`.
fn ended(at: &str) -> String {
    json!({"type": "assistant", "timestamp": at, "message": {"role": "assistant", "content": [{"type": "text", "text": "做完了。"}]}})
        .to_string()
}

// session-workspace-waiting::US-008/AC-01, and the failure rows "The app finds a session running that has no seen record" and
// "A session compacts after its turn has ended"
#[test]
fn a_session_is_unseen_once_its_turn_ends_after_it_was_found_while_claude_code_lists_it_as_idle() {
    for (kind, workers) in [(Kind::Dispatcher, 1), (Kind::Standalone, 0)] {
        let home = tempfile::tempdir().unwrap();
        let folder = fs::canonicalize(home.path()).unwrap();
        let state = home.path().join("state");
        let seen = SeenRecords::new(&state);
        let told = |at: &str, status: &str| {
            let (_root, transcripts) = transcripts_with(CONVERSATION, &[&ended(at)]);
            let scene = Scene {
                kind,
                folder: &folder,
                transcripts: &transcripts,
                state: &state,
            };
            scene.unseen(&seen, status)
        };
        // The worker, of a dispatcher, is never unseen.
        let of = |unseen: Value| [vec![unseen], vec![Value::Null; workers]].concat();
        // What had ended when it was found first counts as seen; it was found busy, which notes it as well.
        assert_eq!(told(&minutes_from_now(-1), "busy"), of(Value::Null));
        assert_eq!(told(&minutes_from_now(-1), "idle"), of(Value::Null));
        let record = record_path(&state, &folder, "atlas.d1");
        assert!(record.is_file(), "{kind:?}");
        let later = minutes_from_now(1);
        assert_eq!(told(&later, "busy"), of(Value::Null));
        assert_eq!(told(&later, "waiting"), of(Value::Null));
        assert_eq!(told(&later, "idle"), of(json!("done")));

        seen.saw(&folder, "atlas.d1", time_of(&minutes_from_now(2)).unwrap());
        assert_eq!(told(&later, "idle"), of(Value::Null));

        // One that is not in its form: the owner has never seen the session.
        fs::write(&record, "{").unwrap();
        assert_eq!(told(&later, "idle"), of(json!("done")));
    }
}

// The failure row "A seen record cannot be read or is not in its form"
#[test]
fn a_record_that_cannot_be_read_or_is_not_in_its_form_says_that_the_owner_has_never_seen_the_session()
 {
    let written = written();
    let state = tempfile::tempdir().unwrap();
    let folder = Path::new(&written.folder);
    let path = record_path(state.path(), folder, &written.name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let seen = SeenRecords::new(state.path());
    let found = || seen.of_running(folder, &written.name, SystemTime::now());
    let with = |key: &str, value: Value| {
        let mut record: Value = serde_json::from_str(&written.text).unwrap();
        record[key] = value;
        record.to_string()
    };
    for (what, text) in [
        ("not JSON", "{".to_string()),
        ("another version", with("version", json!(2))),
        ("another session's name", with("name", json!("atlas.d2"))),
        (
            "another folder",
            with("folder", json!("/Users/someone/other")),
        ),
        ("no time", with("seenAt", Value::Null)),
        // It would not sort among the others.
        (
            "a time without milliseconds",
            with("seenAt", json!("2027-01-02T02:00:12Z")),
        ),
    ] {
        fs::write(&path, &text).unwrap();
        assert_eq!(found(), None, "{what}");
        assert_eq!(fs::read_to_string(&path).unwrap(), text, "{what}");
    }

    // A folder in the file's place, which cannot be read as a file.
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert_eq!(found(), None);
}

// The failure row "The app cannot write a seen record"
#[test]
fn a_record_that_cannot_be_written_holds_until_the_app_is_quit() {
    let written = written();
    let folder = Path::new(&written.folder);
    let state = tempfile::tempdir().unwrap();
    // A file in the place of the records' folder.
    fs::write(state.path().join("seen"), "").unwrap();
    let seen = SeenRecords::new(state.path());
    let at = |text: &str| time_of(text).unwrap();
    let [first, second, third] =
        ["00", "10", "20"].map(|minute| format!("2027-01-02T02:{minute}:00.000Z"));
    seen.saw(folder, &written.name, at(&first));
    assert_eq!(
        seen.of_running(folder, &written.name, at(&second)),
        Some(first.clone())
    );

    fs::remove_file(state.path().join("seen")).unwrap();
    let found = |records: &SeenRecords| records.of_running(folder, &written.name, at(&third));
    assert_eq!(found(&seen), Some(first));
    // One that can be written again takes its place, also for the app started again.
    seen.saw(folder, &written.name, at(&second));
    assert_eq!(found(&seen), Some(second.clone()));
    assert_eq!(found(&SeenRecords::new(state.path())), Some(second));
}
