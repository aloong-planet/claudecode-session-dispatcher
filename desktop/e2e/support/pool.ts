// What a dispatcher's pool and Claude Code write while their sessions run, for the end-to-end cases of more than one
// feature.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { groupKey } from "../../../plugin/hooks/pool-rule.ts";
import { runWith } from "../../../src/adapters/exec.ts";
import { TmuxTerminal } from "../../../src/adapters/tmux.ts";
import { boardPath, TaskBoard } from "../../../src/board.ts";
import { RosterStore } from "../../../src/roster.ts";
import type { Run } from "./run.ts";
import { waitUntil } from "./wait.ts";

/**
 * Opens workers of `dispatcher` as its pool does: their tmux sessions, and its roster with their task names, null for a
 * slot without one. Returns the id of each worker's tmux session by its slot.
 */
export async function openWorkers(run: Run, folder: string, dispatcher: string, slots: [string, string | null][]): Promise<Record<string, string>> {
  const terminal = new TmuxTerminal(runWith({ env: run.env }), { tmux: run.tmux, socket: run.socket, shell: run.shell }, dispatcher);
  const roster = [];
  const ids: Record<string, string> = {};
  for (const [slot, task] of slots) {
    const { windowId } = await terminal.open({ directory: folder, argv: [run.claude, "-n", `${dispatcher}.${slot}`], slot });
    ids[slot] = `$${windowId}`;
    const pid = Number(run.tmuxCommand("display-message", "-p", "-t", `$${windowId}`, "#{pane_pid}").trim());
    roster.push({ name: slot, origin: "opened" as const, pid, ...(task === null ? {} : { task }) });
  }
  new RosterStore(join(run.home, ".claude-session-pool"), folder, dispatcher).write(roster);
  return ids;
}

/** The task board of the pool of `dispatcher`, which tells the app of no change. */
export function temporaryBoard(run: Run, folder: string, dispatcher: string): TaskBoard {
  return new TaskBoard(boardPath(join(run.home, ".claude-session-pool"), folder, dispatcher), folder, dispatcher);
}

/** The task board of the pool of `dispatcher`, as the plugin's server changes it: telling the app's board socket of each change. */
export function liveBoard(run: Run, folder: string, dispatcher: string): TaskBoard {
  return new TaskBoard(boardPath(join(run.home, ".claude-session-pool"), folder, dispatcher), folder, dispatcher, join(run.temporary, "claude-session-pool-board.sock"));
}

/** Where Claude Code keeps the transcript of conversation `sessionId` of a session started in `folder`. */
export function transcriptPath(run: Run, folder: string, sessionId: string): string {
  return join(run.home, ".claude", "projects", folder.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
}

/**
 * Writes a transcript of conversation `sessionId` of the session named `name` started in `folder`, as Claude Code 2.1.327
 * writes one; null is the name of a session that was started without one.
 */
export function writeTranscript(run: Run, folder: string, sessionId: string, name: string | null, prompt: string): void {
  const named = name === null ? [] : [{ type: "custom-title", customTitle: name, sessionId }, { type: "agent-name", agentName: name, sessionId }];
  const records = [
    ...named,
    { type: "user", message: { role: "user", content: prompt }, uuid: "u1", sessionId },
    { type: "last-prompt", lastPrompt: prompt, leafUuid: "u1", sessionId },
    ...named,
  ];
  const path = transcriptPath(run, folder, sessionId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

/** The prompts and responses of a turn, as Claude Code 2.1.354 adds each to the transcript at the time it is made. */
export const said = {
  prompt: (text: string) => exchange("user", text),
  response: (text: string) => exchange("assistant", [{ type: "text", text }]),
  toolCall: () => exchange("assistant", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "pnpm test" } }]),
  toolResult: () => exchange("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: "12 passed" }]),
  interruption: () => exchange("user", [{ type: "text", text: "[Request interrupted by user]" }]),
  error: () => ({ ...exchange("assistant", [{ type: "text", text: "API Error: Unable to connect to API" }], "<synthetic>"), isApiErrorMessage: true }),
  /** What it adds as it resumes a conversation that was cut off in the middle of a turn. */
  noResponse: () => exchange("assistant", [{ type: "text", text: "No response requested." }], "<synthetic>"),
};

function exchange(type: "user" | "assistant", content: unknown, model = "claude-opus-5-6"): object {
  return { type, timestamp: new Date().toISOString(), message: { role: type, content, ...(type === "assistant" ? { model } : {}) } };
}

/** Adds `records` to the transcript of conversation `sessionId` of a session started in `folder`, which has one. */
export function addToTranscript(run: Run, folder: string, sessionId: string, ...records: object[]): void {
  appendFileSync(transcriptPath(run, folder, sessionId), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

/**
 * The conversation the app's workspace file has for the dispatcher or standalone session named `name`, `<project>.<its name>`,
 * once the app has looked at its sessions again. The case asks for that look, which the window otherwise makes on its timer:
 * in the hidden window the timer stands still while other programs keep the processors busy and no script runs in the page.
 */
export async function recordedConversation(run: Run, name: string): Promise<string | undefined> {
  await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('workspace_snapshot').then(() => null)");
  type Entry = { project: string; name: string; sessionId?: string };
  const file = JSON.parse(readFileSync(join(run.home, ".claude-session-pool", "workspace.json"), "utf8")) as Record<"dispatchers" | "sessions", Entry[]> & { projects: { name: string; key: string }[] };
  const projects = Object.fromEntries(file.projects.map((project) => [project.key, project.name]));
  return [...file.dispatchers, ...file.sessions].find((entry) => `${projects[entry.project]}.${entry.name}` === name)?.sessionId;
}

/** The conversation in which the keeper saw the session named `name`, which runs in `folder`, at its last look that found one. */
export function notedConversation(run: Run, folder: string, name: string): string | undefined {
  const path = join(run.home, ".claude-session-pool", "conversations", `${groupKey(folder, name)}.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { sessionId: string }).sessionId : undefined;
}

/**
 * Has `prompt` said in the dispatcher or standalone session named `name`, which runs in `folder`: its conversation has a
 * transcript from then on. Returns that conversation once the app has recorded it.
 */
export async function converse(run: Run, folder: string, name: string, prompt: string): Promise<string> {
  if (!(await waitUntil(() => run.conversation(name) !== undefined))) throw new Error(`${name} did not start`);
  const conversation = run.conversation(name)!;
  writeTranscript(run, folder, conversation, name, prompt);
  if ((await recordedConversation(run, name)) !== conversation) throw new Error(`the app did not record the conversation of ${name}`);
  return conversation;
}
