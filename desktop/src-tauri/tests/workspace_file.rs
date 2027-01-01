//! The workspace file, `~/.claude-session-pool/workspace.json`, as the app reads and records it
//! (docs/specs/session-workspace.md, "The workspace file").
//!
//! A file the app is denied fails to be read as a folder in its place does, which a case drives; it is not denied one,
//! as a run as root may read any file.
//!
//! Gap: a file the app cannot rename aside is left as it is and not written; no case covers it, as a run as root may
//! rename anything in its temporary folder.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use session_workspace::conversation_record::record_path;
use session_workspace::dispatcher::{Dispatcher, Kind};
use session_workspace::status::{Agents, Registry};
use session_workspace::transcript::Transcripts;
use session_workspace::workspace_file::{
    Began, Saved, SavedDispatcher, SavedProject, WorkspaceFile, time_of, utc_time,
};

/// 2026-12-05 08:15:30 UTC.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_458_530)
}

fn running(id: &str, (project, key): (&str, &str), name: &str, created: u64) -> Dispatcher {
    Dispatcher {
        kind: Kind::Dispatcher,
        id: id.into(),
        project: project.into(),
        project_key: PathBuf::from(key),
        name: name.into(),
        folder: PathBuf::from(format!("{key}/{name}-folder")),
        pid: Some(created as u32),
        created,
    }
}

/// A running standalone session, with a dispatcher's fields.
fn running_standalone(id: &str, project: (&str, &str), name: &str, created: u64) -> Dispatcher {
    Dispatcher {
        kind: Kind::Standalone,
        ..running(id, project, name, created)
    }
}

fn saved_dispatcher(
    key: &str,
    name: &str,
    folder: &str,
    session_id: Option<&str>,
) -> SavedDispatcher {
    SavedDispatcher {
        project: key.into(),
        name: name.into(),
        folder: folder.into(),
        session_id: session_id.map(str::to_string),
        conversation_since: None,
        background: None,
    }
}

/// What the app finds when it looks at the sessions `running` now, each of `listed` listed by Claude Code for its process
/// in the conversation beside it, which has a transcript.
fn follow(file: &WorkspaceFile, running: &[Dispatcher], listed: &[(&Dispatcher, &str)]) -> Saved {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("-work");
    fs::create_dir(&folder).unwrap();
    for (_, conversation) in listed {
        fs::write(folder.join(format!("{conversation}.jsonl")), "").unwrap();
    }
    let entries: Vec<serde_json::Value> = listed
        .iter()
        .map(|(session, conversation)| json!({"pid": session.pid, "sessionId": conversation, "status": "idle"}))
        .collect();
    let agents = Agents::parse(&json!(entries).to_string()).unwrap();
    let transcripts = Transcripts::new(root.path().to_path_buf());
    let began = Began {
        time: now(),
        ..Began::now()
    };
    let registry = Registry::new(root.path().join("no-registry"));
    file.follow(running, &agents, &registry, &transcripts, began)
}

/// A workspace file in its form as the app wrote it before it had standalone sessions, so without `sessions`, and before
/// its entries had `conversationSince`, written as compact JSON: two projects, the second of them numbered, and three
/// dispatchers, one without a conversation.
const IN_FORM: &str = r#"{"version":1,"projects":[{"name":"atlas","key":"/work/atlas"},{"name":"atlas-2","key":"/play/atlas"}],"dispatchers":[{"project":"/play/atlas","name":"dispatcher","folder":"/play/atlas","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"},{"project":"/work/atlas","name":"qa","folder":"/wt/atlas-fix"},{"project":"/work/atlas","name":"dispatcher","folder":"/work/atlas","sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162"}]}"#;

fn write(state: &Path, text: impl AsRef<[u8]>) {
    fs::create_dir_all(state).unwrap();
    fs::write(state.join("workspace.json"), text).unwrap();
}

// docs/specs/session-workspace.md, "The workspace file" and the failure-mode row "The workspace file cannot be read, is
// not JSON, not in its form or of another version": a file without `sessions` is in its form.
// session-workspace::US-002/AC-01
#[test]
fn a_file_without_sessions_gives_its_projects_and_dispatchers_in_its_order_and_is_neither_rewritten_nor_set_aside()
 {
    let state = tempfile::tempdir().unwrap();
    write(state.path(), IN_FORM);

    let saved = follow(&WorkspaceFile::new(state.path()), &[], &[]);

    assert_eq!(
        saved,
        Saved {
            projects: vec![
                SavedProject {
                    name: "atlas".into(),
                    key: "/work/atlas".into()
                },
                SavedProject {
                    name: "atlas-2".into(),
                    key: "/play/atlas".into()
                },
            ],
            dispatchers: vec![
                saved_dispatcher(
                    "/play/atlas",
                    "dispatcher",
                    "/play/atlas",
                    Some("5848f792-6091-4f71-b52f-898b2cf6064e")
                ),
                saved_dispatcher("/work/atlas", "qa", "/wt/atlas-fix", None),
                saved_dispatcher(
                    "/work/atlas",
                    "dispatcher",
                    "/work/atlas",
                    Some("9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162")
                ),
            ],
            sessions: vec![],
        }
    );
    assert_eq!(
        fs::read_to_string(state.path().join("workspace.json")).unwrap(),
        IN_FORM
    );
    let files: Vec<_> = fs::read_dir(state.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(files, ["workspace.json"]);
}

// docs/specs/session-workspace.md, "The workspace file"; session-workspace::US-006/AC-07
#[test]
fn running_standalone_sessions_are_kept_in_sessions_beside_the_dispatchers_and_read_back() {
    let state = tempfile::tempdir().unwrap();
    write(state.path(), IN_FORM);
    let file = WorkspaceFile::new(state.path());

    let sessions = [
        // In a project the file holds, started after the next one.
        running_standalone("$6", ("atlas", "/work/atlas"), "session", 1_796_458_300),
        // In a new project, which no dispatcher has.
        running_standalone("$5", ("notes", "/work/notes"), "session", 1_796_458_200),
        running("$4", ("atlas", "/work/atlas"), "review", 1_796_458_100),
    ];

    let recorded = follow(
        &file,
        &sessions,
        &[(&sessions[1], "0c46968e-f033-4a32-bcc4-dcbcfe4040c6")],
    );

    let file_text: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(state.path().join("workspace.json")).unwrap())
            .unwrap();
    assert_eq!(
        file_text,
        json!({
            "version": 1,
            "projects": [
                {"name": "atlas", "key": "/work/atlas"},
                {"name": "atlas-2", "key": "/play/atlas"},
                {"name": "notes", "key": "/work/notes"},
            ],
            "dispatchers": [
                {"project": "/play/atlas", "name": "dispatcher", "folder": "/play/atlas", "sessionId": "5848f792-6091-4f71-b52f-898b2cf6064e"},
                {"project": "/work/atlas", "name": "qa", "folder": "/wt/atlas-fix"},
                {"project": "/work/atlas", "name": "dispatcher", "folder": "/work/atlas", "sessionId": "9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162"},
                {"project": "/work/atlas", "name": "review", "folder": "/work/atlas/review-folder", "conversationSince": "2026-12-05T08:08:20.000Z"},
            ],
            "sessions": [
                {"project": "/work/notes", "name": "session", "folder": "/work/notes/session-folder", "sessionId": "0c46968e-f033-4a32-bcc4-dcbcfe4040c6", "conversationSince": "2026-12-05T08:15:30.000Z"},
                {"project": "/work/atlas", "name": "session", "folder": "/work/atlas/session-folder", "conversationSince": "2026-12-05T08:11:40.000Z"},
            ],
        })
    );
    // Once they have ended, the file still holds them.
    let reopened = follow(&WorkspaceFile::new(state.path()), &[], &[]);
    assert_eq!(reopened, recorded);
    assert_eq!(
        reopened.holder(Path::new("/work/atlas"), "session"),
        Some(Kind::Standalone)
    );
    assert_eq!(
        reopened.holder(Path::new("/work/atlas"), "qa"),
        Some(Kind::Dispatcher)
    );
    assert_eq!(reopened.holder(Path::new("/play/atlas"), "session"), None);
}

// docs/specs/session-workspace.md, "The workspace file"
#[test]
fn a_file_not_in_its_form_is_set_aside_and_a_new_one_started_from_the_dispatchers_running() {
    for (what, text) in [
        ("not JSON", b"{\"version\":1,".to_vec()),
        // A byte that is not UTF-8, as an editor saving in another encoding leaves it.
        ("not UTF-8", b"{\"version\":1,\"projects\":[{\"name\":\"caf\xe9\"".to_vec()),
        (
            "of another version",
            IN_FORM
                .replace("\"version\":1", "\"version\":2")
                .into_bytes(),
        ),
        (
            "with a project that is not text",
            br#"{"version":1,"projects":[{"name":7,"key":"/work/atlas"}],"dispatchers":[]}"#.to_vec(),
        ),
        (
            "with a dispatcher of no project it lists",
            br#"{"version":1,"projects":[],"dispatchers":[{"project":"/work/atlas","name":"qa","folder":"/work/atlas"}]}"#.to_vec(),
        ),
        (
            "with a standalone session of no project it lists",
            br#"{"version":1,"projects":[],"dispatchers":[],"sessions":[{"project":"/work/atlas","name":"session","folder":"/work/atlas"}]}"#.to_vec(),
        ),
        ("without its dispatchers", br#"{"version":1,"projects":[]}"#.to_vec()),
    ] {
        let state = tempfile::tempdir().unwrap();
        write(state.path(), &text);

        let saved = WorkspaceFile::new(state.path()).record(
            &[running(
                "$4",
                ("notes", "/work/notes"),
                "dispatcher",
                1_796_458_000,
            )],
            now(),
        );

        let expected = json!({
            "version": 1,
            "projects": [{"name": "notes", "key": "/work/notes"}],
            "dispatchers": [{"project": "/work/notes", "name": "dispatcher", "folder": "/work/notes/dispatcher-folder", "conversationSince": "2026-12-05T08:06:40.000Z"}],
            "sessions": [],
        });
        let file: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(state.path().join("workspace.json")).unwrap())
                .unwrap();
        assert_eq!(file, expected, "{what}");
        assert_eq!(saved.dispatchers.len(), 1, "{what}");
        assert_eq!(
            fs::read(
                state
                    .path()
                    .join("workspace.json.unreadable-20261205T081530Z")
            )
            .unwrap(),
            text,
            "{what}"
        );
    }
}

// docs/specs/session-workspace.md, "The workspace file"
#[test]
fn a_file_the_app_cannot_read_is_set_aside_and_a_new_one_started_from_the_dispatchers_running() {
    // A folder where the file should be cannot be read as one, also by a run as root, which a file it is denied can.
    let state = tempfile::tempdir().unwrap();
    fs::create_dir_all(state.path().join("workspace.json").join("kept")).unwrap();

    let saved = WorkspaceFile::new(state.path()).record(
        &[running(
            "$4",
            ("notes", "/work/notes"),
            "dispatcher",
            1_796_458_000,
        )],
        now(),
    );

    let file: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(state.path().join("workspace.json")).unwrap())
            .unwrap();
    assert_eq!(
        file,
        json!({
            "version": 1,
            "projects": [{"name": "notes", "key": "/work/notes"}],
            "dispatchers": [{"project": "/work/notes", "name": "dispatcher", "folder": "/work/notes/dispatcher-folder", "conversationSince": "2026-12-05T08:06:40.000Z"}],
            "sessions": [],
        })
    );
    assert_eq!(saved.dispatchers.len(), 1);
    assert!(
        state
            .path()
            .join("workspace.json.unreadable-20261205T081530Z")
            .join("kept")
            .is_dir()
    );
}

// docs/specs/session-workspace.md, "The workspace file"
#[test]
fn running_dispatchers_are_added_in_the_order_they_started_and_keep_the_conversation_last_listed() {
    let state = tempfile::tempdir().unwrap();
    write(state.path(), IN_FORM);
    let file = WorkspaceFile::new(state.path());
    let dispatchers = [
        // Listed with another conversation than the file holds.
        running("$1", ("atlas", "/work/atlas"), "dispatcher", 1_796_458_000),
        // Not listed: it keeps the conversation the file holds.
        running(
            "$2",
            ("atlas-2", "/play/atlas"),
            "dispatcher",
            1_796_458_001,
        ),
        // New, in a new project, started after the next one.
        running("$9", ("notes", "/work/notes"), "lead", 1_796_458_200),
        // New, in a project the file holds, and unlisted.
        running("$8", ("atlas", "/work/atlas"), "review", 1_796_458_100),
    ];

    let saved = follow(
        &file,
        &dispatchers,
        &[
            (&dispatchers[0], "7b0f2c1e-0000-4000-8000-000000000001"),
            (&dispatchers[2], "7b0f2c1e-0000-4000-8000-000000000002"),
        ],
    );

    let file_text: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(state.path().join("workspace.json")).unwrap())
            .unwrap();
    assert_eq!(
        file_text,
        json!({
            "version": 1,
            "projects": [
                {"name": "atlas", "key": "/work/atlas"},
                {"name": "atlas-2", "key": "/play/atlas"},
                {"name": "notes", "key": "/work/notes"},
            ],
            "dispatchers": [
                {"project": "/play/atlas", "name": "dispatcher", "folder": "/play/atlas", "sessionId": "5848f792-6091-4f71-b52f-898b2cf6064e", "conversationSince": "2026-12-05T08:15:30.000Z"},
                {"project": "/work/atlas", "name": "qa", "folder": "/wt/atlas-fix"},
                {"project": "/work/atlas", "name": "dispatcher", "folder": "/work/atlas", "sessionId": "7b0f2c1e-0000-4000-8000-000000000001", "conversationSince": "2026-12-05T08:15:30.000Z"},
                {"project": "/work/atlas", "name": "review", "folder": "/work/atlas/review-folder", "conversationSince": "2026-12-05T08:08:20.000Z"},
                {"project": "/work/notes", "name": "lead", "folder": "/work/notes/lead-folder", "sessionId": "7b0f2c1e-0000-4000-8000-000000000002", "conversationSince": "2026-12-05T08:15:30.000Z"},
            ],
            "sessions": [],
        })
    );
    assert_eq!(saved.dispatchers.len(), 5);
}

// "Conversation record": the keeper names a record after the folder with its symbolic links resolved.
#[test]
fn a_session_started_through_a_link_has_the_conversation_the_keeper_noted_also_once_its_folder_is_gone()
 {
    for is_gone in [false, true] {
        let state = tempfile::tempdir().unwrap();
        let places = tempfile::tempdir().unwrap();
        let folder = fs::canonicalize(places.path()).unwrap().join("atlas");
        fs::create_dir(&folder).unwrap();
        let link = places.path().join("link");
        std::os::unix::fs::symlink(&folder, &link).unwrap();
        let session = Dispatcher {
            folder: link,
            ..running_standalone("$1", ("atlas", "/work/atlas"), "session", 1_796_458_500)
        };
        let file = WorkspaceFile::new(state.path());
        file.record(&[session], now());
        let noted = "0c46968e-f033-4a32-bcc4-dcbcfe4040c6";
        let record = record_path(state.path(), &folder, "atlas.session");
        fs::create_dir(record.parent().unwrap()).unwrap();
        let text = json!({"version": 1, "name": "atlas.session", "folder": folder, "sessionId": noted, "seenAt": "2026-12-05T08:15:10.000Z"});
        fs::write(record, text.to_string()).unwrap();
        if is_gone {
            fs::remove_dir(&folder).unwrap();
        }

        let saved = follow(&file, &[], &[]);

        let conversation = saved.sessions[0].session_id.as_deref();
        assert_eq!(conversation, Some(noted), "gone: {is_gone}");
    }
}

#[test]
fn a_time_is_read_back_from_its_text_in_any_year_and_from_no_text_in_another_form() {
    // `date -u -j -f %Y-%m-%dT%H:%M:%S <text> +%s`, and the milliseconds.
    for (text, millis) in [
        ("1970-01-01T00:00:00.000Z", 0),
        ("2000-02-29T12:00:00.500Z", 951_825_600_500),
        ("2024-02-29T23:59:59.999Z", 1_709_251_199_999),
        ("2026-12-31T23:59:59.001Z", 1_798_761_599_001),
        ("2100-03-01T00:00:00.000Z", 4_107_542_400_000),
    ] {
        let time = UNIX_EPOCH + Duration::from_millis(millis);
        assert_eq!(time_of(text), Some(time), "{text}");
        assert_eq!(utc_time(time), text);
    }
    for text in [
        "",
        "2026-12-31T23:59:59Z",
        "2026-13-01T00:00:00.000Z",
        "yesterday",
    ] {
        assert_eq!(time_of(text), None, "{text}");
    }
}

// docs/specs/session-workspace.md, "The workspace file"
#[test]
fn a_missing_file_holds_no_projects_and_is_started_once_a_dispatcher_runs() {
    let state = tempfile::tempdir().unwrap();
    let folder = state.path().join("state");
    let file = WorkspaceFile::new(&folder);

    let empty = file.record(&[], now());

    assert_eq!(empty, Saved::default());
    assert!(!folder.join("workspace.json").exists());

    let started = file.record(
        &[running("$1", ("notes", "/work/notes"), "dispatcher", 1)],
        now(),
    );

    assert_eq!(
        started.projects,
        [SavedProject {
            name: "notes".into(),
            key: "/work/notes".into()
        }]
    );
    let file_text: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(folder.join("workspace.json")).unwrap()).unwrap();
    assert_eq!(
        file_text["dispatchers"],
        json!([{"project": "/work/notes", "name": "dispatcher", "folder": "/work/notes/dispatcher-folder", "conversationSince": "1970-01-01T00:00:01.000Z"}])
    );
}
