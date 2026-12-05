// The Rust side of the app, as the window reaches it: its commands, the macOS folder picker and the terminal's
// output. The names and argument shapes here are the contract with `src-tauri/src/app.rs`.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

export type SessionState = "idle" | "busy" | "waiting";

/** A session the app's tmux server runs, as `workspace_snapshot` lists it. */
export interface Session {
  id: string;
  /** A dispatcher, or a worker that a dispatcher's pool opened. */
  kind: "dispatcher" | "worker";
  /** For a worker, the id of the dispatcher whose roster has its slot. */
  dispatcherId: string | null;
  project: string;
  /** The main checkout of the project's Git repository, or the plain folder itself. */
  projectKey: string;
  /** The dispatcher's name, or the worker's slot name. */
  name: string;
  folder: string;
  /** When tmux created the session, in seconds. */
  created: number;
  /** Absent while Claude Code does not list the session. */
  state: SessionState | null;
  /** A worker's task name; otherwise the latest prompt of the session's conversation, or its folder's name. */
  title: string;
}

/** The project a chosen folder belongs to, as the roster would place a dispatcher started there. */
export interface Project {
  /** The name on the roster: the one a project already there has, or its own, numbered when another project has it. */
  name: string;
  key: string;
  kind: "git" | "plain";
  /** Whether the project is on the roster already. */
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

/** Looks for the tools the workspace needs; resolves to each one, in the order the creation card lists them. */
export function checkTools(): Promise<ToolState[]> {
  return invoke<ToolState[]>("check_tools");
}

export function workspaceSnapshot(): Promise<Session[]> {
  return invoke<Session[]>("workspace_snapshot");
}

/** The folder the owner chooses in the macOS folder picker, or null when they cancel it. */
export async function chooseFolder(): Promise<string | null> {
  const chosen = await open({ directory: true, multiple: false });
  return typeof chosen === "string" ? chosen : null;
}

export function resolveFolder(path: string): Promise<Project> {
  return invoke<Project>("resolve_folder", { path });
}

/** Starts a dispatcher in `path` and shows it in the terminal; resolves to its session id. */
export function startDispatcher(path: string, name: string, size: TerminalSize): Promise<string> {
  return invoke<string>("start_dispatcher", { path, name, cols: size.cols, rows: size.rows });
}

export function selectSession(id: string, size: TerminalSize): Promise<void> {
  return invoke<void>("select_session", { id, cols: size.cols, rows: size.rows });
}

export function terminalInput(data: string): Promise<void> {
  return invoke<void>("terminal_input", { data });
}

export function terminalResize(size: TerminalSize): Promise<void> {
  return invoke<void>("terminal_resize", { cols: size.cols, rows: size.rows });
}

/** Opens a web link in the default browser; the Rust side refuses any other kind of link. */
export function openLink(url: string): Promise<void> {
  return invoke<void>("open_link", { url });
}

/** Calls `handler` with each chunk the terminal prints, until the returned function is called. */
export function onTerminalOutput(handler: (bytes: Uint8Array) => void): Promise<UnlistenFn> {
  return listen<number[]>("terminal-output", (event) => handler(Uint8Array.from(event.payload)));
}
