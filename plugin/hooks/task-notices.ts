import { DISPATCH_ID, SESSION_ID_FORM, SLOT_NAME } from "./pool-rule.ts";

export type TaskNotice = {
  dispatch: string;
  task: number;
  title: string;
  slot: string;
  sessionId: string | null;
  outcome: "succeeded" | "failed";
  summary: string;
  reportedAt: string;
};

type Engine = { fs: {
  list: (directory: string) => Promise<{ name: string }[]>;
  read: (path: string) => Promise<string>;
  write: (path: string, text: string) => Promise<unknown>;
} };

export function newNotices() {
  return { discovered: new Map<string, number>(), reported: new Set<string>(), dirty: false };
}
type State = ReturnType<typeof newNotices>;

function json(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !/\p{Surrogate}/u.test(value);
}

function utc(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

function notice(dispatch: string, value: unknown): TaskNotice | undefined {
  if (!object(value) || value.version !== 1) return;
  const { task, title, slot, sessionId, outcome, summary, reportedAt } = value;
  if (typeof task !== "number" || !Number.isSafeInteger(task) || task < 1 || !text(title) ||
      typeof slot !== "string" || !SLOT_NAME.test(slot) ||
      !(sessionId === null || (typeof sessionId === "string" && SESSION_ID_FORM.test(sessionId))) ||
      !(outcome === "succeeded" || outcome === "failed") || !text(summary) || [...summary].length > 2000 || !utc(reportedAt)) return;
  return { dispatch, task, title, slot, sessionId, outcome, summary, reportedAt };
}

/** The notice of the report of the dispatch `dispatch` in the notices directory `directory`: "none", or "unusable" for one that cannot be read or is not in its form. */
export async function noticeOf($: { fs: Pick<Engine["fs"], "read"> & { exists: (path: string) => Promise<boolean> } }, directory: string, dispatch: string): Promise<TaskNotice | "none" | "unusable"> {
  const path = `${directory}/${dispatch}.json`;
  try {
    if (!(await $.fs.exists(path))) return "none";
    return notice(dispatch, json(await $.fs.read(path))) ?? "unusable";
  } catch {
    return "unusable";
  }
}

function ledger(value: unknown): string[] {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.dispatches) ||
      !value.dispatches.every(id => typeof id === "string" && DISPATCH_ID.test(id))) return [];
  return value.dispatches as string[];
}

async function save($: Engine, state: State, directory: string) {
  if (!state.dirty) return;
  await $.fs.write(`${directory}/reported.json`, JSON.stringify({ version: 1, dispatches: [...state.reported] }));
  state.dirty = false;
}

export async function scanNotices($: Engine, state: State, directory: string, now: number) {
  const notices: TaskNotice[] = [];
  const pending: TaskNotice[] = [];
  let dueAt: number | undefined;
  try {
    const entries = await $.fs.list(directory);
    const ids = entries.map(entry => /^([0-9a-f]{12})\.json$/.exec(entry.name)?.[1]).filter((id): id is string => id !== undefined);
    const present = new Set(ids);
    for (const id of state.discovered.keys()) if (!present.has(id)) state.discovered.delete(id);
    const recorded = entries.some(e => e.name === "reported.json") ? ledger(json(await $.fs.read(`${directory}/reported.json`))) : [];
    if (!state.dirty) state.reported = new Set(recorded);
    for (const id of state.reported) {
      if (!present.has(id)) {
        state.reported.delete(id);
        state.dirty = true;
      }
    }
    for (const id of ids) {
      const parsed = notice(id, json(await $.fs.read(`${directory}/${id}.json`)));
      if (parsed) notices.push(parsed);
    }
  } catch {
    return { notices: [], pending: [], dueAt: undefined };
  }
  try { await save($, state, directory); } catch { /* Retry on the next scan; new notices still count. */ }
  // Compare UTC fields and fractional seconds without discarding precision below a millisecond.
  const order = (n: TaskNotice) => n.reportedAt.replace(/(?:Z|\+00:00)$/, "");
  notices.sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
  for (const n of notices) {
    if (state.reported.has(n.dispatch)) continue;
    pending.push(n);
    const found = state.discovered.get(n.dispatch) ?? now;
    state.discovered.set(n.dispatch, found);
    dueAt = Math.min(dueAt ?? Infinity, found + 30_000);
  }
  return { notices, pending, dueAt };
}

export async function markReported($: Engine, state: State, directory: string, pending: readonly TaskNotice[]) {
  for (const { dispatch } of pending) {
    if (!state.reported.has(dispatch)) {
      state.reported.add(dispatch);
      state.dirty = true;
    }
    state.discovered.delete(dispatch);
  }
  await save($, state, directory);
}

export function taskReportText(pending: readonly TaskNotice[]): string {
  const line = (s: string) => s.replace(/\r\n|[\r\n\u2028\u2029]/g, " ");
  return [
    "Report of the task board, written by the cc-session-pool plugin. It is not a message from the user. Task reports received:",
    ...pending.map(n => `- #${n.task} ${line(n.title)}: ${n.slot} reported it ${n.outcome === "succeeded" ? "done" : "failed"}: ${line(n.summary)}`),
    "Each of these is reported once. Accept, send back or settle the tasks with the task tools.",
  ].join("\n");
}
