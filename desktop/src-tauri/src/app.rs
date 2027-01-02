//! The desktop app: the workspace's commands for the window, and the terminal's output as events.

use std::collections::hash_map::DefaultHasher;
use std::ffi::{CStr, OsString};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, ResourceId, State, Webview};

use crate::command_line::{self, CommandLineView, Drawer, Ended, NotOpened, Opening, Wanted};
use crate::dispatcher::{Kind, Workspace, started};
use crate::folder::resolved;
use crate::frontend_log::{self, FrontendError, FrontendLog};
use crate::group::group_key;
use crate::group_command::{self, GroupCommand, Restoring};
use crate::hibernation_settings::{self, HibernationSettingsFile};
use crate::keeper::KeeperCommand;
use crate::model_sources::{self, GatewayFailure, GatewayModel, ModelSettings};
use crate::plugin::PluginCopy;
use crate::project::Placement;
use crate::removal;
use crate::restore::{
    Failure, OfflineDispatcher, Progress, RestoreResult, Scope, Steps, wait_until_ready,
};
use crate::seen_record::SeenRecords;
use crate::settings::{SaveFailure, Saved};
use crate::snapshot::{
    Group, Judged, Observed, SessionView, Sources, observe, plan, session_views,
};
use crate::status::{Agents, Registry};
use crate::terminal::Terminal;
use crate::tmux::Tmux;
use crate::tools::{Found, GIT_STAND_IN, LoginEnvironment, SearchPath, Tool, developer_dir};
use crate::transcript::Transcripts;
use crate::worker_settings::{Read, WorkerSettings, WorkerSettingsFile};
use crate::workspace_file::WorkspaceFile;

/// The app's tmux server; `tmux -L session-dispatcher attach` reaches it from a Terminal window.
const SOCKET: &str = "session-dispatcher";

/// The tools a check found, while it found tmux, without which nothing can be listed or shown.
struct Tools {
    tmux: Tmux,
    /// The owner's login shell, which a command line runs.
    login_shell: PathBuf,
    /// Absent while Claude Code is not found: the sessions are then listed without their states.
    claude: Option<PathBuf>,
    /// Present while Claude Code and Git are found, which placing and starting a session need. A dispatcher needs Node
    /// as well, which `group_command` stands for (session-workspace-creation::US-001/AC-08); a standalone session does not
    /// (session-workspace-creation::US-006/AC-05).
    workspace: Option<Arc<Workspace>>,
    registry: Registry,
    transcripts: Transcripts,
    /// `~/.claude-session-pool`, where the plugin's server keeps the dispatchers' rosters.
    pool_state: PathBuf,
    /// The plugin's command that judges a dispatcher's slots, present while Node is found.
    group_command: Option<GroupCommand>,
    /// The keeper's command, present while Node is found.
    keeper: Option<KeeperCommand>,
}

struct ToolCheck {
    tools: Option<Arc<Tools>>,
    missing: Vec<Tool>,
    environment: LoginEnvironment,
}

/// The tmux client that shows the selected session, and the terminal of the window that shows what it prints.
struct Shown {
    /// The number the window gave that terminal; none for a client attached while the window had none.
    terminal: Option<u32>,
    client: Terminal,
}

/// What the client attached for `terminal` printed, as the event `terminal-output` brings it to the window.
#[derive(Clone, Serialize)]
struct TerminalOutput {
    terminal: Option<u32>,
    bytes: Vec<u8>,
}

pub struct AppState {
    /// The owner's home folder, its symbolic links resolved.
    home: PathBuf,
    /// The app's copy of the plugin.
    plugin_dir: PathBuf,
    /// The tmux socket of the app's server.
    socket: String,
    /// Tools and login environment from the same check, including checks that found no tmux.
    tool_check: Mutex<Option<ToolCheck>>,
    shown: Mutex<Option<Shown>>,
    /// The command line that the window's drawer shows, in a client of its own beside the selected session's.
    drawer: Drawer,
    /// `~/.claude-session-pool/workspace.json`.
    saved: Arc<WorkspaceFile>,
    /// `~/.claude-session-pool/seen`.
    seen: SeenRecords,
    /// `~/.claude-session-pool/worker-settings.json`; held while the settings card's files are saved, so that two saves
    /// do not cross.
    worker_settings: Mutex<WorkerSettingsFile>,
    /// `~/.claude-session-pool/session-settings.json`, saved together with the worker settings file.
    hibernation_settings: HibernationSettingsFile,
    /// Held while the app sees to its keeper, so that two refreshes do not both start one.
    keeper: Mutex<()>,
    /// The identity of the keeper the app's copy of the plugin runs, computed as the app starts; none when it could not
    /// be computed, so that the app leaves the keepers as they are (session-workspace-idle-stop::REQ-004/AC-01).
    keeper_identity: Option<String>,
    /// The plugin's latest judgement, with what it was made from.
    judged: Mutex<Option<(u64, Judged)>>,
    /// Held while a restore runs, so that two never run at the same time (session-workspace::US-003/AC-11).
    restoring: Mutex<()>,
    /// What the running restore covers; held while a session is removed, so that no restore sets out for it meanwhile.
    covered: Mutex<Option<Scope>>,
    /// The plugin's command while a restore has it restore slots.
    restore_command: Restoring,
}

impl AppState {
    pub fn new(plugin_dir: PathBuf, socket: String) -> Result<AppState, String> {
        let home = std::env::home_dir().ok_or("the home folder is unknown")?;
        let keeper_identity = crate::keeper::identity(&plugin_dir, crate::keeper::VERSION)
            .inspect_err(|error| eprintln!("The keeper's identity could not be computed: {error}"))
            .ok();
        Ok(AppState {
            home: resolved(&home),
            keeper_identity,
            plugin_dir,
            socket,
            tool_check: Mutex::new(None),
            shown: Mutex::new(None),
            drawer: Drawer::default(),
            saved: Arc::new(WorkspaceFile::new(&home.join(".claude-session-pool"))),
            seen: SeenRecords::new(&home.join(".claude-session-pool")),
            worker_settings: Mutex::new(WorkerSettingsFile::new(
                &home.join(".claude-session-pool"),
            )),
            hibernation_settings: HibernationSettingsFile::new(&home.join(".claude-session-pool")),
            keeper: Mutex::new(()),
            judged: Mutex::new(None),
            restoring: Mutex::new(()),
            covered: Mutex::new(None),
            restore_command: Restoring::default(),
        })
    }

    /// Stops a restore as the app ends: the plugin's command, which would otherwise go on bringing workers back, is
    /// ended; a dispatcher being waited for ends its wait with the app.
    pub fn stop_restoring(&self) {
        group_command::stop(&self.restore_command);
    }

    /// What `part` takes from the tools the latest check found, checking again first while it takes nothing, as when a
    /// command comes before the window's own check or a tool it needs was missing. Errs naming the tools still missing.
    fn tools<T>(&self, part: impl Fn(&Arc<Tools>) -> Option<T>) -> Result<T, String> {
        self.checked(false, |check| check.tools.as_ref().and_then(&part))
    }

    fn checked<T>(
        &self,
        refresh: bool,
        take: impl Fn(&ToolCheck) -> Option<T>,
    ) -> Result<T, String> {
        let mut held = self.tool_check.lock().map_err(|error| error.to_string())?;
        if !refresh && let Some(value) = held.as_ref().and_then(&take) {
            return Ok(value);
        }
        *held = None;
        let check = held.insert(find_tools(&self.plugin_dir, &self.socket, &self.saved)?);
        take(check).ok_or_else(|| {
            let programs: Vec<&str> = check.missing.iter().map(|tool| tool.program()).collect();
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

/// Looks for every tool the workspace needs on the owner's Mac (session-workspace-creation::US-001/AC-02), using one login environment.
fn find_tools(
    plugin_dir: &Path,
    socket: &str,
    saved: &Arc<WorkspaceFile>,
) -> Result<ToolCheck, String> {
    let process_path = std::env::var_os("PATH").unwrap_or_default();
    let (path, login_environment) = SearchPath::discover_with_environment(
        &login_shell(),
        &process_path,
        Duration::from_secs(10),
    );
    let found = Found::search(&path, Path::new(GIT_STAND_IN), developer_dir().as_deref());
    let missing = found.missing();
    let Found {
        tmux,
        claude,
        node,
        git,
    } = found;
    let Some(tmux) = tmux else {
        return Ok(ToolCheck {
            tools: None,
            missing,
            environment: login_environment,
        });
    };
    let tmux = Tmux::new(tmux, socket.to_string(), path.as_os_str().to_os_string());
    let home = std::env::home_dir().ok_or("the home folder is unknown")?;
    // The sessions the app starts, and the workers the plugin opens for them, are given the board socket
    // (docs/specs/task-board.md, "Board messages").
    let board_socket = crate::board_socket::path(&std::env::temp_dir());
    // Node runs the sessions' plugin, and the plugin's command with which the app judges and restores their slots.
    let keeper = node
        .as_ref()
        .map(|node| KeeperCommand::new(node.clone(), plugin_dir));
    let group_command = node.as_ref().map(|node| {
        GroupCommand::new(node.clone(), plugin_dir, path.as_os_str().to_os_string())
            .with_board_socket(board_socket.clone())
    });
    let workspace = match (&claude, git) {
        (Some(claude), Some(git)) => Some(Arc::new(Workspace::new(
            tmux.clone(),
            login_shell(),
            claude.clone(),
            git,
            PluginCopy {
                dir: plugin_dir.to_path_buf(),
                user_settings: home.join(".claude").join("settings.json"),
            },
            Arc::clone(saved),
            board_socket,
        ))),
        _ => None,
    };
    let tools = Some(Arc::new(Tools {
        tmux,
        login_shell: login_shell(),
        claude,
        workspace,
        registry: Registry::new(home.join(".claude").join("sessions")),
        transcripts: Transcripts::new(home.join(".claude").join("projects")),
        pool_state: home.join(".claude-session-pool"),
        group_command,
        keeper,
    }));
    Ok(ToolCheck {
        tools,
        missing,
        environment: login_environment,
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

/// Looks for the tools the workspace needs, as the window does when it opens and when the owner chooses Recheck
/// (session-workspace-creation::US-001/AC-02): each tool, in the order the creation card lists them, with whether it was found.
#[tauri::command(async)]
pub fn check_tools(
    state: State<'_, AppState>,
    refresh: Option<bool>,
) -> Result<Vec<ToolState>, String> {
    let missing = state.checked(refresh.unwrap_or(true), |check| Some(check.missing.clone()))?;
    Ok(Tool::ALL
        .into_iter()
        .map(|tool| ToolState {
            tool,
            found: !missing.contains(&tool),
        })
        .collect())
}

/// The workspace as the window shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    sessions: Vec<SessionView>,
    /// The keys of the workspace file's projects, in its order: the order in which the app first started or found a
    /// session of each (session-workspace::US-002/AC-01).
    projects: Vec<PathBuf>,
    /// The command lines, in the order in which they were opened.
    command_lines: Vec<CommandLineView>,
    /// The home folder, which the window writes `~` in the path of a folder; its symbolic links are resolved, as those of
    /// the folders are.
    home: PathBuf,
}

/// The workspace as the window shows it. The window refreshes it as it opens and from then on, and each time the app
/// sees to its keeper first (session-workspace-idle-stop::REQ-004/AC-01).
#[tauri::command(async)]
pub fn workspace_snapshot(state: State<'_, AppState>) -> Result<Snapshot, String> {
    let tools = state.tools(|tools| Some(Arc::clone(tools)))?;
    state.keep_one_keeper(&tools);
    let (sessions, projects) = listing(&state, &tools)?;
    let command_lines = command_line::list(&tools.tmux)?;
    Ok(Snapshot {
        sessions,
        projects,
        command_lines: command_lines.iter().map(CommandLineView::from).collect(),
        home: state.home.clone(),
    })
}

impl AppState {
    /// Has one keeper of the identity the app computed run in the app's server while Node is found; a failure is
    /// logged, and the next refresh tries again.
    fn keep_one_keeper(&self, tools: &Tools) {
        let Some(keeper) = &tools.keeper else {
            return;
        };
        let Ok(_held) = self.keeper.lock() else {
            return;
        };
        if let Err(error) = keeper.keep_one(&tools.tmux, self.keeper_identity.as_deref()) {
            eprintln!("The keeper could not be started: {error}");
        }
    }
}

/// The workspace's sessions, and the keys of its projects in the workspace file's order, once the running dispatchers
/// and standalone sessions are recorded in the workspace file.
fn listing(state: &AppState, tools: &Tools) -> Result<(Vec<SessionView>, Vec<PathBuf>), String> {
    let Observed {
        began,
        agents,
        running,
        panes,
    } = observe(&tools.tmux, tools.claude.as_deref())?;
    let saved = state.saved.follow(
        &running,
        &agents,
        &tools.registry,
        &tools.transcripts,
        began,
    );
    let sources = Sources {
        panes: &panes,
        agents: &agents,
        transcripts: &tools.transcripts,
        seen: &state.seen,
        state: &tools.pool_state,
    };
    let projects = saved
        .projects
        .iter()
        .map(|project| project.key.clone())
        .collect();
    let views = session_views(running, &saved, &sources, |groups| {
        state.judge(tools, &agents, groups)
    });
    Ok((views, projects))
}

/// Notes that the owner has seen the dispatcher or standalone session that runs in `folder` under the session name `name`
/// (session-workspace-waiting::US-008/AC-04).
#[tauri::command(async)]
pub fn session_seen(state: State<'_, AppState>, folder: PathBuf, name: String) {
    state.seen.saw(&resolved(&folder), &name, SystemTime::now());
}

/// A restore of `scope` (session-workspace::US-003/AC-03 to AC-07, AC-11): brings back the offline sessions it covers
/// and would bring back, telling the window how far it has got with `restore-progress` events, and gives the result. One
/// chosen while another runs starts once that one has ended.
#[tauri::command(async)]
pub fn restore(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
) -> Result<RestoreResult, String> {
    let _running = state.restoring.lock().map_err(|error| error.to_string())?;
    let _covered = Covered::by(&scope, &state.covered)?;
    let tools = state.tools(|tools| Some(Arc::clone(tools)))?;
    // Without Node only the standalone sessions are brought back (session-workspace-creation::US-006/AC-05).
    let (Some(workspace), Some(claude)) = (&tools.workspace, &tools.claude) else {
        return Err("A restore needs Claude Code and Git".to_string());
    };
    // What it sets out from is taken as it starts (session-workspace::US-003/AC-11).
    let plan = plan(&listing(&state, &tools)?.0, &scope);
    let mut steps = AppSteps {
        workspace,
        claude,
        command: tools.group_command.as_ref(),
        tmux: &tools.tmux,
        restoring: &state.restore_command,
    };
    Ok(crate::restore::restore(
        &plan,
        &mut steps,
        &mut |progress: Progress| {
            let _ = app.emit("restore-progress", progress);
        },
    ))
}

/// Says in `AppState::covered` what a restore covers, for as long as it runs.
struct Covered<'a>(&'a Mutex<Option<Scope>>);

impl<'a> Covered<'a> {
    fn by(scope: &Scope, held: &'a Mutex<Option<Scope>>) -> Result<Covered<'a>, String> {
        *held.lock().map_err(|error| error.to_string())? = Some(scope.clone());
        Ok(Covered(held))
    }
}

impl Drop for Covered<'_> {
    fn drop(&mut self) {
        if let Ok(mut held) = self.0.lock() {
            *held = None;
        }
    }
}

/// Takes the offline dispatcher or standalone session `name` of the project with the key `key` out of the workspace
/// (session-workspace-removal::US-001); errs with why it was not, in the window's words.
#[tauri::command(async)]
pub fn remove_session(
    state: State<'_, AppState>,
    key: PathBuf,
    name: String,
) -> Result<(), String> {
    let tmux = state.tools(|tools| Some(tools.tmux.clone()))?;
    let covered = state.covered.lock().map_err(|error| error.to_string())?;
    if covered
        .as_ref()
        .is_some_and(|restore| restore.covers(&key, &name))
    {
        return Err(format!("正在恢复 {name}。"));
    }
    removal::remove(&state.saved, &tmux, &key, &name, SystemTime::now())
}

/// The steps of a restore on the owner's Mac.
struct AppSteps<'a> {
    workspace: &'a Workspace,
    claude: &'a Path,
    /// The plugin's command, present while Node is found.
    command: Option<&'a GroupCommand>,
    tmux: &'a Tmux,
    restoring: &'a Restoring,
}

impl AppSteps<'_> {
    /// Starts the offline dispatcher or standalone session `session`, resuming its conversation or, hibernated without
    /// one, with a new one, and waits until Claude Code lists it as idle.
    fn restore(&mut self, kind: Kind, session: &OfflineDispatcher) -> Result<(), Failure> {
        let conversation = session.start_with()?;
        let listed = Agents::read(self.claude).map_err(|text| Failure::Error { text })?;
        let project = (session.project.as_str(), session.key.as_path());
        let id = match kind {
            Kind::Dispatcher => self.workspace.restore_dispatcher(
                project,
                &session.name,
                &session.folder,
                conversation,
                &listed,
            ),
            Kind::Standalone => self.workspace.restore_standalone(
                project,
                &session.name,
                &session.folder,
                conversation,
                &listed,
            ),
        }?;
        let started_at = Instant::now();
        let listed = || {
            let pid = started(self.tmux)
                .ok()?
                .into_iter()
                .find(|running| running.id == id)?
                .pid?;
            let listed = Agents::read(self.claude).ok()?.by_pid(pid)?;
            Some((listed.state, listed.session_id))
        };
        // A session not ready in time is left running (session-workspace::US-003/AC-05).
        wait_until_ready(
            conversation,
            listed,
            || started_at.elapsed(),
            std::thread::sleep,
        )
    }
}

impl Steps for AppSteps<'_> {
    fn restores_groups(&self) -> bool {
        self.command.is_some()
    }

    fn restore_dispatcher(&mut self, dispatcher: &OfflineDispatcher) -> Result<(), Failure> {
        self.restore(Kind::Dispatcher, dispatcher)
    }

    fn restore_standalone(&mut self, session: &OfflineDispatcher) -> Result<(), Failure> {
        self.restore(Kind::Standalone, session)
    }

    fn restore_workers(
        &mut self,
        folder: &Path,
        session_name: &str,
        slots: &[String],
        each: &mut dyn FnMut(&str, Result<(), Failure>),
    ) -> Result<(), String> {
        let Some(command) = self.command else {
            return Err("找不到 node".to_string());
        };
        command.restore(
            (folder, session_name),
            (self.tmux.bin(), self.tmux.socket()),
            slots,
            self.restoring,
            |slot| each(&slot.name, slot.outcome(session_name)),
        )
    }
}

/// How long the plugin's judgement of unchanged groups is reused: the transcripts it looks for are not among what it
/// is made from.
const JUDGED_FOR_SECONDS: u64 = 30;

impl AppState {
    /// How the plugin judges the slots of `groups` (session-workspace::US-003/AC-09), reused while the listing `agents`,
    /// the groups' rosters, look records and task boards are as they were and less than `JUDGED_FOR_SECONDS` have passed.
    /// Without Node or Claude Code nothing is judged, and neither is a group the plugin cannot judge.
    fn judge(&self, tools: &Tools, agents: &Agents, groups: &[Group]) -> Judged {
        let (Some(command), Some(_)) = (&tools.group_command, &tools.claude) else {
            return Judged::new();
        };
        let mut made_from = DefaultHasher::new();
        agents.text().hash(&mut made_from);
        for (folder, session_name) in groups {
            folder.hash(&mut made_from);
            session_name.hash(&mut made_from);
            let key = group_key(folder, session_name);
            for kept in ["groups", "group-states"] {
                std::fs::read(tools.pool_state.join(kept).join(format!("{key}.json")))
                    .ok()
                    .hash(&mut made_from);
            }
            crate::task_board::last_written(&tools.pool_state, &key).hash(&mut made_from);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs());
        (now / JUDGED_FOR_SECONDS).hash(&mut made_from);
        let made_from = made_from.finish();
        let Ok(mut held) = self.judged.lock() else {
            return Judged::new();
        };
        if let Some((from, judged)) = held.as_ref()
            && *from == made_from
        {
            return judged.clone();
        }
        // What the plugin could not judge is logged: its sessions are then taken as ones a restore would bring back.
        let judged: Judged = match command.judge(agents.text(), groups) {
            Ok(results) => groups
                .iter()
                .cloned()
                .zip(results)
                .filter_map(|(group, result)| match result {
                    Ok(slots) => Some((group, slots)),
                    Err(error) => {
                        eprintln!(
                            "The plugin could not judge the slots of {}: {error}",
                            group.1
                        );
                        None
                    }
                })
                .collect(),
            Err(error) => {
                eprintln!("The plugin's command could not judge the dispatchers' slots: {error}");
                Judged::new()
            }
        };
        *held = Some((made_from, judged.clone()));
        judged
    }
}

/// The projects that the configuration of Claude Code and of Codex lists, read at each call
/// (session-workspace-creation::US-001/AC-10).
#[tauri::command(async)]
pub fn known_projects() -> Vec<crate::known_projects::KnownProject> {
    use crate::known_projects::{Locations, list};
    let Some(home) = std::env::home_dir() else {
        return Vec::new();
    };
    #[cfg_attr(not(feature = "e2e"), allow(unused_mut))]
    let mut locations = Locations::in_home(&home);
    #[cfg(feature = "e2e")]
    if let Some(folders) = crate::e2e::temporary_folders() {
        locations.temporary = folders;
    }
    list(&locations)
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
    // A dispatcher runs the plugin, which needs Node (session-workspace-creation::US-001/AC-08).
    let (workspace, claude) = state.tools(|tools| {
        tools.group_command.as_ref()?;
        tools.workspace.clone().zip(tools.claude.clone())
    })?;
    let listed =
        Agents::read(&claude).map_err(|error| format!("无法列出 Claude Code 的会话：{error}"))?;
    let id = workspace.start_dispatcher(&path, &name, &listed)?;
    show(&app, &state, None, &id, cols, rows)?;
    Ok(id)
}

/// Starts a standalone session, which needs no Node (session-workspace-creation::US-006/AC-05).
#[tauri::command(async)]
pub fn start_standalone(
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
    let id = workspace.start_standalone(&path, &name, &listed)?;
    show(&app, &state, None, &id, cols, rows)?;
    Ok(id)
}

/// Shows session `id` in the window's terminal of the number `terminal`.
#[tauri::command(async)]
pub fn select_session(
    app: AppHandle,
    state: State<'_, AppState>,
    terminal: u32,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    show(&app, &state, Some(terminal), &id, cols, rows)
}

/// Shows session `id` in the window's terminal of the number `terminal`, or without one in the terminal there is. It
/// attaches a client when there is none, the one there has gone or was attached for another terminal: tmux tells a
/// terminal what to report only as its client attaches (docs/specs/session-workspace.md, "The terminal's client").
fn show(
    app: &AppHandle,
    state: &AppState,
    terminal: Option<u32>,
    id: &str,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let mut held = state.shown.lock().map_err(|error| error.to_string())?;
    if let Some(shown) = held.as_ref()
        && (terminal.is_none() || shown.terminal == terminal)
        && shown.client.select(id).is_ok()
    {
        return shown.client.resize(cols, rows);
    }
    if let Some(before) = held.take() {
        before.client.retire();
    }
    let app = app.clone();
    let client = Terminal::attach(
        &state.tools(|tools| Some(tools.tmux.clone()))?,
        id,
        cols,
        rows,
        move |bytes| {
            let bytes = bytes.to_vec();
            let _ = app.emit("terminal-output", TerminalOutput { terminal, bytes });
        },
        || {},
    )?;
    *held = Some(Shown { terminal, client });
    Ok(())
}

/// Shows a command line of the project named `project` with the key `key` in the window's terminal of the number
/// `terminal`: the one that `id` names or that took its place, or without an `id` the one the drawer shows when it is
/// opened for `folder`, which may be a new one (session-workspace-command-line::US-001/AC-08). None when `id` has ended
/// and the project has no other.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn show_command_line(
    app: AppHandle,
    state: State<'_, AppState>,
    terminal: u32,
    key: PathBuf,
    project: String,
    folder: PathBuf,
    id: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<Option<CommandLineView>, NotOpened> {
    // Of the tools a command line needs tmux alone (session-workspace-command-line::REQ-002).
    let (tmux, login_shell) = state
        .tools(|tools| Some((tools.tmux.clone(), tools.login_shell.clone())))
        .map_err(NotOpened::refused)?;
    let environment = command_line_environment().map_err(NotOpened::refused)?;
    let environment: Vec<_> = environment
        .iter()
        .map(|(name, value)| (*name, value.as_os_str()))
        .collect();
    let opening = Opening {
        tmux: &tmux,
        login_shell: &login_shell,
        environment: &environment,
    };
    let wanted = Wanted {
        terminal,
        project: (project, key),
        folder,
        id,
        cols,
        rows,
    };
    let output = app.clone();
    let shown = state.drawer.show(
        &opening,
        &wanted,
        move |bytes: &[u8]| {
            let (terminal, bytes) = (Some(terminal), bytes.to_vec());
            let _ = output.emit("terminal-output", TerminalOutput { terminal, bytes });
        },
        move |ended: Ended| {
            let _ = app.emit("command-line-ended", ended);
        },
    )?;
    Ok(shown.as_ref().map(CommandLineView::from))
}

/// What the shell of a command line finds in its environment beside what a session's has: nothing, but for a test build.
fn command_line_environment() -> Result<Vec<(&'static str, OsString)>, String> {
    #[cfg(feature = "e2e")]
    return crate::e2e::command_line_environment();
    #[cfg(not(feature = "e2e"))]
    Ok(Vec::new())
}

/// Notes that the owner typed something into the terminal of the number `terminal`, in which the drawer shows a command
/// line (session-workspace-command-line::US-001/AC-10). `terminal_input` does not tell: the terminal's answers to tmux, which
/// asks it several things as the client attaches, come by it as what is typed does.
#[tauri::command(async)]
pub fn typed_in_command_line(state: State<'_, AppState>, terminal: u32) {
    state.drawer.typed(terminal);
}

/// Ends the client of the terminal of the number `terminal`, in which the drawer showed a command line: the command line
/// goes on (session-workspace-command-line::US-002/AC-01).
#[tauri::command(async)]
pub fn leave_command_line(state: State<'_, AppState>, terminal: u32) {
    state.drawer.leave(terminal);
}

/// Has `act` done with the client attached for the window's terminal of the number `terminal`, the selected session's or
/// the command line's in the drawer. What a terminal the window has left still sends, such as its answer to a question of
/// tmux's, is dropped: what is shown now is not to get it.
fn with_client(
    state: &AppState,
    terminal: u32,
    act: impl FnOnce(&mut Terminal) -> Result<(), String>,
) -> Result<(), String> {
    let mut held = state.shown.lock().map_err(|error| error.to_string())?;
    if let Some(shown) = held.as_mut()
        && shown.terminal == Some(terminal)
    {
        return act(&mut shown.client);
    }
    drop(held);
    state.drawer.with_client(terminal, act)
}

#[tauri::command(async)]
pub fn terminal_input(
    state: State<'_, AppState>,
    terminal: u32,
    data: String,
) -> Result<(), String> {
    with_client(&state, terminal, |client| client.input(data.as_bytes()))
}

#[tauri::command(async)]
pub fn terminal_resize(
    state: State<'_, AppState>,
    terminal: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    with_client(&state, terminal, |client| client.resize(cols, rows))
}

#[tauri::command(async)]
pub fn open_link(url: String) -> Result<(), String> {
    crate::links::open(&url)
}

/// Listens on the board socket and passes each board a message names to the window as the event `board-message`
/// (session-workspace-task-board::US-005/AC-07). An app that cannot listen goes on without messages: it reads a board when it
/// first lists the dispatcher and when it starts to show the board (docs/specs/session-workspace-task-board.md, the
/// failure-mode row "The app cannot listen on the board socket").
pub fn listen_for_board_messages(app: &AppHandle) {
    let path = crate::board_socket::path(&std::env::temp_dir());
    let handle = app.clone();
    if let Err(error) = crate::board_socket::listen(&path, move |board| {
        let _ = handle.emit("board-message", board);
    }) {
        eprintln!(
            "The board socket {} was not opened: {error}",
            path.display()
        );
    }
}

/// The task board of the dispatcher that runs in `folder` under the session name `dispatcher`
/// (session-workspace-task-board::US-005/AC-07).
#[tauri::command(async)]
pub fn read_task_board(
    state: State<'_, AppState>,
    folder: PathBuf,
    dispatcher: String,
) -> Result<crate::task_board::Board, String> {
    let root = state.tools(|tools| Some(tools.pool_state.clone()))?;
    crate::task_board::read(&root, &folder, &dispatcher)
}

/// What the worker settings file holds as the worker settings card opens (worker-settings::US-004/AC-02).
#[tauri::command(async)]
pub fn worker_settings(state: State<'_, AppState>) -> Result<Read, String> {
    let file = state
        .worker_settings
        .lock()
        .map_err(|error| error.to_string())?;
    Ok(file.read())
}

/// What the hibernation settings file holds as the settings card opens (session-workspace-idle-stop::US-003/AC-01).
#[tauri::command(async)]
pub fn hibernation_settings(
    state: State<'_, AppState>,
) -> Result<hibernation_settings::Read, String> {
    let _held = state
        .worker_settings
        .lock()
        .map_err(|error| error.to_string())?;
    Ok(state.hibernation_settings.read())
}

/// Saves the settings card's values, the worker settings and the hibernation timeout `hours` (none: 不自动停止), both
/// at once (worker-settings::US-004/AC-06, AC-08).
#[tauri::command(async)]
pub fn save_settings(
    state: State<'_, AppState>,
    values: WorkerSettings,
    hours: Option<u32>,
) -> Result<Saved, SaveFailure> {
    let worker = state
        .worker_settings
        .lock()
        .map_err(|error| SaveFailure::Worker {
            text: error.to_string(),
        })?;
    crate::settings::save(
        &worker,
        &state.hibernation_settings,
        &values,
        hours,
        SystemTime::now(),
    )
}

/// The owner's user-level Claude Code settings, `~/.claude/settings.json`, read afresh.
fn user_settings() -> model_sources::UserSettings {
    match std::env::home_dir() {
        Some(home) => {
            model_sources::read_user_settings(&home.join(".claude").join("settings.json"))
        }
        None => model_sources::UserSettings::default(),
    }
}

impl AppState {
    /// The login shell's environment as the latest tools check read it; reads it first when no check has.
    fn login_environment(&self) -> Result<LoginEnvironment, String> {
        self.checked(false, |check| Some(check.environment.clone()))
    }
}

// The webview gets a single-use handle. Credentials stay with the settings that supplied the choices.
struct GatewayRequest {
    settings: model_sources::UserSettings,
    environment: LoginEnvironment,
}
impl tauri::Resource for GatewayRequest {}

#[derive(Serialize)]
pub struct ModelDiscovery {
    source: ModelSettings,
    request: Option<ResourceId>,
}

/// What the worker settings card takes from Claude Code's model settings as it opens
/// (worker-settings::US-004/AC-09).
#[tauri::command(async)]
pub fn model_settings(
    state: State<'_, AppState>,
    webview: Webview,
    file_choices: tauri::ipc::Channel<ModelSettings>,
) -> Result<ModelDiscovery, String> {
    let settings = user_settings();
    let cached = state
        .tool_check
        .try_lock()
        .ok()
        .and_then(|held| held.as_ref().map(|check| check.environment.clone()));
    let login = match cached {
        Some(login) => login,
        None => {
            let _ = file_choices.send(model_sources::model_settings(&settings, &settings.env));
            state.login_environment()?
        }
    };
    let environment = settings.effective_environment(&login);
    let source = model_sources::model_settings(&settings, &environment);
    let request = source.requests_gateway().then(|| {
        webview.resources_table().add(GatewayRequest {
            settings,
            environment,
        })
    });
    Ok(ModelDiscovery { source, request })
}

/// Requests the model gateway's models, giving up `budget_ms` from now (worker-settings::US-004/AC-10).
#[tauri::command(async)]
pub fn gateway_models(
    webview: Webview,
    request: ResourceId,
    budget_ms: u64,
    helper_running: tauri::ipc::Channel<bool>,
) -> Result<Vec<GatewayModel>, GatewayFailure> {
    let started = std::time::Instant::now();
    let snapshot = webview
        .resources_table()
        .take::<GatewayRequest>(request)
        .map_err(|error| GatewayFailure::Connect {
            text: error.to_string(),
        })?;
    let budget = Duration::from_millis(budget_ms).saturating_sub(started.elapsed());
    model_sources::fetch_models(
        &snapshot.settings,
        &snapshot.environment,
        budget,
        |running| {
            let _ = helper_running.send(running);
        },
    )
}

/// Writes an error of the window's code to the front-end error log (session-workspace-part-failures::REQ-005/AC-04). Not async, so
/// that the window's entries are written one at a time; a log that cannot be written answers with its error, which the
/// window drops (session-workspace-part-failures::REQ-005/AC-05).
#[tauri::command]
pub fn log_frontend_error(app: AppHandle, error: FrontendError) -> Result<(), String> {
    let folder = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    FrontendLog::new(folder)
        .append(&frontend_log::entry(SystemTime::now(), &error))
        .map_err(|error| error.to_string())
}
