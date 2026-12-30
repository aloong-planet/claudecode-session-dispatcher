// The command with which the desktop app judges and restores the slots of the pools of the dispatcher sessions it
// started, as their own `restore` does (ADR-0009; docs/specs/session-workspace.md, "Judging and restoring workers"). The
// app runs it with Node from the copy of the plugin it ships, with a request as JSON on standard input:
//
// - `judge`: `{"listing": <what claude agents --json printed>, "groups": [{"folder", "dispatcher"}]}`, `dispatcher`
//   being a dispatcher session's session name and `folder` the folder it was started in. Prints `{"groups": [...]}`,
//   for each group in turn `{"slots": <SlotJudgement[]>}` or, where its roster cannot be read, `{"error": <text>}`.
// - `restore`: `{"folder", "dispatcher", "tmux", "socket", "names"}`, `tmux` and `socket` naming the app's tmux server.
//   Restores those of the slots named that are gone, and ends no session. Prints the `SlotRestore` of each slot named, on
//   a line of its own as soon as it is done with; when it acts on none, ends with status 1 and the reason on standard error.
import { readFileSync } from "node:fs";
import { parseSessionListing } from "../plugin/hooks/pool-rule.ts";
import { appParts, macAdapters } from "./app-pool.ts";
import { Pool, type PoolDeps } from "./pool.ts";
import { messageOf } from "./report.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";
import { WakeState } from "./wake.ts";

/** No session is the dispatcher session of this command's pools: neither judging nor restoring ends or types into one. */
const NO_DISPATCHER = 0;

type Group = { folder: string; dispatcher: string };

function fail(reason: string): never {
  process.stderr.write(`${reason}\n`);
  process.exit(1);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") fail(`The request's ${field} is not a text.`);
  return value;
}

function group(value: unknown): Group {
  const { folder, dispatcher } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return { folder: text(folder, "folder"), dispatcher: text(dispatcher, "dispatcher") };
}

/** The pool of the dispatcher session that `parts.app` names, started in `folder`, with `parts` in place of what reaches this Mac. */
function poolOf(folder: string, parts: Partial<PoolDeps> & Pick<PoolDeps, "app">): Pool {
  return new Pool({
    directory: folder,
    dispatcherPid: NO_DISPATCHER,
    rosterRoot: STATE_DIRECTORY,
    wake: new WakeState(STATE_DIRECTORY),
    ...macAdapters(),
    ...parts,
  });
}

let request: Record<string, unknown>;
try {
  const parsed: unknown = JSON.parse(readFileSync(0, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
  request = parsed as Record<string, unknown>;
} catch (error) {
  fail(`The request is not a JSON object: ${messageOf(error)}`);
}

const mode = process.argv[2];
if (mode === "judge") {
  let listed: ReturnType<typeof parseSessionListing>;
  try {
    listed = parseSessionListing(text(request.listing, "listing"));
  } catch (error) {
    fail(messageOf(error));
  }
  if (!Array.isArray(request.groups)) fail("The request's groups is not a list.");
  const groups = request.groups.map(group);
  const judged = [];
  for (const each of groups) {
    // Judging opens nothing, so the pool is given no arguments for the sessions it would open.
    const pool = poolOf(each.folder, { sessions: { list: () => Promise.resolve(listed) }, app: { sessionName: each.dispatcher, workerArguments: () => [] } });
    try {
      judged.push({ slots: await pool.judge() });
    } catch (error) {
      judged.push({ error: messageOf(error) });
    }
  }
  process.stdout.write(`${JSON.stringify({ groups: judged })}\n`);
} else if (mode === "restore") {
  const each = group(request);
  const names = request.names;
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) fail("The request's names is not a list of texts.");
  const pool = poolOf(each.folder, appParts({ tmux: text(request.tmux, "tmux"), socket: text(request.socket, "socket") }, each.dispatcher));
  try {
    // session-workspace::US-003/AC-03: a worker that runs by now keeps its session, whatever conversation it is in.
    for await (const slot of pool.restoreSlots({ names }, { goneOnly: true })) process.stdout.write(`${JSON.stringify(slot)}\n`);
  } catch (error) {
    fail(messageOf(error));
  }
} else {
  fail(`Unknown mode ${JSON.stringify(mode)}: give judge or restore.`);
}
