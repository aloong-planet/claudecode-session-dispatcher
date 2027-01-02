//! The workspace's sessions as the window is told about them: in the shape the window reads, the dispatchers of the
//! workspace file in its order, running or offline, each followed by its workers, with the state Claude Code lists for
//! each running one's process and the reason of each offline one, a dispatcher with its latest prompt or its folder's
//! name, a worker with its task name and, while it works or waits, its latest prompt; and after them the standalone
//! sessions, listed as dispatchers are.
//!
//! Gap: a dispatcher or worker whose process tmux does not name is shown as unlisted; tmux names one for every pane, and
//! no case covers it.

mod common;

use std::cell::RefCell;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use common::transcripts_with;
use serde_json::json;
use session_workspace::dispatcher::{Dispatcher, Kind, WorkerPane};
use session_workspace::group::group_key;
use session_workspace::group_command::SlotJudgement;
use session_workspace::hibernation::{mark_path, remove_mark};
use session_workspace::offline::Reason;
use session_workspace::restore::{GroupPlan, OfflineDispatcher, OfflineWorker, Scope};
use session_workspace::seen_record::SeenRecords;
use session_workspace::snapshot::{Group, Judged, SessionView, Sources, plan, session_views};
use session_workspace::status::Agents;
use session_workspace::task_board;
use session_workspace::transcript::Transcripts;
use session_workspace::workspace_file::{Saved, SavedDispatcher, SavedProject};

/// The conversation of `$1`, the one with a transcript.
const PROMPTED: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";
/// A conversation without a transcript.
const NO_TRANSCRIPT: &str = "7b0f2c1e-0000-4000-8000-00000000000f";

/// Shaped like the output of `claude agents --json`.
const AGENTS: &str = r#"[
  {"id":"dae87c04","cwd":"/Users/owner/code/harbor","kind":"background","startedAt":1794891452862,"sessionId":"dae87c04-080c-444e-98f5-38902e6915f9","name":"nightly","state":"blocked"},
  {"pid":37993,"cwd":"/work/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"atlas.dispatcher","status":"busy"},
  {"pid":41210,"cwd":"/wt/atlas/search-fix","kind":"interactive","startedAt":1796265190112,"sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162","name":"atlas.dispatcher-qa","status":"idle"}
]"#;

fn dispatcher(id: &str, project: &str, name: &str, folder: &str, pid: u32) -> Dispatcher {
    Dispatcher {
        kind: Kind::Dispatcher,
        id: id.into(),
        project: project.into(),
        project_key: PathBuf::from(format!("/work/{project}")),
        name: name.into(),
        folder: folder.into(),
        pid: Some(pid),
        created: 1796263449,
    }
}

/// A running standalone session, with a dispatcher's fields, started at `created`.
fn standalone(id: &str, project: &str, name: &str, pid: u32, created: u64) -> Dispatcher {
    Dispatcher {
        kind: Kind::Standalone,
        created,
        ..dispatcher(id, project, name, &format!("/work/{project}"), pid)
    }
}

/// The tmux session `id` in which the pool of the dispatcher running under `dispatcher` in `folder` opened the slot
/// `slot`.
fn worker_pane(
    id: &str,
    pid: u32,
    created: u64,
    (dispatcher, folder): (&str, &Path),
    slot: &str,
) -> WorkerPane {
    WorkerPane {
        id: id.into(),
        pid: Some(pid),
        created,
        started: created,
        dispatcher: dispatcher.into(),
        folder: folder.into(),
        slot: slot.into(),
    }
}

/// The views of the running dispatchers `running`, those of `saved` and their workers, the plugin judging with `judge`.
fn views_of(
    running: Vec<Dispatcher>,
    saved: &Saved,
    (panes, agents, transcripts, state): (&[WorkerPane], &Agents, &Transcripts, &Path),
    judge: impl FnOnce(&[Group]) -> Judged,
) -> Vec<SessionView> {
    let sources = Sources {
        panes,
        agents,
        transcripts,
        seen: &SeenRecords::new(state),
        state,
    };
    session_views(running, saved, &sources, judge)
}

/// The plugin's judge when nothing is to be judged.
fn nothing_to_judge(groups: &[Group]) -> Judged {
    panic!("asked to judge {groups:?}")
}

/// The plugin's judgement of the slot `name` of the dispatcher running under `session_name`.
fn judged(
    session_name: &str,
    name: &str,
    verdict: &str,
    session_id: Option<&str>,
    transcript: Option<bool>,
) -> SlotJudgement {
    serde_json::from_value(json!({
        "name": name, "sessionName": format!("{session_name}.{name}"), "verdict": verdict, "sessionId": session_id, "transcript": transcript,
    }))
    .unwrap()
}

/// Writes the roster of the dispatcher that runs in `folder` under `session_name`, as the plugin's server writes it.
fn write_roster(state: &Path, folder: &Path, session_name: &str, slots: serde_json::Value) {
    let groups = state.join("groups");
    fs::create_dir_all(&groups).unwrap();
    fs::write(
        groups.join(format!("{}.json", group_key(folder, session_name))),
        json!({"version": 1, "directory": folder, "dispatcher": session_name, "slots": slots})
            .to_string(),
    )
    .unwrap();
}

// session-workspace::US-002/AC-02, session-workspace::US-002/AC-18
#[test]
fn each_dispatcher_has_its_listed_state_and_its_latest_prompt_or_folder_as_title() {
    let (_root, transcripts) = transcripts_with(
        PROMPTED,
        &[
            r#"{"type":"last-prompt","leafUuid":"a1","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
            r#"{"type":"last-prompt","lastPrompt":"启动 2 个 worker","leafUuid":"u1","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
        ],
    );
    let state = tempfile::tempdir().unwrap();
    let dispatchers = vec![
        dispatcher("$1", "atlas", "dispatcher", "/work/atlas", 37993),
        dispatcher(
            "$2",
            "atlas",
            "dispatcher-qa",
            "/wt/atlas/search-fix",
            41210,
        ),
        // Claude Code does not list this one yet.
        dispatcher("$3", "notes", "dispatcher", "/work/notes", 52001),
    ];

    let views = views_of(
        dispatchers,
        &Saved::default(),
        (
            &[],
            &Agents::parse(AGENTS).unwrap(),
            &transcripts,
            state.path(),
        ),
        nothing_to_judge,
    );

    // The key that names each one's task board in board messages (docs/specs/task-board.md, "Board messages").
    let board = |folder: &str, session_name: &str| group_key(Path::new(folder), session_name);
    assert_eq!(
        serde_json::to_value(views).unwrap(),
        json!([
            {"id": "$1", "kind": "dispatcher", "dispatcherId": null, "project": "atlas", "projectKey": "/work/atlas",
             "name": "dispatcher", "folder": "/work/atlas", "created": 1796263449, "state": "busy", "waitingFor": null, "board": board("/work/atlas", "atlas.dispatcher"),
             "task": null, "title": "启动 2 个 worker", "turnEndedAt": null, "unseen": null, "offline": null, "hibernated": null},
            {"id": "$2", "kind": "dispatcher", "dispatcherId": null, "project": "atlas", "projectKey": "/work/atlas",
             "name": "dispatcher-qa", "folder": "/wt/atlas/search-fix", "created": 1796263449, "state": "idle", "waitingFor": null, "board": board("/wt/atlas/search-fix", "atlas.dispatcher-qa"),
             "task": null, "title": "search-fix", "turnEndedAt": null, "unseen": null, "offline": null, "hibernated": null},
            {"id": "$3", "kind": "dispatcher", "dispatcherId": null, "project": "notes", "projectKey": "/work/notes",
             "name": "dispatcher", "folder": "/work/notes", "created": 1796263449, "state": null, "waitingFor": null, "board": board("/work/notes", "notes.dispatcher"),
             "task": null, "title": "notes", "turnEndedAt": null, "unseen": null, "offline": null, "hibernated": null},
        ])
    );
}

/// The id, kind, dispatcher, name, state, task name, title and offline reason of each view.
fn rows(views: Vec<SessionView>) -> Vec<serde_json::Value> {
    serde_json::to_value(views)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|view| {
            json!([
                view["id"],
                view["kind"],
                view["dispatcherId"],
                view["name"],
                view["state"],
                view["task"],
                view["title"],
                view["offline"]
            ])
        })
        .collect()
}

// session-workspace::US-002/AC-01, session-workspace::US-002/AC-02, session-workspace::REQ-002/AC-01,
// session-workspace::REQ-002/AC-02
#[test]
fn each_dispatcher_is_followed_by_the_workers_its_pool_opened_in_the_app_server() {
    let state = tempfile::tempdir().unwrap();
    let folder_dir = tempfile::tempdir().unwrap();
    let folder = fs::canonicalize(folder_dir.path()).unwrap();
    let folder_text = folder.to_str().unwrap();
    let (_root, transcripts) = transcripts_with(
        PROMPTED,
        &[
            r#"{"type":"last-prompt","lastPrompt":"跑一遍回归","leafUuid":"u1","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
        ],
    );
    // Two dispatchers in one folder, each with a worker-01 of its own; worker-03's session has ended.
    write_roster(
        state.path(),
        &folder,
        "atlas.dispatcher",
        json!([
            {"name": "worker-01", "origin": "opened", "pid": 50001, "model": "opus", "effort": "auto", "permissionMode": "auto", "task": "修复登录"},
            {"name": "worker-02", "origin": "opened", "pid": 50002},
            {"name": "worker-03", "origin": "opened", "pid": 59999, "task": "已结束"}
        ]),
    );
    write_roster(
        state.path(),
        &folder,
        "atlas.dispatcher-qa",
        json!([{"name": "worker-01", "origin": "opened", "pid": 50003}]),
    );
    let agents = Agents::parse(&format!(
        r#"[
          {{"pid":37993,"cwd":"{folder_text}","kind":"interactive","sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"atlas.dispatcher","status":"idle"}},
          {{"pid":50001,"cwd":"{folder_text}","kind":"interactive","sessionId":"0b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.dispatcher.worker-01","status":"busy"}},
          {{"pid":50002,"cwd":"{folder_text}","kind":"interactive","sessionId":"2b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.dispatcher.worker-02","status":"idle"}},
          {{"pid":50003,"cwd":"{folder_text}","kind":"interactive","sessionId":"{PROMPTED}","name":"atlas.dispatcher-qa.worker-01","status":"waiting","waitingFor":"permission prompt"}},
          {{"pid":50006,"cwd":"{folder_text}","kind":"interactive","sessionId":"6b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.dispatcher-qa.worker-02","status":"waiting","waitingFor":"permission prompt"}}
        ]"#
    ))
    .unwrap();
    // Out of the roster's order. worker-04 and worker-05 are still starting: the roster does not have them yet, and
    // Claude Code does not list them; worker-02 of dispatcher-qa waits on a prompt before the roster has it.
    // worker-06 was opened by the pool of an ended dispatcher of the same session name in another folder.
    let (lead, qa) = (
        ("atlas.dispatcher", &*folder),
        ("atlas.dispatcher-qa", &*folder),
    );
    let elsewhere = folder.join("elsewhere");
    let panes = [
        worker_pane("$8", 50004, 1796263600, lead, "worker-04"),
        // Its pool has replaced the session in it since; the tmux session keeps its place.
        WorkerPane {
            started: 1796263700,
            ..worker_pane("$11", 50005, 1796263550, lead, "worker-05")
        },
        worker_pane("$6", 50002, 1796263500, lead, "worker-02"),
        worker_pane("$5", 50001, 1796263500, lead, "worker-01"),
        worker_pane("$7", 50003, 1796263500, qa, "worker-01"),
        worker_pane("$10", 50006, 1796263500, qa, "worker-02"),
        worker_pane(
            "$12",
            50007,
            1796263500,
            ("notes.dispatcher", &*folder),
            "worker-01",
        ),
        worker_pane(
            "$13",
            50008,
            1796263500,
            ("atlas.dispatcher", &*elsewhere),
            "worker-06",
        ),
    ];
    // The app knows a dispatcher's folder as it was given; on macOS a temporary folder's path holds a symbolic link.
    let given = folder_dir.path().to_str().unwrap();
    assert_ne!(Path::new(given), folder);
    let dispatchers = vec![
        dispatcher("$1", "atlas", "dispatcher", given, 37993),
        dispatcher("$2", "atlas", "dispatcher-qa", given, 41210),
    ];

    let views = views_of(
        dispatchers,
        &Saved::default(),
        (&panes, &agents, &transcripts, state.path()),
        |groups| {
            assert_eq!(groups, [(folder.clone(), "atlas.dispatcher".to_string())]);
            Judged::from([(
                groups[0].clone(),
                vec![judged(
                    "atlas.dispatcher",
                    "worker-03",
                    "restore",
                    Some(PROMPTED),
                    Some(true),
                )],
            )])
        },
    );

    let told = serde_json::to_value(&views).unwrap();
    let started: Vec<_> = told
        .as_array()
        .unwrap()
        .iter()
        .filter(|view| view["id"] == "$8" || view["id"] == "$11")
        .map(|view| (view["id"].as_str().unwrap(), view["created"].as_u64()))
        .collect();
    assert_eq!(
        started,
        [("$11", Some(1796263700)), ("$8", Some(1796263600))]
    );

    let folder_name = folder.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        rows(views),
        [
            json!([
                "$1",
                "dispatcher",
                null,
                "dispatcher",
                "idle",
                null,
                folder_name,
                null
            ]),
            json!([
                "$5",
                "worker",
                "$1",
                "worker-01",
                "busy",
                "修复登录",
                null,
                null
            ]),
            json!(["$6", "worker", "$1", "worker-02", "idle", null, null, null]),
            json!(["offline\u{1f}/work/atlas\u{1f}dispatcher\u{1f}worker-03", "worker", "$1", "worker-03", null, "已结束", null, {"code": "restorable"}]),
            json!(["$11", "worker", "$1", "worker-05", null, null, null, null]),
            json!(["$8", "worker", "$1", "worker-04", null, null, null, null]),
            json!([
                "$2",
                "dispatcher",
                null,
                "dispatcher-qa",
                null,
                null,
                folder_name,
                null
            ]),
            json!([
                "$7",
                "worker",
                "$2",
                "worker-01",
                "waiting",
                null,
                "跑一遍回归",
                null
            ]),
            json!([
                "$10",
                "worker",
                "$2",
                "worker-02",
                "waiting",
                null,
                null,
                null
            ]),
        ]
    );
}

// docs/specs/session-workspace.md, "Session state"
#[test]
fn a_waiting_dispatcher_worker_or_standalone_session_has_what_claude_code_says_it_waits_for() {
    let folder = Path::new("/work/atlas");
    let state = tempfile::tempdir().unwrap();
    let (_root, transcripts) = transcripts_with(PROMPTED, &[]);
    let agents = json!([
        {"pid": 37993, "kind": "interactive", "sessionId": PROMPTED, "status": "waiting", "waitingFor": "input needed"},
        {"pid": 50001, "kind": "interactive", "sessionId": NO_TRANSCRIPT, "status": "waiting", "waitingFor": "permission prompt"},
        {"pid": 50002, "kind": "interactive", "sessionId": NO_TRANSCRIPT, "status": "waiting"},
        {"pid": 60000, "kind": "interactive", "sessionId": NO_TRANSCRIPT, "status": "waiting", "waitingFor": "dialog open"},
    ]);
    let pane = |id, pid, slot| worker_pane(id, pid, 1796263500, ("atlas.dispatcher", folder), slot);

    let views = views_of(
        vec![
            dispatcher("$1", "atlas", "dispatcher", "/work/atlas", 37993),
            standalone("$9", "atlas", "chat", 60000, 1796263600),
        ],
        &Saved::default(),
        (
            &[
                pane("$5", 50001, "worker-01"),
                pane("$6", 50002, "worker-02"),
            ],
            &Agents::parse(&agents.to_string()).unwrap(),
            &transcripts,
            state.path(),
        ),
        nothing_to_judge,
    );

    let waiting_for: Vec<serde_json::Value> = serde_json::to_value(views)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|view| json!([view["name"], view["waitingFor"]]))
        .collect();
    assert_eq!(
        waiting_for,
        [
            json!(["dispatcher", "input needed"]),
            json!(["worker-01", "permission prompt"]),
            json!(["worker-02", null]),
            json!(["chat", "dialog open"]),
        ]
    );
}

// session-workspace::US-002/AC-10, session-workspace::US-002/AC-18
#[test]
fn a_worker_has_the_end_of_its_last_turn_while_idle_and_its_latest_prompt_while_busy_or_waiting() {
    let folder = Path::new("/work/atlas");
    let state = tempfile::tempdir().unwrap();
    let (_root, transcripts) = transcripts_with(
        PROMPTED,
        &[
            r#"{"type":"last-prompt","lastPrompt":"跑一遍回归","leafUuid":"u1","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
        ],
    );
    fs::create_dir(state.path().join("activity")).unwrap();
    fs::write(
        state.path().join("activity").join(format!("{PROMPTED}.json")),
        json!({"version": 1, "sessionId": PROMPTED, "writtenAt": "2026-12-30T09:01:00.000Z", "turnRunning": false, "worked": true,
               "progressAt": "2026-12-30T09:00:05.000Z", "lastTurnEndedAt": "2026-12-30T09:00:05.000Z"})
        .to_string(),
    )
    .unwrap();

    for (status, title, turn_ended_at) in [
        ("idle", json!(null), json!("2026-12-30T09:00:05.000Z")),
        ("busy", json!("跑一遍回归"), json!(null)),
        ("waiting", json!("跑一遍回归"), json!(null)),
    ] {
        let agents = json!([{"pid": 50001, "kind": "interactive", "sessionId": PROMPTED, "name": "atlas.dispatcher.worker-01", "status": status}]);
        let views = views_of(
            vec![dispatcher(
                "$1",
                "atlas",
                "dispatcher",
                "/work/atlas",
                37993,
            )],
            &Saved::default(),
            (
                &[worker_pane(
                    "$5",
                    50001,
                    1796263500,
                    ("atlas.dispatcher", folder),
                    "worker-01",
                )],
                &Agents::parse(&agents.to_string()).unwrap(),
                &transcripts,
                state.path(),
            ),
            nothing_to_judge,
        );

        let views = serde_json::to_value(views).unwrap();
        let worker = &views[1];
        // A worker's task is on its dispatcher's board.
        assert_eq!(worker["board"], views[0]["board"]);
        assert_eq!(
            [&worker["state"], &worker["title"], &worker["turnEndedAt"]],
            [&json!(status), &title, &turn_ended_at]
        );
    }
}

// session-workspace::REQ-002/AC-01, session-workspace::US-002/AC-03, session-workspace::US-003/AC-08
#[test]
fn a_slot_whose_session_ended_is_offline_and_not_shown_with_the_session_that_took_its_process_id() {
    let state = tempfile::tempdir().unwrap();
    let folder_dir = tempfile::tempdir().unwrap();
    let folder = fs::canonicalize(folder_dir.path()).unwrap();
    let folder_text = folder.to_str().unwrap();
    // d1's worker-01 has ended; the roster still records its process 50001, which d2's worker-07 now has.
    write_roster(
        state.path(),
        &folder,
        "atlas.d1",
        json!([{"name": "worker-01", "origin": "opened", "pid": 50001, "task": "fix login"}]),
    );
    write_roster(
        state.path(),
        &folder,
        "atlas.d2",
        json!([{"name": "worker-07", "origin": "opened", "pid": 50001, "task": "release notes"}]),
    );
    let agents = Agents::parse(&format!(
        r#"[{{"pid":50001,"cwd":"{folder_text}","kind":"interactive","sessionId":"0b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.d2.worker-07","status":"busy"}}]"#
    ))
    .unwrap();
    let (_root, transcripts) = transcripts_with(PROMPTED, &[]);

    let views = views_of(
        vec![
            dispatcher("$1", "atlas", "d1", folder_text, 37993),
            dispatcher("$2", "atlas", "d2", folder_text, 41210),
        ],
        &Saved::default(),
        (
            &[worker_pane(
                "$9",
                50001,
                1796263500,
                ("atlas.d2", &folder),
                "worker-07",
            )],
            &agents,
            &transcripts,
            state.path(),
        ),
        |groups| {
            Judged::from([(
                groups[0].clone(),
                vec![judged(
                    "atlas.d1",
                    "worker-01",
                    "no work",
                    Some(PROMPTED),
                    None,
                )],
            )])
        },
    );

    let folder_name = folder.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        rows(views),
        [
            json!([
                "$1",
                "dispatcher",
                null,
                "d1",
                null,
                null,
                folder_name,
                null
            ]),
            json!(["offline\u{1f}/work/atlas\u{1f}d1\u{1f}worker-01", "worker", "$1", "worker-01", null, "fix login", null, {"code": "emptySlot"}]),
            json!([
                "$2",
                "dispatcher",
                null,
                "d2",
                null,
                null,
                folder_name,
                null
            ]),
            json!([
                "$9",
                "worker",
                "$2",
                "worker-07",
                "busy",
                "release notes",
                null,
                null
            ]),
        ]
    );
}

#[test]
fn a_roster_that_names_another_dispatcher_gives_its_workers_no_task_names() {
    let state = tempfile::tempdir().unwrap();
    let folder_dir = tempfile::tempdir().unwrap();
    let folder = fs::canonicalize(folder_dir.path()).unwrap();
    let groups = state.path().join("groups");
    fs::create_dir_all(&groups).unwrap();
    fs::write(
        groups.join(format!("{}.json", group_key(&folder, "atlas.dispatcher"))),
        json!({"version": 1, "directory": folder, "dispatcher": "atlas.lead", "slots": [{"name": "worker-01", "origin": "opened", "task": "修复登录"}]}).to_string(),
    )
    .unwrap();
    let (_root, transcripts) = transcripts_with(PROMPTED, &[]);

    let views = views_of(
        vec![dispatcher(
            "$1",
            "atlas",
            "dispatcher",
            folder.to_str().unwrap(),
            37993,
        )],
        &Saved::default(),
        (
            &[worker_pane(
                "$5",
                50001,
                1796263500,
                ("atlas.dispatcher", &folder),
                "worker-01",
            )],
            &Agents::parse("[]").unwrap(),
            &transcripts,
            state.path(),
        ),
        nothing_to_judge,
    );

    assert_eq!(
        rows(views)[1],
        json!(["$5", "worker", "$1", "worker-01", null, null, null, null])
    );
}

/// The conversation the workspace file recorded for the offline dispatcher qa in `listed_from_a_workspace_file`.
const WORKED: &str = "11111111-1111-4111-8111-111111111111";
/// The conversation the workspace file recorded for the offline dispatcher scribe, which has no transcript.
const GONE: &str = "44444444-4444-4444-8444-444444444444";
/// The conversation the workspace file recorded for the offline dispatcher review.
const REVIEWED: &str = "55555555-5555-4555-8555-555555555555";
/// The conversation the workspace file recorded for the offline standalone session memo.
const MEMO: &str = "66666666-6666-4666-8666-666666666666";
/// The conversation the workspace file recorded for the offline standalone session lost, which has no transcript.
const LOST: &str = "77777777-7777-4777-8777-777777777777";

/// The sessions listed from a workspace file of the projects atlas, whose dispatchers ran in /work/atlas_app.v2, and
/// notes: atlas's offline qa, whose worker-01 still runs, with its ended worker-02; atlas's running dispatcher with its
/// ended worker-01; notes's offline lead, scribe and review, and its running draft, which the file does not hold. And
/// the standalone sessions: atlas's offline scratch, without a conversation, and its offline taken, whose session name a
/// live session answers to; notes's running chat, its offline memo and lost, and its running extra and early, which the
/// file does not hold. With the groups the plugin was asked to judge.
fn listed_from_a_workspace_file() -> (Vec<SessionView>, Vec<Group>) {
    const WORKER: &str = "33333333-3333-4333-8333-333333333333";
    let state = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    // The dispatchers ran in /work/atlas_app.v2, which no longer exists; Claude Code kept their transcripts in the
    // folder named after it.
    let atlas = Path::new("/work/atlas_app.v2");
    let notes = Path::new("/work/notes");
    let write = |folder: &str, session: &str, records: serde_json::Value| {
        fs::create_dir_all(root.path().join(folder)).unwrap();
        let text: String = records
            .as_array()
            .unwrap()
            .iter()
            .map(|record| format!("{record}\n"))
            .collect();
        fs::write(
            root.path().join(folder).join(format!("{session}.jsonl")),
            text,
        )
        .unwrap();
    };
    write(
        "-work-atlas-app-v2",
        WORKED,
        json!([
            {"type": "custom-title", "customTitle": "atlas.qa", "sessionId": WORKED},
            {"type": "agent-name", "agentName": "atlas.qa", "sessionId": WORKED},
            {"type": "last-prompt", "lastPrompt": "整理发布说明", "leafUuid": "u1", "sessionId": WORKED},
        ]),
    );
    // The transcript of review's conversation is in another folder than its own and bears no name.
    write(
        "-elsewhere",
        REVIEWED,
        json!([{"type": "last-prompt", "lastPrompt": "复查发布", "leafUuid": "u3", "sessionId": REVIEWED}]),
    );
    write(
        "-elsewhere",
        MEMO,
        json!([{"type": "last-prompt", "lastPrompt": "记要点", "leafUuid": "u4", "sessionId": MEMO}]),
    );
    // The conversation of the dispatcher's ended worker-01.
    write(
        "-work-atlas-app-v2",
        WORKER,
        json!([
            {"type": "custom-title", "customTitle": "atlas.dispatcher.worker-01", "sessionId": WORKER},
            {"type": "last-prompt", "lastPrompt": "修复登录", "leafUuid": "u2", "sessionId": WORKER},
        ]),
    );
    let transcripts = Transcripts::new(root.path().to_path_buf());
    let saved = Saved {
        projects: vec![
            SavedProject {
                name: "atlas".into(),
                key: "/work/atlas".into(),
            },
            SavedProject {
                name: "notes".into(),
                key: "/work/notes".into(),
            },
        ],
        dispatchers: vec![
            SavedDispatcher {
                project: "/work/atlas".into(),
                name: "qa".into(),
                folder: atlas.into(),
                session_id: Some(WORKED.into()),
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/atlas".into(),
                name: "dispatcher".into(),
                folder: atlas.into(),
                session_id: None,
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "lead".into(),
                folder: notes.into(),
                session_id: None,
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "scribe".into(),
                folder: notes.into(),
                session_id: Some(GONE.into()),
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "review".into(),
                folder: notes.into(),
                session_id: Some(REVIEWED.into()),
                conversation_since: None,
                background: None,
            },
        ],
        sessions: vec![
            SavedDispatcher {
                project: "/work/atlas".into(),
                name: "scratch".into(),
                folder: atlas.into(),
                session_id: None,
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "chat".into(),
                folder: notes.into(),
                session_id: None,
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "memo".into(),
                folder: notes.into(),
                session_id: Some(MEMO.into()),
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/notes".into(),
                name: "lost".into(),
                folder: notes.into(),
                session_id: Some(LOST.into()),
                conversation_since: None,
                background: None,
            },
            SavedDispatcher {
                project: "/work/atlas".into(),
                name: "taken".into(),
                folder: atlas.into(),
                session_id: Some(MEMO.into()),
                conversation_since: None,
                background: None,
            },
        ],
    };
    write_roster(
        state.path(),
        atlas,
        "atlas.qa",
        json!([
            {"name": "worker-01", "origin": "opened"},
            {"name": "worker-02", "origin": "opened", "task": "写测试"},
        ]),
    );
    write_roster(
        state.path(),
        atlas,
        "atlas.dispatcher",
        json!([{"name": "worker-01", "origin": "opened"}]),
    );
    let agents = Agents::parse(
        r#"[{"pid":37993,"cwd":"/work/atlas_app.v2","kind":"interactive","sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"atlas.dispatcher","status":"idle"},
            {"pid":50003,"cwd":"/work/atlas_app.v2","kind":"interactive","sessionId":"5b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.qa.worker-01","status":"busy"},
            {"pid":61000,"cwd":"/Users/owner/elsewhere","kind":"interactive","sessionId":"8c7d6e5f-4a3b-4c2d-9e1f-0a9b8c7d6e5f","name":"atlas.taken","status":"idle"},
            {"pid":60000,"cwd":"/work/notes","kind":"interactive","sessionId":"1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9","name":"notes.chat","status":"busy"}]"#,
    )
    .unwrap();
    // qa has ended, but its worker-01 still runs.
    let panes = [worker_pane(
        "$7",
        50003,
        1796263500,
        ("atlas.qa", atlas),
        "worker-01",
    )];
    let asked = RefCell::new(Vec::new());
    let mut lead = dispatcher("$1", "atlas", "dispatcher", "/work/atlas_app.v2", 37993);
    lead.project_key = "/work/atlas".into();
    // Running, though the workspace file does not hold it.
    let unsaved = dispatcher("$9", "notes", "draft", "/work/notes", 52001);

    // Standalone sessions: one the file holds, and two it does not, the later one listed first by tmux.
    let chat = standalone("$10", "notes", "chat", 60000, 1796263600);
    let extra = standalone("$12", "notes", "extra", 60002, 1796263800);
    let early = standalone("$11", "notes", "early", 60001, 1796263700);

    let views = views_of(
        vec![extra, unsaved, chat, lead, early],
        &saved,
        (&panes, &agents, &transcripts, state.path()),
        |groups| {
            asked.borrow_mut().extend_from_slice(groups);
            Judged::from([
                (
                    (atlas.to_path_buf(), "atlas.qa".to_string()),
                    vec![judged(
                        "atlas.qa",
                        "worker-02",
                        "restore",
                        Some(WORKER),
                        Some(true),
                    )],
                ),
                (
                    (atlas.to_path_buf(), "atlas.dispatcher".to_string()),
                    vec![judged(
                        "atlas.dispatcher",
                        "worker-01",
                        "restore",
                        Some(WORKER),
                        Some(true),
                    )],
                ),
            ])
        },
    );
    (views, asked.into_inner())
}

// session-workspace::US-002/AC-01, session-workspace::US-002/AC-02, session-workspace::US-003/AC-08,
// session-workspace::US-003/AC-09; docs/specs/session-workspace.md, "A dispatcher's conversation";
// session-workspace::US-006/AC-06, session-workspace::US-006/AC-07
#[test]
fn the_sessions_of_the_workspace_file_are_listed_in_its_order_running_or_offline_the_dispatchers_with_their_slots_before_the_standalone_sessions()
 {
    let (views, asked) = listed_from_a_workspace_file();

    let atlas = Path::new("/work/atlas_app.v2");
    assert_eq!(
        asked,
        [
            (atlas.to_path_buf(), "atlas.qa".to_string()),
            (atlas.to_path_buf(), "atlas.dispatcher".to_string())
        ]
    );
    let qa = "offline\u{1f}/work/atlas\u{1f}qa";
    assert_eq!(
        rows(views),
        [
            json!([qa, "dispatcher", null, "qa", null, null, "整理发布说明", {"code": "restorable"}]),
            json!(["$7", "worker", qa, "worker-01", "busy", null, null, null]),
            json!([format!("{qa}\u{1f}worker-02"), "worker", qa, "worker-02", null, "写测试", null, {"code": "restorable"}]),
            json!([
                "$1",
                "dispatcher",
                null,
                "dispatcher",
                "idle",
                null,
                "atlas_app.v2",
                null
            ]),
            json!(["offline\u{1f}/work/atlas\u{1f}dispatcher\u{1f}worker-01", "worker", "$1", "worker-01", null, null, null, {"code": "restorable"}]),
            json!(["offline\u{1f}/work/notes\u{1f}lead", "dispatcher", null, "lead", null, null, "notes", {"code": "noConversation"}]),
            json!(["offline\u{1f}/work/notes\u{1f}scribe", "dispatcher", null, "scribe", null, null, "notes", {"code": "noTranscript"}]),
            json!(["offline\u{1f}/work/notes\u{1f}review", "dispatcher", null, "review", null, null, "复查发布", {"code": "restorable"}]),
            json!(["$9", "dispatcher", null, "draft", null, null, "notes", null]),
            json!(["offline\u{1f}/work/atlas\u{1f}scratch", "standalone", null, "scratch", null, null, "atlas_app.v2", {"code": "noConversation"}]),
            json!([
                "$10",
                "standalone",
                null,
                "chat",
                "busy",
                null,
                "notes",
                null
            ]),
            json!(["offline\u{1f}/work/notes\u{1f}memo", "standalone", null, "memo", null, null, "记要点", {"code": "restorable"}]),
            json!(["offline\u{1f}/work/notes\u{1f}lost", "standalone", null, "lost", null, null, "notes", {"code": "noTranscript"}]),
            json!(["offline\u{1f}/work/atlas\u{1f}taken", "standalone", null, "taken", null, null, "记要点", {"code": "nameTaken", "sessionName": "atlas.taken"}]),
            json!([
                "$11",
                "standalone",
                null,
                "early",
                null,
                null,
                "notes",
                null
            ]),
            json!([
                "$12",
                "standalone",
                null,
                "extra",
                null,
                null,
                "notes",
                null
            ]),
        ]
    );
}

/// What a restore sets out from in the workspace `listed_from_a_workspace_file` lists, each part under its name: the
/// groups with an offline session and the offline standalone sessions, each under its project's name.
struct Planned {
    qa: GroupPlan,
    /// A running dispatcher's group, for its ended worker.
    dispatcher: GroupPlan,
    lead: GroupPlan,
    scribe: GroupPlan,
    review: GroupPlan,
    scratch: OfflineDispatcher,
    memo: OfflineDispatcher,
    lost: OfflineDispatcher,
    taken: OfflineDispatcher,
}

fn planned_parts() -> Planned {
    let atlas = PathBuf::from("/work/atlas_app.v2");
    let offline =
        |project: &str, key: &str, name: &str, folder: &str, conversation: Option<&str>, reason| {
            OfflineDispatcher {
                id: format!("offline\u{1f}{key}\u{1f}{name}"),
                project: project.to_string(),
                key: key.into(),
                name: name.to_string(),
                folder: folder.into(),
                conversation: conversation.map(str::to_string),
                reason,
                hibernated: false,
            }
        };
    let worker = |id: &str, slot: &str| OfflineWorker {
        id: id.to_string(),
        slot: slot.to_string(),
        reason: Reason::Restorable,
    };
    let notes_group = |name: &str, conversation: Option<&str>, reason| GroupPlan {
        folder: "/work/notes".into(),
        session_name: format!("notes.{name}"),
        dispatcher: Some(offline(
            "notes",
            "/work/notes",
            name,
            "/work/notes",
            conversation,
            reason,
        )),
        workers: vec![],
    };
    Planned {
        qa: GroupPlan {
            folder: atlas.clone(),
            session_name: "atlas.qa".into(),
            dispatcher: Some(offline(
                "atlas",
                "/work/atlas",
                "qa",
                "/work/atlas_app.v2",
                Some(WORKED),
                Reason::Restorable,
            )),
            workers: vec![worker(
                "offline\u{1f}/work/atlas\u{1f}qa\u{1f}worker-02",
                "worker-02",
            )],
        },
        dispatcher: GroupPlan {
            folder: atlas,
            session_name: "atlas.dispatcher".into(),
            dispatcher: None,
            workers: vec![worker(
                "offline\u{1f}/work/atlas\u{1f}dispatcher\u{1f}worker-01",
                "worker-01",
            )],
        },
        lead: notes_group("lead", None, Reason::NoConversation),
        scribe: notes_group("scribe", Some(GONE), Reason::NoTranscript),
        review: notes_group("review", Some(REVIEWED), Reason::Restorable),
        scratch: offline(
            "atlas",
            "/work/atlas",
            "scratch",
            "/work/atlas_app.v2",
            None,
            Reason::NoConversation,
        ),
        memo: offline(
            "notes",
            "/work/notes",
            "memo",
            "/work/notes",
            Some(MEMO),
            Reason::Restorable,
        ),
        lost: offline(
            "notes",
            "/work/notes",
            "lost",
            "/work/notes",
            Some(LOST),
            Reason::NoTranscript,
        ),
        taken: offline(
            "atlas",
            "/work/atlas",
            "taken",
            "/work/atlas_app.v2",
            Some(MEMO),
            Reason::NameTaken {
                session_name: "atlas.taken".into(),
            },
        ),
    }
}

// docs/specs/session-workspace.md, "A dispatcher's roster"
// session-workspace::US-003/AC-03, session-workspace::US-003/AC-11, session-workspace::REQ-001/AC-03,
// session-workspace::US-006/AC-07
#[test]
fn a_projects_restore_sets_out_from_each_of_its_groups_with_an_offline_session_and_its_offline_standalone_sessions_and_from_nothing_of_another_project()
 {
    let (views, _) = listed_from_a_workspace_file();
    let parts = planned_parts();

    for (key, groups, standalone) in [
        (
            "/work/atlas",
            vec![parts.qa.clone(), parts.dispatcher.clone()],
            vec![parts.scratch.clone(), parts.taken.clone()],
        ),
        (
            "/work/notes",
            vec![
                parts.lead.clone(),
                parts.scribe.clone(),
                parts.review.clone(),
            ],
            vec![parts.memo.clone(), parts.lost.clone()],
        ),
    ] {
        let planned = plan(&views, &Scope::Project { key: key.into() });

        assert_eq!(planned.groups, groups, "{key}");
        assert_eq!(planned.standalone, standalone, "{key}");
    }
}

// session-workspace::US-003/AC-03, session-workspace::US-003/AC-11
#[test]
fn a_pools_or_a_standalone_sessions_restore_sets_out_from_that_pool_or_session_alone_by_its_project_and_name()
 {
    let (views, _) = listed_from_a_workspace_file();
    let parts = planned_parts();
    let pool = |key: &str, name: &str| Scope::Pool {
        key: key.into(),
        name: name.into(),
    };
    let standalone = |key: &str, name: &str| Scope::Standalone {
        key: key.into(),
        name: name.into(),
    };

    for (what, scope, groups, sessions) in [
        (
            "an offline dispatcher's pool",
            pool("/work/atlas", "qa"),
            vec![parts.qa.clone()],
            vec![],
        ),
        (
            "a running dispatcher's pool, for its ended worker",
            pool("/work/atlas", "dispatcher"),
            vec![parts.dispatcher.clone()],
            vec![],
        ),
        (
            "a standalone session",
            standalone("/work/notes", "memo"),
            vec![],
            vec![parts.memo.clone()],
        ),
        (
            "a pool named as one of another project",
            pool("/work/notes", "qa"),
            vec![],
            vec![],
        ),
        (
            "a standalone session named as one of another project",
            standalone("/work/atlas", "memo"),
            vec![],
            vec![],
        ),
        (
            "a pool named as a standalone session",
            pool("/work/notes", "memo"),
            vec![],
            vec![],
        ),
        (
            "a standalone session named as a pool",
            standalone("/work/atlas", "qa"),
            vec![],
            vec![],
        ),
    ] {
        let planned = plan(&views, &scope);

        assert_eq!(planned.groups, groups, "{what}");
        assert_eq!(planned.standalone, sessions, "{what}");
    }
}

#[test]
fn the_key_of_a_dispatcher_roster_is_the_one_the_plugin_computes() {
    // sha256("/pools/fixture/project\natlas.dispatcher-qa") starts with c2af200679e99ac0; computed with
    // `printf '%s\n%s' … | shasum -a 256`, as the plugin's test of the same key is.
    assert_eq!(
        group_key(Path::new("/pools/fixture/project"), "atlas.dispatcher-qa"),
        "c2af200679e99ac0"
    );
}

/// Writes the hibernation mark of the session named `session_name` in `folder`, as the keeper writes it.
fn write_mark(state: &Path, folder: &Path, session_name: &str, after_hours: u32) {
    let path = mark_path(state, folder, session_name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(
        path,
        json!({"version": 1, "name": session_name, "folder": folder, "hibernatedAt": "2026-12-13T11:00:00.000Z", "afterHours": after_hours})
            .to_string(),
    )
    .unwrap();
}

/// A workspace of the project atlas with hibernated sessions beside others: the offline dispatcher lead, hibernated
/// without a conversation, with its hibernated worker w1 and w3 and its worker w2 that ended otherwise; the offline
/// dispatcher rest, hibernated, whose only worker is hibernated; the offline dispatcher solo, whose mark is not in its
/// form; the running dispatcher qa, whose mark the keeper has not removed yet; the hibernated standalone session notes,
/// which has a conversation; and the standalone session scratch, which ended otherwise.
fn hibernated_workspace() -> (tempfile::TempDir, tempfile::TempDir, Vec<SessionView>) {
    let state = tempfile::tempdir().unwrap();
    let atlas = Path::new("/work/atlas");
    let (root, transcripts) = transcripts_with(
        PROMPTED,
        &[
            r#"{"type":"user","message":{"role":"user","content":"记要点"},"timestamp":"2026-12-13T09:00:00.000Z","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
            r#"{"type":"last-prompt","lastPrompt":"记要点","leafUuid":"u1","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}"#,
        ],
    );
    let held = |name: &str, session_id: Option<&str>| SavedDispatcher {
        project: atlas.into(),
        name: name.into(),
        folder: atlas.into(),
        session_id: session_id.map(str::to_string),
        conversation_since: None,
        background: None,
    };
    let saved = Saved {
        projects: vec![SavedProject {
            name: "atlas".into(),
            key: atlas.into(),
        }],
        dispatchers: vec![
            held("lead", None),
            held("rest", Some(PROMPTED)),
            held("solo", Some(PROMPTED)),
            held("qa", None),
            held("taken", Some(PROMPTED)),
            held("gone", Some(NO_TRANSCRIPT)),
        ],
        sessions: vec![
            held("notes", Some(PROMPTED)),
            held("scratch", Some(PROMPTED)),
        ],
    };
    write_roster(
        state.path(),
        atlas,
        "atlas.lead",
        json!([{"name": "w1", "origin": "opened"}, {"name": "w2", "origin": "opened"}, {"name": "w3", "origin": "opened"}]),
    );
    write_roster(
        state.path(),
        atlas,
        "atlas.rest",
        json!([{"name": "w1", "origin": "opened"}]),
    );
    write_roster(
        state.path(),
        atlas,
        "atlas.taken",
        json!([{"name": "w1", "origin": "opened"}]),
    );
    write_roster(
        state.path(),
        atlas,
        "atlas.gone",
        json!([{"name": "w1", "origin": "opened"}]),
    );
    write_mark(state.path(), atlas, "atlas.lead", 2);
    // gone's conversation has no transcript: it is started with a new one, so its ordinary worker is brought back.
    write_mark(state.path(), atlas, "atlas.gone", 4);
    // A live session answers to taken's name, so it cannot be started, and its ordinary worker waits for it.
    write_mark(state.path(), atlas, "atlas.taken", 2);
    write_mark(state.path(), atlas, "atlas.lead.w1", 2);
    write_mark(state.path(), atlas, "atlas.lead.w3", 4);
    write_mark(state.path(), atlas, "atlas.rest", 1);
    write_mark(state.path(), atlas, "atlas.rest.w1", 1);
    write_mark(state.path(), atlas, "atlas.qa", 1);
    write_mark(state.path(), atlas, "atlas.notes", 8);
    // solo's mark names another session.
    let solo = mark_path(state.path(), atlas, "atlas.solo");
    fs::write(
        &solo,
        json!({"version": 1, "name": "atlas.other", "folder": atlas, "hibernatedAt": "2026-12-13T11:00:00.000Z", "afterHours": 1}).to_string(),
    )
    .unwrap();
    let mut qa = dispatcher("$1", "atlas", "qa", "/work/atlas", 37993);
    qa.project_key = atlas.into();
    let restore = |session_name: &str, name: &str| {
        judged(session_name, name, "restore", Some(PROMPTED), Some(true))
    };
    let views = views_of(
        vec![qa],
        &saved,
        (
            &[],
            &Agents::parse(r#"[{"pid":61000,"cwd":"/elsewhere","kind":"interactive","sessionId":"7b0f2c1e-0000-4000-8000-000000000000","name":"atlas.taken","status":"idle"}]"#).unwrap(),
            &transcripts,
            state.path(),
        ),
        |_| {
            Judged::from([
                (
                    (atlas.to_path_buf(), "atlas.lead".to_string()),
                    vec![
                        restore("atlas.lead", "w1"),
                        restore("atlas.lead", "w2"),
                        restore("atlas.lead", "w3"),
                    ],
                ),
                (
                    (atlas.to_path_buf(), "atlas.rest".to_string()),
                    vec![restore("atlas.rest", "w1")],
                ),
                (
                    (atlas.to_path_buf(), "atlas.taken".to_string()),
                    vec![restore("atlas.taken", "w1")],
                ),
                (
                    (atlas.to_path_buf(), "atlas.gone".to_string()),
                    vec![restore("atlas.gone", "w1")],
                ),
            ])
        },
    );
    (state, root, views)
}

// session-workspace::US-003/AC-08; "A dispatcher's roster" and "Hibernation mark", whose names come from the folder with
// its symbolic links resolved
#[test]
fn a_dispatcher_started_through_a_link_has_its_workers_mark_and_board_also_once_its_folder_is_gone()
{
    let places = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(places.path()).unwrap();
    let (folder, given) = (root.join("volume/atlas"), root.join("code/atlas"));
    fs::create_dir_all(&folder).unwrap();
    symlink(root.join("volume"), root.join("code")).unwrap();
    let state = root.join("state");
    write_roster(
        &state,
        &folder,
        "atlas.dispatcher",
        json!([{"name": "worker-01", "origin": "opened"}, {"name": "worker-02", "origin": "opened"}]),
    );
    write_mark(&state, &folder, "atlas.dispatcher", 2);
    write_mark(&state, &folder, "atlas.dispatcher.worker-02", 4);
    // No board: it can be read only as far as that it cannot be.
    let key = group_key(&folder, "atlas.dispatcher");
    let board = state.join(format!("group-boards/{key}.sqlite"));
    fs::create_dir(board.parent().unwrap()).unwrap();
    fs::write(&board, "no board").unwrap();
    // A temporary folder's resolved path holds only letters, digits, `/`, `.` and `_`.
    let named = folder.to_str().unwrap().replace(['/', '.', '_'], "-");
    let transcript = root.join("projects").join(named);
    fs::create_dir_all(&transcript).unwrap();
    let records = [
        json!({"type": "custom-title", "customTitle": "atlas.dispatcher", "sessionId": PROMPTED}),
        json!({"type": "user", "message": {"role": "user", "content": "启动 2 个 worker"}, "sessionId": PROMPTED}),
        json!({"type": "last-prompt", "lastPrompt": "启动 2 个 worker", "leafUuid": "u1", "sessionId": PROMPTED}),
    ];
    fs::write(
        transcript.join(format!("{PROMPTED}.jsonl")),
        records.map(|record| format!("{record}\n")).concat(),
    )
    .unwrap();
    let saved = Saved {
        projects: vec![SavedProject {
            name: "atlas".into(),
            key: given.clone(),
        }],
        dispatchers: vec![SavedDispatcher {
            project: given.clone(),
            name: "dispatcher".into(),
            folder: given.clone(),
            session_id: Some(PROMPTED.into()),
            conversation_since: None,
            background: None,
        }],
        sessions: Vec::new(),
    };
    fs::remove_dir(&folder).unwrap();

    let views = views_of(
        Vec::new(),
        &saved,
        (
            &[worker_pane(
                "$5",
                50001,
                1796263500,
                ("atlas.dispatcher", &folder),
                "worker-01",
            )],
            &Agents::parse("[]").unwrap(),
            &Transcripts::new(root.join("projects")),
            &state,
        ),
        |groups| {
            assert_eq!(groups, [(folder.clone(), "atlas.dispatcher".to_string())]);
            let judged = judged(
                "atlas.dispatcher",
                "worker-02",
                "restore",
                Some(PROMPTED),
                Some(true),
            );
            Judged::from([(groups[0].clone(), vec![judged])])
        },
    );

    let shown: Vec<serde_json::Value> = serde_json::to_value(views)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|view| {
            json!([
                view["name"],
                view["title"],
                view["offline"],
                view["hibernated"],
                view["board"]
            ])
        })
        .collect();
    assert_eq!(
        shown,
        [
            json!(["dispatcher", "启动 2 个 worker", {"code": "restorable"}, {"afterHours": 2}, key]),
            json!(["worker-01", null, null, null, key]),
            json!(["worker-02", null, {"code": "restorable"}, {"afterHours": 4}, key]),
        ]
    );
    assert!(task_board::read(&state, &given, "atlas.dispatcher").is_err());
    remove_mark(&state, &given, "atlas.dispatcher").unwrap();
    assert!(!mark_path(&state, &folder, "atlas.dispatcher").exists());
}

// session-workspace-idle-stop::US-002/AC-01, session-workspace-idle-stop::US-002/AC-02,
// session-workspace-idle-stop::US-001/AC-05; the failure-mode row "A hibernation mark cannot be read or is not in its form"
#[test]
fn an_offline_session_with_a_mark_in_its_form_is_hibernated_under_the_marks_timeout_and_a_running_one_or_an_off_form_mark_is_not()
 {
    let (_state, _root, views) = hibernated_workspace();

    let shown: Vec<serde_json::Value> = serde_json::to_value(views)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|view| {
            json!([
                view["kind"],
                view["name"],
                view["offline"],
                view["hibernated"]
            ])
        })
        .collect();
    assert_eq!(
        shown,
        [
            // Without a conversation, yet its workers are judged as under a dispatcher a restore would bring back.
            json!(["dispatcher", "lead", {"code": "noConversation"}, {"afterHours": 2}]),
            json!(["worker", "w1", {"code": "restorable"}, {"afterHours": 2}]),
            json!(["worker", "w2", {"code": "restorable"}, null]),
            json!(["worker", "w3", {"code": "restorable"}, {"afterHours": 4}]),
            json!(["dispatcher", "rest", {"code": "restorable"}, {"afterHours": 1}]),
            json!(["worker", "w1", {"code": "restorable"}, {"afterHours": 1}]),
            json!(["dispatcher", "solo", {"code": "restorable"}, null]),
            json!(["dispatcher", "qa", null, null]),
            json!(["dispatcher", "taken", {"code": "nameTaken", "sessionName": "atlas.taken"}, {"afterHours": 2}]),
            json!(["worker", "w1", {"code": "dispatcherNotRestorable"}, null]),
            json!(["dispatcher", "gone", {"code": "noTranscript"}, {"afterHours": 4}]),
            json!(["worker", "w1", {"code": "restorable"}, null]),
            json!(["standalone", "notes", {"code": "restorable"}, {"afterHours": 8}]),
            json!(["standalone", "scratch", {"code": "restorable"}, null]),
        ]
    );
}

// session-workspace-idle-stop::REQ-002/AC-01, session-workspace-idle-stop::REQ-002/AC-02,
// session-workspace-idle-stop::US-005/AC-01
#[test]
fn a_restore_sets_out_for_no_hibernated_session_but_a_dispatcher_before_its_ordinary_worker_and_start_for_its_session_alone()
 {
    let (_state, _root, views) = hibernated_workspace();
    let atlas = PathBuf::from("/work/atlas");
    let id = |name: &str| format!("offline\u{1f}/work/atlas\u{1f}{name}");
    let session = |name: &str, reason: Reason, hibernated: bool| OfflineDispatcher {
        id: id(name),
        project: "atlas".into(),
        key: atlas.clone(),
        name: name.into(),
        folder: atlas.clone(),
        conversation: (name != "lead").then(|| PROMPTED.to_string()),
        reason,
        hibernated,
    };
    let lead = |workers: Vec<OfflineWorker>| GroupPlan {
        folder: atlas.clone(),
        session_name: "atlas.lead".into(),
        dispatcher: Some(session("lead", Reason::NoConversation, true)),
        workers,
    };
    let w2 = OfflineWorker {
        id: format!("{}\u{1f}w2", id("lead")),
        slot: "w2".into(),
        reason: Reason::Restorable,
    };
    let solo = GroupPlan {
        folder: atlas.clone(),
        session_name: "atlas.solo".into(),
        dispatcher: Some(session("solo", Reason::Restorable, false)),
        workers: vec![],
    };
    let project = Scope::Project { key: atlas.clone() };
    let pool = |name: &str| Scope::Pool {
        key: atlas.clone(),
        name: name.into(),
    };
    let start = |name: &str| Scope::Start {
        key: atlas.clone(),
        name: name.into(),
    };

    // taken stays hibernated, and its worker, waiting for it, is only labelled after the restore.
    let taken = GroupPlan {
        folder: atlas.clone(),
        session_name: "atlas.taken".into(),
        dispatcher: None,
        workers: vec![OfflineWorker {
            id: format!("{}\u{1f}w1", id("taken")),
            slot: "w1".into(),
            reason: Reason::DispatcherNotRestorable,
        }],
    };

    // gone, started with a new conversation, is brought back before its ordinary worker.
    let gone = GroupPlan {
        folder: atlas.clone(),
        session_name: "atlas.gone".into(),
        dispatcher: Some(OfflineDispatcher {
            conversation: Some(NO_TRANSCRIPT.into()),
            ..session("gone", Reason::NoTranscript, true)
        }),
        workers: vec![OfflineWorker {
            id: format!("{}\u{1f}w1", id("gone")),
            slot: "w1".into(),
            reason: Reason::Restorable,
        }],
    };

    let planned = plan(&views, &project);
    assert_eq!(planned.groups, [lead(vec![w2.clone()]), solo, taken, gone]);
    assert_eq!(
        planned.standalone,
        [session("scratch", Reason::Restorable, false)]
    );
    let planned = plan(&views, &pool("lead"));
    assert_eq!(planned.groups, [lead(vec![w2])]);
    assert_eq!(planned.standalone, []);
    assert_eq!(plan(&views, &pool("rest")), Default::default());
    let planned = plan(&views, &start("lead"));
    assert_eq!(planned.groups, [lead(vec![])]);
    assert_eq!(planned.standalone, []);
    let planned = plan(&views, &start("notes"));
    assert_eq!(planned.groups, []);
    assert_eq!(
        planned.standalone,
        [session("notes", Reason::Restorable, true)]
    );
    assert_eq!(
        plan(
            &views,
            &Scope::Standalone {
                key: atlas.clone(),
                name: "notes".into()
            }
        ),
        Default::default()
    );
}
