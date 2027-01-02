//! Command lines (docs/specs/session-workspace-command-line.md): each one is the owner's login shell in a tmux session of
//! its own in the app's server, known by the tmux user options the app gives it. The window shows one at a time, in its
//! drawer.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::dispatcher::{FOLDER, PROJECT, PROJECT_KEY};
use crate::folder::resolved;
use crate::process::working_folder;
use crate::terminal::Terminal;
use crate::tmux::{Tmux, session_number};

/// The tmux user option that marks the tmux session of a command line.
const MARK: &str = "@sw-command-line";

/// The key table of a command line's tmux session, in place of tmux's `root`. Nothing is bound in it, so that whatever is
/// typed or done with the mouse goes to the program in the terminal: what `root` binds to the mouse opens tmux's menus,
/// from which a command line can be ended, and divides it (session-workspace-command-line::REQ-001/AC-06).
const KEY_TABLE: &str = "command-line";

/// Runs the shell as the process of the tmux session itself, without the variables by which a program finds the tmux
/// server it runs in, so that `tmux` typed in the command line reaches the owner's own server and never the one their
/// sessions run in (session-workspace-command-line::REQ-002).
const WITHOUT_TMUX: [&str; 5] = ["/usr/bin/env", "-u", "TMUX", "-u", "TMUX_PANE"];

/// A shell that ends sooner after its start, with nothing typed into it, has ended as it started
/// (session-workspace-command-line::US-001/AC-10).
const STARTING: Duration = Duration::from_secs(5);

/// A command line that is open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandLine {
    /// The tmux session's id.
    pub id: String,
    pub project: String,
    pub project_key: PathBuf,
    /// The folder in which it was opened.
    pub folder: PathBuf,
    /// The process of its shell.
    pub shell: Option<u32>,
    /// When it was opened, in seconds since the epoch.
    pub created: u64,
}

impl CommandLine {
    /// Whether `other` is this command line: a tmux server started anew gives the same ids again.
    fn is(&self, other: &CommandLine) -> bool {
        self.id == other.id && self.created == other.created
    }

    /// The folder in which its shell is, and while the system does not tell, the one in which it was opened.
    pub fn shell_folder(&self) -> PathBuf {
        self.shell
            .and_then(working_folder)
            .unwrap_or_else(|| self.folder.clone())
    }
}

/// A command line as the window is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandLineView {
    id: String,
    project_key: PathBuf,
    /// The folder in which its shell is.
    folder: PathBuf,
}

impl From<&CommandLine> for CommandLineView {
    fn from(line: &CommandLine) -> CommandLineView {
        CommandLineView {
            id: line.id.clone(),
            project_key: line.project_key.clone(),
            folder: line.shell_folder(),
        }
    }
}

/// Why the drawer shows no command line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NotOpened {
    /// The folder in which it was to be opened is gone (session-workspace-command-line::US-001/AC-09).
    FolderGone,
    /// tmux opened none, in its own words (session-workspace-command-line::US-001/AC-10).
    Refused { text: String },
    /// The shell of this name ended as it started (session-workspace-command-line::US-001/AC-10).
    ShellEnded { shell: String },
}

impl NotOpened {
    pub fn refused(text: String) -> NotOpened {
        NotOpened::Refused { text }
    }
}

/// Every command line that is open in the app's server `tmux`, in the order in which they were opened.
pub fn list(tmux: &Tmux) -> Result<Vec<CommandLine>, String> {
    let fields = [
        "#{session_id}".to_string(),
        format!("#{{{MARK}}}"),
        format!("#{{{PROJECT}}}"),
        format!("#{{{PROJECT_KEY}}}"),
        format!("#{{{FOLDER}}}"),
        "#{pane_pid}".to_string(),
        "#{session_created}".to_string(),
    ];
    let rows = tmux.list_sessions(&fields.each_ref().map(String::as_str))?;
    let mut open: Vec<CommandLine> = rows
        .into_iter()
        .filter_map(|row| match row.as_slice() {
            [id, mark, project, key, folder, shell, created] if !mark.is_empty() => {
                Some(CommandLine {
                    id: id.clone(),
                    project: project.clone(),
                    project_key: PathBuf::from(key),
                    folder: PathBuf::from(folder),
                    shell: shell.parse().ok(),
                    created: created.parse().unwrap_or(0),
                })
            }
            _ => None,
        })
        .collect();
    open.sort_by_key(|line| session_number(&line.id));
    Ok(open)
}

/// How a command line is opened: in the app's server `tmux`, with the owner's login shell.
pub struct Opening<'a> {
    pub tmux: &'a Tmux,
    pub login_shell: &'a Path,
    /// What the shell finds in its environment beside what the server has.
    pub environment: &'a [(&'a str, &'a OsStr)],
}

impl Opening<'_> {
    /// Opens a command line of the project `project`, whose key is `key`, in `folder`.
    pub fn open(&self, (project, key): (&str, &Path), folder: &Path) -> Result<String, NotOpened> {
        if !folder.is_dir() {
            return Err(NotOpened::FolderGone);
        }
        let mut command: Vec<OsString> = WITHOUT_TMUX.map(OsString::from).to_vec();
        command.extend([self.login_shell.into(), "-l".into(), "-i".into()]);
        self.tmux
            .new_session(
                folder,
                self.environment,
                &[
                    (MARK, "1"),
                    (PROJECT, project),
                    (PROJECT_KEY, &key.to_string_lossy()),
                    (FOLDER, &folder.to_string_lossy()),
                    ("key-table", KEY_TABLE),
                ],
                &command,
            )
            .map_err(NotOpened::refused)
    }

    /// The name of the shell.
    fn shell_name(&self) -> String {
        let program = self.login_shell.file_name();
        program
            .unwrap_or(self.login_shell.as_os_str())
            .to_string_lossy()
            .into_owned()
    }
}

/// The one of `open` that the drawer shows when it is opened for `folder` of the project with the key `key`: `last`, which
/// it showed last for them, or else the first one opened in that folder
/// (session-workspace-command-line::US-001/AC-08).
fn for_folder<'a>(
    open: &'a [CommandLine],
    key: &Path,
    folder: &Path,
    last: Option<&CommandLine>,
) -> Option<&'a CommandLine> {
    let folder = resolved(folder);
    let first = || {
        open.iter()
            .find(|line| line.project_key == key && resolved(&line.folder) == folder)
    };
    last.and_then(|last| open.iter().find(|line| line.is(last)))
        .or_else(first)
}

/// The one of `open` with the id `id`, and once that one has ended the next one of its project, whose key is `key`, or
/// after the last one the one before it (session-workspace-command-line::US-004/AC-05).
fn or_next<'a>(open: &'a [CommandLine], key: &Path, id: &str) -> Option<&'a CommandLine> {
    let mut of_project = open.iter().filter(|line| line.project_key == key);
    let number = session_number(id);
    of_project
        .clone()
        .find(|line| session_number(&line.id) >= number)
        .or_else(|| of_project.next_back())
}

/// What the drawer is to show.
#[derive(Debug, Clone)]
pub struct Wanted {
    /// The number of the window's terminal that is to show it. The window has another terminal, with another number, for
    /// each command line it shows, so that what is typed for one reaches no other.
    pub terminal: u32,
    /// The project's name and key.
    pub project: (String, PathBuf),
    /// The folder the drawer was opened for.
    pub folder: PathBuf,
    /// The command line to show, as `or_next` has it. Without one, the one that `for_folder` gives or a new one.
    pub id: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

/// What the window is told once the command line in its terminal `terminal` has ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub terminal: u32,
    /// The name of the shell when it ended as it started (`STARTING`).
    pub at_start: Option<String>,
    /// The id of the command line to show in its place.
    pub next: Option<String>,
}

/// The command line that the window shows, and which it showed last.
#[derive(Clone, Default)]
pub struct Drawer(Arc<Mutex<Held>>);

#[derive(Default)]
struct Held {
    shown: Option<Shown>,
    /// How many clients have been started, which numbers them.
    clients: u64,
    /// The command line that the drawer showed last when it was opened for a project, by its key, and a folder, its
    /// symbolic links resolved, since the app was started.
    last: HashMap<(PathBuf, PathBuf), CommandLine>,
    /// The command lines into which nothing has been typed, each with the moment it was opened at, as long as they start.
    starting: Vec<(CommandLine, Instant)>,
}

impl Held {
    /// Whether the shell of `line`, when it ends now, ends as it started, whichever terminal it was opened for.
    fn is_starting(&self, line: &CommandLine) -> bool {
        self.starting
            .iter()
            .any(|(each, opened)| each.is(line) && opened.elapsed() < STARTING)
    }
}

struct Shown {
    terminal: u32,
    /// The client's number. By the terminal's alone, a client that could not attach, as its command line had just ended,
    /// would be taken for the one that shows the next command line there.
    number: u64,
    client: Terminal,
    line: CommandLine,
}

impl Drawer {
    /// Shows in the terminal `wanted.terminal` what `wanted` says, opening a command line where it says so, and ends the
    /// client of the terminal before. `on_output` is given what the command line prints, and `on_ended` what there is to
    /// say once it has ended while that terminal shows it. None when `wanted.id` has ended and its project has no other.
    pub fn show(
        &self,
        opening: &Opening,
        wanted: &Wanted,
        on_output: impl FnMut(&[u8]) + Clone + Send + 'static,
        on_ended: impl FnOnce(Ended) + Clone + Send + 'static,
    ) -> Result<Option<CommandLine>, NotOpened> {
        let mut held = self.hold();
        if let Some(before) = held.shown.take() {
            before.client.retire();
        }
        let tmux = opening.tmux;
        let (project, key) = (wanted.project.0.as_str(), wanted.project.1.as_path());
        let opened_for = (key.to_path_buf(), resolved(&wanted.folder));
        loop {
            let open = list(tmux).map_err(NotOpened::refused)?;
            let found = match &wanted.id {
                Some(id) => match or_next(&open, key, id) {
                    None => return Ok(None),
                    found => found,
                },
                None => for_folder(&open, key, &wanted.folder, held.last.get(&opened_for)),
            };
            let (line, is_new) = match found {
                Some(line) => (line.clone(), false),
                None => {
                    let opened = Instant::now();
                    let id = opening.open((project, key), &wanted.folder)?;
                    let open = list(tmux).map_err(NotOpened::refused)?;
                    let Some(line) = open.into_iter().find(|line| line.id == id) else {
                        return Err(NotOpened::ShellEnded {
                            shell: opening.shell_name(),
                        });
                    };
                    held.starting.retain(|(_, at)| at.elapsed() < STARTING);
                    held.starting.push((line.clone(), opened));
                    (line, true)
                }
            };
            held.clients += 1;
            let number = held.clients;
            let (drawer, server, shell) = (self.clone(), tmux.clone(), opening.shell_name());
            let on_ended = on_ended.clone();
            let attached = Terminal::attach(
                tmux,
                &line.id,
                wanted.cols,
                wanted.rows,
                on_output.clone(),
                move || {
                    if let Some(ended) = drawer.ended(&server, number, shell) {
                        on_ended(ended);
                    }
                },
            );
            match attached {
                Ok(client) => {
                    held.last.insert(opened_for, line.clone());
                    held.shown = Some(Shown {
                        terminal: wanted.terminal,
                        number,
                        client,
                        line: line.clone(),
                    });
                    return Ok(Some(line));
                }
                Err(text) => {
                    let open = list(tmux).map_err(NotOpened::refused)?;
                    if open.iter().any(|each| each.is(&line)) {
                        return Err(NotOpened::refused(text));
                    }
                    if is_new || held.is_starting(&line) {
                        return Err(NotOpened::ShellEnded {
                            shell: opening.shell_name(),
                        });
                    }
                    // It ended between the look at the command lines and now: what is there now is looked at again.
                }
            }
        }
    }

    /// Has `act` done with the client of the terminal `terminal`, while the drawer shows a command line in it. What a
    /// terminal that the window has left still sends is dropped.
    pub fn with_client(
        &self,
        terminal: u32,
        act: impl FnOnce(&mut Terminal) -> Result<(), String>,
    ) -> Result<(), String> {
        match self.hold().shown.as_mut() {
            Some(shown) if shown.terminal == terminal => act(&mut shown.client),
            _ => Ok(()),
        }
    }

    /// Notes that something was typed into the terminal `terminal`: when the shell of its command line ends from now on, it
    /// ends as any shell does, however soon after its start.
    pub fn typed(&self, terminal: u32) {
        let mut held = self.hold();
        let Held {
            shown, starting, ..
        } = &mut *held;
        if let Some(shown) = shown.as_ref().filter(|shown| shown.terminal == terminal) {
            starting.retain(|(line, _)| !line.is(&shown.line));
        }
    }

    /// Ends the client of the terminal `terminal`, which the window has left. The command line goes on.
    pub fn leave(&self, terminal: u32) {
        let mut held = self.hold();
        if let Some(shown) = held.shown.take_if(|shown| shown.terminal == terminal) {
            shown.client.retire();
        }
    }

    /// What there is to say once the client `number` has ended by itself, the command line's shell being `shell`; none
    /// when it is not the one that is shown, as after the window has left its terminal.
    fn ended(&self, tmux: &Tmux, number: u64, shell: String) -> Option<Ended> {
        let mut held = self.hold();
        let shown = held.shown.take_if(|shown| shown.number == number)?;
        let open = list(tmux).unwrap_or_default();
        let has_ended = !open.iter().any(|line| line.is(&shown.line));
        let at_start = has_ended && held.is_starting(&shown.line);
        let next = or_next(&open, &shown.line.project_key, &shown.line.id);
        let ended = Ended {
            terminal: shown.terminal,
            at_start: at_start.then_some(shell),
            next: next.map(|line| line.id.clone()),
        };
        shown.client.retire();
        Some(ended)
    }

    fn hold(&self) -> MutexGuard<'_, Held> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
