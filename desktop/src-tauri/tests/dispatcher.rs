//! Starting dispatchers in the app's tmux server and typing into the one that is selected.
//!
//! Gap: the variables the app's tmux server must not inherit (`TMUX`, Claude Code's own) are removed only when the
//! test run has them, as one inside Claude Code does; no case sets them or checks that they are gone.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{GIT, git, repository, wait_for, write_executable};
use session_workspace::dispatcher::Workspace;
use session_workspace::terminal::Terminal;
use session_workspace::tmux::Tmux;

const WAIT: Duration = Duration::from_secs(10);

/// A workspace on a tmux server of its own, which is shut down when the test ends.
struct TestWorkspace {
    workspace: Workspace,
    tmux: Tmux,
    tmux_bin: PathBuf,
    socket: String,
    dir: tempfile::TempDir,
}

impl TestWorkspace {
    /// `claude` is the stand-in's script body; it runs in place of Claude Code.
    fn new(claude: &str) -> TestWorkspace {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        fs::create_dir(&bin).unwrap();
        write_executable(&bin.join("claude"), claude);
        // Stands in for the owner's login shell: drops the login and interactive flags and runs the rest with sh.
        write_executable(
            &bin.join("login-shell"),
            "#!/bin/sh\nshift 2\nexec /bin/sh \"$@\"\n",
        );
        let socket = format!(
            "session-workspace-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::var_os("PATH").unwrap();
        let tmux_bin = std::env::split_paths(&path)
            .map(|dir| dir.join("tmux"))
            .find(|bin| bin.is_file())
            .expect("tmux on PATH");
        let tmux = Tmux::new(tmux_bin.clone(), socket.clone(), path);
        let workspace = Workspace::new(
            tmux.clone(),
            bin.join("login-shell"),
            bin.join("claude"),
            PathBuf::from(GIT),
        );
        TestWorkspace {
            workspace,
            tmux,
            tmux_bin,
            socket,
            dir,
        }
    }

    /// A workspace on the same server, as the app has after it is opened again.
    fn reopened(&self) -> Workspace {
        let bin = self.dir.path().join("bin");
        Workspace::new(
            self.tmux.clone(),
            bin.join("login-shell"),
            bin.join("claude"),
            PathBuf::from(GIT),
        )
    }

    /// Two repositories both named `atlas`, in `play/` and `work/`, and a linked worktree of the second in
    /// `wt/atlas-fix`.
    fn two_atlases(&self) -> [PathBuf; 3] {
        let play = self.dir.path().join("play").join("atlas");
        let work = self.dir.path().join("work").join("atlas");
        let worktree = self.dir.path().join("wt").join("atlas-fix");
        repository(&play, &[]);
        repository(&work, &[]);
        git(
            &work,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "fix",
                worktree.to_str().unwrap(),
            ],
        );
        [play, work, worktree].map(|folder| fs::canonicalize(folder).unwrap())
    }

    fn end(&self, id: &str) {
        let status = Command::new(&self.tmux_bin)
            .args(["-L", &self.socket, "kill-session", "-t", id])
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn folder(&self, name: &str) -> PathBuf {
        let folder = self.dir.path().join(name);
        fs::create_dir(&folder).unwrap();
        fs::canonicalize(folder).unwrap()
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let tmux = |args: &[&str]| {
            Command::new(&self.tmux_bin)
                .args(["-L", &self.socket])
                .args(args)
                .output()
        };
        let socket_path = tmux(&["display-message", "-p", "#{socket_path}"]).ok();
        let _ = tmux(&["kill-server"]);
        // tmux leaves the socket file behind.
        if let Some(output) = socket_path {
            let _ = fs::remove_file(String::from_utf8_lossy(&output.stdout).trim_end());
        }
    }
}

fn read(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

/// Each listed dispatcher as its project's name and key, its own name and its folder.
fn listed(workspace: &Workspace) -> Vec<(String, PathBuf, String, PathBuf)> {
    let mut listed: Vec<_> = workspace
        .dispatchers()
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

// session-workspace::US-001/AC-05
#[test]
fn before_its_first_dispatcher_the_workspace_has_no_server_and_lists_nothing() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");

    assert_eq!(test.workspace.dispatchers().unwrap(), []);
    assert_eq!(test.tmux.client_ttys().unwrap(), Vec::<PathBuf>::new());
}

// session-workspace::US-001/AC-01, session-workspace::US-001/AC-04, session-workspace::REQ-001/AC-02,
// session-workspace::REQ-002/AC-03
#[test]
fn a_started_dispatcher_runs_claude_in_its_folder_and_is_listed_under_its_project() {
    let test = TestWorkspace::new(
        "#!/bin/sh\n{ pwd -P; echo $$; for arg; do echo \"$arg\"; done; } > ../launch.tmp && mv ../launch.tmp ../launch\nexec cat\n",
    );
    let folder = test.folder("我的 notes");

    test.workspace
        .start_dispatcher(&folder, "dispatcher")
        .unwrap();

    let launch = wait_for(WAIT, "the stand-in to start", || {
        read(&test.dir.path().join("launch"))
    });
    let launch: Vec<&str> = launch.lines().collect();
    assert_eq!(launch[0], folder.to_str().unwrap());
    assert_eq!(launch[2..], ["-n", "我的 notes.dispatcher"]);
    let listed = test.workspace.dispatchers().unwrap();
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

// Claude Code asks the tmux it runs in, as the stand-in does here, whether focus events are on; when they are not, it
// tells the owner to turn them on in a tmux configuration that the app's server never reads.
#[test]
fn claude_in_a_dispatcher_finds_its_tmux_reporting_focus_events() {
    let test = TestWorkspace::new(
        "#!/bin/sh\ntmux show -gv focus-events > ../focus.tmp 2>&1; mv ../focus.tmp ../focus\nexec cat\n",
    );
    let folder = test.folder("atlas");

    test.workspace
        .start_dispatcher(&folder, "dispatcher")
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
        .start_dispatcher(&alpha, "dispatcher")
        .unwrap();
    let b = test
        .workspace
        .start_dispatcher(&bravo, "dispatcher")
        .unwrap();
    let shown = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&shown);
    let mut terminal = Terminal::attach(&test.tmux, &a, 80, 24, move |bytes| {
        sink.lock().unwrap().extend_from_slice(bytes)
    })
    .unwrap();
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
        test.workspace.start_dispatcher(folder, name).unwrap();
    }

    let arguments = |folder: &Path| {
        wait_for(WAIT, "the stand-in to start", || {
            read(&folder.join(".claude-args"))
        })
    };
    assert_eq!(arguments(&work), "-n\natlas-2.dispatcher\n");
    assert_eq!(arguments(&worktree), "-n\natlas-2.lead\n");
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
    assert_eq!(listed(&test.workspace), expected);
}

// session-workspace::US-001/AC-03
#[test]
fn a_name_another_dispatcher_of_the_project_has_is_refused_from_any_of_its_worktrees() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let [play, work, worktree] = test.two_atlases();
    test.workspace
        .start_dispatcher(&play, "dispatcher")
        .unwrap();
    test.workspace
        .start_dispatcher(&work, "dispatcher")
        .unwrap();

    let refused = test.workspace.start_dispatcher(&worktree, "dispatcher");

    assert_eq!(
        refused,
        Err("atlas-2 已有名为 dispatcher 的主会话。".to_string())
    );
    assert_eq!(test.workspace.dispatchers().unwrap().len(), 2);
}

// session-workspace::REQ-001/AC-03
#[test]
fn a_numbered_project_keeps_its_name_after_the_other_one_leaves_and_the_app_is_reopened() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let [play, work, worktree] = test.two_atlases();
    let first = test
        .workspace
        .start_dispatcher(&play, "dispatcher")
        .unwrap();
    test.workspace
        .start_dispatcher(&work, "dispatcher")
        .unwrap();
    test.end(&first);

    let reopened = test.reopened();

    assert_eq!(
        listed(&reopened),
        [(
            "atlas-2".to_string(),
            work.clone(),
            "dispatcher".to_string(),
            work.clone()
        )]
    );
    let joining = reopened.place(&worktree).unwrap();
    assert_eq!(
        (joining.project.name.as_str(), joining.joins),
        ("atlas-2", true)
    );
    let returning = reopened.place(&play).unwrap();
    assert_eq!(
        (
            returning.project.name.as_str(),
            returning.joins,
            returning.renamed_from
        ),
        ("atlas", false, None)
    );
}
