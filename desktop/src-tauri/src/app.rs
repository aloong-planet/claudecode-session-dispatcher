//! The desktop app: the workspace's commands for the window, and the terminal's output as events.

use std::ffi::CStr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Emitter, State};

use crate::dispatcher::Workspace;
use crate::plugin::PluginCopy;
use crate::project::Placement;
use crate::snapshot::{SessionView, session_views};
use crate::status::Agents;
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
    transcripts: Transcripts,
    /// `~/.claude-session-pool`, where the plugin's server keeps the dispatchers' rosters.
    pool_state: PathBuf,
}

pub struct AppState {
    /// The app's copy of the plugin.
    plugin_dir: PathBuf,
    /// The tmux socket of the app's server.
    socket: String,
    tools: OnceLock<Result<Tools, String>>,
    terminal: Mutex<Option<Terminal>>,
}

impl AppState {
    pub fn new(plugin_dir: PathBuf, socket: String) -> AppState {
        AppState {
            plugin_dir,
            socket,
            tools: OnceLock::new(),
            terminal: Mutex::new(None),
        }
    }

    fn tools(&self) -> Result<&Tools, String> {
        self.tools
            .get_or_init(|| find_tools(&self.plugin_dir, &self.socket))
            .as_ref()
            .map_err(Clone::clone)
    }
}

/// The plugin the app ships: in a build for development, the repository's own, so that a change to it holds at once.
pub fn plugin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Ok(PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../plugin"
        )));
    }
    use tauri::Manager;
    app.path()
        .resource_dir()
        .map(|resources| resources.join("cc-session-pool").join("plugin"))
        .map_err(|error| error.to_string())
}

/// The tmux socket of the app's server: `SOCKET`, or in a test build the private one the run gives it.
pub fn socket() -> Result<String, String> {
    #[cfg(feature = "e2e")]
    return crate::e2e::socket(SOCKET);
    #[cfg(not(feature = "e2e"))]
    Ok(SOCKET.to_string())
}

fn find_tools(plugin_dir: &std::path::Path, socket: &str) -> Result<Tools, String> {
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
    let tmux = Tmux::new(tmux, socket.to_string(), path.as_os_str().to_os_string());
    let home = std::env::home_dir().ok_or("the home folder is unknown")?;
    let plugin = PluginCopy {
        dir: plugin_dir.to_path_buf(),
        user_settings: home.join(".claude").join("settings.json"),
    };
    let workspace = Workspace::new(tmux.clone(), login_shell(), claude.clone(), git, plugin);
    Ok(Tools {
        workspace,
        tmux,
        claude,
        transcripts: Transcripts::new(home.join(".claude").join("projects")),
        pool_state: home.join(".claude-session-pool"),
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

#[tauri::command(async)]
pub fn workspace_snapshot(state: State<'_, AppState>) -> Result<Vec<SessionView>, String> {
    let tools = state.tools()?;
    let dispatchers = tools.workspace.dispatchers()?;
    let panes = tools.workspace.worker_panes()?;
    let agents = Agents::read(&tools.claude)?;
    Ok(session_views(
        dispatchers,
        &panes,
        &agents,
        &tools.transcripts,
        &tools.pool_state,
    ))
}

#[tauri::command(async)]
pub fn resolve_folder(state: State<'_, AppState>, path: PathBuf) -> Result<Placement, String> {
    state.tools()?.workspace.place(&path)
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
    let tools = state.tools()?;
    let listed = Agents::read(&tools.claude)
        .map_err(|error| format!("无法列出 Claude Code 的会话：{error}"))?;
    let id = tools.workspace.start_dispatcher(&path, &name, &listed)?;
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
