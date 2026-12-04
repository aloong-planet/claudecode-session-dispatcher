//! Dispatchers the app starts: each one an interactive Claude Code session in a tmux session of the app's server.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use crate::plugin::PluginCopy;
use crate::project::{Placement, place, resolve_project};
use crate::status::Agents;
use crate::tmux::Tmux;

/// tmux user options holding what the app knows about a session.
const PROJECT: &str = "@sw-project";
const PROJECT_KEY: &str = "@sw-project-key";
const DISPATCHER: &str = "@sw-dispatcher";
const FOLDER: &str = "@sw-folder";

/// The variables in which a dispatcher session finds, beside the mark, its session name and the app's tmux server, so
/// that the plugin's server gives it a pool of its own there (claude-session-pool::REQ-010). The plugin reads the same
/// names.
const SESSION_NAME: &str = "CLAUDE_SESSION_POOL_DISPATCHER_NAME";
const TMUX_PROGRAM: &str = "CLAUDE_SESSION_POOL_TMUX";
const TMUX_SOCKET: &str = "CLAUDE_SESSION_POOL_TMUX_SOCKET";

/// What the login shell runs: it marks the session as a dispatcher session with its own process id, which Claude Code
/// keeps once the shell has replaced itself with it, as the plugin's start-up command marks one.
const MARK_AND_RUN: &str = "export CLAUDE_SESSION_POOL_DISPATCHER_PID=$$; exec \"$0\" \"$@\"";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dispatcher {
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
    /// The process running in its terminal.
    pub pid: Option<u32>,
    /// When it started, in seconds since the epoch.
    pub created: u64,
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
}

impl Workspace {
    pub fn new(
        tmux: Tmux,
        login_shell: PathBuf,
        claude: PathBuf,
        git: PathBuf,
        plugin: PluginCopy,
    ) -> Workspace {
        Workspace {
            tmux,
            login_shell,
            claude,
            git,
            plugin,
        }
    }

    /// Where a dispatcher started in `folder` would go on the roster of the running dispatchers.
    pub fn place(&self, folder: &Path) -> Result<Placement, String> {
        Ok(self.place_among(folder, &self.dispatchers()?))
    }

    fn place_among(&self, folder: &Path, running: &[Dispatcher]) -> Placement {
        let roster: Vec<(PathBuf, String)> = running
            .iter()
            .map(|dispatcher| (dispatcher.project_key.clone(), dispatcher.project.clone()))
            .collect();
        place(resolve_project(&self.git, folder), &roster)
    }

    /// Starts a dispatcher named `name` in `folder` and returns its id. A name another dispatcher of the same project
    /// has is refused before anything starts (session-workspace::US-001/AC-03), and so is a session name that a session
    /// of `listed`, the sessions Claude Code lists, answers to (session-workspace::REQ-002/AC-05).
    pub fn start_dispatcher(
        &self,
        folder: &Path,
        name: &str,
        listed: &Agents,
    ) -> Result<String, String> {
        let running = self.dispatchers()?;
        let project = self.place_among(folder, &running).project;
        if running
            .iter()
            .any(|dispatcher| dispatcher.project_key == project.key && dispatcher.name == name)
        {
            return Err(format!("{} 已有名为 {name} 的主会话。", project.name));
        }
        // session-workspace::REQ-002/AC-03
        let session_name = format!("{}.{name}", project.name);
        if let Some((pid, cwd)) = listed.live_named(&session_name) {
            return Err(format!(
                "已有会话使用名称 {session_name}（进程 {pid}，在 {cwd}）。"
            ));
        }
        let mut command: Vec<OsString> = vec![
            // Through the owner's login shell, so that Claude Code sees the environment a Terminal window would give it;
            // the shell then replaces itself with Claude Code.
            self.login_shell.clone().into(),
            "-l".into(),
            "-i".into(),
            "-c".into(),
            MARK_AND_RUN.into(),
            self.claude.clone().into(),
            "-n".into(),
            session_name.clone().into(),
        ];
        // No model and no permission mode, so that the owner's own defaults apply (session-workspace::US-001/AC-04).
        command.extend(self.plugin.arguments());
        let key = project.key.to_string_lossy();
        let folder_text = folder.to_string_lossy();
        self.tmux.new_session(
            folder,
            &[
                (SESSION_NAME, OsStr::new(&session_name)),
                (TMUX_PROGRAM, self.tmux.bin().as_os_str()),
                (TMUX_SOCKET, OsStr::new(self.tmux.socket())),
            ],
            &[
                (PROJECT, &project.name),
                (PROJECT_KEY, &key),
                (DISPATCHER, name),
                (FOLDER, &folder_text),
            ],
            &command,
        )
    }

    /// Every tmux session of the app's server that the plugin's server marked as a worker's: with the user options
    /// `@sw-worker-of`, the dispatcher's session name, `@sw-worker-folder`, its pool's folder, and `@sw-slot`, the
    /// slot's name (docs/specs/session-workspace.md, "A worker's tmux session").
    pub fn worker_panes(&self) -> Result<Vec<WorkerPane>, String> {
        let fields = [
            "#{session_id}",
            "#{pane_pid}",
            "#{session_created}",
            "#{@sw-worker-of}",
            "#{@sw-worker-folder}",
            "#{@sw-slot}",
        ];
        let rows = self.tmux.list_sessions(&fields)?;
        Ok(rows
            .into_iter()
            .filter_map(|row| match row.as_slice() {
                [id, pid, created, dispatcher, folder, slot]
                    if !dispatcher.is_empty() && !folder.is_empty() && !slot.is_empty() =>
                {
                    Some(WorkerPane {
                        id: id.clone(),
                        pid: pid.parse().ok(),
                        created: created.parse().unwrap_or(0),
                        dispatcher: dispatcher.clone(),
                        folder: PathBuf::from(folder),
                        slot: slot.clone(),
                    })
                }
                _ => None,
            })
            .collect())
    }

    /// Every dispatcher the app's server is running.
    pub fn dispatchers(&self) -> Result<Vec<Dispatcher>, String> {
        let fields = [
            "#{session_id}",
            "#{@sw-project}",
            "#{@sw-project-key}",
            "#{@sw-dispatcher}",
            "#{@sw-folder}",
            "#{pane_pid}",
            "#{session_created}",
        ];
        let rows = self.tmux.list_sessions(&fields)?;
        Ok(rows
            .into_iter()
            .filter_map(|row| match row.as_slice() {
                [id, project, key, name, folder, pid, created] if !name.is_empty() => {
                    Some(Dispatcher {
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
}
