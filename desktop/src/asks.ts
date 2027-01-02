// What waits for the owner (session-workspace-waiting::US-007): the prompt in the terminal of each waiting session, each
// unanswered gate on the board of a dispatcher that runs, and each session that has stopped and that the owner has not seen
// since.

import type { Session } from "./backend.ts";
import type { BoardRead } from "./boards.ts";
import { subtitleOf, titleOf, unseen, type Shown } from "./shown.ts";
import { joined, type SidebarProject } from "./sidebar.ts";

/** One thing that waits for the owner, as its item in 等你处理 shows it (session-workspace-waiting::US-007/AC-02, AC-08). */
export interface Ask {
  /** Tells it from the others. */
  key: string;
  /** The session in whose terminal the owner answers it; for a gate, the dispatcher. */
  session: Session;
  /** How the turn of an unseen session ended; null for what waits for an answer. */
  stopped: "done" | "broke" | null;
  /** For an unseen session its name. */
  question: string;
  /** Where it waits: the project, the session's name and a worker's title; for an unseen session what else is known of it. */
  where: string;
  /** What it is: a prompt in a terminal, the gate of a task, or an unseen session's label. */
  kind: string;
  /** Its tooltip. */
  hint: string;
}

/** What a waiting session asks, by what Claude Code says it waits for (docs/specs/session-workspace.md, "Session state"). */
const questions: ReadonlyMap<string | null, string> = new Map([
  ["permission prompt", "要你批准一个操作"],
  ["sandbox request", "要你批准一个操作"],
  ["input needed", "有一个问题要你回答"],
]);

/**
 * What waits for the owner in `project`, in the order of `inOrder`. `shown` gives what the window shows of a session, and
 * `readOf` the last read of its board, or of its dispatcher's.
 */
export function asksOf(project: SidebarProject, shown: (session: Session) => Shown, readOf: (session: Session) => BoardRead | undefined): Ask[] {
  const prompt = (session: Session, ...path: string[]): Ask[] => {
    const { state } = shown(session);
    if (state !== "waiting") return [];
    const read = readOf(session);
    const question = questions.get(session.waitingFor) ?? "终端里有提示等你";
    return [
      {
        key: session.id,
        session,
        stopped: null,
        question,
        where: joined(project.name, session.name, session.kind === "worker" ? titleOf(session, state, read) : null),
        kind: "终端",
        hint: joined(question, [project.name, ...path, session.name].join(" / "), subtitleOf(session, state, read)),
      },
    ];
  };
  const gates = (dispatcher: Session): Ask[] => {
    const read = readOf(dispatcher);
    if (dispatcher.offline !== null || !read || !("board" in read)) return [];
    return read.board.tasks.flatMap(({ number, title, gate }) =>
      gate === null
        ? []
        : {
            key: `${dispatcher.id}#${number}`,
            session: dispatcher,
            stopped: null,
            question: gate.question,
            where: joined(project.name, dispatcher.name),
            kind: `闸门 #${number}`,
            hint: joined(gate.question, `${project.name} / ${dispatcher.name}`, `#${number} ${title}`),
          },
    );
  };
  const stops = (session: Session, workers: readonly Session[] = []): Ask[] => {
    if (session.unseen === null) return [];
    const { work, label, hint } = unseen[session.unseen];
    const busy = workers.filter((worker) => shown(worker).state === "busy").length;
    const more = [busy > 0 ? `${busy} 个 worker 还在跑` : null, subtitleOf(session, shown(session).state, readOf(session))];
    return [
      {
        key: `${session.id} stopped`,
        session,
        stopped: work,
        question: session.name,
        where: joined(project.name, ...more),
        kind: label,
        hint: joined(`${project.name} / ${session.name}`, hint, ...more),
      },
    ];
  };
  return inOrder([
    ...project.dispatchers.flatMap(({ session, workers }) => [
      ...prompt(session),
      ...gates(session),
      ...workers.flatMap((worker) => prompt(worker, session.name)),
      ...stops(session, workers),
    ]),
    ...project.sessions.flatMap((session) => [...prompt(session), ...stops(session)]),
  ]);
}

/**
 * `asks` as 等你处理 lists them (session-workspace-waiting::US-007/AC-01): what waits for an answer, then the sessions that an
 * error stopped, then the other unseen ones, each of the three in the order given, which is the sidebar's.
 */
export function inOrder(asks: readonly Ask[]): Ask[] {
  return ([null, "broke", "done"] as const).flatMap((stopped) => asks.filter((ask) => ask.stopped === stopped));
}

/** Whether nothing among `asks` is held up, each being a session that is done: 等你处理 is purple then (session-workspace-waiting::US-007/AC-09). */
export const allDone = (asks: readonly Ask[]): boolean => asks.length > 0 && asks.every(({ stopped }) => stopped === "done");

/** From where the heading of 等你处理 goes on: a session, by its `sessionKey`, and the keys of the items after its last one. */
export interface Place {
  session: string;
  after: readonly string[];
}

/** The session the terminal area shows: its id, and its `sessionKey`, which it keeps as its id changes. */
export interface ShownSession {
  id: string;
  key: string;
}

/**
 * The place in `asks` of the session that is `shown`. It stays as it `was` once the items of that session have gone, and
 * while the terminal area shows none; it is null for one that has had no item since it was selected
 * (session-workspace-waiting::US-007/AC-05).
 */
export function placeIn(asks: readonly Ask[], shown: ShownSession | undefined, was: Place | null): Place | null {
  if (!shown) return was;
  const last = asks.findLastIndex((ask) => ask.session.id === shown.id);
  if (last !== -1) return { session: shown.key, after: asks.slice(last + 1).map((ask) => ask.key) };
  return was?.session === shown.key ? was : null;
}

/** The item the heading goes to from `place`: the next one that is still there, or else the first (session-workspace-waiting::US-007/AC-05). */
export function nextAsk(asks: readonly Ask[], place: Place | null): Ask | undefined {
  const next = place?.after.find((key) => asks.some((ask) => ask.key === key));
  return asks.find((ask) => ask.key === next) ?? asks[0];
}
