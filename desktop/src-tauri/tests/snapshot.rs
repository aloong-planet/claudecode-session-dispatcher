//! The workspace's sessions as the window is told about them: in the shape the window reads, each dispatcher followed by
//! its workers, with the state Claude Code lists for each one's process, a dispatcher titled by its latest prompt or its
//! folder, and a worker by its task name or else as a dispatcher is.
//!
//! Gap: a dispatcher or worker whose process tmux does not name is shown as unlisted; tmux names one for every pane, and
//! no case covers it.

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use common::transcripts_with;
use serde_json::json;
use session_workspace::dispatcher::{Dispatcher, WorkerPane};
use session_workspace::group::group_key;
use session_workspace::snapshot::session_views;
use session_workspace::status::Agents;

/// The conversation of `$1`, the one with a transcript.
const PROMPTED: &str = "5848f792-6091-4f71-b52f-898b2cf6064e";

/// Shaped like the output of `claude agents --json`.
const AGENTS: &str = r#"[
  {"id":"dae87c04","cwd":"/Users/owner/code/harbor","kind":"background","startedAt":1794891452862,"sessionId":"dae87c04-080c-444e-98f5-38902e6915f9","name":"nightly","state":"blocked"},
  {"pid":37993,"cwd":"/work/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"atlas.dispatcher","status":"busy"},
  {"pid":41210,"cwd":"/wt/atlas/search-fix","kind":"interactive","startedAt":1796265190112,"sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162","name":"atlas.dispatcher-qa","status":"idle"}
]"#;

fn dispatcher(id: &str, project: &str, name: &str, folder: &str, pid: u32) -> Dispatcher {
    Dispatcher {
        id: id.into(),
        project: project.into(),
        project_key: PathBuf::from(format!("/work/{project}")),
        name: name.into(),
        folder: folder.into(),
        pid: Some(pid),
        created: 1796263449,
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
        dispatcher: dispatcher.into(),
        folder: folder.into(),
        slot: slot.into(),
    }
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

// session-workspace::US-002/AC-02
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

    let views = session_views(
        dispatchers,
        &[],
        &Agents::parse(AGENTS).unwrap(),
        &transcripts,
        state.path(),
    );

    assert_eq!(
        serde_json::to_value(views).unwrap(),
        json!([
            {"id": "$1", "kind": "dispatcher", "dispatcherId": null, "project": "atlas", "projectKey": "/work/atlas",
             "name": "dispatcher", "folder": "/work/atlas", "created": 1796263449, "state": "busy", "title": "启动 2 个 worker"},
            {"id": "$2", "kind": "dispatcher", "dispatcherId": null, "project": "atlas", "projectKey": "/work/atlas",
             "name": "dispatcher-qa", "folder": "/wt/atlas/search-fix", "created": 1796263449, "state": "idle", "title": "search-fix"},
            {"id": "$3", "kind": "dispatcher", "dispatcherId": null, "project": "notes", "projectKey": "/work/notes",
             "name": "dispatcher", "folder": "/work/notes", "created": 1796263449, "state": null, "title": "notes"},
        ])
    );
}

/// The id, kind, dispatcher, name, state and title of each view.
fn rows(views: Vec<session_workspace::snapshot::SessionView>) -> Vec<serde_json::Value> {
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
                view["title"]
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
          {{"pid":50003,"cwd":"{folder_text}","kind":"interactive","sessionId":"{PROMPTED}","name":"atlas.dispatcher-qa.worker-01","status":"waiting","waitingFor":"permission"}},
          {{"pid":50006,"cwd":"{folder_text}","kind":"interactive","sessionId":"6b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21","name":"atlas.dispatcher-qa.worker-02","status":"waiting","waitingFor":"permission"}}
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
        worker_pane("$11", 50005, 1796263550, lead, "worker-05"),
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

    let views = session_views(dispatchers, &panes, &agents, &transcripts, state.path());

    let folder_name = folder.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        rows(views),
        [
            json!(["$1", "dispatcher", null, "dispatcher", "idle", folder_name]),
            json!(["$5", "worker", "$1", "worker-01", "busy", "修复登录"]),
            json!(["$6", "worker", "$1", "worker-02", "idle", folder_name]),
            json!(["$11", "worker", "$1", "worker-05", null, folder_name]),
            json!(["$8", "worker", "$1", "worker-04", null, folder_name]),
            json!(["$2", "dispatcher", null, "dispatcher-qa", null, folder_name]),
            json!(["$7", "worker", "$2", "worker-01", "waiting", "跑一遍回归"]),
            json!(["$10", "worker", "$2", "worker-02", "waiting", folder_name]),
        ]
    );
}

// session-workspace::REQ-002/AC-01, session-workspace::US-002/AC-03
#[test]
fn a_slot_whose_session_ended_is_not_shown_with_the_session_that_took_its_process_id() {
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

    let views = session_views(
        vec![
            dispatcher("$1", "atlas", "d1", folder_text, 37993),
            dispatcher("$2", "atlas", "d2", folder_text, 41210),
        ],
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
    );

    let folder_name = folder.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        rows(views),
        [
            json!(["$1", "dispatcher", null, "d1", null, folder_name]),
            json!(["$2", "dispatcher", null, "d2", null, folder_name]),
            json!(["$9", "worker", "$2", "worker-07", "busy", "release notes"]),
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

    let views = session_views(
        vec![dispatcher(
            "$1",
            "atlas",
            "dispatcher",
            folder.to_str().unwrap(),
            37993,
        )],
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
    );

    let folder_name = folder.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        rows(views)[1],
        json!(["$5", "worker", "$1", "worker-01", null, folder_name])
    );
}

// docs/specs/session-workspace.md, "A dispatcher's roster"
#[test]
fn the_key_of_a_dispatcher_roster_is_the_one_the_plugin_computes() {
    // sha256("/pools/fixture/project\natlas.dispatcher-qa") starts with c2af200679e99ac0; computed with
    // `printf '%s\n%s' … | shasum -a 256`, as the plugin's test of the same key is.
    assert_eq!(
        group_key(Path::new("/pools/fixture/project"), "atlas.dispatcher-qa"),
        "c2af200679e99ac0"
    );
}
