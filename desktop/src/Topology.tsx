// A project's topology, which the drawer shows (docs/specs/session-workspace-topology.md): a lane for each of its dispatchers, with
// its workers and the tasks of its board as a graph, and one for its standalone sessions.

import { Component, createRef, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { allDone, type Ask } from "./asks.ts";
import type { BoardTask, Session } from "./backend.ts";
import { completionOf, type BoardRead, type Boards, type Completion } from "./boards.ts";
import { useCopy } from "./copying.ts";
import { CircleCheckIcon } from "./icons.tsx";
import { motionReduced } from "./motion.ts";
import type { InRow } from "./ProjectCard.tsx";
import { SessionIcon, StateDot, StateLabel } from "./SessionState.tsx";
import { heldTask } from "./shown.ts";
import { joined, oneLine, type SidebarDispatcher, type SidebarProject } from "./sidebar.ts";
import { BoardError, statusLabels, WaitsFor } from "./TaskState.tsx";
import { layoutOf, route, type Place, type Stop } from "./topologyLayout.ts";
import { WorkerMoves, type Seen, type Standing, type Standings } from "./topologyMotion.ts";
import "./Topology.css";

/** What the lanes draw the project's sessions from, and what choosing one does. */
interface Sessions {
  /** What a session's row in the sidebar shows of it. */
  rowOf: (session: Session) => InRow;
  /** The last read of a dispatcher's board. */
  readOf: (dispatcher: Session) => BoardRead | undefined;
  /** The id of the session whose row shows as selected. */
  selected: string | undefined;
  /** Shows the session in the terminal area, which closes the drawer. */
  onChoose: (session: Session) => void;
}

/** The topology of `project`, which has `online` sessions online and `asks` in 等你处理. */
export function Topology({ project, online, asks, boards, ...sessions }: Sessions & { project: SidebarProject; online: number; asks: readonly Ask[]; boards: Boards }) {
  // session-workspace-topology::US-001/AC-03
  const readBoards = useEffectEvent(() => {
    for (const { session } of project.dispatchers) if (session.board !== null) boards.ask(session.board);
  });
  useEffect(() => readBoards(), []);

  const standings = project.dispatchers.flatMap(({ session: dispatcher, workers }) =>
    workers.map((worker) => [keyOf(worker), standingOf(worker, sessions.readOf(dispatcher))] as const),
  );
  const completions = project.dispatchers.flatMap(({ session }) => completionOf(sessions.readOf(session)) ?? []);
  const inAll = (count: keyof Completion) => completions.reduce((sum, completion) => sum + completion[count], 0);
  return (
    <div className="swtopo-view">
      <header>
        <div className="swdesk-kicker">{project.name}</div>
        <div className="swtopo-header">
          <h2>拓扑</h2>
          <div className="swtopo-counts">
            <span>
              <strong>{online}</strong> 在线
            </span>
            <span data-waiting={asks.length > 0} data-done={allDone(asks)}>
              <strong>{asks.length}</strong> 等你处理
            </span>
            {completions.length > 0 && (
              <span>
                <strong>{`${inAll("done")}/${inAll("total")}`}</strong> 任务已完成
              </span>
            )}
          </div>
        </div>
      </header>
      <Lanes workers={new Map(standings)} known={project.dispatchers.every(({ session }) => sessions.readOf(session) !== undefined)}>
        {project.dispatchers.map((dispatcher) => (
          <Lane key={dispatcher.session.board} {...dispatcher} {...sessions} />
        ))}
        {project.sessions.length > 0 && (
          <section className="swtopo-lane" aria-label="普通会话">
            <div className="swtopo-sessions">
              <h3>普通会话</h3>
              {project.sessions.map((session) => (
                <SessionNode key={session.name} row={sessions.rowOf(session)} selected={sessions.selected} onChoose={() => sessions.onChoose(session)} />
              ))}
            </div>
          </section>
        )}
      </Lanes>
    </div>
  );
}

/** The key of `worker` among the workers of its project, which its nodes have as `data-worker`: its board is its dispatcher's. */
const keyOf = (worker: Session): string => `${worker.board}/${worker.name}`;

/** What `read`, the last read of its board, and its session tell of `worker`. */
const standingOf = (worker: Session, read: BoardRead | undefined): Standing => ({
  holds: read && "board" in read ? (heldTask(worker, read)?.number ?? null) : undefined,
  runsIn: worker.offline === null ? worker.id : null,
});

type LanesProps = {
  /** The workers in the lanes. */
  workers: Standings;
  /** Whether the board of each lane has been read. */
  known: boolean;
  children: ReactNode;
};

/**
 * The lanes, which scroll, and over them the movements of their workers (session-workspace-topology::US-003). A class component, as
 * React tells no other of a change right before it is drawn, when each worker is still seen where it was.
 */
class Lanes extends Component<LanesProps> {
  private readonly layer = createRef<HTMLDivElement>();
  private moves: WorkerMoves | null = null;

  componentDidMount(): void {
    this.moves = new WorkerMoves(this.layer.current!);
  }

  getSnapshotBeforeUpdate(was: LanesProps): Seen | null {
    // The first reads of the boards belong to the opening of the drawer, at which nothing moves.
    if (was.known && !motionReduced()) return this.moves!.before(was.workers, this.props.workers);
    this.moves!.stop();
    return null;
  }

  componentDidUpdate(_was: LanesProps, _state: unknown, seen: Seen | null): void {
    if (seen) this.moves!.after(seen);
  }

  componentWillUnmount(): void {
    this.moves!.stop();
  }

  render(): ReactNode {
    return (
      <div className="swtopo-lanes">
        <div className="swtopo-content">
          {this.props.children}
          <div ref={this.layer} className="swtopo-flights" inert />
        </div>
      </div>
    );
  }
}

/** For how long, in milliseconds, the ring round a task's node shows that a worker's task was asked for. */
const RING_MS = 1600;

/** The lane of the dispatcher `session` (session-workspace-topology::US-001/AC-05). */
function Lane({ session: dispatcher, workers, rowOf, readOf, selected, onChoose }: SidebarDispatcher & Sessions) {
  const lane = useRef<HTMLElement>(null);
  const read = readOf(dispatcher);
  const completion = completionOf(read);
  const pool = workers.map((worker) => ({ row: rowOf(worker), holds: heldTask(worker, read)?.number ?? null }));
  const holders = new Map(pool.flatMap(({ row, holds }) => (holds === null ? [] : [[holds, row] as const])));

  /** Brings the node of the task `number` into view and puts a ring round it, which fades (session-workspace-topology::US-002/AC-02). */
  function locate(number: number) {
    const node = lane.current?.querySelector(`[data-task="${number}"]`);
    node?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: motionReduced() ? "auto" : "smooth" });
    node?.animate({ opacity: [1, 1, 0], offset: [0, 0.55, 1], easing: "ease-out" }, { duration: RING_MS, pseudoElement: "::after" });
  }

  return (
    <section ref={lane} className="swtopo-lane" aria-label={dispatcher.name}>
      <header>
        <SessionNode row={rowOf(dispatcher)} selected={selected} onChoose={() => onChoose(dispatcher)} />
        {completion && <Progress {...completion} />}
      </header>
      {read &&
        ("error" in read ? (
          <div className="swtopo-message">
            <BoardError error={read.error} />
          </div>
        ) : read.board.tasks.length === 0 ? (
          <div className="swtopo-message">还没有任务</div>
        ) : (
          <Graph
            tasks={read.board.tasks}
            holders={holders}
            holderNode={(row) => <SessionNode key={row.session.name} row={row} selected={selected} onChoose={() => onChoose(row.session)} />}
          />
        ))}
      {pool.length > 0 && (
        <div className="swtopo-sessions">
          <h3>工位</h3>
          {pool.map(({ row, holds }) => (
            <SessionNode key={row.session.name} row={row} selected={selected} holds={holds} onChoose={holds === null ? undefined : () => locate(holds)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A board's completion, as a bar and in numbers. */
function Progress({ done, total }: Completion) {
  const percent = (100 * done) / total;
  return (
    <div className="swtopo-progress">
      <div className="swtopo-bar" role="progressbar" aria-label="完成进度" aria-valuenow={Math.floor(percent)} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${percent}%` }} />
      </div>
      <span>
        <strong>{`${done}/${total}`}</strong> 已完成
      </span>
    </div>
  );
}

/**
 * A session's node, which shows what its row does on one line (session-workspace-topology::US-001/AC-06). A worker's in 工位 names the
 * task it `holds` (session-workspace-topology::US-001/AC-11). Without `onChoose` it cannot be chosen.
 */
function SessionNode({ row, selected, holds = null, onChoose }: { row: InRow; selected: string | undefined; holds?: number | null; onChoose?: () => void }) {
  const { session, shown, subtitle } = row;
  const { name, kind } = session;
  const node = {
    className: "swtopo-session",
    "data-kind": kind,
    "data-s": shown.state ?? undefined,
    "data-worker": kind === "worker" ? keyOf(session) : undefined,
    "aria-current": session.id === selected ? true : undefined,
    // The subtitle of a worker that holds a task is that task (session-workspace::US-002/AC-18).
    title: oneLine(joined(name, holds === null ? subtitle : `定位到 ${subtitle}`, shown.hint)),
  };
  const drawn = (
    <>
      {kind !== "worker" ? <SessionIcon kind={kind} shown={shown} /> : shown.state && <StateDot shown={shown} />}
      <span className="swtopo-name">{name}</span>
      <StateLabel shown={shown} />
      {holds !== null && <span className="swboard-dep">#{holds}</span>}
    </>
  );
  if (!onChoose) return <span {...node}>{drawn}</span>;
  return (
    <button type="button" {...node} aria-label={joined(name, shown.label, holds === null ? null : `定位到 #${holds}`)} onClick={onChoose}>
      {drawn}
    </button>
  );
}

/**
 * The tasks of a board (session-workspace-topology::US-001/AC-07 to AC-09): the list 已完成, the columns of 未完成 beside it, and under
 * their nodes the lines that join them. `holders` has the row of the worker that holds a task, by the task's number, and
 * `holderNode` draws its node.
 */
function Graph({ tasks, holders, holderNode }: { tasks: readonly BoardTask[]; holders: ReadonlyMap<number, InRow>; holderNode: (row: InRow) => ReactNode }) {
  const { settled, columns, lines } = useMemo(() => layoutOf(tasks), [tasks]);
  const byNumber = new Map(tasks.map((task) => [task.number, task]));
  const area = useRef<HTMLDivElement>(null);
  const drawing = useRef<SVGSVGElement>(null);

  // The lines follow the nodes, whose heights and so whose places can change with each drawing.
  useLayoutEffect(() => {
    const stops = new Map([...area.current!.querySelectorAll<HTMLElement>("[data-place]")].map((place) => [place.dataset.place, stopOf(place)]));
    lines.forEach((line, at) => {
      const [first, ...rest] = line.stops.map((key) => stops.get(key)!);
      drawing.current!.children[at]!.setAttribute("d", route(first!, ...rest));
    });
  });

  const column = (places: readonly Place[], at: number) => (
    <div key={at} className="swtopo-column">
      {places.map(({ key, task }) => {
        if (!task) return <div key={key} className="swtopo-gap" data-place={key} />;
        const holder = holders.get(task.number);
        return (
          <TaskNode key={key} place={key} task={task} byNumber={byNumber} holder={holder}>
            {holder && holderNode(holder)}
          </TaskNode>
        );
      })}
    </div>
  );
  return (
    <div className="swtopo-graph">
      <div ref={area} className="swtopo-parts">
        <svg ref={drawing} className="swtopo-lines" aria-hidden="true">
          {lines.map(({ key, done }) => (
            <path key={key} data-line={key} data-done={done} />
          ))}
        </svg>
        {settled.length > 0 && (
          <div className="swtopo-part" data-part="settled">
            <h3>已完成</h3>
            {column(settled, 0)}
          </div>
        )}
        {columns.length > 0 && (
          <div className="swtopo-part" data-part="open">
            {settled.length > 0 && <h3>未完成</h3>}
            <div className="swtopo-columns">{columns.map(column)}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Where `place` stands in the area of its graph, which its offsets are from: apart from a transform, which moves no line. */
const stopOf = (place: HTMLElement): Stop => ({
  left: place.offsetLeft,
  right: place.offsetLeft + place.offsetWidth,
  middle: place.offsetTop + place.offsetHeight / 2,
});

/**
 * A task's node (session-workspace-topology::US-001/AC-10; docs/specs/session-workspace-topology.md, "A task's node"), with the node of the
 * worker that holds the task, whose row is `holder`, as `children`.
 */
function TaskNode({
  place,
  task,
  byNumber,
  holder,
  children,
}: {
  place: string;
  task: BoardTask;
  byNumber: ReadonlyMap<number, BoardTask>;
  holder: InRow | undefined;
  children: ReactNode;
}) {
  const { number, title, status, report } = task;
  const name = statusLabels[status];
  return (
    <article className="swtopo-task" data-place={place} data-task={number} data-status={status}>
      <div className="swtopo-tasktop">
        <span className="swtopo-mark" role="img" title={name} aria-label={name}>
          {status === "completed" && <CircleCheckIcon size={14} />}
        </span>
        <span className="swtopo-number">#{number}</span>
        <span className="swtopo-title" title={oneLine(title)}>
          {title}
        </span>
      </div>
      {status !== "completed" ? (
        <div className="swtopo-meta">
          <Standing task={task} byNumber={byNumber} holder={holder} />
          {children}
        </div>
      ) : (
        report?.conversation && <Conversation id={report.conversation} />
      )}
    </article>
  );
}

/** What is said of a task that is not completed beside the worker that holds it, whose own label can say it already. */
function Standing({ task, byNumber, holder }: { task: BoardTask; byNumber: ReadonlyMap<number, BoardTask>; holder: InRow | undefined }) {
  const { status, slot, report } = task;
  const name = statusLabels[status];
  if (status === "pending") {
    return (
      <>
        <span className="swtopo-status">等待</span>
        <WaitsFor task={task} byNumber={byNumber} />
      </>
    );
  }
  if (holder && (status === "dispatched" || holder.shown.label === name)) return null;
  // Without a worker of the sidebar's that holds it, the slot it is in or the one that reported it, where that is said of it.
  const from = holder || status === "ready" ? null : status === "dispatched" ? slot : report && report.slot;
  return (
    <>
      <span className="swtopo-status">{name}</span>
      {from !== null && (
        <span>
          {status !== "dispatched" && "报告来自 "}
          <span className="swboard-slot">{from}</span>
        </span>
      )}
    </>
  );
}

/**
 * The conversation `id`, which gave a completed task's latest task report, by the first characters of its ID; choosing it
 * copies the whole ID (session-workspace-topology::US-001/AC-12, session-workspace-topology::US-002/AC-04).
 */
function Conversation({ id }: { id: string }) {
  const { copy, said } = useCopy(id);
  // While it says what became of the copy it is as wide as before.
  const [width, setWidth] = useState(0);
  return (
    <button
      type="button"
      className="swtopo-conversation"
      title={`会话 ${id} · 点击复制`}
      aria-label={said === null ? `会话 ${id} · 复制` : undefined}
      style={said === null ? undefined : { minWidth: width }}
      onClick={(event) => {
        setWidth(event.currentTarget.offsetWidth);
        copy();
      }}
    >
      {said ?? `会话 ${id.slice(0, 8)}`}
    </button>
  );
}
