//! Dispatchers the app starts: each one an interactive Claude Code session in a tmux session of the app's server.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::project::resolve_project;
use crate::tmux::Tmux;

/// tmux user options holding what the app knows about a session.
const PROJECT: &str = "@sw-project";
const PROJECT_KEY: &str = "@sw-project-key";
const DISPATCHER: &str = "@sw-dispatcher";
const FOLDER: &str = "@sw-folder";

/// The arguments Claude Code is started with: the session name and nothing else, so that the owner's own defaults for
/// the model and the permission mode apply.
pub fn claude_args(project: &str, dispatcher: &str) -> [String; 2] {
    ["-n".to_string(), format!("{project}.{dispatcher}")]
}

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

pub struct Workspace {
    tmux: Tmux,
    login_shell: PathBuf,
    claude: PathBuf,
    git: PathBuf,
}

impl Workspace {
    pub fn new(tmux: Tmux, login_shell: PathBuf, claude: PathBuf, git: PathBuf) -> Workspace {
        Workspace {
            tmux,
            login_shell,
            claude,
            git,
        }
    }

    /// Starts a dispatcher named `name` in `folder` and returns its id.
    pub fn start_dispatcher(&self, folder: &Path, name: &str) -> Result<String, String> {
        let project = resolve_project(&self.git, folder);
        let mut command: Vec<OsString> = vec![
            // Through the owner's login shell, so that Claude Code sees the environment a Terminal window would give it;
            // the shell then replaces itself with Claude Code.
            self.login_shell.clone().into(),
            "-l".into(),
            "-i".into(),
            "-c".into(),
            "exec \"$0\" \"$@\"".into(),
            self.claude.clone().into(),
        ];
        command.extend(claude_args(&project.name, name).map(OsString::from));
        let key = project.key.to_string_lossy();
        let folder_text = folder.to_string_lossy();
        self.tmux.new_session(
            folder,
            &[
                (PROJECT, &project.name),
                (PROJECT_KEY, &key),
                (DISPATCHER, name),
                (FOLDER, &folder_text),
            ],
            &command,
        )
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
