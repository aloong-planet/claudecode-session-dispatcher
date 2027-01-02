// What waits for the owner (session-workspace-waiting::US-007): the prompt in the terminal of each waiting session, and each
// unanswered gate on the board of a dispatcher that runs.

import type { Session } from "./backend.ts";
import type { BoardRead } from "./boards.ts";
import { subtitleOf, titleOf, type Shown } from "./shown.ts";
import { joined, type SidebarProject } from "./sidebar.ts";

/** One thing that waits for the owner, as its item in 等你处理 shows it (session-workspace-waiting::US-007/AC-02). */
export interface Ask {
  /** Tells it from the others. */
  key: string;
  /** The session in whose terminal the owner answers it; for a gate, the dispatcher. */
  session: Session;
  question: string;
  /** Where it waits: the project, the session's name and a worker's title. */
  where: string;
  /** What it is: a prompt in a terminal, or the gate of a task. */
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
 * What waits for the owner in `project`, in the sidebar's order (session-workspace-waiting::US-007/AC-01). `shown` gives what the
 * window shows of a session, and `readOf` the last read of its board, or of its dispatcher's.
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
            question: gate.question,
            where: joined(project.name, dispatcher.name),
            kind: `闸门 #${number}`,
            hint: joined(gate.question, `${project.name} / ${dispatcher.name}`, `#${number} ${title}`),
          },
    );
  };
  return [
    ...project.dispatchers.flatMap(({ session, workers }) => [...prompt(session), ...gates(session), ...workers.flatMap((worker) => prompt(worker, session.name))]),
    ...project.sessions.flatMap((session) => prompt(session)),
  ];
}

/**
 * The item after the last one of the session with the id `shownId`, which the terminal area shows, or the first when it
 * shows none that has an item or that item is the last (session-workspace-waiting::US-007/AC-05).
 */
export function nextAsk(asks: readonly Ask[], shownId: string | undefined): Ask | undefined {
  return asks[asks.findLastIndex((ask) => ask.session.id === shownId) + 1] ?? asks[0];
}
