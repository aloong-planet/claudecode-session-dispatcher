//! Dispatchers and standalone sessions the app starts: each one an interactive Claude Code session in a tmux session
//! of the app's server.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::offline::Reason;
use crate::plugin::{PluginCopy, session_settings};
use crate::project::{Placement, place, resolve_project};
use crate::restore::Failure;
use crate::status::Agents;
use crate::tmux::Tmux;
use crate::workspace_file::{Saved, WorkspaceFile};

/// tmux user options holding what the app knows about a session, or about a command line.
pub(crate) const PROJECT: &str = "@sw-project";
pub(crate) const PROJECT_KEY: &str = "@sw-project-key";
/// A dispatcher's name.
const DISPATCHER: &str = "@sw-dispatcher";
/// A standalone session's name, which it has in place of a dispatcher's.
const STANDALONE: &str = "@sw-session";
pub(crate) const FOLDER: &str = "@sw-folder";

/// The variables in which a dispatcher session finds, beside the mark, its session name and the app's tmux server, so
/// that the plugin's server gives it a pool of its own there (claude-session-pool::REQ-010). The plugin reads the same
/// names.
const SESSION_NAME: &str = "CLAUDE_SESSION_POOL_DISPATCHER_NAME";
const TMUX_PROGRAM: &str = "CLAUDE_SESSION_POOL_TMUX";
const TMUX_SOCKET: &str = "CLAUDE_SESSION_POOL_TMUX_SOCKET";

/// What the login shell runs: it marks the session as a dispatcher session with its own process id, which Claude Code
/// keeps once the shell has replaced itself with it, as the plugin's start-up command marks one.
const MARK_AND_RUN: &str = "export CLAUDE_SESSION_POOL_DISPATCHER_PID=$$; exec \"$0\" \"$@\"";
/// What the login shell runs for a standalone session, which is not marked.
const RUN: &str = "exec \"$0\" \"$@\"";

impl Kind {
    /// What the interface calls a session of this kind.
    fn word(self) -> &'static str {
        match self {
            Kind::Dispatcher => "主会话",
            Kind::Standalone => "普通会话",
        }
    }
}

/// What a session the app starts is: a dispatcher, which has a pool of its own, or a standalone session, which has
/// none (session-workspace-creation::US-006/AC-01).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Dispatcher,
    Standalone,
}

/// A session the app started that runs in its tmux server: a dispatcher or, with a dispatcher's fields, a standalone
/// session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dispatcher {
    pub kind: Kind,
    /// The tmux session's id.
    pub id: String,
    pub project: String,
    pub project_key: PathBuf,
    pub name: String,
    /// The folder it was started in.
    pub folder: PathBuf,
    /// The process running in its terminal; Claude Code itself once the login shell has handed over.
    pub pid: Option<u32>,
    /// When it started, in seconds since the epoch.
    pub created: u64,
}

/// A tmux session of the app's server in which the plugin's server opened a worker of a dispatcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerPane {
    /// The tmux session's id.
    pub id: String,
    /// The process running in its terminal; none between the end of the worker's session and the start of the next in it.
    pub pid: Option<u32>,
    /// When the tmux session was created, in seconds since the epoch.
    pub created: u64,
    /// When the worker's session in it was started, in seconds since the epoch: later than `created` once the pool has
    /// replaced that session.
    pub started: u64,
    /// The session name of the dispatcher whose pool opened it.
    pub dispatcher: String,
    /// The folder of that pool, its symbolic links resolved.
    pub folder: PathBuf,
    /// The slot it was opened for.
    pub slot: String,
}

pub struct Workspace {
    tmux: Tmux,
    login_shell: PathBuf,
    claude: PathBuf,
    git: PathBuf,
    plugin: PluginCopy,
    saved: Arc<WorkspaceFile>,
    /// The app's board socket, which every dispatcher is given (docs/specs/task-board.md, "Board messages").
    board_socket: PathBuf,
}

impl Workspace {
    pub fn new(
        tmux: Tmux,
        login_shell: PathBuf,
        claude: PathBuf,
        git: PathBuf,
        plugin: PluginCopy,
        saved: Arc<WorkspaceFile>,
        board_socket: PathBuf,
    ) -> Workspace {
        Workspace {
            tmux,
            login_shell,
            claude,
            git,
            plugin,
            saved,
            board_socket,
        }
    }

    /// Where a session started in `folder` would go in the sidebar: among the projects of the workspace file, once
    /// the running sessions are recorded in it.
    pub fn place(&self, folder: &Path) -> Result<Placement, String> {
        let saved = self.saved.record(&started(&self.tmux)?, SystemTime::now());
        Ok(self.place_among(folder, &saved))
    }

    fn place_among(&self, folder: &Path, saved: &Saved) -> Placement {
        let sidebar: Vec<(PathBuf, String)> = saved
            .projects
            .iter()
            .map(|project| (project.key.clone(), project.name.clone()))
            .collect();
        place(resolve_project(&self.git, folder), &sidebar)
    }

    /// Starts a dispatcher named `name` in `folder`, records it in the workspace file and returns its id. A name another
    /// dispatcher or a standalone session of the same project has, running or offline, is refused before anything
    /// starts (session-workspace-creation::US-001/AC-03, session-workspace-creation::US-006/AC-04), and so is a session name that a
    /// session of `listed`, the sessions Claude Code lists, answers to (session-workspace::REQ-002/AC-05), and a folder
    /// that is not there.
    pub fn start_dispatcher(
        &self,
        folder: &Path,
        name: &str,
        listed: &Agents,
    ) -> Result<String, String> {
        self.start(Kind::Dispatcher, folder, name, listed)
    }

    /// Starts a standalone session named `name` in `folder`, as a dispatcher is started and refused
    /// (session-workspace-creation::US-006/AC-01, session-workspace-creation::US-006/AC-04).
    pub fn start_standalone(
        &self,
        folder: &Path,
        name: &str,
        listed: &Agents,
    ) -> Result<String, String> {
        self.start(Kind::Standalone, folder, name, listed)
    }

    fn start(
        &self,
        kind: Kind,
        folder: &Path,
        name: &str,
        listed: &Agents,
    ) -> Result<String, String> {
        // A folder chosen from the list of known projects may have been taken away since the list was read
        // (docs/specs/session-workspace-creation.md, the failure-mode row "The folder of a chosen known project is gone").
        if !folder.is_dir() {
            return Err(format!("文件夹 {} 已不存在。", folder.display()));
        }
        let saved = self.saved.record(&started(&self.tmux)?, SystemTime::now());
        let project = self.place_among(folder, &saved).project;
        if let Some(holder) = saved.holder(&project.key, name) {
            return Err(format!(
                "{} 已有名为 {name} 的{}。",
                project.name,
                holder.word()
            ));
        }
        let session_name = format!("{}.{name}", project.name);
        if let Some((pid, cwd)) = listed.live_named(&session_name) {
            return Err(format!(
                "已有会话使用名称 {session_name}（进程 {pid}，在 {cwd}）。"
            ));
        }
        self.launch(kind, folder, &project.name, &project.key, name, None)
    }

    /// Starts the offline dispatcher `name` of the project `project`, whose key is `key`, in its folder `folder`,
    /// resuming its conversation `conversation`, or with a new one without it, as a dispatcher is started (docs/specs/session-workspace.md, "Judging
    /// and restoring workers"), and returns its id. As at a start, a session name that a session of `listed` answers to
    /// is refused before anything starts (session-workspace::REQ-002/AC-05), and so is a conversation that one of them
    /// holds: the restore judged the dispatcher when it began, and the groups before it may have taken minutes since.
    pub fn restore_dispatcher(
        &self,
        (project, key): (&str, &Path),
        name: &str,
        folder: &Path,
        conversation: Option<&str>,
        listed: &Agents,
    ) -> Result<String, Failure> {
        self.restore(
            Kind::Dispatcher,
            (project, key),
            name,
            folder,
            conversation,
            listed,
        )
    }

    /// Starts the offline standalone session `name`, as an offline dispatcher is restored
    /// (session-workspace::US-006/AC-07).
    pub fn restore_standalone(
        &self,
        (project, key): (&str, &Path),
        name: &str,
        folder: &Path,
        conversation: Option<&str>,
        listed: &Agents,
    ) -> Result<String, Failure> {
        self.restore(
            Kind::Standalone,
            (project, key),
            name,
            folder,
            conversation,
            listed,
        )
    }

    fn restore(
        &self,
        kind: Kind,
        (project, key): (&str, &Path),
        name: &str,
        folder: &Path,
        conversation: Option<&str>,
        listed: &Agents,
    ) -> Result<String, Failure> {
        let session_name = format!("{project}.{name}");
        if listed.live_named(&session_name).is_some() {
            return Err(Failure::Refused {
                reason: Reason::NameTaken { session_name },
            });
        }
        if conversation.is_some_and(|conversation| listed.holds(conversation)) {
            return Err(Failure::Refused {
                reason: Reason::ConversationHeld,
            });
        }
        self.launch(kind, folder, project, key, name, conversation)
            .map_err(|text| Failure::Error { text })
    }

    /// Starts the session `name` of the project `project` in `folder` in a new tmux session, resuming `resume` where
    /// it is given, records it in the workspace file and returns its id. Claude Code's agent view is off in either kind
    /// (session-workspace-creation::US-001/AC-13). A dispatcher is marked as a dispatcher session and given the app's
    /// plugin, its options and the board socket; a standalone session none of them
    /// (session-workspace-creation::US-006/AC-01). The session's hibernation mark is removed first, and nothing starts
    /// while it cannot be (session-workspace-idle-stop::US-001/AC-05).
    fn launch(
        &self,
        kind: Kind,
        folder: &Path,
        project: &str,
        key: &Path,
        name: &str,
        resume: Option<&str>,
    ) -> Result<String, String> {
        // session-workspace::REQ-002/AC-03
        let session_name = format!("{project}.{name}");
        crate::hibernation::remove_mark(self.saved.state(), folder, &session_name)?;
        let mut command: Vec<OsString> = vec![
            // Through the owner's login shell, so that Claude Code sees the environment a Terminal window would give it;
            // the shell then replaces itself with Claude Code.
            self.login_shell.clone().into(),
            "-l".into(),
            "-i".into(),
            "-c".into(),
            match kind {
                Kind::Dispatcher => MARK_AND_RUN,
                Kind::Standalone => RUN,
            }
            .into(),
            self.claude.clone().into(),
            "-n".into(),
            session_name.clone().into(),
        ];
        if let Some(conversation) = resume {
            command.extend(["--resume".into(), conversation.into()]);
        }
        // No model and no permission mode, so that the owner's own defaults apply (session-workspace-creation::US-001/AC-04).
        let key = key.to_string_lossy();
        let folder_text = folder.to_string_lossy();
        let mut environment: Vec<(&str, &OsStr)> = Vec::new();
        let name_option = match kind {
            Kind::Dispatcher => {
                command.extend(self.plugin.arguments());
                environment.extend([
                    (SESSION_NAME, OsStr::new(&session_name)),
                    (TMUX_PROGRAM, self.tmux.bin().as_os_str()),
                    (TMUX_SOCKET, OsStr::new(self.tmux.socket())),
                    (crate::board_socket::VARIABLE, self.board_socket.as_os_str()),
                ]);
                DISPATCHER
            }
            Kind::Standalone => {
                command.extend(["--settings".into(), session_settings(None).into()]);
                STANDALONE
            }
        };
        let id = self.tmux.new_session(
            folder,
            &environment,
            &[
                (PROJECT, project),
                (PROJECT_KEY, &key),
                (name_option, name),
                (FOLDER, &folder_text),
            ],
            &command,
        )?;
        // The session is recorded at once, so that it is in the sidebar even if it ends before the next refresh.
        if let Ok(running) = started(&self.tmux) {
            self.saved.record(&running, SystemTime::now());
        }
        Ok(id)
    }
}

/// How long a worker's tmux session in which no program runs counts as its session starting, in seconds
/// (docs/specs/session-workspace.md, "A worker's tmux session").
const EMPTY_COUNTS_SECONDS: u64 = 15;

/// Every tmux session of the app's server that the plugin's server marked as a worker's: with the user options
/// `@sw-worker-of`, the dispatcher's session name, `@sw-worker-folder`, its pool's folder, and `@sw-slot`, the
/// slot's name, and with `@sw-started` once the pool has replaced the session in it
/// (docs/specs/session-workspace.md, "A worker's tmux session"). One in which no program runs is left out 15 seconds
/// after that time.
pub fn worker_panes(tmux: &Tmux) -> Result<Vec<WorkerPane>, String> {
    let fields = [
        "#{session_id}",
        "#{pane_pid}",
        "#{pane_dead}",
        "#{session_created}",
        "#{@sw-started}",
        "#{@sw-worker-of}",
        "#{@sw-worker-folder}",
        "#{@sw-slot}",
    ];
    let rows = tmux.list_sessions(&fields)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    Ok(rows
        .into_iter()
        .filter_map(|row| match row.as_slice() {
            [id, pid, dead, created, started, dispatcher, folder, slot]
                if !dispatcher.is_empty() && !folder.is_empty() && !slot.is_empty() =>
            {
                let created = created.parse().unwrap_or(0);
                let started = started.parse().unwrap_or(created);
                if dead == "1" && now.saturating_sub(started) >= EMPTY_COUNTS_SECONDS {
                    return None;
                }
                Some(WorkerPane {
                    id: id.clone(),
                    pid: pid.parse().ok(),
                    created,
                    started,
                    dispatcher: dispatcher.clone(),
                    folder: PathBuf::from(folder),
                    slot: slot.clone(),
                })
            }
            _ => None,
        })
        .collect())
}

/// Every dispatcher and standalone session the app's server `tmux` is running; listing them needs no other tool.
pub fn started(tmux: &Tmux) -> Result<Vec<Dispatcher>, String> {
    let fields = [
        "#{session_id}",
        "#{@sw-project}",
        "#{@sw-project-key}",
        "#{@sw-dispatcher}",
        "#{@sw-session}",
        "#{@sw-folder}",
        "#{pane_pid}",
        "#{session_created}",
    ];
    let rows = tmux.list_sessions(&fields)?;
    Ok(rows
        .into_iter()
        .filter_map(|row| match row.as_slice() {
            [
                id,
                project,
                key,
                dispatcher,
                standalone,
                folder,
                pid,
                created,
            ] if !dispatcher.is_empty() || !standalone.is_empty() => {
                let (kind, name) = if dispatcher.is_empty() {
                    (Kind::Standalone, standalone)
                } else {
                    (Kind::Dispatcher, dispatcher)
                };
                Some(Dispatcher {
                    kind,
                    id: id.clone(),
                    project: project.clone(),
                    project_key: PathBuf::from(key),
                    name: name.clone(),
                    folder: PathBuf::from(folder),
                    pid: pid.parse().ok(),
                    created: created.parse().unwrap_or(0),
                })
            }
            _ => None,
        })
        .collect())
}
