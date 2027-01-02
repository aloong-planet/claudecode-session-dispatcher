//! Starting dispatchers and standalone sessions in the app's tmux server and typing into the one that is selected.
//!
//! Gap: the variables the app's tmux server must not inherit (`TMUX`, Claude Code's own) are removed only when the
//! test run has them, as one inside Claude Code does; no case sets them or checks that they are gone.
//!
//! That the app starts no dispatcher when `claude agents --json` cannot be read (the failure-mode row "Claude Code's
//! sessions cannot be listed when the owner starts a dispatcher" of docs/specs/session-workspace-creation.md) is a case of the
//! end-to-end suite (desktop/e2e/session-workspace.e2e.ts), which drives the app's commands.
//!
//! Gap: a restored dispatcher whose tmux session cannot be created, or restored while `claude agents --json` cannot be
//! read, fails with the error's own text; no case covers either.

mod common;

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use common::{TestWorkspace, no_sessions, wait_for, write_executable};
use session_workspace::dispatcher::{Dispatcher, Kind, started, worker_panes};
use session_workspace::hibernation::mark_path;
use session_workspace::offline::Reason;
use session_workspace::restore::Failure;
use session_workspace::snapshot::observe;
use session_workspace::status::Agents;
use session_workspace::terminal::Terminal;
use session_workspace::tmux::Tmux;

const WAIT: Duration = Duration::from_secs(10);

fn read(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

/// The `--settings` of a session of the app while no option value is stored for the plugin.
const WITHOUT_AGENT_VIEW: &str = r#"{"disableAgentView":true}"#;

/// The dispatchers among the sessions the app's server runs.
fn dispatchers(tmux: &Tmux) -> Result<Vec<Dispatcher>, String> {
    let mut all = started(tmux)?;
    all.retain(|session| session.kind == Kind::Dispatcher);
    Ok(all)
}

/// Each listed dispatcher as its project's name and key, its own name and its folder.
fn listed(tmux: &Tmux) -> Vec<(String, PathBuf, String, PathBuf)> {
    let mut listed: Vec<_> = dispatchers(tmux)
        .unwrap()
        .into_iter()
        .map(|dispatcher| {
            (
                dispatcher.project,
                dispatcher.project_key,
                dispatcher.name,
                dispatcher.folder,
            )
        })
        .collect();
    listed.sort();
    listed
}

/// A stand-in for Claude Code that records its arguments in `.claude-args` of its folder, one per line.
const RECORDS_ITS_ARGUMENTS: &str = "#!/bin/sh\n{ for arg; do echo \"$arg\"; done; } > .claude-args.tmp && mv .claude-args.tmp .claude-args\nexec cat\n";

// session-workspace-creation::US-001/AC-05
#[test]
fn before_its_first_dispatcher_the_workspace_has_no_server_and_lists_nothing() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");

    assert_eq!(dispatchers(&test.tmux).unwrap(), []);
    assert_eq!(test.tmux.client_ttys().unwrap(), Vec::<PathBuf>::new());
}

// session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-04, session-workspace::REQ-001/AC-02,
// session-workspace::REQ-002/AC-03
#[test]
fn a_started_dispatcher_runs_claude_in_its_folder_and_is_listed_under_its_project() {
    let test = TestWorkspace::new(
        "#!/bin/sh\n{ pwd -P; echo $$; for arg; do echo \"$arg\"; done; } > ../launch.tmp && mv ../launch.tmp ../launch\nexec cat\n",
    );
    let folder = test.folder("我的 notes");

    test.workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&test.dir.path().join("launch"))
    });
    let launch: Vec<&str> = launch.lines().collect();
    assert_eq!(launch[0], folder.to_str().unwrap());
    assert_eq!(launch[2..4], ["-n", "我的 notes.dispatcher"]);
    let listed = dispatchers(&test.tmux).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].project, "我的 notes");
    assert_eq!(listed[0].project_key, folder);
    assert_eq!(listed[0].name, "dispatcher");
    assert_eq!(listed[0].folder, folder);
    assert_eq!(
        listed[0].pid.map(|pid| pid.to_string()).as_deref(),
        Some(launch[1])
    );
    assert!(!folder.join(".git").exists());
}

// claude-session-pool::REQ-010, session-workspace::CON-003, session-workspace::CON-004,
// session-workspace-creation::US-001/AC-13; docs/specs/task-board.md, "Board messages"
#[test]
fn a_started_dispatcher_is_marked_for_a_pool_of_its_own_in_the_app_server_and_loads_the_app_plugin()
{
    let test = TestWorkspace::new(
        "#!/bin/sh\n{ echo $$; for name in PID NAME; do printenv CLAUDE_SESSION_POOL_DISPATCHER_$name; done; printenv CLAUDE_SESSION_POOL_TMUX; printenv CLAUDE_SESSION_POOL_TMUX_SOCKET; printenv CLAUDE_SESSION_POOL_BOARD_SOCKET; for arg; do echo \"$arg\"; done; } > .launch.tmp && mv .launch.tmp .launch\nexec cat\n",
    );
    let folder = test.folder("atlas");

    test.workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".launch"))
    });
    let launch: Vec<&str> = launch.lines().collect();
    assert_eq!(
        launch[1], launch[0],
        "the mark names the session's own process"
    );
    assert_eq!(
        launch[2..6],
        [
            "atlas.dispatcher",
            test.tmux_bin.to_str().unwrap(),
            test.socket.as_str(),
            test.board_socket.to_str().unwrap()
        ]
    );
    assert_eq!(
        launch[6..],
        [
            "-n",
            "atlas.dispatcher",
            "--plugin-dir",
            test.plugin.dir.to_str().unwrap(),
            "--settings",
            WITHOUT_AGENT_VIEW
        ]
    );
}

// session-workspace::US-003/AC-03, session-workspace-creation::US-001/AC-04, session-workspace-creation::US-001/AC-13,
// claude-session-pool::REQ-010
#[test]
fn a_restored_dispatcher_resumes_its_conversation_under_its_names_with_its_role_and_the_app_plugin()
{
    let test = TestWorkspace::new(
        "#!/bin/sh\n{ echo $$; for name in PID NAME; do printenv CLAUDE_SESSION_POOL_DISPATCHER_$name; done; printenv CLAUDE_SESSION_POOL_TMUX; printenv CLAUDE_SESSION_POOL_TMUX_SOCKET; for arg; do echo \"$arg\"; done; } > .launch.tmp && mv .launch.tmp .launch\nexec cat\n",
    );
    let folder = test.folder("atlas-fix");
    let key = test.dir.path().join("work").join("atlas");

    let id = test
        .workspace
        .restore_dispatcher(
            ("atlas-2", &key),
            "dispatcher",
            &folder,
            Some("5848f792-6091-4f71-b52f-898b2cf6064e"),
            &no_sessions(),
        )
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".launch"))
    });
    let launch: Vec<&str> = launch.lines().collect();
    assert_eq!(
        launch[1], launch[0],
        "the mark names the session's own process"
    );
    assert_eq!(
        launch[2..],
        [
            "atlas-2.dispatcher",
            test.tmux_bin.to_str().unwrap(),
            test.socket.as_str(),
            "-n",
            "atlas-2.dispatcher",
            "--resume",
            "5848f792-6091-4f71-b52f-898b2cf6064e",
            "--plugin-dir",
            test.plugin.dir.to_str().unwrap(),
            "--settings",
            WITHOUT_AGENT_VIEW
        ]
    );
    assert_eq!(
        listed(&test.tmux),
        [(
            "atlas-2".to_string(),
            key.clone(),
            "dispatcher".to_string(),
            folder.clone()
        )]
    );
    assert_eq!(dispatchers(&test.tmux).unwrap()[0].id, id);
}

// session-workspace::CON-004
#[test]
fn a_started_dispatcher_gets_the_option_values_the_owner_stored_for_the_installed_plugin() {
    let test = TestWorkspace::new(RECORDS_ITS_ARGUMENTS);
    fs::write(
        &test.plugin.user_settings,
        r#"{"model":"opus","pluginConfigs":{"cc-session-pool@cc-session-pool":{"options":{"compact_self_min_input_tokens":400000}}}}"#,
    )
    .unwrap();
    let folder = test.folder("atlas");

    test.workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();

    let arguments = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".claude-args"))
    });
    assert_eq!(
        arguments.lines().skip(2).collect::<Vec<_>>(),
        [
            "--plugin-dir",
            test.plugin.dir.to_str().unwrap(),
            "--settings",
            r#"{"disableAgentView":true,"pluginConfigs":{"cc-session-pool@inline":{"options":{"compact_self_min_input_tokens":400000}}}}"#
        ]
    );
}

// session-workspace::REQ-002/AC-05, session-workspace-creation::US-001/AC-07
#[test]
fn a_session_name_a_live_session_answers_to_is_refused_with_that_session_and_nothing_starts() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    // Shaped like the output of `claude agents --json`; a background session has no process.
    let listed = Agents::parse(
        r#"[
          {"pid":37993,"cwd":"/Users/owner/elsewhere","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"atlas.dispatcher","status":"idle"},
          {"id":"dae87c04","cwd":"/Users/owner/elsewhere","kind":"background","startedAt":1794891452862,"sessionId":"dae87c04-080c-444e-98f5-38902e6915f9","name":"atlas.lead","state":"blocked"}
        ]"#,
    )
    .unwrap();

    let refused = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &listed);
    let started = test.workspace.start_dispatcher(&folder, "lead", &listed);

    assert_eq!(
        refused,
        Err(
            "已有会话使用名称 atlas.dispatcher（进程 37993，在 /Users/owner/elsewhere）。"
                .to_string()
        )
    );
    assert!(started.is_ok());
    let names: Vec<String> = dispatchers(&test.tmux)
        .unwrap()
        .into_iter()
        .map(|dispatcher| dispatcher.name)
        .collect();
    assert_eq!(names, ["lead"]);
}

// session-workspace::REQ-002/AC-05, session-workspace::US-003/AC-09
#[test]
fn a_dispatcher_is_not_restored_under_a_session_name_a_live_session_answers_to_and_nothing_starts()
{
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas-fix");
    let key = test.dir.path().join("work").join("atlas");
    // Shaped like the output of `claude agents --json`: a session started in Terminal.app after a restore began.
    let listed = Agents::parse(
        r#"[
          {"pid":37993,"cwd":"/Users/owner/elsewhere","kind":"interactive","startedAt":1796263449647,"sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"atlas-2.dispatcher","status":"idle"}
        ]"#,
    )
    .unwrap();

    let restored = test.workspace.restore_dispatcher(
        ("atlas-2", &key),
        "dispatcher",
        &folder,
        Some("5848f792-6091-4f71-b52f-898b2cf6064e"),
        &listed,
    );

    assert_eq!(
        restored,
        Err(Failure::Refused {
            reason: Reason::NameTaken {
                session_name: "atlas-2.dispatcher".to_string()
            }
        })
    );
    assert_eq!(dispatchers(&test.tmux).unwrap(), []);
}

// session-workspace::US-003/AC-09
#[test]
fn neither_kind_is_restored_in_a_conversation_a_live_session_holds_and_nothing_starts() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    // Shaped like the output of `claude agents --json`: a window that opened the conversation after the restore began.
    let listed = Agents::parse(
        r#"[
          {"pid":37993,"cwd":"/Users/owner/elsewhere","kind":"interactive","startedAt":1796263449647,"sessionId":"5848f792-6091-4f71-b52f-898b2cf6064e","name":"elsewhere","status":"idle"}
        ]"#,
    )
    .unwrap();

    let project = ("atlas", folder.as_path());
    let held = Some("5848f792-6091-4f71-b52f-898b2cf6064e");
    let workspace = &test.workspace;
    for restored in [
        workspace.restore_dispatcher(project, "dispatcher", &folder, held, &listed),
        workspace.restore_standalone(project, "session", &folder, held, &listed),
    ] {
        assert_eq!(
            restored,
            Err(Failure::Refused {
                reason: Reason::ConversationHeld
            })
        );
    }
    assert_eq!(started(&test.tmux).unwrap(), []);
}

// session-workspace-idle-stop::US-001/AC-05 and AC-06: the app removes a hibernated session's mark before it starts it,
// and starts one without a conversation under its names with a new one.
#[test]
fn a_hibernated_dispatcher_without_a_conversation_loses_its_mark_before_it_starts_under_its_names_with_a_new_one()
 {
    let test = TestWorkspace::new(
        "#!/bin/sh\n{ [ -n \"$(ls ../state/hibernated)\" ] && echo marked || echo unmarked; for arg; do echo \"$arg\"; done; } > .launch.tmp && mv .launch.tmp .launch\nexec cat\n",
    );
    let folder = test.folder("atlas-fix");
    let key = test.dir.path().join("work").join("atlas");
    let state = test.dir.path().join("state");
    let mark = mark_path(
        &state,
        &fs::canonicalize(&folder).unwrap(),
        "atlas-2.dispatcher",
    );
    fs::create_dir_all(mark.parent().unwrap()).unwrap();
    fs::write(&mark, "{}").unwrap();

    test.workspace
        .restore_dispatcher(
            ("atlas-2", &key),
            "dispatcher",
            &folder,
            None,
            &no_sessions(),
        )
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".launch"))
    });
    let launch: Vec<&str> = launch.lines().collect();
    assert_eq!(launch[0], "unmarked");
    assert_eq!(
        launch[1..],
        [
            "-n",
            "atlas-2.dispatcher",
            "--plugin-dir",
            test.plugin.dir.to_str().unwrap(),
            "--settings",
            WITHOUT_AGENT_VIEW
        ]
    );
    assert!(!mark.exists());
}

// session-workspace-idle-stop::US-001/AC-05: a mark the app cannot remove leaves the session not started.
#[test]
fn a_standalone_session_whose_mark_cannot_be_removed_is_not_started() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas-fix");
    let key = test.dir.path().join("work").join("atlas");
    let state = test.dir.path().join("state");
    // A folder in the mark file's place.
    fs::create_dir_all(mark_path(
        &state,
        &fs::canonicalize(&folder).unwrap(),
        "atlas-2.notes",
    ))
    .unwrap();

    let restored = test.workspace.restore_standalone(
        ("atlas-2", &key),
        "notes",
        &folder,
        Some("5848f792-6091-4f71-b52f-898b2cf6064e"),
        &no_sessions(),
    );

    assert!(
        matches!(&restored, Err(Failure::Error { text }) if text.starts_with("无法删除休眠标记")),
        "{restored:?}"
    );
    assert_eq!(started(&test.tmux).unwrap(), []);
}

// Claude Code asks the tmux it runs in, as the stand-in does here, whether focus events are on; when they are not, it
// tells the owner to turn them on in a tmux configuration that the app's server never reads.
#[test]
fn claude_in_a_dispatcher_finds_its_tmux_reporting_focus_events() {
    let test = TestWorkspace::new(
        "#!/bin/sh\ntmux show -gv focus-events > ../focus.tmp 2>&1; mv ../focus.tmp ../focus\nexec cat\n",
    );
    let folder = test.folder("atlas");

    test.workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();

    let focus = wait_for(WAIT, "the stand-in to ask tmux", || {
        read(&test.dir.path().join("focus"))
    });
    assert_eq!(focus, "on\n");
}

// session-workspace::US-002/AC-03
#[test]
fn typing_reaches_only_the_selected_dispatcher_and_switching_submits_nothing() {
    let test = TestWorkspace::new(
        "#!/bin/sh\nwhile IFS= read -r line; do echo \"got:$line\" >> received; done\n",
    );
    let alpha = test.folder("alpha");
    let bravo = test.folder("bravo");
    let a = test
        .workspace
        .start_dispatcher(&alpha, "dispatcher", &no_sessions())
        .unwrap();
    let b = test
        .workspace
        .start_dispatcher(&bravo, "dispatcher", &no_sessions())
        .unwrap();
    let shown = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&shown);
    let print = move |bytes: &[u8]| sink.lock().unwrap().extend_from_slice(bytes);
    let mut terminal = Terminal::attach(&test.tmux, &a, 80, 24, print, || {}).unwrap();
    let shows = |text: &str| {
        let text = text.to_string();
        let shown = Arc::clone(&shown);
        wait_for(WAIT, &format!("the terminal to show {text:?}"), move || {
            String::from_utf8_lossy(&shown.lock().unwrap())
                .contains(&text)
                .then_some(())
        })
    };
    let received = |folder: &Path, line: &str| {
        let path = folder.join("received");
        wait_for(WAIT, &format!("{line:?} in {}", path.display()), || {
            read(&path).filter(|log| log.contains(line))
        })
    };

    terminal.input(b"alpha\r").unwrap();
    received(&alpha, "got:alpha");
    terminal.select(&b).unwrap();
    terminal.input(b"bravo\r").unwrap();
    received(&bravo, "got:bravo");
    terminal.input(b"pend").unwrap();
    shows("pend");
    terminal.select(&a).unwrap();
    terminal.input(b"after\r").unwrap();
    received(&alpha, "got:after");

    assert_eq!(
        read(&alpha.join("received")).unwrap(),
        "got:alpha\ngot:after\n"
    );
    assert_eq!(read(&bravo.join("received")).unwrap(), "got:bravo\n");

    terminal.select(&b).unwrap();
    terminal.input(b"\r").unwrap();
    received(&bravo, "got:pend");
    assert_eq!(
        read(&bravo.join("received")).unwrap(),
        "got:bravo\ngot:pend\n"
    );
    assert_eq!(
        read(&alpha.join("received")).unwrap(),
        "got:alpha\ngot:after\n"
    );
}

// session-workspace::REQ-001/AC-01, session-workspace::REQ-001/AC-03, session-workspace::REQ-002/AC-03
#[test]
fn a_project_named_like_another_is_numbered_and_its_worktrees_join_it_under_that_name() {
    let test = TestWorkspace::new(RECORDS_ITS_ARGUMENTS);
    let [play, work, worktree] = test.two_atlases();

    for (folder, name) in [
        (&play, "dispatcher"),
        (&work, "dispatcher"),
        (&worktree, "lead"),
    ] {
        test.workspace
            .start_dispatcher(folder, name, &no_sessions())
            .unwrap();
    }

    let arguments = |folder: &Path| {
        wait_for(WAIT, "the stand-in to start", || {
            read(&folder.join(".claude-args"))
        })
    };
    let named = |folder: &Path| {
        arguments(folder)
            .lines()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ")
    };
    assert_eq!(named(&work), "-n atlas-2.dispatcher");
    assert_eq!(named(&worktree), "-n atlas-2.lead");
    let mut expected = vec![
        (
            "atlas".to_string(),
            play.clone(),
            "dispatcher".to_string(),
            play.clone(),
        ),
        (
            "atlas-2".to_string(),
            work.clone(),
            "dispatcher".to_string(),
            work.clone(),
        ),
        (
            "atlas-2".to_string(),
            work.clone(),
            "lead".to_string(),
            worktree.clone(),
        ),
    ];
    expected.sort();
    assert_eq!(listed(&test.tmux), expected);
}

// session-workspace-creation::US-001/AC-03
#[test]
fn a_name_another_dispatcher_of_the_project_has_is_refused_from_any_of_its_worktrees() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let [play, work, worktree] = test.two_atlases();
    test.workspace
        .start_dispatcher(&play, "dispatcher", &no_sessions())
        .unwrap();
    test.workspace
        .start_dispatcher(&work, "dispatcher", &no_sessions())
        .unwrap();

    let refused = test
        .workspace
        .start_dispatcher(&worktree, "dispatcher", &no_sessions());

    assert_eq!(
        refused,
        Err("atlas-2 已有名为 dispatcher 的主会话。".to_string())
    );
    assert_eq!(dispatchers(&test.tmux).unwrap().len(), 2);
}

// session-workspace::REQ-001/AC-03; docs/specs/session-workspace.md, "The workspace file"
#[test]
fn a_numbered_project_keeps_its_name_from_the_workspace_file_once_its_sessions_and_the_server_have_ended()
 {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let [play, work, worktree] = test.two_atlases();
    let first = test
        .workspace
        .start_dispatcher(&play, "dispatcher", &no_sessions())
        .unwrap();
    let second = test
        .workspace
        .start_dispatcher(&work, "dispatcher", &no_sessions())
        .unwrap();
    test.end(&first);
    test.end(&second);

    let reopened = test.reopened();

    assert_eq!(test.tmux.server_running(), Ok(false));
    let placed = |folder: &Path| {
        let placement = reopened.place(folder).unwrap();
        (
            placement.project.name,
            placement.joins,
            placement.renamed_from,
        )
    };
    assert_eq!(placed(&worktree), ("atlas-2".to_string(), true, None));
    assert_eq!(placed(&play), ("atlas".to_string(), true, None));
}

// session-workspace-creation::US-001/AC-07; docs/specs/session-workspace-creation.md, the failure-mode row "The folder of a chosen known
// project is gone"
#[test]
fn a_folder_that_is_gone_or_is_no_folder_is_refused_with_that_reason_and_nothing_starts() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let gone = test.folder("atlas");
    fs::remove_dir(&gone).unwrap();
    let file = test.folder("notes");
    fs::remove_dir(&file).unwrap();
    fs::write(&file, "not a folder").unwrap();

    for folder in [gone, file] {
        let refused = test
            .workspace
            .start_dispatcher(&folder, "dispatcher", &no_sessions());

        assert_eq!(
            refused,
            Err(format!("文件夹 {} 已不存在。", folder.display()))
        );
    }
    assert_eq!(dispatchers(&test.tmux).unwrap(), []);
}

// session-workspace-creation::US-001/AC-03
#[test]
fn the_name_of_a_dispatcher_that_has_ended_is_refused_and_nothing_starts() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let first = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    test.end(&first);

    let refused = test
        .reopened()
        .start_dispatcher(&folder, "dispatcher", &no_sessions());

    assert_eq!(
        refused,
        Err("atlas 已有名为 dispatcher 的主会话。".to_string())
    );
    assert_eq!(dispatchers(&test.tmux).unwrap(), []);
}

// docs/specs/session-workspace.md, "A worker's tmux session"
#[test]
fn a_tmux_session_marked_with_a_dispatcher_and_a_slot_is_listed_as_that_worker() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    test.workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    let records_its_pid = |file: &str| {
        [
            "/bin/sh",
            "-c",
            &format!("echo $$ > {file}.tmp && mv {file}.tmp {file}; exec cat"),
        ]
        .map(OsString::from)
    };
    // As the plugin's server marks the tmux session of a worker it opens; then three that lack one of the marks, and
    // one unmarked.
    let folder_text = folder.to_str().unwrap();
    let marks = [
        ("@sw-worker-of", "atlas.dispatcher"),
        ("@sw-worker-folder", folder_text),
        ("@sw-slot", "worker-01"),
    ];
    let marked = test
        .tmux
        .new_session(&folder, &[], &marks, &records_its_pid("worker-pid"))
        .unwrap();
    for (lacking, file) in [(0, "no-dispatcher"), (1, "no-folder"), (2, "no-slot")] {
        let partial: Vec<_> = marks
            .iter()
            .enumerate()
            .filter(|(index, _)| *index != lacking)
            .map(|(_, mark)| *mark)
            .collect();
        test.tmux
            .new_session(&folder, &[], &partial, &records_its_pid(file))
            .unwrap();
    }
    test.tmux
        .new_session(&folder, &[], &[], &records_its_pid("plain-pid"))
        .unwrap();
    let pid = wait_for(WAIT, "the worker to record its process", || {
        read(&folder.join("worker-pid"))
    });

    let workers = worker_panes(&test.tmux).unwrap();

    // What tmux itself reports for the marked session's creation.
    let created: u64 = test
        .tmux
        .list_sessions(&["#{session_id}", "#{session_created}"])
        .unwrap()
        .into_iter()
        .find(|row| row[0] == marked)
        .unwrap()[1]
        .parse()
        .unwrap();
    let listed: Vec<_> = workers
        .iter()
        .map(|worker| {
            (
                worker.id.as_str(),
                worker.pid,
                (worker.created, worker.started),
                worker.dispatcher.as_str(),
                worker.folder.as_path(),
                worker.slot.as_str(),
            )
        })
        .collect();
    assert_eq!(
        listed,
        [(
            marked.as_str(),
            pid.trim().parse().ok(),
            (created, created),
            "atlas.dispatcher",
            folder.as_path(),
            "worker-01"
        )]
    );
}

// session-workspace::US-002/AC-02; docs/specs/session-workspace.md, "A worker's tmux session"; docs/specs/task-conversation.md,
// "Failure modes and boundaries": the server ends between the end of a worker's session and the start of the next
#[test]
fn a_replaced_worker_started_when_its_pool_says_so_and_its_tmux_session_without_a_program_counts_for_15_seconds()
 {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let marks = [
        ("@sw-worker-of", "atlas.dispatcher"),
        ("@sw-worker-folder", folder.to_str().unwrap()),
        ("@sw-slot", "worker-01"),
        // The plugin's server has it stay when its program ends.
        ("remain-on-exit", "on"),
    ];
    let id = test
        .tmux
        .new_session(&folder, &[], &marks, &["/bin/cat"].map(OsString::from))
        .unwrap();
    let now = || {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    };
    let set_started = |seconds: u64| {
        test.tmux_command(&["set-option", "-t", &id, "@sw-started", &seconds.to_string()]);
    };
    let worker = || worker_panes(&test.tmux).unwrap().pop();
    let created = worker().unwrap().created;

    set_started(created + 3);
    let replaced = worker().unwrap();
    assert_eq!((replaced.created, replaced.started), (created, created + 3));

    let process = replaced.pid.unwrap().to_string();
    assert!(
        Command::new("/bin/kill")
            .arg(&process)
            .status()
            .unwrap()
            .success()
    );
    wait_for(WAIT, "the program to end", || {
        (test.tmux_command(&["display-message", "-p", "-t", &id, "#{pane_dead}"]) == "1")
            .then_some(())
    });
    set_started(now());
    assert_eq!(
        worker().map(|worker| (worker.id, worker.pid)),
        Some((id.clone(), None))
    );
    set_started(now() - 15);
    assert_eq!(worker(), None);
}

// session-workspace::US-002/AC-02: a refresh of the window that comes as a worker's session is replaced
#[test]
fn a_worker_whose_session_has_just_left_the_listing_has_the_start_its_pool_gave_it() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let marks = [
        ("@sw-worker-of", "atlas.dispatcher"),
        ("@sw-worker-folder", folder.to_str().unwrap()),
        ("@sw-slot", "worker-01"),
    ];
    let id = test
        .tmux
        .new_session(&folder, &[], &marks, &["/bin/cat"].map(OsString::from))
        .unwrap();
    // Stands in for `claude agents --json` at the moment after the pool has noted the new start and ended the session.
    let replaced = 4_102_444_800;
    let claude = test.dir.path().join("lists-no-session-any-more");
    write_executable(
        &claude,
        &format!(
            "#!/bin/sh\n'{}' -L '{}' set-option -t '{id}' @sw-started {replaced} && echo '[]'\n",
            test.tmux_bin.display(),
            test.socket
        ),
    );

    let observed = observe(&test.tmux, Some(&claude)).unwrap();

    let workers: Vec<_> = observed
        .panes
        .iter()
        .map(|worker| {
            let state = observed.agents.by_pid(worker.pid.unwrap());
            (worker.id.as_str(), worker.started, state)
        })
        .collect();
    assert_eq!(workers, [(id.as_str(), replaced, None)]);
}

// docs/specs/session-workspace.md, "The workspace file": a conversation that the keeper sees while the app reads the listing is
// the later one.
#[test]
fn a_look_has_the_time_before_it_read_the_listing() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let claude = test.dir.path().join("lists-no-session");
    let listed = test.dir.path().join("listed");
    let script = format!("#!/bin/sh\ntouch '{}' && echo '[]'\n", listed.display());
    write_executable(&claude, &script);

    let observed = observe(&test.tmux, Some(&claude)).unwrap();

    let read = fs::metadata(&listed).unwrap().modified().unwrap();
    assert!(observed.began.time <= read);
}

/// A stand-in for Claude Code that records in `.launch` of its folder each variable a dispatcher session is given, as
/// `unset` when it has none, and then its arguments, one per line.
const RECORDS_ITS_VARIABLES_AND_ARGUMENTS: &str = "#!/bin/sh\n{ echo \"${CLAUDE_SESSION_POOL_DISPATCHER_PID-unset}\"; echo \"${CLAUDE_SESSION_POOL_DISPATCHER_NAME-unset}\"; echo \"${CLAUDE_SESSION_POOL_TMUX-unset}\"; echo \"${CLAUDE_SESSION_POOL_TMUX_SOCKET-unset}\"; echo \"${CLAUDE_SESSION_POOL_BOARD_SOCKET-unset}\"; for arg; do echo \"$arg\"; done; } > .launch.tmp && mv .launch.tmp .launch\nexec cat\n";

// session-workspace-creation::US-001/AC-13, session-workspace-creation::US-006/AC-01, session-workspace::REQ-002/AC-03
#[test]
fn a_started_standalone_session_runs_claude_under_its_session_name_without_the_mark_the_plugin_or_the_board_socket()
 {
    let test = TestWorkspace::new(RECORDS_ITS_VARIABLES_AND_ARGUMENTS);
    // Options the owner stored for the installed plugin, which a dispatcher would be given.
    fs::write(
        &test.plugin.user_settings,
        r#"{"pluginConfigs":{"cc-session-pool@cc-session-pool":{"options":{"compact_self_min_input_tokens":400000}}}}"#,
    )
    .unwrap();
    let folder = test.folder("atlas");

    let id = test
        .workspace
        .start_standalone(&folder, "session", &no_sessions())
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".launch"))
    });
    assert_eq!(
        launch.lines().collect::<Vec<_>>(),
        [
            "unset",
            "unset",
            "unset",
            "unset",
            "unset",
            "-n",
            "atlas.session",
            "--settings",
            WITHOUT_AGENT_VIEW
        ]
    );
    let running = started(&test.tmux).unwrap();
    assert_eq!(running.len(), 1);
    assert_eq!(
        (
            running[0].kind,
            running[0].id.as_str(),
            running[0].project.as_str(),
            running[0].project_key.as_path(),
            running[0].name.as_str(),
            running[0].folder.as_path()
        ),
        (
            Kind::Standalone,
            id.as_str(),
            "atlas",
            folder.as_path(),
            "session",
            folder.as_path()
        )
    );
    assert_eq!(dispatchers(&test.tmux).unwrap(), []);
    assert_eq!(
        test.saved
            .record(&[], std::time::SystemTime::now())
            .holder(&folder, "session"),
        Some(Kind::Standalone)
    );
}

// session-workspace::US-006/AC-07, session-workspace-creation::US-001/AC-13, session-workspace-creation::US-006/AC-01
#[test]
fn a_restored_standalone_session_resumes_its_conversation_under_its_names_and_is_no_dispatcher_session()
 {
    let test = TestWorkspace::new(RECORDS_ITS_VARIABLES_AND_ARGUMENTS);
    let folder = test.folder("atlas-fix");
    let key = test.dir.path().join("work").join("atlas");

    let id = test
        .workspace
        .restore_standalone(
            ("atlas-2", &key),
            "session",
            &folder,
            Some("5848f792-6091-4f71-b52f-898b2cf6064e"),
            &no_sessions(),
        )
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&folder.join(".launch"))
    });
    assert_eq!(
        launch.lines().collect::<Vec<_>>(),
        [
            "unset",
            "unset",
            "unset",
            "unset",
            "unset",
            "-n",
            "atlas-2.session",
            "--resume",
            "5848f792-6091-4f71-b52f-898b2cf6064e",
            "--settings",
            WITHOUT_AGENT_VIEW
        ]
    );
    let running = started(&test.tmux).unwrap();
    assert_eq!(running.len(), 1);
    assert_eq!(
        (
            running[0].kind,
            running[0].id.as_str(),
            running[0].project.as_str(),
            running[0].project_key.as_path(),
            running[0].name.as_str()
        ),
        (
            Kind::Standalone,
            id.as_str(),
            "atlas-2",
            key.as_path(),
            "session"
        )
    );
}

// session-workspace::REQ-002/AC-05 through session-workspace-creation::US-006/AC-04
#[test]
fn a_standalone_session_is_neither_started_nor_restored_under_a_session_name_a_live_session_answers_to()
 {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    // Shaped like the output of `claude agents --json`.
    let listed = Agents::parse(
        r#"[
          {"pid":37993,"cwd":"/Users/owner/elsewhere","kind":"interactive","startedAt":1796263449647,"sessionId":"0c46968e-f033-4a32-bcc4-dcbcfe4040c6","name":"atlas.session","status":"idle"}
        ]"#,
    )
    .unwrap();

    let refused = test.workspace.start_standalone(&folder, "session", &listed);
    let not_restored = test.workspace.restore_standalone(
        ("atlas", &folder),
        "session",
        &folder,
        Some("5848f792-6091-4f71-b52f-898b2cf6064e"),
        &listed,
    );

    assert_eq!(
        refused,
        Err(
            "已有会话使用名称 atlas.session（进程 37993，在 /Users/owner/elsewhere）。".to_string()
        )
    );
    assert_eq!(
        not_restored,
        Err(Failure::Refused {
            reason: Reason::NameTaken {
                session_name: "atlas.session".to_string()
            }
        })
    );
    assert_eq!(started(&test.tmux).unwrap(), []);
}

// session-workspace-creation::US-006/AC-04
#[test]
fn a_name_is_refused_for_either_kind_while_a_session_of_the_other_kind_has_it_running_or_ended() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let dispatcher = test
        .workspace
        .start_dispatcher(&folder, "lead", &no_sessions())
        .unwrap();
    let standalone = test
        .workspace
        .start_standalone(&folder, "notes", &no_sessions())
        .unwrap();
    let refusals = |workspace: &session_workspace::dispatcher::Workspace| {
        [
            workspace.start_standalone(&folder, "lead", &no_sessions()),
            workspace.start_dispatcher(&folder, "notes", &no_sessions()),
            workspace.start_standalone(&folder, "notes", &no_sessions()),
        ]
    };
    let expected = [
        Err("atlas 已有名为 lead 的主会话。".to_string()),
        Err("atlas 已有名为 notes 的普通会话。".to_string()),
        Err("atlas 已有名为 notes 的普通会话。".to_string()),
    ];

    let while_running = refusals(&test.workspace);
    test.end(&dispatcher);
    test.end(&standalone);
    let once_ended = refusals(&test.reopened());

    assert_eq!(while_running, expected);
    assert_eq!(once_ended, expected);
    assert_eq!(started(&test.tmux).unwrap(), []);
}
