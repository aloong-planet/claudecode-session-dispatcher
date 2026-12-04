//! The workspace's dispatchers as the window is told about them: in the shape the window reads, with the state Claude
//! Code lists for each one's process and titled by its latest prompt or its folder.
//!
//! Gap: a dispatcher whose process tmux does not name is shown as unlisted; tmux names one for every pane, and no case
//! covers it.

mod common;

use std::path::PathBuf;

use common::transcripts_with;
use serde_json::json;
use session_workspace::dispatcher::Dispatcher;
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

    let views = session_views(dispatchers, &Agents::parse(AGENTS).unwrap(), &transcripts);

    assert_eq!(
        serde_json::to_value(views).unwrap(),
        json!([
            {"id": "$1", "project": "atlas", "projectKey": "/work/atlas", "name": "dispatcher",
             "folder": "/work/atlas", "created": 1796263449, "state": "busy", "title": "启动 2 个 worker"},
            {"id": "$2", "project": "atlas", "projectKey": "/work/atlas", "name": "dispatcher-qa",
             "folder": "/wt/atlas/search-fix", "created": 1796263449, "state": "idle", "title": "search-fix"},
            {"id": "$3", "project": "notes", "projectKey": "/work/notes", "name": "dispatcher",
             "folder": "/work/notes", "created": 1796263449, "state": null, "title": "notes"},
        ])
    );
}
