//! A session's state as Claude Code lists it.

use std::fs;

use session_workspace::status::{Agents, Registry, SessionState};

/// Shaped like the output of `claude agents --json`: a background session whose process has ended has no process id.
const AGENTS: &str = r#"[
  {"id":"dae87c04","cwd":"/Users/owner/code/harbor","kind":"background","startedAt":1794891452862,"sessionId":"dae87c04-080c-444e-98f5-38902e6915f9","name":"nightly","state":"blocked"},
  {"pid":37993,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"atlas.dispatcher","status":"idle"},
  {"pid":98519,"cwd":"/Users/owner/code/harbor","kind":"interactive","startedAt":1796265186009,"sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"harbor.dispatcher","status":"busy"},
  {"pid":41210,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796265190112,"sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162","name":"atlas.dispatcher-qa","status":"waiting","waitingFor":"permission prompt"}
]"#;

// session-workspace::US-002/AC-02
#[test]
fn each_listed_session_has_the_state_claude_code_reports_for_its_process() {
    let agents = Agents::parse(AGENTS).unwrap();

    for (pid, state, session_id) in [
        (
            37993,
            SessionState::Idle,
            "5848f792-6091-4f71-b52f-898b2cf6064e",
        ),
        (
            98519,
            SessionState::Busy,
            "0c46968e-f033-4a32-bcc4-dcbcfe4040c6",
        ),
        (
            41210,
            SessionState::Waiting,
            "9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162",
        ),
    ] {
        let listed = agents
            .by_pid(pid)
            .unwrap_or_else(|| panic!("pid {pid} is listed"));
        assert_eq!(
            (listed.state, listed.session_id.as_str()),
            (state, session_id),
            "pid {pid}"
        );
    }
    assert!(agents.by_pid(55555).is_none());
}

// session-workspace::US-002/AC-02
#[test]
fn a_session_listed_without_a_status_or_with_one_the_app_does_not_know_has_no_state_but_its_conversation()
 {
    // Claude Code 2.1.327 lists a session that has just started without a status for about a second (seen 2026-12-11),
    // as an absent or a null field; a status other than idle, busy and waiting is one the app does not know.
    let agents = Agents::parse(
        r#"[
          {"pid":10325,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"fad689fc-03d7-4c70-890d-0554c6073f72","name":"atlas.dispatcher"},
          {"pid":10326,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"0d7e2c1a-5b6f-4e08-a6c4-1d2e3f405162","name":"atlas.dispatcher-qa","status":null},
          {"pid":10327,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"1e8f3d2b-6c7a-4f19-b7d5-2e3f40516273","name":"atlas.scratch","status":"compacting"}
        ]"#,
    )
    .unwrap();

    for (pid, conversation) in [
        (10325, "fad689fc-03d7-4c70-890d-0554c6073f72"),
        (10326, "0d7e2c1a-5b6f-4e08-a6c4-1d2e3f405162"),
        (10327, "1e8f3d2b-6c7a-4f19-b7d5-2e3f40516273"),
    ] {
        assert!(agents.by_pid(pid).is_none(), "pid {pid}");
        assert_eq!(agents.conversation(pid), Some(conversation), "pid {pid}");
    }
    assert_eq!(agents.conversation(10328), None);
}

// docs/specs/session-workspace.md, "Session state"
#[test]
fn a_waiting_session_has_what_claude_code_says_it_waits_for_and_another_form_of_it_leaves_the_listing_readable()
 {
    let listed = |waiting_for: &str| {
        let session = r#""pid":41210,"kind":"interactive","sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162","status":"waiting""#;
        Agents::parse(&format!("[{{{session}{waiting_for}}}]"))
            .unwrap()
            .by_pid(41210)
            .unwrap()
    };

    for (waiting_for, given) in [
        (
            r#","waitingFor":"permission prompt""#,
            Some("permission prompt"),
        ),
        (r#","waitingFor":"input needed""#, Some("input needed")),
        // One this app has no words for.
        (r#","waitingFor":"goal proposal""#, Some("goal proposal")),
        ("", None),
        (r#","waitingFor":null"#, None),
        (r#","waitingFor":{"kind":"permission prompt"}"#, None),
    ] {
        let listed = listed(waiting_for);
        assert_eq!(listed.state, SessionState::Waiting, "{waiting_for}");
        assert_eq!(listed.waiting_for.as_deref(), given, "{waiting_for}");
    }
}

// docs/specs/session-workspace.md, "A session moved to the background"
#[test]
fn a_background_session_is_found_under_its_id_while_its_process_runs() {
    // As Claude Code 2.1.354 lists them: one that began with conversation c6882693 and went on to another, and one whose
    // process has ended.
    let agents = Agents::parse(
        r#"[
          {"pid":91957,"id":"c6882693","cwd":"/Users/owner/code/atlas","kind":"background","startedAt":1798790071624,"sessionId":"0b6e629e-743c-4768-b152-e9e6b782244e","name":"atlas.session","status":"idle","state":"working"},
          {"id":"e62a4349","cwd":"/Users/owner/code/atlas","kind":"background","startedAt":1798792343752,"sessionId":"e62a4349-cee7-44d6-b528-114f986dd72f","name":"atlas.notes","state":"working"},
          {"pid":7,"id":7,"cwd":"/Users/owner/code/atlas","kind":"background","sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e"}
        ]"#,
    )
    .unwrap();

    let conversation = Some("0b6e629e-743c-4768-b152-e9e6b782244e");
    assert_eq!(agents.in_background("c6882693"), conversation);
    for id in ["e62a4349", "0b6e629e", "7", ""] {
        assert_eq!(agents.in_background(id), None, "{id}");
    }
}

// docs/specs/session-workspace.md, "A session moved to the background"
#[test]
fn a_process_names_the_background_session_that_its_session_was_moved_to() {
    let root = tempfile::tempdir().unwrap();
    let registry = Registry::new(root.path().to_path_buf());
    // As Claude Code 2.1.354 writes it, but for the path of its socket.
    let noted = r#""pid":52134,"sessionId":"79c7f6b8-91fd-42e4-a616-0597a39b7878","cwd":"/Users/owner/code/atlas","kind":"interactive","name":"atlas.session","status":"idle""#;
    for (pid, text) in [
        (1, format!("{{{noted},\"parkedJobId\":\"c56abdd8\"}}")),
        (2, format!("{{{noted}}}")),
        (3, format!("{{{noted},\"parkedJobId\":7}}")),
        (4, format!("{{{noted},\"parkedJobId\":\"\"}}")),
        (5, "{".to_string()),
    ] {
        fs::write(root.path().join(format!("{pid}.json")), text).unwrap();
    }

    let moved_to: Vec<Option<String>> = (1..=6).map(|pid| registry.moved_to(pid)).collect();
    let none = None::<String>;
    assert_eq!(moved_to[0].as_deref(), Some("c56abdd8"));
    assert_eq!(moved_to[1..], vec![none; 5]);
}
