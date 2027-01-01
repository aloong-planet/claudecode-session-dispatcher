//! A session's state as Claude Code lists it.

use session_workspace::status::{Agents, SessionState};

/// Shaped like the output of `claude agents --json`: background sessions have no process id; interactive ones do.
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
