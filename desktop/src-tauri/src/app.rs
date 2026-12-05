//! The desktop app: the workspace's commands for the window, and the terminal's output as events.

use std::ffi::CStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::dispatcher::{Workspace, dispatchers, worker_panes};
use crate::plugin::PluginCopy;
use crate::project::Placement;
use crate::snapshot::{SessionView, session_views};
use crate::status::Agents;
use crate::terminal::Terminal;
use crate::tmux::Tmux;
use crate::tools::{Found, GIT_STAND_IN, SearchPath, Tool, developer_dir};
use crate::transcript::Transcripts;

/// The app's tmux server; `tmux -L session-dispatcher attach` reaches it from a Terminal window.
const SOCKET: &str = "session-dispatcher";

/// The tools a check found, while it found tmux, without which nothing can be listed or shown.
struct Tools {
    tmux: Tmux,
    /// Absent while Claude Code is not found: the sessions are then listed without their states.
    claude: Option<PathBuf>,
    /// Present while every tool is found, as placing and starting a dispatcher need them all
    /// (session-workspace::US-001/AC-08).
    workspace: Option<Arc<Workspace>>,
    transcripts: Transcripts,
    /// `~/.claude-session-pool`, where the plugin's server keeps the dispatchers' rosters.
    pool_state: PathBuf,
}

pub struct AppState {
    /// The app's copy of the plugin.
    plugin_dir: PathBuf,
    /// The tmux socket of the app's server.
    socket: String,
    /// The tools the latest check found, while it found tmux.
    tools: Mutex<Option<Arc<Tools>>>,
    terminal: Mutex<Option<Terminal>>,
}

impl AppState {
    pub fn new(plugin_dir: PathBuf, socket: String) -> AppState {
        AppState {
            plugin_dir,
            socket,
            tools: Mutex::new(None),
            terminal: Mutex::new(None),
        }
    }

    /// What `part` takes from the tools the latest check found, checking again first while it takes nothing, as when a
    /// command comes before the window's own check or a tool it needs was missing. Errs naming the tools still missing.
    fn tools<T>(&self, part: impl Fn(&Arc<Tools>) -> Option<T>) -> Result<T, String> {
        let mut held = self.tools.lock().map_err(|error| error.to_string())?;
        if let Some(taken) = held.as_ref().and_then(&part) {
            return Ok(taken);
        }
        let missing = find_tools(&self.plugin_dir, &self.socket, &mut held)?;
        held.as_ref().and_then(&part).ok_or_else(|| {
            let programs: Vec<&str> = missing.iter().map(|tool| tool.program()).collect();
            format!("找不到 {}", programs.join("、"))
        })
    }
}

/// A tool the workspace needs and whether the latest check found it.
#[derive(Debug, Serialize)]
pub struct ToolState {
    tool: Tool,
    found: bool,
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

/// Looks for every tool the workspace needs on the owner's Mac (session-workspace::US-001/AC-02): `held` keeps those
/// found while tmux is among them, and holds none without it. Returns the tools missing.
fn find_tools(
    plugin_dir: &Path,
    socket: &str,
    held: &mut Option<Arc<Tools>>,
) -> Result<Vec<Tool>, String> {
    *held = None;
    let process_path = std::env::var_os("PATH").unwrap_or_default();
    let path = SearchPath::discover(&login_shell(), &process_path, Duration::from_secs(10));
    let found = Found::search(&path, Path::new(GIT_STAND_IN), developer_dir().as_deref());
    let missing = found.missing();
    let Found {
        tmux,
        claude,
        node,
        git,
    } = found;
    let Some(tmux) = tmux else {
        return Ok(missing);
    };
    let tmux = Tmux::new(tmux, socket.to_string(), path.as_os_str().to_os_string());
    let home = std::env::home_dir().ok_or("the home folder is unknown")?;
    // Node only runs the sessions' plugin; the app itself never runs it.
    let workspace = match (&claude, node, git) {
        (Some(claude), Some(_), Some(git)) => Some(Arc::new(Workspace::new(
            tmux.clone(),
            login_shell(),
            claude.clone(),
            git,
            PluginCopy {
                dir: plugin_dir.to_path_buf(),
                user_settings: home.join(".claude").join("settings.json"),
            },
        ))),
        _ => None,
    };
    *held = Some(Arc::new(Tools {
        tmux,
        claude,
        workspace,
        transcripts: Transcripts::new(home.join(".claude").join("projects")),
        pool_state: home.join(".claude-session-pool"),
    }));
    Ok(missing)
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

/// Looks for the tools the workspace needs, as the window does when it opens and when the owner chooses Recheck
/// (session-workspace::US-001/AC-02): each tool, in the order the creation card lists them, with whether it was found.
#[tauri::command(async)]
pub fn check_tools(state: State<'_, AppState>) -> Result<Vec<ToolState>, String> {
    let mut held = state.tools.lock().map_err(|error| error.to_string())?;
    let missing = find_tools(&state.plugin_dir, &state.socket, &mut held)?;
    Ok(Tool::ALL
        .into_iter()
        .map(|tool| ToolState {
            tool,
            found: !missing.contains(&tool),
        })
        .collect())
}

#[tauri::command(async)]
pub fn workspace_snapshot(state: State<'_, AppState>) -> Result<Vec<SessionView>, String> {
    let tools = state.tools(|tools| Some(Arc::clone(tools)))?;
    let running = dispatchers(&tools.tmux)?;
    let panes = worker_panes(&tools.tmux)?;
    // Without Claude Code no session has a state (session-workspace::US-001/AC-08).
    let agents = match &tools.claude {
        Some(claude) => Agents::read(claude)?,
        None => Agents::default(),
    };
    Ok(session_views(
        running,
        &panes,
        &agents,
        &tools.transcripts,
        &tools.pool_state,
    ))
}

#[tauri::command(async)]
pub fn resolve_folder(state: State<'_, AppState>, path: PathBuf) -> Result<Placement, String> {
    state.tools(|tools| tools.workspace.clone())?.place(&path)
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
    let (workspace, claude) =
        state.tools(|tools| tools.workspace.clone().zip(tools.claude.clone()))?;
    let listed =
        Agents::read(&claude).map_err(|error| format!("无法列出 Claude Code 的会话：{error}"))?;
    let id = workspace.start_dispatcher(&path, &name, &listed)?;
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
        &state.tools(|tools| Some(tools.tmux.clone()))?,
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
