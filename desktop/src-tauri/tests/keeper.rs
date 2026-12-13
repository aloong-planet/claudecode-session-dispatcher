//! The keeper the app keeps running in its tmux server (session-workspace-idle-stop::REQ-004), run here by a stand-in
//! for Node on a private server of the test's own.
//!
//! That the app sees to its keeper as it starts and at each refresh of the sidebar, and that the real keeper runs from
//! the app's copy of the plugin, is a case of the end-to-end suite (desktop/e2e/session-workspace.e2e.ts).

mod common;

use std::fs;
use std::time::Duration;

use common::{TestWorkspace, no_sessions, wait_for, write_executable};
use session_workspace::dispatcher::{started, worker_panes};
use session_workspace::keeper::{KeeperCommand, Launch, OPTION, Running, launch, running};

const WAIT: Duration = Duration::from_secs(10);

fn keeper(id: &str, version: &str) -> Running {
    Running {
        id: id.into(),
        version: version.into(),
    }
}

// session-workspace-idle-stop::REQ-004/AC-01
#[test]
fn one_keeper_of_the_apps_version_is_kept_and_every_other_ended_or_one_started() {
    let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
    let cases = [
        (
            "none",
            vec![],
            Launch {
                end: vec![],
                start: true,
            },
        ),
        (
            "one of this version",
            vec![keeper("$1", "0.2.0")],
            Launch {
                end: vec![],
                start: false,
            },
        ),
        (
            "one of another version",
            vec![keeper("$1", "0.1.0")],
            Launch {
                end: ids(&["$1"]),
                start: true,
            },
        ),
        (
            "another version listed before this one",
            vec![keeper("$1", "0.1.0"), keeper("$2", "0.2.0")],
            Launch {
                end: ids(&["$1"]),
                start: false,
            },
        ),
        (
            "two of this version and one of another",
            vec![
                keeper("$1", "0.2.0"),
                keeper("$2", "0.3.0"),
                keeper("$3", "0.2.0"),
            ],
            Launch {
                end: ids(&["$2", "$3"]),
                start: false,
            },
        ),
    ];
    for (what, keepers, expected) in cases {
        assert_eq!(launch(&keepers, "0.2.0"), expected, "{what}");
    }
}

/// A stand-in for Node that records its arguments in `node-args` beside it, one per line, and waits.
const RECORDS_ITS_ARGUMENTS: &str = "#!/bin/sh\n{ for arg; do echo \"$arg\"; done; } > \"$(dirname \"$0\")/node-args.tmp\" && mv \"$(dirname \"$0\")/node-args.tmp\" \"$(dirname \"$0\")/node-args\"\nexec cat\n";

// session-workspace-idle-stop::REQ-004/AC-01, docs/specs/session-workspace-idle-stop.md "The keeper"
#[test]
fn the_app_starts_one_keeper_of_its_version_from_its_plugin_replacing_one_of_another_and_starts_none_beside_it()
 {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let node = test.dir.path().join("node-bin").join("node");
    fs::create_dir(node.parent().unwrap()).unwrap();
    write_executable(&node, RECORDS_ITS_ARGUMENTS);
    // A keeper an earlier version of the app started.
    test.tmux
        .new_session(
            test.dir.path(),
            &[],
            &[(OPTION, "0.0.9")],
            &["/bin/sh".into(), "-c".into(), "exec cat".into()],
        )
        .unwrap();
    let command = KeeperCommand::new(node.clone(), &test.plugin.dir);

    command.keep_one(&test.tmux, "0.2.0").unwrap();

    let keepers = running(&test.tmux).unwrap();
    assert_eq!(keepers.len(), 1);
    assert_eq!(keepers[0].version, "0.2.0");
    let arguments = wait_for(WAIT, "the keeper to record its arguments", || {
        fs::read_to_string(node.parent().unwrap().join("node-args")).ok()
    });
    let script = test.dir.path().join("src").join("keeper-command.ts");
    assert_eq!(
        arguments.lines().collect::<Vec<_>>(),
        [
            script.to_str().unwrap(),
            "--tmux",
            test.tmux_bin.to_str().unwrap(),
            "--socket",
            test.socket.as_str()
        ]
    );

    command.keep_one(&test.tmux, "0.2.0").unwrap();

    assert_eq!(running(&test.tmux).unwrap(), keepers);
}

// session-workspace-idle-stop::REQ-004/AC-02
#[test]
fn the_keepers_session_is_listed_as_no_dispatcher_standalone_session_or_worker() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let dispatcher = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    let node = test.dir.path().join("node");
    write_executable(&node, "#!/bin/sh\nexec cat\n");

    KeeperCommand::new(node, &test.plugin.dir)
        .keep_one(&test.tmux, "0.2.0")
        .unwrap();

    assert_eq!(running(&test.tmux).unwrap().len(), 1);
    let listed: Vec<String> = started(&test.tmux)
        .unwrap()
        .into_iter()
        .map(|session| session.id)
        .collect();
    assert_eq!(listed, [dispatcher]);
    assert_eq!(worker_panes(&test.tmux).unwrap(), []);
}
