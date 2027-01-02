//! Command lines in the app's tmux server, shown in the drawer's terminal and typed into. Each case has a server of its
//! own, and its shells a home folder of its own, so that no profile of the owner's is read. `tmux` typed in one finds its
//! servers in a folder of the case's own, and only ever asks for the path of its socket.
//!
//! What the window does with them (the drawer, the keyboard focus, the keys) is in desktop/tests/session-workspace.test.tsx
//! and desktop/e2e/session-workspace-command-line.e2e.ts.

mod common;

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime};

use common::{TestWorkspace, no_sessions, wait_for, write_executable};
use session_workspace::command_line::{
    CommandLine, Drawer, Ended, NotOpened, Opening, Wanted, list,
};
use session_workspace::dispatcher::{started, worker_panes};
use session_workspace::keeper;
use session_workspace::removal;
use session_workspace::tmux::Tmux;

const WAIT: Duration = Duration::from_secs(10);

/// The command lines of a test workspace, with the window's part played by the test: what each terminal was given to
/// show, and what was said of one that ended.
struct Lines {
    test: TestWorkspace,
    /// The home folder of the shells.
    home: PathBuf,
    shell: PathBuf,
    drawer: Drawer,
    printed: Arc<Mutex<HashMap<u32, Vec<u8>>>>,
    say_ended: Sender<Ended>,
    ended: Receiver<Ended>,
}

impl Lines {
    /// Command lines of the login shell zsh, whose profile sets a variable.
    fn new() -> Lines {
        let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
        let home = test.folder("home");
        fs::write(home.join(".zprofile"), "export PROFILE_READ=yes\n").unwrap();
        fs::write(home.join(".zshrc"), "PROMPT='ready> '\n").unwrap();
        let (say_ended, ended) = channel();
        Lines {
            test,
            home,
            shell: PathBuf::from("/bin/zsh"),
            drawer: Drawer::default(),
            printed: Arc::default(),
            say_ended,
            ended,
        }
    }

    /// The folder in which `tmux` typed in a command line finds its servers.
    fn own_tmux(&self) -> PathBuf {
        self.home.join("tmux")
    }

    fn show_with(
        &self,
        tmux: &Tmux,
        terminal: u32,
        project: &Path,
        folder: &Path,
        id: Option<&str>,
    ) -> Result<Option<CommandLine>, NotOpened> {
        fs::create_dir_all(self.own_tmux()).unwrap();
        let own_tmux = self.own_tmux();
        let environment: [(&str, &OsStr); 2] = [
            ("HOME", self.home.as_os_str()),
            ("TMUX_TMPDIR", own_tmux.as_os_str()),
        ];
        let opening = Opening {
            tmux,
            login_shell: &self.shell,
            environment: &environment,
        };
        let wanted = Wanted {
            terminal,
            project: (
                project.file_name().unwrap().to_string_lossy().into_owned(),
                project.to_path_buf(),
            ),
            folder: folder.to_path_buf(),
            id: id.map(str::to_string),
            cols: 80,
            rows: 24,
        };
        let printed = Arc::clone(&self.printed);
        let say_ended = self.say_ended.clone();
        self.drawer.show(
            &opening,
            &wanted,
            move |bytes: &[u8]| {
                let mut printed = printed.lock().unwrap();
                printed.entry(terminal).or_default().extend(bytes);
            },
            move |ended| {
                let _ = say_ended.send(ended);
            },
        )
    }

    /// Shows the command line that the drawer shows when it is opened for `folder` of the project `project`.
    fn show(&self, terminal: u32, project: &Path, folder: &Path) -> CommandLine {
        self.show_with(&self.test.tmux, terminal, project, folder, None)
            .unwrap()
            .unwrap()
    }

    fn type_in(&self, terminal: u32, keys: &str) {
        self.drawer.typed(terminal);
        self.drawer
            .with_client(terminal, |client| client.input(keys.as_bytes()))
            .unwrap();
    }

    fn printed(&self, terminal: u32) -> String {
        let printed = self.printed.lock().unwrap();
        String::from_utf8_lossy(printed.get(&terminal).map_or(&[], Vec::as_slice)).into_owned()
    }

    fn wait_for_text(&self, terminal: u32, text: &str) {
        let until = Instant::now() + WAIT;
        while !self.printed(terminal).contains(text) {
            let printed = self.printed(terminal);
            assert!(Instant::now() < until, "no {text:?} in {printed:?}");
            sleep(Duration::from_millis(25));
        }
    }

    /// Waits until the shell in `terminal` has shown its prompt, whose last space tmux may draw by moving the cursor.
    fn wait_for_prompt(&self, terminal: u32) {
        self.wait_for_text(terminal, "ready>");
    }

    /// A tmux that runs the shell command `first` when it is asked for something that holds `command`, and then does what
    /// it is asked for.
    fn tmux_that(&self, command: &str, first: &str) -> Tmux {
        let program = self.test.dir.path().join("tmux-that");
        let real = self.test.tmux_bin.display();
        let script = format!(
            "#!/bin/sh\ncase \" $* \" in *' {command} '*) {first};; esac\nexec '{real}' \"$@\"\n"
        );
        write_executable(&program, &script);
        let path = std::env::var_os("PATH").unwrap();
        Tmux::new(program, self.test.socket.clone(), path)
    }

    fn open(&self) -> Vec<String> {
        list(&self.test.tmux)
            .unwrap()
            .into_iter()
            .map(|line| line.id)
            .collect()
    }

    /// What the file `path` holds once it is there with a whole line in it.
    fn written(&self, path: &Path) -> String {
        wait_for(WAIT, &format!("{} to be written", path.display()), || {
            fs::read_to_string(path)
                .ok()
                .filter(|text| text.ends_with('\n'))
        })
    }
}

fn is_running(pid: &str) -> bool {
    Command::new("/bin/kill")
        .args(["-0", pid])
        .output()
        .unwrap()
        .status
        .success()
}

// docs/specs/session-workspace-command-line.md, "A command line's tmux session";
// session-workspace-command-line::US-002/AC-03
#[test]
fn a_command_line_is_known_by_its_own_marks_and_is_no_session_of_any_kind() {
    let lines = Lines::new();
    let atlas = lines.test.folder("我的 atlas");

    let line = lines.show(1, &atlas, &atlas);

    assert_eq!(list(&lines.test.tmux), Ok(vec![line.clone()]));
    assert_eq!(line.project, "我的 atlas");
    assert_eq!(line.project_key, atlas);
    assert_eq!(line.folder, atlas);
    let options = lines.test.tmux_command(&["show-options", "-t", &line.id]);
    let mut named: Vec<&str> = options
        .lines()
        .filter_map(|option| option.split(' ').next())
        .collect();
    named.sort_unstable();
    assert_eq!(
        named,
        [
            "@sw-command-line",
            "@sw-folder",
            "@sw-project",
            "@sw-project-key",
            "key-table"
        ]
    );
    assert_eq!(started(&lines.test.tmux).unwrap(), []);
    assert_eq!(worker_panes(&lines.test.tmux).unwrap(), []);
    assert_eq!(keeper::running(&lines.test.tmux).unwrap(), []);
}

// session-workspace-command-line::REQ-002
#[test]
fn a_command_line_is_the_login_shell_and_tmux_typed_in_it_is_not_the_apps() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let line = lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);

    lines.type_in(
        1,
        "[[ -o login && -o interactive ]] && echo login $$ > shell; printenv > environment\r",
    );
    let shell = lines.written(&atlas.join("shell"));
    assert_eq!(shell.trim(), format!("login {}", line.shell.unwrap()));
    let environment = lines.written(&atlas.join("environment"));
    let has = |name: &str| environment.lines().any(|each| each.starts_with(name));
    assert!(has("PROFILE_READ=yes"), "{environment}");
    for name in [
        "TMUX=",
        "TMUX_PANE=",
        "CLAUDE_SESSION_POOL_",
        "SESSION_WORKSPACE_",
    ] {
        assert!(!has(name), "{name} in {environment}");
    }

    // Asks for the path of the socket alone; there is no server on it, which the answer names.
    let program = lines.test.tmux_bin.display();
    lines.type_in(
        1,
        &format!("{program} display-message -p '#{{socket_path}}' > socket 2>&1\r"),
    );
    let socket = lines.written(&atlas.join("socket"));
    let own = lines.own_tmux();
    assert!(socket.contains(own.to_str().unwrap()), "{socket}");
    assert!(!socket.contains(&lines.test.socket), "{socket}");
}

// session-workspace-command-line::US-001/AC-08, session-workspace-command-line::REQ-001/AC-02
#[test]
fn each_folder_has_a_command_line_of_its_own_and_gets_what_is_typed_in_its_terminal_alone() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let fix = lines.test.folder("atlas-fix");

    let first = lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);
    lines.type_in(1, "echo one >> typed\r");
    assert_eq!(lines.written(&atlas.join("typed")), "one\n");

    let second = lines.show(2, &atlas, &fix);
    lines.wait_for_prompt(2);
    assert_ne!(second.id, first.id);
    // Left over from the terminal before, which the window has no more.
    lines.type_in(1, "echo lost >> typed\r");
    lines.type_in(2, "echo two >> typed\r");
    assert_eq!(lines.written(&fix.join("typed")), "two\n");

    // Closed and opened again, also by a path with a symbolic link in it.
    lines.drawer.leave(2);
    let link = lines.test.dir.path().join("link");
    symlink(&atlas, &link).unwrap();
    assert_eq!(lines.show(3, &atlas, &link), first);
    lines.type_in(2, "echo lost >> typed\r");
    lines.type_in(3, "echo three >> typed\r");
    wait_for(WAIT, "what was typed in terminal 3", || {
        (lines.written(&atlas.join("typed")) == "one\nthree\n").then_some(())
    });
    assert_eq!(lines.written(&fix.join("typed")), "two\n");
    assert_eq!(lines.open(), [first.id, second.id]);
}

// session-workspace-command-line::US-001/AC-08, session-workspace-command-line::US-002/AC-01
#[test]
fn the_drawer_shows_the_one_it_showed_last_for_a_folder_and_opened_anew_the_first_one() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let fix = lines.test.folder("atlas-fix");
    let other = lines.test.folder("other");
    let first = lines.show(1, &atlas, &atlas);
    let second = lines.show(2, &atlas, &fix);
    lines.show(3, &other, &other);

    // Opened for the first folder, the drawer came to show the second one's.
    let shown = lines.show_with(&lines.test.tmux, 4, &atlas, &atlas, Some(&second.id));
    assert_eq!(shown.unwrap(), Some(second.clone()));
    lines.drawer.leave(4);
    assert_eq!(lines.show(5, &atlas, &atlas), second);

    // That one has ended, so that the first one opened in the folder is shown; without one there is a new one.
    lines.drawer.leave(5);
    lines.test.end(&second.id);
    assert_eq!(lines.show(6, &atlas, &atlas), first);
    let new = lines.show(7, &atlas, &fix);
    assert_ne!(new.id, second.id);

    // The app is opened anew.
    let reopened = Lines {
        drawer: Drawer::default(),
        ..lines
    };
    assert_eq!(reopened.open().len(), 3);
    assert_eq!(reopened.show(8, &atlas, &atlas), first);
}

// session-workspace-command-line::US-004/AC-05, session-workspace-command-line::US-001/AC-10
#[test]
fn when_a_shell_ends_the_next_command_line_of_its_project_is_named_and_else_the_one_before() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let folders = ["a", "b", "c"].map(|name| lines.test.folder(name));
    let [a, b, c] = [1, 2, 3].map(|at| lines.show(at, &atlas, &folders[at as usize - 1]).id);
    let other = lines.test.folder("other");
    lines.show(4, &other, &other);
    let end = |terminal: u32, id: &str| {
        lines
            .show_with(&lines.test.tmux, terminal, &atlas, &atlas, Some(id))
            .unwrap()
            .unwrap();
        lines.type_in(terminal, "exit\r");
        lines.ended.recv_timeout(WAIT).unwrap()
    };
    let ended = |terminal: u32, next: Option<&str>| Ended {
        terminal,
        at_start: None,
        next: next.map(str::to_string),
    };

    assert_eq!(end(5, &b), ended(5, Some(&c)));
    assert_eq!(end(6, &c), ended(6, Some(&a)));
    assert_eq!(end(7, &a), ended(7, None));
    // The one asked for has ended, and its project has no other.
    let gone = lines.show_with(&lines.test.tmux, 8, &atlas, &atlas, Some(&a));
    assert_eq!(gone, Ok(None));
    assert_eq!(lines.open().len(), 1);
}

// session-workspace-command-line::US-004/AC-05
#[test]
fn one_that_ends_as_it_is_to_be_shown_gives_way_to_the_next_which_stays() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let [a, b] = ["a", "b"].map(|name| lines.test.folder(name));
    let first = lines.show(1, &atlas, &a);
    lines.drawer.typed(1);
    let second = lines.show(2, &atlas, &b);
    lines.drawer.leave(2);

    // The first one is there when the app looks at the command lines, and gone when its client starts.
    let kill = format!(
        "'{}' -L '{}' kill-session -t '{}'",
        lines.test.tmux_bin.display(),
        lines.test.socket,
        first.id
    );
    let tmux = lines.tmux_that(&format!("attach-session -t {}", first.id), &kill);
    let shown = lines.show_with(&tmux, 3, &atlas, &atlas, Some(&first.id));

    assert_eq!(shown, Ok(Some(second.clone())));
    lines.type_in(3, "echo typed > typed\r");
    assert_eq!(lines.written(&b.join("typed")), "typed\n");
    assert!(lines.ended.try_recv().is_err(), "the second one goes on");
    assert_eq!(lines.open(), [second.id]);
}

// session-workspace-command-line::US-001/AC-10
#[test]
fn a_shell_that_ends_as_it_starts_is_named() {
    for (script, name) in [("exit 3", "at-once"), ("sleep 1", "soon")] {
        let mut lines = Lines::new();
        let atlas = lines.test.folder("atlas");
        lines.shell = lines.test.dir.path().join(name);
        write_executable(&lines.shell, &format!("#!/bin/sh\n{script}\n"));

        // One that ends at once may have done so before or after its terminal was there.
        match lines.show_with(&lines.test.tmux, 1, &atlas, &atlas, None) {
            Err(NotOpened::ShellEnded { shell }) => assert_eq!(shell, name),
            shown => {
                assert!(shown.unwrap().is_some());
                let ended = lines.ended.recv_timeout(WAIT).unwrap();
                assert_eq!(ended.at_start.as_deref(), Some(name));
            }
        }
        assert_eq!(lines.open(), Vec::<String>::new());
    }
}

// session-workspace-command-line::US-001/AC-10
#[test]
fn a_shell_ends_as_it_starts_in_whichever_terminal_shows_it_and_not_once_something_was_typed() {
    for (typed, at_start) in [(None, Some("waits")), (Some("x"), None)] {
        let mut lines = Lines::new();
        let atlas = lines.test.folder("atlas");
        lines.shell = lines.test.dir.path().join("waits");
        let ends = lines.home.join("ends");
        let script = "#!/bin/sh\nwhile [ ! -e \"$HOME/ends\" ]; do sleep 0.05; done\n";
        write_executable(&lines.shell, script);

        // The drawer is closed and opened again while the shell starts.
        let line = lines.show(1, &atlas, &atlas);
        if let Some(keys) = typed {
            lines.type_in(1, keys);
        }
        lines.drawer.leave(1);
        assert_eq!(lines.show(2, &atlas, &atlas), line);
        fs::write(ends, "").unwrap();

        let ended = lines.ended.recv_timeout(WAIT).unwrap();
        assert_eq!((ended.terminal, ended.at_start.as_deref()), (2, at_start));
    }
}

// session-workspace-command-line::US-001/AC-09, session-workspace-command-line::US-001/AC-10
#[test]
fn none_is_opened_where_the_folder_is_gone_or_tmux_refuses() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let gone = lines.test.dir.path().join("atlas-fix");
    assert_eq!(
        lines.show_with(&lines.test.tmux, 1, &atlas, &gone, None),
        Err(NotOpened::FolderGone)
    );

    let refuses = lines.tmux_that(
        "new-session",
        "echo 'create session failed: too many ptys' >&2; exit 1",
    );
    assert_eq!(
        lines.show_with(&refuses, 2, &atlas, &atlas, None),
        Err(NotOpened::Refused {
            text: "create session failed: too many ptys".to_string()
        })
    );
    assert_eq!(lines.open(), Vec::<String>::new());
}

// session-workspace-command-line::US-004/AC-01
#[test]
fn what_the_shell_leaves_running_goes_on_after_exit() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);

    lines.type_in(1, "nohup sleep 300 > /dev/null 2>&1 &\recho $! > left\r");
    let left = lines.written(&atlas.join("left"));
    // zsh asks for a second one while a job runs.
    lines.type_in(1, "exit\rexit\r");
    lines.ended.recv_timeout(WAIT).unwrap();

    assert_eq!(lines.open(), Vec::<String>::new());
    assert!(is_running(left.trim()));
    Command::new("/bin/kill").arg(left.trim()).status().unwrap();
}

// session-workspace-command-line::US-002/AC-01
#[test]
fn a_command_prints_on_while_no_terminal_shows_it() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let line = lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);
    lines.type_in(
        1,
        "for at in {1..20}; do echo tick-$at; sleep 0.05; done; echo done > finished\r",
    );
    lines.wait_for_text(1, "tick-1");

    lines.drawer.leave(1);
    wait_for(WAIT, "the client to go", || {
        lines
            .test
            .tmux
            .client_ttys()
            .unwrap()
            .is_empty()
            .then_some(())
    });
    lines.written(&atlas.join("finished"));
    assert!(!lines.printed(1).contains("tick-20"));

    assert_eq!(lines.show(2, &atlas, &atlas), line);
    lines.wait_for_text(2, "tick-20");
    assert!(lines.ended.try_recv().is_err(), "leaving it is no end");
}

// session-workspace-command-line::US-001/AC-06
#[test]
fn its_folder_is_the_one_its_shell_is_in_and_not_the_one_a_command_works_in() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let inner = atlas.join("inner");
    fs::create_dir(&inner).unwrap();
    let line = lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);
    assert_eq!(line.shell_folder(), atlas);

    lines.type_in(
        1,
        "(cd /usr && echo there > \"$OLDPWD/elsewhere\" && sleep 300)\r",
    );
    lines.written(&atlas.join("elsewhere"));
    assert_eq!(line.shell_folder(), atlas);

    lines.type_in(1, "\u{3}");
    lines.type_in(1, "cd inner && pwd -P > ../moved\r");
    lines.written(&atlas.join("moved"));
    assert_eq!(line.shell_folder(), inner);

    lines.test.end(&line.id);
    wait_for(WAIT, "the folder it was opened in", || {
        (line.shell_folder() == atlas).then_some(())
    });
}

/// The presses of the mouse that tmux's own key table has something bound to, as a terminal sends them: each button
/// alone, twice, three times and with each modifier key, a drag with each, and the wheel.
fn presses() -> Vec<String> {
    let mut presses = Vec::new();
    for modifier in [0, 4, 8, 16] {
        for button in [0, 1, 2].map(|button| button + modifier) {
            let click = format!("\u{1b}[<{button};6;3M\u{1b}[<{button};6;3m");
            presses.extend([click.clone(), click.repeat(2), click.repeat(3)]);
            let moved = button + 32;
            presses.push(format!(
                "\u{1b}[<{button};6;3M\u{1b}[<{moved};20;8M\u{1b}[<{moved};40;12M\u{1b}[<{button};40;12m"
            ));
        }
        for wheel in [64, 65].map(|wheel| wheel + modifier) {
            presses.push(format!("\u{1b}[<{wheel};6;3M"));
        }
    }
    presses
}

// session-workspace-command-line::REQ-001/AC-06
#[test]
fn the_mouse_opens_no_menu_and_divides_nothing() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    let line = lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);

    for press in presses() {
        lines.type_in(1, &press);
    }
    lines.type_in(1, "echo after > pressed\r");
    lines.written(&atlas.join("pressed"));
    let counts = "#{window_panes} #{session_windows} #{pane_in_mode}";
    let counted = lines
        .test
        .tmux_command(&["display-message", "-p", "-t", &line.id, counts]);
    assert_eq!(counted, "1 1 0");
    assert!(!lines.printed(1).contains("Kill"), "{}", lines.printed(1));

    // The same presses do open tmux's menu where its own key table holds, so that one would have been seen.
    lines
        .test
        .tmux_command(&["set-option", "-t", &line.id, "key-table", "root"]);
    lines.drawer.leave(1);
    lines.show(2, &atlas, &atlas);
    lines.wait_for_prompt(2);
    lines.type_in(2, "\u{1b}[<2;6;3M");
    lines.wait_for_text(2, "Kill");
}

// session-workspace-command-line::REQ-001/AC-06, session-workspace-command-line::REQ-001/AC-04
#[test]
fn a_program_that_takes_the_mouse_gets_it_and_pasted_text_is_a_paste_where_one_is_asked_for() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);

    // Several lines pasted at the prompt of zsh, which asks for pastes: none runs.
    lines.type_in(1, "\u{1b}[200~touch one\rtouch two\r\u{1b}[201~");
    lines.wait_for_text(1, "touch two");
    lines.type_in(1, "\u{3}");
    // `cat` asks for none: it gets the lines as if they were typed.
    lines.type_in(1, "cat > pasted\r");
    wait_for(WAIT, "cat to read", || {
        atlas.join("pasted").exists().then_some(())
    });
    lines.type_in(1, "\u{1b}[200~three\rfour\r\u{1b}[201~\u{4}");
    lines.type_in(1, "echo end > ended\r");
    lines.written(&atlas.join("ended"));
    assert_eq!(lines.written(&atlas.join("pasted")), "three\nfour\n");
    assert!(!atlas.join("one").exists() && !atlas.join("two").exists());

    let presses = "\u{1b}[<2;6;3M\u{1b}[<2;6;3m\u{1b}[<64;6;3M";
    write_executable(
        &atlas.join("takes-the-mouse"),
        &format!(
            "#!/bin/zsh\nstty raw -echo\nprintf '\\033[?1000h\\033[?1006hlistening'\ndd bs=1 count={} of=presses 2>/dev/null\nprintf '\\033[?1000l\\033[?1006l'\nstty sane\necho end > read\n",
            presses.len()
        ),
    );
    lines.type_in(1, "./takes-the-mouse\r");
    lines.wait_for_text(1, "listening");
    lines.type_in(1, presses);
    lines.written(&atlas.join("read"));
    assert_eq!(fs::read_to_string(atlas.join("presses")).unwrap(), presses);
}

// docs/specs/session-workspace-command-line.md, "Failure modes and boundaries", the row on sequences that ask the terminal
// for more than drawing
#[test]
fn what_a_command_prints_sets_neither_the_clipboard_nor_a_title() {
    let lines = Lines::new();
    let atlas = lines.test.folder("atlas");
    lines.show(1, &atlas, &atlas);
    lines.wait_for_prompt(1);

    lines.type_in(
        1,
        "printf '\\033]52;c;c2VjcmV0\\a\\033]2;a-title\\a\\033]0;a-title\\a'; echo all-$((40 + 2))\r",
    );
    lines.wait_for_text(1, "all-42");
    let printed = lines.printed(1);
    assert!(!printed.contains("\u{1b}]52;"), "{printed:?}");
    assert!(!printed.contains("\u{1b}]2;"), "{printed:?}");
    assert!(!printed.contains("\u{1b}]0;"), "{printed:?}");
}

// session-workspace-command-line::US-002/AC-03, session-workspace-command-line::US-002/AC-05
#[test]
fn removing_and_restoring_sessions_leaves_command_lines_as_they_are_and_a_new_server_has_none() {
    let lines = Lines::new();
    let test = &lines.test;
    let atlas = test.folder("atlas");
    let id = test
        .workspace
        .start_dispatcher(&atlas, "dispatcher", &no_sessions())
        .unwrap();
    let line = lines.show(1, &atlas, &atlas);

    test.end(&id);
    removal::remove(
        &test.saved,
        &test.tmux,
        &atlas,
        "dispatcher",
        SystemTime::now(),
    )
    .unwrap();
    let restore = || {
        test.workspace
            .restore_dispatcher(
                ("atlas", &atlas),
                "dispatcher",
                &atlas,
                None,
                &no_sessions(),
            )
            .unwrap()
    };
    restore();
    assert_eq!(list(&test.tmux), Ok(vec![line.clone()]));

    // The server of this test alone is ended, as by a restart of the Mac. The new one gives its ids from the start again.
    test.tmux_command(&["kill-server"]);
    let ended = lines.ended.recv_timeout(WAIT).unwrap();
    assert_eq!(ended.next, None);
    assert_eq!(list(&test.tmux).unwrap(), []);
    let restored = [restore(), {
        test.workspace
            .start_standalone(&atlas, "notes", &no_sessions())
            .unwrap()
    }];
    assert!(restored.contains(&line.id), "the id is a session's now");
    assert_eq!(list(&test.tmux).unwrap(), []);
    let new = lines.show(2, &atlas, &atlas);
    assert!(!restored.contains(&new.id));
}
