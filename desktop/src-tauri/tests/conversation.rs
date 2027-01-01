//! Which conversation a session of the workspace file is resumed in once it has ended (docs/specs/session-workspace.md, "A
//! dispatcher's conversation"). Each case is what happens in its order: sessions go from one conversation to the next, other
//! windows open their conversations, and the app looks while it is open, and the keeper at any time. What a restore would
//! resume is read as a restore reads it, from the listing of the last look.
//!
//! The names are as Claude Code 2.1.354 gives them (measured): a conversation of a session started with a name bears it,
//! also the next one after `/clear`, and a Terminal window that opens it with `claude --resume` can be listed under it too;
//! one that `/resume` goes to has the name it had before. A session is listed under the name of the conversation it is in,
//! and under its own where that bears none.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::json;
use session_workspace::dispatcher::{Dispatcher, Kind};
use session_workspace::group::group_key;
use session_workspace::offline::Reason;
use session_workspace::restore::Scope;
use session_workspace::snapshot::{Judged, Sources, plan, session_views};
use session_workspace::status::Agents;
use session_workspace::transcript::Transcripts;
use session_workspace::workspace_file::{Began, WorkspaceFile, utc_time};

const FOLDER: &str = "/work/atlas";
/// The session name of `session`, which its conversations bear.
const NAMED: Option<&str> = Some("atlas.session");

/// An earlier conversation of the session.
const EARLIER: &str = "11111111-1111-4111-8111-111111111111";
/// The one it has now.
const PRESENT: &str = "22222222-2222-4222-8222-222222222222";
/// A conversation that bears no name.
const NAMELESS: &str = "33333333-3333-4333-8333-333333333333";
/// The one Claude Code lists for a session started with a new conversation, without a transcript until something is said.
const FRESH: &str = "44444444-4444-4444-8444-444444444444";

/// The moment `ms` milliseconds after 2027-01-01 02:00 UTC.
fn at(ms: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(1_798_768_800_000 + ms)
}

/// The session `name` of the project atlas, running since `started`.
fn running(kind: Kind, name: &str, started: u64) -> Dispatcher {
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

fn session(started: u64) -> Dispatcher {
    running(Kind::Standalone, "session", started)
}

/// What a restore finds of an offline session: its name, its conversation and its reason.
type Found = (String, Option<String>, Reason);

fn found(name: &str, conversation: &str) -> Found {
    (name.into(), Some(conversation.into()), Reason::Restorable)
}

/// The session in `conversation`, which another window is in as well, and so under the session's name.
fn taken_meanwhile(conversation: &str) -> Found {
    let session_name = "atlas.session".to_string();
    let reason = Reason::NameTaken { session_name };
    ("session".into(), Some(conversation.into()), reason)
}

struct Scene {
    dir: tempfile::TempDir,
    app: WorkspaceFile,
    /// The moment 0 in the order of the app's looks.
    began: Instant,
    /// The name each conversation bears that has one.
    names: RefCell<HashMap<String, String>>,
}

impl Scene {
    fn new() -> Scene {
        let dir = tempfile::tempdir().unwrap();
        let app = WorkspaceFile::new(&dir.path().join("state"));
        Scene {
            dir,
            app,
            began: Instant::now(),
            names: RefCell::default(),
        }
    }

    fn state(&self) -> PathBuf {
        self.dir.path().join("state")
    }

    /// The app is closed, and is opened again at its next look.
    fn close_app(&mut self) {
        self.app = WorkspaceFile::new(&self.state());
    }

    /// The owner removes the session `name`, whose conversation record cannot be deleted.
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
    fn written(&self, conversation: &str, name: Option<&str>, ms: u64) {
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

    /// The keeper looks at `ms`, while each of `running` runs in the conversation beside it, which has a transcript.
    fn keeper_looks(&self, ms: u64, running: &[(&Dispatcher, &str)]) {
        for (session, conversation) in running {
            assert!(self.transcript(conversation).exists());
            let name = format!("atlas.{}", session.name);
            let folder = self.state().join("conversations");
            fs::create_dir_all(&folder).unwrap();
            fs::write(
                folder.join(format!("{}.json", group_key(Path::new(FOLDER), &name))),
                json!({"version": 1, "name": name, "folder": FOLDER, "sessionId": conversation, "seenAt": utc_time(at(ms))})
                    .to_string(),
            )
            .unwrap();
        }
    }

    /// What the app has recorded and lists after a look that began at `ms`, while each of `running` runs in the
    /// conversation beside it, and sessions that are not the app's are in the conversations `elsewhere`.
    fn look(&self, ms: u64, running: &[(&Dispatcher, &str)], elsewhere: &[&str]) -> Vec<Found> {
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
        let running: Vec<&Dispatcher> = running.iter().map(|(session, _)| *session).collect();
        self.look_with(ms, &running, &json!(entries).to_string())
    }

    /// The app looks at `ms` while it does not find Claude Code, and so not which conversation each of `running` is in.
    fn look_without_claude_code(&self, ms: u64, running: &[&Dispatcher]) -> Vec<Found> {
        self.look_with(ms, running, "[]")
    }

    fn look_with(&self, ms: u64, running: &[&Dispatcher], listed: &str) -> Vec<Found> {
        let agents = Agents::parse(listed).unwrap();
        let transcripts = Transcripts::new(self.dir.path().join("projects"));
        let running: Vec<Dispatcher> = running.iter().map(|session| (*session).clone()).collect();
        let began = Began {
            time: at(ms),
            order: self.began + Duration::from_millis(ms),
        };
        let saved = self.app.follow(&running, &agents, &transcripts, began);
        let sources = Sources {
            panes: &[],
            agents: &agents,
            transcripts: &transcripts,
            state: &self.state(),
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
fn a_session_is_resumed_in_the_conversation_it_went_to_last_and_not_in_the_one_it_left() {
    for (kind, name) in [
        (Kind::Standalone, "session"),
        (Kind::Dispatcher, "dispatcher"),
    ] {
        let session = running(kind, name, 0);
        let own = format!("atlas.{name}");
        // `/resume` goes to a conversation that does not bear the session's name, `/clear` to one that does.
        for (next, bears) in [(NAMELESS, None), (PRESENT, Some(own.as_str()))] {
            for app_is_closed in [false, true] {
                let mut scene = Scene::new();
                scene.written(EARLIER, Some(&own), 10_000);
                scene.look(12_000, &[(&session, EARLIER)], &[]);
                scene.keeper_looks(20_000, &[(&session, EARLIER)]);
                if app_is_closed {
                    scene.close_app();
                }
                // Claude Code writes into the conversation it leaves last, after it lists the next one.
                scene.written(next, bears, 59_997);
                if app_is_closed {
                    scene.keeper_looks(80_000, &[(&session, next)]);
                } else {
                    scene.look(60_000, &[(&session, next)], &[]);
                }
                scene.written(EARLIER, Some(&own), 60_093);

                // Its process is killed before anything is said there, so that Claude Code writes no more.
                assert_eq!(
                    scene.look(200_000, &[], &[]),
                    [found(name, next)],
                    "{name} to {next}, app closed: {app_is_closed}"
                );
            }
        }
    }
}

// "A dispatcher's conversation"
#[test]
fn of_what_the_app_and_the_keeper_saw_the_later_one_counts() {
    let session = session(0);
    let scene = || {
        let scene = Scene::new();
        scene.written(EARLIER, NAMED, 1_000);
        scene.written(NAMELESS, None, 2_000);
        scene
    };

    // The keeper saw it before it went on.
    let app_last = scene();
    app_last.keeper_looks(10_000, &[(&session, EARLIER)]);
    app_last.look(12_000, &[(&session, NAMELESS)], &[]);
    assert_eq!(
        app_last.look(14_000, &[], &[]),
        [found("session", NAMELESS)]
    );

    // It was in another one only for a moment, in which the keeper looked.
    let mut for_a_moment = scene();
    for_a_moment.look(10_000, &[(&session, EARLIER)], &[]);
    for_a_moment.keeper_looks(11_000, &[(&session, NAMELESS)]);
    for_a_moment.look(12_000, &[(&session, EARLIER)], &[]);
    let own = [found("session", EARLIER)];
    assert_eq!(for_a_moment.look(14_000, &[], &[]), own);
    for_a_moment.close_app();
    assert_eq!(for_a_moment.look(60_000, &[], &[]), own);

    // It went back, while the app was closed, to one that the keeper had seen it in before the app saw it elsewhere.
    let mut back = scene();
    back.keeper_looks(10_000, &[(&session, EARLIER)]);
    back.look(12_000, &[(&session, NAMELESS)], &[]);
    back.close_app();
    back.keeper_looks(70_000, &[(&session, EARLIER)]);
    assert_eq!(back.look(200_000, &[], &[]), own);
}

// "A dispatcher's conversation"
#[test]
fn a_conversation_the_session_left_and_another_window_goes_on_with_does_not_take_the_place_of_its_own()
 {
    for app_is_closed in [false, true] {
        for opened_before_the_end in [false, true] {
            for still_open in [false, true] {
                let mut scene = Scene::new();
                let session = session(0);
                scene.written(EARLIER, NAMED, 10_000);
                scene.look(12_000, &[(&session, EARLIER)], &[]);
                scene.written(PRESENT, NAMED, 20_000);
                scene.look(22_000, &[(&session, PRESENT)], &[]);
                if app_is_closed {
                    scene.close_app();
                }
                // `claude --resume` writes into the conversation as it opens it. The session is killed, so that nothing more
                // is written into its own.
                let elsewhere: &[&str] = if opened_before_the_end {
                    scene.written(EARLIER, NAMED, 30_000);
                    &[EARLIER]
                } else {
                    &[]
                };
                if !app_is_closed {
                    scene.look(32_000, &[(&session, PRESENT)], elsewhere);
                    scene.look(42_000, &[], elsewhere);
                }
                scene.written(EARLIER, NAMED, 50_000);

                let what = format!(
                    "app closed: {app_is_closed}, opened before the end: {opened_before_the_end}, still open: {still_open}"
                );
                if still_open {
                    let meanwhile = scene.look(72_000, &[], &[EARLIER]);
                    assert_eq!(meanwhile, [taken_meanwhile(PRESENT)], "{what}");
                }
                let afterwards = scene.look(90_000, &[], &[]);
                assert_eq!(afterwards, [found("session", PRESENT)], "{what}");
            }
        }
    }
}

// "A dispatcher's conversation"; session-workspace::US-003/AC-09
#[test]
fn a_conversation_that_is_open_elsewhere_when_the_session_is_found_ended_is_still_its_own() {
    // It went there while the app was closed; the other window opened it after the end.
    let mut scene = Scene::new();
    let session = session(0);
    scene.written(EARLIER, NAMED, 10_000);
    scene.look(12_000, &[(&session, EARLIER)], &[]);
    scene.close_app();
    scene.written(PRESENT, NAMED, 30_000);
    scene.keeper_looks(70_000, &[(&session, PRESENT)]);
    scene.written(PRESENT, NAMED, 100_000);
    let meanwhile = scene.look(200_000, &[], &[PRESENT]);
    assert_eq!(meanwhile, [taken_meanwhile(PRESENT)]);
    assert_eq!(scene.look(300_000, &[], &[]), [found("session", PRESENT)]);

    // One that bears no name is listed under the other window's.
    let scene = Scene::new();
    scene.written(NAMELESS, None, 10_000);
    scene.look(12_000, &[(&session, NAMELESS)], &[]);
    let held = (
        "session".to_string(),
        Some(NAMELESS.to_string()),
        Reason::ConversationHeld,
    );
    assert_eq!(scene.look(20_000, &[], &[NAMELESS]), [held]);
    assert_eq!(scene.look(30_000, &[], &[]), [found("session", NAMELESS)]);
}

// session-workspace::US-003/AC-04; the last failure-mode row of docs/specs/session-workspace-removal.md, a session started
// under the name of a removed one
#[test]
fn a_new_session_under_the_name_of_a_removed_one_has_none_of_its_conversations() {
    for app_is_closed in [false, true] {
        for something_is_said in [false, true] {
            let mut scene = Scene::new();
            scene.written(EARLIER, NAMED, 5_000);
            scene.look(6_000, &[(&session(0), EARLIER)], &[]);
            scene.keeper_looks(8_000, &[(&session(0), EARLIER)]);
            scene.look(10_000, &[], &[]);
            scene.remove("session");
            scene.app.record(&[session(20_000)], at(20_500));
            scene.look(22_000, &[(&session(20_000), FRESH)], &[]);
            if something_is_said {
                scene.written(FRESH, NAMED, 23_000);
                scene.look(24_000, &[(&session(20_000), FRESH)], &[]);
            }
            if app_is_closed {
                scene.close_app();
            }
            // Another window goes on with the removed one's conversation.
            scene.written(EARLIER, NAMED, 30_000);

            let own = if something_is_said {
                found("session", FRESH)
            } else {
                ("session".to_string(), None, Reason::NoConversation)
            };
            assert_eq!(
                scene.look(40_000, &[], &[]),
                [own],
                "app closed: {app_is_closed}, something said: {something_is_said}"
            );
        }
    }
}

// "A dispatcher's conversation"
#[test]
fn a_look_that_cannot_tell_the_conversation_leaves_the_recorded_one() {
    let scene = Scene::new();
    let session = session(0);
    scene.written(PRESENT, None, 10_000);
    scene.look(12_000, &[(&session, PRESENT)], &[]);
    // It is listed in one that has no transcript, as when it is started with a new conversation.
    scene.look(14_000, &[(&session, FRESH)], &[]);
    let own = [found("session", PRESENT)];
    assert_eq!(scene.look(16_000, &[], &[]), own);
    // Claude Code is not found, while the session runs and after that. Another window goes on with an earlier one.
    scene.look(20_000, &[(&session, PRESENT)], &[]);
    scene.look_without_claude_code(22_000, &[&session]);
    scene.written(EARLIER, NAMED, 30_000);
    assert_eq!(scene.look_without_claude_code(32_000, &[]), own);
    // What the keeper saw later counts also then.
    scene.written(NAMELESS, None, 40_000);
    scene.keeper_looks(42_000, &[(&session, NAMELESS)]);
    let went_to = [found("session", NAMELESS)];
    assert_eq!(scene.look_without_claude_code(44_000, &[]), went_to);

    // The transcript is deleted afterwards.
    fs::remove_file(scene.transcript(NAMELESS)).unwrap();
    let gone = (
        "session".to_string(),
        Some(NAMELESS.to_string()),
        Reason::NoTranscript,
    );
    assert_eq!(scene.look(50_000, &[], &[]), [gone]);
}

// "The workspace file": the window may refresh while an earlier refresh still reads.
#[test]
fn a_look_that_began_before_one_already_recorded_changes_nothing() {
    let scene = Scene::new();
    let session = session(0);
    scene.written(EARLIER, NAMED, 1_000);
    scene.written(PRESENT, NAMED, 11_000);
    scene.look(12_000, &[(&session, PRESENT)], &[]);
    scene.look(10_000, &[(&session, EARLIER)], &[]);
    let own = [found("session", PRESENT)];
    assert_eq!(scene.look(14_000, &[], &[]), own);

    // Nor does it bring back a session that was removed meanwhile.
    scene.remove("session");
    scene.look(13_000, &[(&session, PRESENT)], &[]);
    assert_eq!(scene.look(16_000, &[], &[]), []);
}

// docs/specs/session-workspace.md, "The workspace file" and "A dispatcher's conversation"
#[test]
fn an_entry_of_an_earlier_version_keeps_its_conversation_until_the_session_runs_again() {
    // As the app wrote it before entries had `conversationSince`, beside a record of the keeper's that is no later.
    let written_earlier = || {
        let scene = Scene::new();
        fs::create_dir_all(scene.state()).unwrap();
        fs::write(
            scene.state().join("workspace.json"),
            json!({
                "version": 1,
                "projects": [{"name": "atlas", "key": FOLDER}],
                "dispatchers": [],
                "sessions": [{"project": FOLDER, "name": "session", "folder": FOLDER, "sessionId": NAMELESS}],
            })
            .to_string(),
        )
        .unwrap();
        scene.written(NAMELESS, None, 10_000);
        scene.written(EARLIER, NAMED, 20_000);
        scene.keeper_looks(21_000, &[(&session(0), EARLIER)]);
        scene
    };
    let own = [found("session", NAMELESS)];
    assert_eq!(written_earlier().look(30_000, &[], &[]), own);

    let mut runs = written_earlier();
    runs.look(30_000, &[(&session(0), NAMELESS)], &[]);
    assert_eq!(runs.look(32_000, &[], &[]), own);
    runs.look(34_000, &[(&session(33_000), NAMELESS)], &[]);
    runs.close_app();
    runs.written(PRESENT, NAMED, 40_000);
    runs.keeper_looks(90_000, &[(&session(33_000), PRESENT)]);
    assert_eq!(runs.look(200_000, &[], &[]), [found("session", PRESENT)]);
}
