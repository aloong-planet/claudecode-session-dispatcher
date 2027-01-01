//! Which conversation a session of the workspace file is resumed in once it has ended (docs/specs/session-workspace.md, "A
//! dispatcher's conversation"). Each case is what happens in its order: Claude Code writes into transcripts, sessions go
//! from one conversation to the next, and the app looks, is closed and is opened again. What a restore would resume is
//! read as a restore reads it, from the listing of the last look.
//!
//! The transcripts hold of Claude Code's records those the app reads, and the names are as 2.1.354 gives them (measured): a
//! conversation of a session started with a name bears it, also the next one after `/clear`; one that `/resume` goes to
//! has what it had before. A session is listed under the name of the conversation it is in, and under its own where that
//! bears none.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use session_workspace::dispatcher::{Dispatcher, Kind};
use session_workspace::offline::Reason;
use session_workspace::restore::Scope;
use session_workspace::snapshot::{Judged, Sources, plan, session_views};
use session_workspace::status::Agents;
use session_workspace::transcript::Transcripts;
use session_workspace::workspace_file::WorkspaceFile;

const FOLDER: &str = "/work/atlas";

/// An earlier conversation of the session, which bears its name.
const EARLIER: &str = "11111111-1111-4111-8111-111111111111";
/// The one it has now.
const PRESENT: &str = "22222222-2222-4222-8222-222222222222";
/// A conversation that bears no name.
const NAMELESS: &str = "33333333-3333-4333-8333-333333333333";
/// The one Claude Code lists for a session started with a new conversation, without a transcript until something is said.
const FRESH: &str = "44444444-4444-4444-8444-444444444444";

/// The moment `ms` milliseconds after 2027-01-01 02:00 UTC.
fn at(ms: i64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(1_798_768_800_000_u64.checked_add_signed(ms).unwrap())
}

/// The session `name` of the project atlas, running since `started`.
fn running(kind: Kind, name: &str, started: i64) -> Dispatcher {
    let pid = 50_000 + name.len() as u32;
    Dispatcher {
        kind,
        id: format!("${pid}"),
        project: "atlas".into(),
        project_key: FOLDER.into(),
        name: name.into(),
        folder: FOLDER.into(),
        pid: Some(pid),
        created: at(started).duration_since(UNIX_EPOCH).unwrap().as_secs(),
    }
}

fn session(started: i64) -> Dispatcher {
    running(Kind::Standalone, "session", started)
}

/// What a restore finds of each offline session, by its name: its conversation and its reason.
type Found = Vec<(String, Option<String>, Reason)>;

fn found(name: &str, conversation: &str) -> (String, Option<String>, Reason) {
    (name.into(), Some(conversation.into()), Reason::Restorable)
}

struct Scene {
    dir: tempfile::TempDir,
    app: WorkspaceFile,
    /// The name each conversation bears that has one.
    names: RefCell<HashMap<String, String>>,
}

impl Scene {
    fn new() -> Scene {
        let dir = tempfile::tempdir().unwrap();
        let app = WorkspaceFile::new(&dir.path().join("state"));
        let names = RefCell::default();
        Scene { dir, app, names }
    }

    /// The app is closed, and is opened again at the next look.
    fn close_app(&mut self) {
        self.app = WorkspaceFile::new(&self.dir.path().join("state"));
    }

    /// The owner removes the session `name`.
    fn remove(&self, name: &str) {
        let opened = self.app.open().unwrap();
        let left = opened.saved.without(Path::new(FOLDER), name);
        opened.replace(opened.stage(&left).unwrap(), at(0)).unwrap();
    }

    fn transcript(&self, conversation: &str) -> PathBuf {
        let folder = self.dir.path().join("projects/-work-atlas");
        fs::create_dir_all(&folder).unwrap();
        folder.join(format!("{conversation}.jsonl"))
    }

    /// Claude Code writes into `conversation` at `ms`; the conversation bears `name` where one is given.
    fn written(&self, conversation: &str, name: Option<&str>, ms: i64) {
        let mut records = vec![
            json!({"type": "user", "message": {"role": "user", "content": "go"}, "uuid": "u1", "sessionId": conversation}),
            json!({"type": "last-prompt", "lastPrompt": "go", "leafUuid": "u1", "sessionId": conversation}),
        ];
        if let Some(name) = name {
            records.push(
                json!({"type": "custom-title", "customTitle": name, "sessionId": conversation}),
            );
            let mut names = self.names.borrow_mut();
            names.insert(conversation.to_string(), name.to_string());
        }
        let path = self.transcript(conversation);
        let text: String = records.iter().map(|record| format!("{record}\n")).collect();
        fs::write(&path, text).unwrap();
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(at(ms)).unwrap();
    }

    /// The app looks at `ms`, while each of `running` runs in the conversation beside it, and sessions that are not the
    /// app's are in the conversations `elsewhere`.
    fn look(&self, ms: i64, running: &[(&Dispatcher, &str)], elsewhere: &[&str]) -> Found {
        let of_the_app = running.iter().map(|(session, conversation)| {
            let name = format!("atlas.{}", session.name);
            (session.pid.unwrap(), *conversation, name)
        });
        let others = (40_000..)
            .zip(elsewhere)
            .map(|(pid, conversation)| (pid, *conversation, "elsewhere".to_string()));
        let names = self.names.borrow();
        let entries: Vec<serde_json::Value> = of_the_app
            .chain(others)
            .map(|(pid, conversation, own)| {
                let name = names.get(conversation).unwrap_or(&own);
                json!({"pid": pid, "cwd": FOLDER, "kind": "interactive", "sessionId": conversation, "name": name, "status": "idle"})
            })
            .collect();
        let agents = Agents::parse(&json!(entries).to_string()).unwrap();
        let transcripts = Transcripts::new(self.dir.path().join("projects"));
        let running: Vec<Dispatcher> = running
            .iter()
            .map(|(session, _)| (*session).clone())
            .collect();
        let saved = self.app.follow(&running, &agents, &transcripts, at(ms));
        let sources = Sources {
            panes: &[],
            agents: &agents,
            transcripts: &transcripts,
            state: &self.dir.path().join("state"),
        };
        let views = session_views(running, &saved, &sources, |_| Judged::new());
        let plan = plan(&views, &Scope::Project { key: FOLDER.into() });
        let dispatchers = plan.groups.into_iter().filter_map(|group| group.dispatcher);
        dispatchers
            .chain(plan.standalone)
            .map(|offline| (offline.name, offline.conversation, offline.reason))
            .collect()
    }
}

// session-workspace::US-003/AC-03; "A dispatcher's conversation"
#[test]
fn a_session_that_went_to_a_conversation_without_its_name_is_resumed_in_it_and_not_in_the_one_it_left()
 {
    for (app_is_closed, kind, name) in [
        (false, Kind::Standalone, "session"),
        (true, Kind::Standalone, "session"),
        (false, Kind::Dispatcher, "dispatcher"),
    ] {
        let mut scene = Scene::new();
        let session = running(kind, name, 0);
        let bears = format!("atlas.{name}");
        scene.written(EARLIER, Some(&bears), 10_000);
        scene.look(12_000, &[(&session, EARLIER)], &[]);
        // `/resume`: Claude Code writes into the conversation it leaves last, and after it lists the next.
        scene.written(NAMELESS, None, 29_997);
        scene.look(30_000, &[(&session, NAMELESS)], &[]);
        scene.written(EARLIER, Some(&bears), 30_093);
        if app_is_closed {
            scene.close_app();
        } else {
            scene.look(32_000, &[(&session, NAMELESS)], &[]);
        }

        // Its process is killed before anything is said there, so that Claude Code writes no more.
        assert_eq!(
            scene.look(90_000, &[], &[]),
            [found(name, NAMELESS)],
            "app closed: {app_is_closed}, {name}"
        );
    }
}

// "A dispatcher's conversation"
#[test]
fn a_session_that_changed_its_conversation_while_the_app_did_not_look_is_resumed_in_the_one_that_bears_its_name()
 {
    for app_is_closed in [false, true] {
        let mut scene = Scene::new();
        let session = session(0);
        scene.written(NAMELESS, None, 10_000);
        scene.look(12_000, &[(&session, NAMELESS)], &[]);
        scene.written(EARLIER, Some("atlas.session"), 20_000);
        scene.look(22_000, &[(&session, EARLIER)], &[]);
        if app_is_closed {
            scene.close_app();
        }
        // `/clear`, and a prompt in the next conversation.
        scene.written(EARLIER, Some("atlas.session"), 59_999);
        scene.written(PRESENT, Some("atlas.session"), 70_000);

        assert_eq!(
            scene.look(90_000, &[], &[]),
            [found("session", PRESENT)],
            "app closed: {app_is_closed}"
        );
    }
}

// "A dispatcher's conversation"
#[test]
fn an_earlier_conversation_that_another_session_goes_on_with_does_not_take_the_place_of_the_one_the_session_ended_in()
 {
    let other = running(Kind::Standalone, "other", 0);
    // The session was cleared, and has ended in its present conversation.
    let cleared = || {
        let scene = Scene::new();
        let session = session(0);
        scene.written(EARLIER, Some("atlas.session"), 10_000);
        scene.look(12_000, &[(&session, EARLIER)], &[]);
        scene.written(PRESENT, Some("atlas.session"), 20_000);
        scene.look(22_000, &[(&session, PRESENT)], &[]);
        scene.written(PRESENT, Some("atlas.session"), 30_000);
        scene
    };
    let own = [found("session", PRESENT)];
    // While the other one is in the earlier conversation, it is listed under the session's name.
    let taken = Reason::NameTaken {
        session_name: "atlas.session".into(),
    };
    let meanwhile = [("session".to_string(), Some(PRESENT.to_string()), taken)];

    // The app finds the session ended before the other one goes to the earlier conversation.
    let mut scene = cleared();
    assert_eq!(scene.look(32_000, &[], &[]), own);
    scene.written(EARLIER, Some("atlas.session"), 60_000);
    let found_meanwhile = scene.look(62_000, &[(&other, EARLIER)], &[]);
    assert_eq!(found_meanwhile, meanwhile);
    scene.written(EARLIER, Some("atlas.session"), 70_000);
    let both = [found("session", PRESENT), found("other", EARLIER)];
    assert_eq!(scene.look(72_000, &[], &[]), both);
    scene.close_app();
    assert_eq!(scene.look(74_000, &[], &[]), both);

    // The session is restored, and ends again while the app is closed.
    scene.look(112_000, &[(&session(110_000), PRESENT)], &[]);
    scene.close_app();
    assert_eq!(scene.look(200_000, &[], &[]), both);

    // The app is closed when the session ends. At its next start it finds the other one in the earlier conversation: a
    // session of its own, or one of a Terminal window.
    for of_the_app in [true, false] {
        let mut scene = cleared();
        scene.close_app();
        scene.written(EARLIER, Some("atlas.session"), 60_000);
        let found_meanwhile = if of_the_app {
            scene.look(62_000, &[(&other, EARLIER)], &[])
        } else {
            scene.look(62_000, &[], &[EARLIER])
        };
        assert_eq!(found_meanwhile, meanwhile, "{of_the_app}");
        scene.written(EARLIER, Some("atlas.session"), 70_000);
        let afterwards = scene.look(72_000, &[], &[]);
        assert_eq!(afterwards[..1], own, "{of_the_app}");
    }

    // Both end while the app is closed, the other one last, after the app has seen it in the earlier conversation. Claude
    // Code 2.1.354 gives that a name of its own while the session runs; here it has left it the session's.
    let mut scene = cleared();
    let session = session(0);
    scene.look(32_000, &[(&session, PRESENT), (&other, EARLIER)], &[]);
    scene.close_app();
    scene.written(EARLIER, Some("atlas.session"), 60_000);
    assert_eq!(scene.look(72_000, &[], &[]), both);
}

// session-workspace::US-003/AC-04; the last failure-mode row of docs/specs/session-workspace-removal.md, a session started
// under the name of a removed one
#[test]
fn a_new_session_has_no_conversation_of_an_earlier_one_of_its_name_before_something_is_said_in_it()
{
    let none = [("session".to_string(), None, Reason::NoConversation)];
    for app_is_closed in [false, true] {
        let mut scene = Scene::new();
        scene.written(EARLIER, Some("atlas.session"), -1_000);
        scene.look(1_000, &[(&session(0), FRESH)], &[]);
        if app_is_closed {
            scene.close_app();
        }
        assert_eq!(
            scene.look(60_000, &[], &[]),
            none,
            "app closed: {app_is_closed}"
        );
    }

    // The earlier one is removed before the app has looked again and found it ended, and Claude Code does not list the new
    // one before that ends.
    let scene = Scene::new();
    scene.written(EARLIER, Some("atlas.session"), 1_000);
    scene.look(2_000, &[(&session(0), EARLIER)], &[]);
    scene.remove("session");
    scene.app.record(&[session(3_000)], at(3_500));
    assert_eq!(scene.look(60_000, &[], &[]), none);

    // Something is said in it between the app's last look and its end.
    for app_is_closed in [false, true] {
        let mut scene = Scene::new();
        scene.written(EARLIER, Some("atlas.session"), -1_000);
        scene.look(4_000, &[(&session(0), FRESH)], &[]);
        if app_is_closed {
            scene.close_app();
        }
        scene.written(FRESH, Some("atlas.session"), 5_000);
        assert_eq!(
            scene.look(6_000, &[], &[]),
            [found("session", FRESH)],
            "app closed: {app_is_closed}"
        );
    }
}

// "A dispatcher's conversation"
#[test]
fn a_listed_conversation_without_a_transcript_does_not_displace_the_recorded_one_and_one_deleted_since_leaves_it()
 {
    let scene = Scene::new();
    let session = session(0);
    scene.written(PRESENT, None, 10_000);
    scene.look(12_000, &[(&session, PRESENT)], &[]);
    // As when the session is started with a new conversation.
    scene.look(14_000, &[(&session, FRESH)], &[]);
    assert_eq!(scene.look(16_000, &[], &[]), [found("session", PRESENT)]);

    // It begins the new one and goes back to the recorded one, which bears its name, while the app does not look.
    let back = Scene::new();
    back.written(PRESENT, Some("atlas.session"), 10_000);
    back.look(12_000, &[(&session, PRESENT)], &[]);
    back.look(14_000, &[(&session, FRESH)], &[]);
    back.written(FRESH, Some("atlas.session"), 20_000);
    back.written(PRESENT, Some("atlas.session"), 30_000);
    assert_eq!(back.look(40_000, &[], &[]), [found("session", PRESENT)]);

    fs::remove_file(scene.transcript(PRESENT)).unwrap();
    let gone = (
        "session".to_string(),
        Some(PRESENT.to_string()),
        Reason::NoTranscript,
    );
    assert_eq!(scene.look(18_000, &[], &[]), [gone]);
}

/// A file as the app wrote it before entries had `conversationSince`.
fn write_earlier_form(scene: &Scene) {
    let state: &Path = &scene.dir.path().join("state");
    fs::create_dir_all(state).unwrap();
    fs::write(
        state.join("workspace.json"),
        json!({
            "version": 1,
            "projects": [{"name": "atlas", "key": FOLDER}],
            "dispatchers": [],
            "sessions": [{"project": FOLDER, "name": "session", "folder": FOLDER, "sessionId": NAMELESS}],
        })
        .to_string(),
    )
    .unwrap();
}

// docs/specs/session-workspace.md, "The workspace file" and "A dispatcher's conversation"
#[test]
fn an_entry_of_an_earlier_version_keeps_its_recorded_conversation_and_is_followed_once_it_runs() {
    let ended = Scene::new();
    write_earlier_form(&ended);
    ended.written(NAMELESS, None, 10_000);
    ended.written(EARLIER, Some("atlas.session"), 20_000);
    assert_eq!(ended.look(30_000, &[], &[]), [found("session", NAMELESS)]);

    let mut runs = Scene::new();
    write_earlier_form(&runs);
    runs.written(NAMELESS, None, 10_000);
    runs.written(EARLIER, Some("atlas.session"), 20_000);
    runs.look(30_000, &[(&session(0), NAMELESS)], &[]);
    runs.close_app();
    runs.written(PRESENT, Some("atlas.session"), 40_000);
    assert_eq!(runs.look(50_000, &[], &[]), [found("session", PRESENT)]);
}
