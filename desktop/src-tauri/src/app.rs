//! The desktop app: the workspace's commands for the window, and the terminal's output as events.

use std::ffi::CStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::dispatcher::Workspace;
use crate::project::{Project, resolve_project};
use crate::status::{Agents, SessionState};
use crate::terminal::Terminal;
use crate::tmux::Tmux;
use crate::tools::SearchPath;
use crate::transcript::Transcripts;

/// The app's tmux server; `tmux -L session-dispatcher attach` reaches it from a Terminal window.
const SOCKET: &str = "session-dispatcher";

struct Tools {
    workspace: Workspace,
    tmux: Tmux,
    claude: PathBuf,
    git: PathBuf,
    transcripts: Transcripts,
}

#[derive(Default)]
pub struct AppState {
    tools: OnceLock<Result<Tools, String>>,
    terminal: Mutex<Option<Terminal>>,
}

impl AppState {
    fn tools(&self) -> Result<&Tools, String> {
        self.tools
            .get_or_init(find_tools)
            .as_ref()
            .map_err(Clone::clone)
    }
}

fn find_tools() -> Result<Tools, String> {
    let process_path = std::env::var_os("PATH").unwrap_or_default();
    let path = SearchPath::discover(&login_shell(), &process_path, Duration::from_secs(10));
    let found = ["tmux", "claude", "git"].map(|name| (name, path.find(name)));
    let missing: Vec<&str> = found
        .iter()
        .filter(|(_, bin)| bin.is_none())
        .map(|(name, _)| *name)
        .collect();
    let [Some(tmux), Some(claude), Some(git)] = found.map(|(_, bin)| bin) else {
        return Err(format!("找不到 {}", missing.join("、")));
    };
    let tmux = Tmux::new(tmux, SOCKET.to_string(), path.as_os_str().to_os_string());
    let workspace = Workspace::new(tmux.clone(), login_shell(), claude.clone(), git.clone());
    let home = std::env::home_dir().ok_or("the home folder is unknown")?;
    Ok(Tools {
        workspace,
        tmux,
        claude,
        git,
        transcripts: Transcripts::new(home.join(".claude").join("projects")),
    })
}

/// The owner's login shell as the user database records it; an app launched from Finder may have no SHELL.
fn login_shell() -> PathBuf {
    // SAFETY: getpwuid returns a pointer into static storage or null; it is read at once, before any other call.
    let recorded = unsafe {
        let entry = libc::getpwuid(libc::getuid());
        (!entry.is_null() && !(*entry).pw_shell.is_null()).then(|| {
            PathBuf::from(
                CStr::from_ptr((*entry).pw_shell)
                    .to_string_lossy()
                    .into_owned(),
            )
        })
    };
    recorded
        .filter(|shell| shell.is_file())
        .or_else(|| std::env::var_os("SHELL").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("/bin/zsh"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    id: String,
    project: String,
    project_key: PathBuf,
    name: String,
    folder: PathBuf,
    created: u64,
    /// Absent while Claude Code does not list the session.
    state: Option<SessionState>,
    title: String,
}

#[tauri::command(async)]
pub fn workspace_snapshot(state: State<'_, AppState>) -> Result<Vec<SessionView>, String> {
    let tools = state.tools()?;
    let dispatchers = tools.workspace.dispatchers()?;
    let agents = Agents::read(&tools.claude)?;
    Ok(dispatchers
        .into_iter()
        .map(|dispatcher| {
            let listed = dispatcher.pid.and_then(|pid| agents.by_pid(pid));
            // A dispatcher is titled by its latest prompt, and by its folder until it has one.
            let title = listed
                .as_ref()
                .and_then(|listed| tools.transcripts.latest_prompt(&listed.session_id))
                .unwrap_or_else(|| folder_name(&dispatcher.folder));
            SessionView {
                title,
                state: listed.map(|listed| listed.state),
                id: dispatcher.id,
                project: dispatcher.project,
                project_key: dispatcher.project_key,
                name: dispatcher.name,
                folder: dispatcher.folder,
                created: dispatcher.created,
            }
        })
        .collect())
}

fn folder_name(folder: &Path) -> String {
    folder.file_name().map_or_else(
        || folder.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}

#[tauri::command(async)]
pub fn resolve_folder(state: State<'_, AppState>, path: PathBuf) -> Result<Project, String> {
    Ok(resolve_project(&state.tools()?.git, &path))
}

#[tauri::command(async)]
pub fn start_dispatcher(
    app: AppHandle,
    state: State<'_, AppState>,
    path: PathBuf,
    name: String,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    let id = state.tools()?.workspace.start_dispatcher(&path, &name)?;
    show(&app, &state, &id, cols, rows)?;
    Ok(id)
}

#[tauri::command(async)]
pub fn select_session(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    show(&app, &state, &id, cols, rows)
}

/// Shows session `id` in the terminal, attaching a client when there is none or the one there has gone.
fn show(app: &AppHandle, state: &AppState, id: &str, cols: u16, rows: u16) -> Result<(), String> {
    let mut terminal = state.terminal.lock().map_err(|error| error.to_string())?;
    if let Some(attached) = terminal.as_ref()
        && attached.select(id).is_ok()
    {
        return attached.resize(cols, rows);
    }
    let app = app.clone();
    *terminal = Some(Terminal::attach(
        &state.tools()?.tmux,
        id,
        cols,
        rows,
        move |bytes| {
            let _ = app.emit("terminal-output", bytes.to_vec());
        },
    )?);
    Ok(())
}

#[tauri::command(async)]
pub fn terminal_input(state: State<'_, AppState>, data: String) -> Result<(), String> {
    match state
        .terminal
        .lock()
        .map_err(|error| error.to_string())?
        .as_mut()
    {
        Some(terminal) => terminal.input(data.as_bytes()),
        None => Ok(()),
    }
}

#[tauri::command(async)]
pub fn terminal_resize(state: State<'_, AppState>, cols: u16, rows: u16) -> Result<(), String> {
    match state
        .terminal
        .lock()
        .map_err(|error| error.to_string())?
        .as_ref()
    {
        Some(terminal) => terminal.resize(cols, rows),
        None => Ok(()),
    }
}

#[tauri::command(async)]
pub fn open_link(url: String) -> Result<(), String> {
    crate::links::open(&url)
}
