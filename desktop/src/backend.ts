// The Rust side of the app, as the window reaches it: its commands, the macOS folder picker and the terminal's
// output. The names and argument shapes here are the contract with `src-tauri/src/app.rs`.

import { Channel, Resource, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

export type SessionState = "idle" | "busy" | "waiting";

/** Why an offline session is offline, and so whether a restore would bring it back (session-workspace::US-003/AC-09). */
export type OfflineReason =
  | { code: "emptySlot" }
  | { code: "noConversation" }
  | { code: "nameTaken"; sessionName: string }
  | { code: "conversationHeld" }
  | { code: "noTranscript" }
  | { code: "dispatcherNotRestorable" }
  | { code: "restorable" };

/** A session of the workspace, running in the app's tmux server or offline, as `workspace_snapshot` lists it. */
export interface Session {
  id: string;
  /** A dispatcher, a worker that a dispatcher's pool opened, or a standalone session (session-workspace::US-006). */
  kind: "dispatcher" | "worker" | "standalone";
  /** For a worker, the id of the dispatcher whose roster has its slot. */
  dispatcherId: string | null;
  project: string;
  /** The main checkout of the project's Git repository, or the plain folder itself. */
  projectKey: string;
  /** The name of the dispatcher or standalone session, or the worker's slot name. */
  name: string;
  folder: string;
  /** When the session started, in seconds: for a worker whose session was replaced in its tmux session, that moment; 0 for an offline one. */
  created: number;
  /** Absent while Claude Code does not list the session. */
  state: SessionState | null;
  /**
   * What a waiting session waits for, in Claude Code's words, where Claude Code says so (docs/specs/session-workspace.md,
   * "Session state").
   */
  waitingFor: string | null;
  /**
   * For a dispatcher and its workers, the key that names the dispatcher's task board in board messages
   * (docs/specs/task-board.md, "Board messages"); null for a standalone session.
   */
  board: string | null;
  /** The task name a worker's slot has in the roster (session-workspace::REQ-002/AC-04), if it has one. */
  task: string | null;
  /**
   * The latest prompt of the session's conversation. Until there is one, a dispatcher and a standalone session have
   * their folder's name and a worker null; a worker has it only while it is busy or waiting.
   */
  title: string | null;
  /** When the last turn of an idle worker's conversation ended, where its activity record says so (session-workspace::US-002/AC-10). */
  turnEndedAt: string | null;
  /**
   * For a running dispatcher or standalone session that has stopped since the owner saw it last, how its turn ended: with a
   * response, with an error, or cut off with the session it ran in (session-workspace-waiting::US-008/AC-01, AC-06).
   */
  unseen: "done" | "error" | "cutOff" | null;
  /** Why the session is offline; null while a tmux session of the app's server runs it (session-workspace::US-003/AC-08). */
  offline: OfflineReason | null;
  /**
   * For an offline session the keeper hibernated, the hibernation timeout in hours under which it did; null otherwise
   * (session-workspace-idle-stop::US-002/AC-01).
   */
  hibernated: { afterHours: number } | null;
}

export interface BoardTask {
  number: number;
  title: string;
  tier: "core" | "standard" | "light" | null;
  status: "ready" | "pending" | "dispatched" | "awaiting_acceptance" | "gated" | "failed" | "completed";
  /** The numbers of the tasks it depends on, whatever their status, in order. */
  dependencies: number[];
  slot: string | null;
  /** Its latest task report, with the session ID of the conversation that gave it, where the board has that recorded. */
  report: { slot: string; summary: string; conversation: string | null } | null;
  gate: { question: string; options: string[] } | null;
}

/** What a board says of a slot it has dispatched a task to. */
export interface BoardSlot {
  slot: string;
  /** The numbers of the tasks dispatched to it, whatever became of them. */
  dispatched: number[];
  /**
   * The task it holds (task-board::REQ-007), and when that was dispatched to it. `reported` says that a task report has
   * ended the dispatch: the slot is on the task until then.
   */
  holds: { task: number; reported: boolean; dispatchedAt: string } | null;
}

/** A dispatcher's task board; one that is not there yet has no tasks. */
export interface Board {
  tasks: BoardTask[];
  slots: BoardSlot[];
}

/**
 * Notes that the owner has seen the dispatcher or standalone session that runs in `folder` under the session name `name`
 * (session-workspace-waiting::US-008/AC-04).
 */
export const sessionSeen = (folder: string, name: string) => invoke<void>("session_seen", { folder, name });

/** Reads the board of the dispatcher that runs in `folder` under the session name `dispatcher`; rejects with why it cannot be read. */
export const readTaskBoard = (folder: string, dispatcher: string) => invoke<Board>("read_task_board", { folder, dispatcher });

/** Hands `handler` the key of each board a board message names (docs/specs/task-board.md, "Board messages"). */
export function onBoardMessage(handler: (board: string) => void): Promise<UnlistenFn> {
  return listen<string>("board-message", (event) => handler(event.payload));
}

/** A command line that is open (docs/specs/session-workspace-command-line.md). */
export interface CommandLine {
  /** Its tmux session's id. */
  id: string;
  projectKey: string;
  /** The folder in which its shell is. */
  folder: string;
}

/** The workspace as `workspace_snapshot` gives it. */
export interface Snapshot {
  /**
   * The dispatchers in the order the app first started or found them, each followed by its workers, and after them the
   * standalone sessions in that order.
   */
  sessions: Session[];
  /** The keys of the workspace's projects, in the order the app first started or found a session of each. */
  projects: string[];
  /** The command lines, in the order in which they were opened. */
  commandLines: CommandLine[];
  /** The home folder, its symbolic links resolved. */
  home: string;
}

/**
 * What a restore covers (session-workspace::US-003/AC-11), by project key and name, which stay while a session's id
 * changes: a project, a dispatcher's pool or a standalone session; or, for 启动, a dispatcher or standalone session
 * alone, hibernated or not (session-workspace-idle-stop::US-005/AC-01).
 */
export type RestoreScope =
  | { kind: "project"; key: string }
  | { kind: "pool"; key: string; name: string }
  | { kind: "standalone"; key: string; name: string }
  | { kind: "start"; key: string; name: string };

/** Why a restore did not bring back a session it set out to. */
export type RestoreFailure =
  | { code: "deferred" }
  | { code: "refused"; reason: OfflineReason }
  | { code: "notReady" }
  | { code: "error"; text: string };

/** A session a restore covers that was offline when it started and still is, as session-workspace::US-003/AC-07 labels it. */
export interface RestoreLeft {
  id: string;
  label: "skipped" | "failed";
  /** Why the restore did not bring it back, where it set out to. */
  failure: RestoreFailure | null;
}

/** The result of a restore. */
export interface RestoreResult {
  left: RestoreLeft[];
}

/** How far the running restore has got: the ids of the sessions it set out to bring back and has not finished with. */
export interface RestoreProgress {
  pending: string[];
}

/** The project a chosen folder belongs to, as the sidebar would place a dispatcher started there. */
export interface Project {
  /** The name in the sidebar: the one a project already there has, or its own, numbered when another project has it. */
  name: string;
  key: string;
  kind: "git" | "plain";
  /** Whether the project is in the sidebar already. */
  joins: boolean;
  /** The name another project has, when this one is numbered for it. */
  renamedFrom: string | null;
}

/** A tool the workspace needs on the Mac, as `check_tools` names it. */
export type Tool = "tmux" | "claude" | "node" | "git";

/** A tool and whether the latest check found it. */
export interface ToolState {
  tool: Tool;
  found: boolean;
}

/** The terminal's size in character cells. */
export interface TerminalSize {
  cols: number;
  rows: number;
}

/** An effort a worker session can start with (claude-session-pool::CON-003/AC-07). */
export type Effort = "auto" | "low" | "medium" | "high" | "xhigh" | "max";

/** A permission mode a worker session can start with (claude-session-pool::CON-003/AC-03). */
export type PermissionMode = "auto" | "acceptEdits" | "default" | "plan" | "dontAsk";

/** Defaults for a new worker session (claude-session-pool::REQ-009). */
export interface WorkerSettings {
  model: string;
  effort: Effort;
  permissionMode: PermissionMode;
}

/** Why the plugin's server refuses a worker settings file: the first that applies (claude-session-pool::REQ-009/AC-02). */
export type SettingsProblem =
  | { kind: "unreadable"; text: string }
  | { kind: "notJson" }
  | { kind: "notObject" }
  | { kind: "version" }
  | { kind: "notText"; key: string }
  | { kind: "notAllowed"; key: string; value: string };

/** What the worker settings file holds, as `worker_settings` reads it. */
export type SettingsFile =
  | { state: "missing" }
  | { state: "usable"; values: WorkerSettings }
  | { state: "unusable"; problem: SettingsProblem };

/**
 * What the card takes from Claude Code's model settings (worker-settings::US-004/AC-09), as `model_settings` reads it:
 * a setting of another form is absent.
 */
/** A hibernation timeout in hours; null is 不自动停止 (docs/specs/session-workspace-idle-stop.md, "Hibernation settings file"). */
export type HibernationHours = 1 | 2 | 4 | 8 | null;

/** Why the keeper cannot use the hibernation settings file: the first that applies (session-workspace-idle-stop::US-003/AC-03). */
export type HibernationProblem =
  | { kind: "unreadable"; text: string }
  | { kind: "notJson" }
  | { kind: "notObject" }
  | { kind: "version" }
  | { kind: "hours" };

/** What the hibernation settings file holds, as `hibernation_settings` reads it. */
export type HibernationFile =
  | { state: "missing" }
  | { state: "usable"; hours: HibernationHours }
  | { state: "unusable"; problem: HibernationProblem };

/** Why a save of the settings card failed, with the error's own text (worker-settings::US-004/AC-08). */
export type SaveFailure =
  | { kind: "worker"; text: string }
  | { kind: "hibernation"; text: string }
  | { kind: "hibernationAfterWorker"; text: string };

export type ModelSettings = {
  /** The model each family's `ANTHROPIC_DEFAULT_<FAMILY>_MODEL` names. */
  families: { fable?: string; opus?: string; sonnet?: string; haiku?: string };
  /** `ANTHROPIC_CUSTOM_MODEL_OPTION` and its `_NAME`. */
  customOption?: { model: string; name?: string };
  /** The `modelPicker` rows. */
  pickerRows: { model: string; label?: string }[];
  replaceBuiltInOptions: boolean;
  availableModels?: string[];
  /** Whether a model gateway is set ("The model gateway's models"). */
  gateway: boolean;
};

/** A model the gateway lists. */
export type GatewayModel = { id: string; displayName?: string };

/** Why the gateway's models could not be had (worker-settings::US-004/AC-10), the first reason that applies. */
export type GatewayFailure =
  | { kind: "helper"; text: string }
  | { kind: "timeout" }
  | { kind: "connect"; text: string }
  | { kind: "status"; status: number }
  | { kind: "notList" };

/** Looks for the tools the workspace needs; resolves to each one, in the order the creation card lists them. */
export function checkTools(refresh = true): Promise<ToolState[]> {
  return invoke<ToolState[]>("check_tools", { refresh });
}

export function workspaceSnapshot(): Promise<Snapshot> {
  return invoke<Snapshot>("workspace_snapshot");
}

/** Brings back the offline sessions `scope` covers that a restore would, and resolves to its result. */
export function restore(scope: RestoreScope): Promise<RestoreResult> {
  return invoke<RestoreResult>("restore", { scope });
}

/**
 * Takes the offline dispatcher or standalone session `name` of the project with the key `key` out of the workspace
 * (session-workspace-removal::US-001); rejects with why it was not.
 */
export function removeSession(key: string, name: string): Promise<void> {
  return invoke("remove_session", { key, name });
}

/** Calls `handler` each time the running restore has got further, until the returned function is called. */
export function onRestoreProgress(handler: (progress: RestoreProgress) => void): Promise<UnlistenFn> {
  return listen<RestoreProgress>("restore-progress", (event) => handler(event.payload));
}

/** The folder the owner chooses in the macOS folder picker, or null when they cancel it. */
export async function chooseFolder(): Promise<string | null> {
  const chosen = await open({ directory: true, multiple: false });
  return typeof chosen === "string" ? chosen : null;
}

/** The tool whose configuration lists a known project. */
export type KnownSource = "claude" | "codex";

/** A folder that the configuration of Claude Code or of Codex lists as a project (session-workspace-creation::US-001/AC-10). */
export type KnownProject = {
  /** The folder's name. */
  name: string;
  /** The folder's absolute path. */
  path: string;
  /** The path with the home folder written `~`. */
  display: string;
  sources: KnownSource[];
};

/** The known projects in the order the creation card lists them, read afresh from the tools' files. */
export function knownProjects(): Promise<KnownProject[]> {
  return invoke<KnownProject[]>("known_projects");
}

export function resolveFolder(path: string): Promise<Project> {
  return invoke<Project>("resolve_folder", { path });
}

/** Starts a dispatcher in `path` and shows it in the terminal; resolves to its session id. */
export function startDispatcher(path: string, name: string, size: TerminalSize): Promise<string> {
  return invoke<string>("start_dispatcher", { path, name, cols: size.cols, rows: size.rows });
}

/** Starts a standalone session in `path` and shows it in the terminal; resolves to its session id. */
export function startStandalone(path: string, name: string, size: TerminalSize): Promise<string> {
  return invoke<string>("start_standalone", { path, name, cols: size.cols, rows: size.rows });
}

type Call = <T = void>(command: string, args: Record<string, unknown>) => Promise<T>;

/**
 * Calls commands each once the one before has been answered. The Rust side runs each call on a thread of its own, so that
 * of two at once the later could be done first: a key before the one typed before it, or the terminal drawn last given a
 * client that the one before it then takes away.
 */
function oneAfterAnother(): Call {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(command: string, args: Record<string, unknown>) => {
    const call = last.then(() => invoke<T>(command, args));
    last = call.catch(() => {});
    return call;
  };
}

/**
 * The calls of the session's terminal and those of the command line's: at any time the window has one terminal of each at
 * the most, and neither waits for the other, as a command line can take its time to open.
 */
const callForSession = oneAfterAnother();
const callForCommandLine = oneAfterAnother();

/** What the window's terminal of the number `terminal` sends to the Rust side, which keeps a tmux client for it. */
export interface TerminalCalls {
  input: (terminal: number, data: string) => Promise<void>;
  resize: (terminal: number, size: TerminalSize) => Promise<void>;
}

const terminalCalls = (call: Call): TerminalCalls => ({
  input: (terminal, data) => call("terminal_input", { terminal, data }),
  resize: (terminal, { cols, rows }) => call("terminal_resize", { terminal, cols, rows }),
});
export const sessionCalls = terminalCalls(callForSession);
export const commandLineCalls = terminalCalls(callForCommandLine);

/** Shows the session `id` in the window's terminal of the number `terminal`. */
export function selectSession(terminal: number, id: string, { cols, rows }: TerminalSize): Promise<void> {
  return callForSession("select_session", { terminal, id, cols, rows });
}

/** The command line that the drawer is to show. */
export interface WantedCommandLine {
  /** The key and the name of its project. */
  key: string;
  project: string;
  /** The folder the drawer was opened for (session-workspace-command-line::US-001/AC-07). */
  folder: string;
  /** Its id; without one, the one that session-workspace-command-line::US-001/AC-08 has for that folder, which can be a new one. */
  id: string | null;
}

/** Why the drawer shows no command line (session-workspace-command-line::US-001/AC-09, AC-10). */
export type NotOpened = { kind: "folderGone" } | { kind: "refused"; text: string } | { kind: "shellEnded"; shell: string };

/**
 * Shows the command line `wanted` in the window's terminal of the number `terminal`, which shows no other: what is typed
 * for one can then reach no other. Resolves to it or, when the one with that id has ended, to the one that takes its place;
 * to null when its project has no other. Rejects with the `NotOpened`.
 */
export function showCommandLine(terminal: number, wanted: WantedCommandLine, { cols, rows }: TerminalSize): Promise<CommandLine | null> {
  return callForCommandLine("show_command_line", { terminal, ...wanted, cols, rows });
}

/** Says that the owner typed something into the terminal of the number `terminal`, which its answers to tmux are not. */
export function typedInCommandLine(terminal: number): Promise<void> {
  return callForCommandLine("typed_in_command_line", { terminal });
}

/** Says that the terminal of the number `terminal` is gone. Its command line runs on. */
export function leaveCommandLine(terminal: number): Promise<void> {
  return callForCommandLine("leave_command_line", { terminal });
}

/** What the window is told once the command line in its terminal of the number `terminal` has ended. */
export interface CommandLineEnded {
  terminal: number;
  /** The name of its shell when that ended as it started (session-workspace-command-line::US-001/AC-10). */
  atStart: string | null;
  /** The id of the command line to show in its place, unless its project has no other. */
  next: string | null;
}

/** Calls `handler` once the command line in the terminal of the number `terminal` has ended, until the returned function is called. */
export function onCommandLineEnded(terminal: number, handler: (ended: CommandLineEnded) => void): Promise<UnlistenFn> {
  return listen<CommandLineEnded>("command-line-ended", ({ payload }) => {
    if (payload.terminal === terminal) handler(payload);
  });
}

/** Opens a web link in the default browser; the Rust side refuses any other kind of link. */
export function openLink(url: string): Promise<void> {
  return invoke<void>("open_link", { url });
}

/** Calls `handler` with each chunk printed for the terminal of the number `terminal`, until the returned function is called. */
export function onTerminalOutput(terminal: number, handler: (bytes: Uint8Array) => void): Promise<UnlistenFn> {
  return listen<{ terminal: number | null; bytes: number[] }>("terminal-output", ({ payload }) => {
    if (payload.terminal === terminal) handler(Uint8Array.from(payload.bytes));
  });
}

/** What the worker settings card takes from Claude Code's model settings, read afresh. */
export async function modelSettings(onFileChoices: (source: ModelSettings) => void) {
  const { source, request } = await invoke<{ source: ModelSettings; request: number | null }>("model_settings", { fileChoices: new Channel<ModelSettings>(onFileChoices) });
  return { source, request: request === null ? null : new Resource(request) };
}

/** The model gateway's models, given up `budgetMs` from now; rejects with the `GatewayFailure`. */
export function gatewayModels(request: Resource, budgetMs: number, onHelperRunning: (running: boolean) => void): Promise<GatewayModel[]> {
  const helperRunning = new Channel<boolean>(onHelperRunning);
  return invoke<GatewayModel[]>("gateway_models", { request: request.rid, budgetMs, helperRunning });
}

export function workerSettings(): Promise<SettingsFile> {
  return invoke<SettingsFile>("worker_settings");
}

export function hibernationSettings(): Promise<HibernationFile> {
  return invoke<HibernationFile>("hibernation_settings");
}

/**
 * Writes `values` to the worker settings file and `hours` to the hibernation settings file, both at once. Rejects with
 * the `SaveFailure`.
 */
export async function saveSettings(values: WorkerSettings, hours: HibernationHours): Promise<void> {
  await invoke("save_settings", { values, hours });
}

/** An error of the window's code, as the front-end error log takes it (session-workspace-part-failures::REQ-005/AC-04). */
export interface FrontendError {
  /** The part it was thrown in, or `window` for an error no part caught. */
  place: string;
  name: string;
  message: string;
  stack: string;
  /** The components it was thrown in, for an error a part caught. */
  components: string | null;
}

export function logFrontendError(error: FrontendError): Promise<void> {
  return invoke("log_frontend_error", { error });
}
