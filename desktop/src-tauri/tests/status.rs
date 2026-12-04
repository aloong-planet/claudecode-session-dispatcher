//! A session's state as Claude Code lists it.

use session_workspace::status::{Agents, SessionState};

/// Shaped like the output of `claude agents --json`: background sessions have no process id; interactive ones do.
const AGENTS: &str = r#"[
  {"id":"dae87c04","cwd":"/Users/owner/code/harbor","kind":"background","startedAt":1794891452862,"sessionId":"dae87c04-080c-444e-98f5-38902e6915f9","name":"nightly","state":"blocked"},
  {"pid":37993,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"atlas.dispatcher","status":"idle"},
  {"pid":98519,"cwd":"/Users/owner/code/harbor","kind":"interactive","startedAt":1796265186009,"sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"harbor.dispatcher","status":"busy"},
  {"pid":41210,"cwd":"/Users/owner/code/atlas","kind":"interactive","startedAt":1796265190112,"sessionId":"9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162","name":"atlas.dispatcher-qa","status":"waiting","waitingFor":"permission"}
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
