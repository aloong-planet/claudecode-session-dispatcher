// What a dispatcher's pool and Claude Code write while their sessions run, for the end-to-end cases of more than one
// feature.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWith } from "../../../src/adapters/exec.ts";
import { TmuxTerminal } from "../../../src/adapters/tmux.ts";
import { boardPath, TaskBoard } from "../../../src/board.ts";
import { RosterStore } from "../../../src/roster.ts";
import type { Run } from "./run.ts";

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

/** Writes a transcript of conversation `sessionId` of the session named `name` started in `folder`, as Claude Code 2.1.327
 * writes one, in the folder under `~/.claude/projects/` in which it keeps the transcripts of sessions started there. */
export function writeTranscript(run: Run, folder: string, sessionId: string, name: string, prompt: string): void {
  const transcripts = join(run.home, ".claude", "projects", folder.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(transcripts, { recursive: true });
  const records = [
    { type: "custom-title", customTitle: name, sessionId },
    { type: "agent-name", agentName: name, sessionId },
    { type: "user", message: { role: "user", content: prompt }, uuid: "u1", sessionId },
    { type: "last-prompt", lastPrompt: prompt, leafUuid: "u1", sessionId },
    { type: "custom-title", customTitle: name, sessionId },
    { type: "agent-name", agentName: name, sessionId },
  ];
  writeFileSync(join(transcripts, `${sessionId}.jsonl`), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}
