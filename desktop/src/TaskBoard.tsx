import { Alert } from "@aloong-planet/ui";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { onBoardMessage, readTaskBoard, taskBoardKey, type BoardTask, type Session } from "./backend.ts";
import { BAR, DOT, FLIGHT, along, countsOf, dotStart, easeInOut, heldCounts, motionReduced, movesBetween, tween, type Counts, type Move, type Point, type Status } from "./boardMotion.ts";
import { BoardReads } from "./boardReads.ts";
import { LoaderIcon } from "./icons.tsx";
import type { ShownState } from "./sidebar.ts";
import "./TaskBoard.css";

type Props = {
  dispatcher: Session;
  stateLabel: string | null;
  state: ShownState | "offline" | null;
  workers: Session[];
  /** The state a worker's row shows, or null while none is known. */
  workerState: (worker: Session) => ShownState | "offline" | null;
  workerStateLabel: (worker: Session) => string | null;
};

const statusLabels = {
  ready: "可开工", pending: "等待依赖", dispatched: "进行中", awaiting_acceptance: "待验收",
  gated: "闸门", failed: "失败", completed: "已完成",
} satisfies Record<BoardTask["status"], string>;
const columns = ["todo", "dispatched", "awaiting_acceptance", "gated", "failed", "completed"] as const;
const tierLabels = { core: "核心档", standard: "标准档", light: "轻档" };
/** The cards of a list are spaced by this gap, which a closed place takes back with a negative margin. */
const GAP = 8;

/** A card in flight: the move, with where and how tall its card was before the read. */
type Flying = Move & { rect: DOMRect; height: number };
type Flight = { id: number; moves: Flying[]; held: Counts };

/**
 * The completion bar's fill. Its length follows `done`: at once, or, where `motion` is set, over 450 ms from wherever it
 * is, with a light sweeping along it while it grows (session-workspace-task-board::US-005/AC-08).
 */
function Fill({ done, total, motion }: { done: number; total: number; motion: boolean }) {
  const fill = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  const running = useRef<{ cancel: () => void }[]>([]);
  useLayoutEffect(() => {
    const element = fill.current!;
    const sheen = element.querySelector<HTMLElement>(".swboard-sheen")!;
    const share = 100 * done / total;
    const from = shown.current;
    shown.current = done;
    if (from === done && motion) return;
    for (const job of running.current.splice(0)) job.cancel();
    sheen.style.opacity = "0";
    if (!motion || from === null) {
      element.style.width = `${share}%`;
      return;
    }
    // From wherever the fill is now, also part way through an earlier change.
    const start = 100 * element.getBoundingClientRect().width / element.parentElement!.clientWidth;
    running.current.push(tween(BAR.growMs, BAR.ease, (p) => { element.style.width = `${start + (share - start) * p}%`; }));
    if (done > from) running.current.push(tween(BAR.growMs, easeInOut, (p) => {
      sheen.style.left = `${-40 + 140 * p}%`;
      sheen.style.opacity = String(p < 0.25 ? p / 0.25 : p > 0.75 ? (1 - p) / 0.25 : 1);
    }));
  }, [done, total, motion]);
  useEffect(() => () => { for (const job of running.current.splice(0)) job.cancel(); }, []);
  return <div className="swboard-fill" ref={fill}><span className="swboard-sheen" /></div>;
}

function Header({ dispatcher, state, stateLabel, total, done, motion }: Pick<Props, "dispatcher" | "state" | "stateLabel"> & { total: number; done: number; motion: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const [wrapped, setWrapped] = useState(false);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !total) return;
    const title = element.querySelector("h2")!;
    const text = element.querySelector(".swboard-progress-text")!;
    const pill = element.querySelector(".swdesk-pill");
    const fit = () => {
      const width = title.clientWidth + 14 + 60 + 8 + text.getBoundingClientRect().width + (pill ? 14 + pill.clientWidth : 0);
      setWrapped(element.clientWidth < width);
    };
    fit();
    const observer = new ResizeObserver(fit);
    for (const part of [element, title, text, pill]) if (part) observer.observe(part);
    return () => observer.disconnect();
  }, [total, stateLabel]);
  const percent = total ? Math.floor(100 * done / total) : 0;
  return <header>
    <div className="swdesk-kicker">{dispatcher.project} / {dispatcher.name}</div>
    <div className="swboard-header" ref={row} data-wrap={total > 0 && wrapped}>
      <h2>任务板</h2>
      {total > 0 && <div className="swboard-progress">
        <div className="swboard-bar" role="progressbar" aria-label="完成进度" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <Fill done={done} total={total} motion={motion} />
        </div>
        <span className="swboard-progress-text"><strong>{done}/{total}</strong> 已完成，当前进度 {percent}%</span>
      </div>}
      {stateLabel && <span className="swdesk-pill" data-s={state}><span className="swdesk-dot" data-s={state} />{stateLabel}</span>}
    </div>
  </header>;
}

function Report({ report }: { report: NonNullable<BoardTask["report"]> }) {
  const id = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const node = summary.current;
    if (!node) return;
    const measure = () => setOverflows(node.scrollHeight > 4 * parseFloat(getComputedStyle(node).lineHeight) + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [report.summary]);
  return <>
    <div className="swboard-meta">报告来自 <span className="swboard-slot">{report.slot}</span></div>
    <div className="swboard-report">
      <p className="swboard-summary" ref={summary} id={id} data-expanded={expanded && overflows}>{report.summary}</p>
      {overflows && <button type="button" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "展开全文"}</button>}
    </div>
  </>;
}

type CardProps = Pick<Props, "workers" | "workerState" | "workerStateLabel"> & { task: BoardTask; byNumber: Map<number, BoardTask> };

/** A task's card; the copy that flies over the board for a moving card is `flyer`, and a reader skips it. */
function Card({ task, byNumber, workers, workerState, workerStateLabel, flyer = false }: CardProps & { flyer?: boolean }) {
  const worker = task.status === "dispatched" ? workers.find(w => w.name === task.slot) : undefined;
  const state = worker && workerState(worker);
  const label = worker && workerStateLabel(worker);
  // A starting worker has a turning loader in its dot's place and no label, as its row (session-workspace-task-board::US-005/AC-04).
  const mark = state === "starting"
    ? <span className="swdesk-starting" aria-hidden="true"><LoaderIcon size={10} /></span>
    : label && <span className="swdesk-dot" data-s={state ?? undefined} />;
  return <article className={flyer ? "swboard-card swboard-flyer" : "swboard-card"} data-status={task.status} data-task={flyer ? undefined : task.number} data-flyer={flyer ? task.number : undefined} aria-hidden={flyer || undefined}>
    <div className="swboard-task-title"><span className="swboard-number">#{task.number}</span>{task.tier && <span className="swboard-tier" data-tier={task.tier}>{tierLabels[task.tier]}</span>}{task.title}</div>
    {task.status === "pending" && <div className="swboard-meta">等待 {task.dependencies.map(number => {
      const dependency = byNumber.get(number);
      if (dependency?.status === "completed") return null;
      return <span className="swboard-dep" key={number} title={dependency && `#${number} ${dependency.title} · ${statusLabels[dependency.status]}`}>#{number}</span>;
    })}</div>}
    {task.status === "dispatched" && task.slot && <div className="swboard-meta">工位 {mark}<span className="swboard-slot">{task.slot}</span>{label}</div>}
    {(task.status === "awaiting_acceptance" || task.status === "failed") && task.report && <Report report={task.report} />}
    {task.status === "gated" && task.gate && <div className="swboard-gate"><strong>{task.gate.question}</strong><ol>{task.gate.options.map((option, i) => <li key={i}>{option}</li>)}</ol></div>}
  </article>;
}

/** The part of `element` that shows its content, without its borders and scroll bars. */
const box = (element: Element) => {
  const rect = element.getBoundingClientRect();
  const left = rect.left + element.clientLeft;
  const top = rect.top + element.clientTop;
  return { left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
};

/**
 * The energy a card that lands in 已完成 brings to the completion (session-workspace-task-board::US-005/AC-08): a glowing dot from
 * where the card landed, or the nearest visible point, on a curve to the end of the bar's fill; there the fill's end
 * flashes, and `grow` makes the fill grow. `cancel` drops the dot and the flash, as a read does.
 */
function sendEnergy(board: HTMLElement, card: HTMLElement, grow: () => void): () => void {
  const list = card.closest(".swboard-cards") ?? board;
  const start = dotStart(box(board), box(list), card.getBoundingClientRect());
  const fillEnd = (): Point | undefined => {
    const bar = document.querySelector(".swboard-bar");
    const fill = bar?.querySelector(".swboard-fill");
    if (!bar || !fill) return undefined;
    const b = bar.getBoundingClientRect();
    return { x: b.left + fill.getBoundingClientRect().width, y: (b.top + b.bottom) / 2 };
  };
  const dot = document.createElement("div");
  dot.className = "swboard-energy";
  dot.setAttribute("aria-hidden", "true");
  document.body.append(dot);
  const parts: { cancel: () => void }[] = [];
  let flash: HTMLElement | undefined;
  const flight = tween(DOT.ms, (t) => t, (t) => {
    const end = fillEnd() ?? start;
    const at = along(start, end, easeInOut(t));
    // The dot is small as it appears and as it is taken in.
    const scale = t < 0.15 ? 0.55 + t / 0.15 * 0.45 : t > 0.8 ? 1 - (t - 0.8) / 0.2 * 0.35 : 1;
    dot.style.transform = `translate(${at.x}px, ${at.y}px) scale(${scale})`;
  });
  parts.push(flight);
  void flight.done.then((arrived) => {
    dot.remove();
    const bar = document.querySelector(".swboard-bar");
    const fill = bar?.querySelector(".swboard-fill");
    if (!arrived || !bar || !fill) return;
    flash = document.createElement("span");
    flash.className = "swboard-flash";
    flash.style.left = `${fill.getBoundingClientRect().width}px`;
    bar.append(flash);
    const shown = flash;
    const burst = tween(BAR.flashMs, (t) => 1 - (1 - t) ** 2, (t) => {
      const scale = t < 0.3 ? 0.4 + t / 0.3 * 0.6 : 1 + (t - 0.3) / 0.7 * 0.5;
      shown.style.transform = `scale(${scale})`;
      shown.style.opacity = String(t < 0.3 ? 0.4 + t / 0.3 * 0.6 : 1 - (t - 0.3) / 0.7);
    });
    parts.push(burst);
    void burst.done.then(() => shown.remove());
    const wait = tween(BAR.growsAfterMs, (t) => t, () => undefined);
    parts.push(wait);
    void wait.done.then((waited) => { if (waited) grow(); });
  });
  return () => {
    for (const part of parts) part.cancel();
    dot.remove();
    flash?.remove();
  };
}

export function TaskBoard({ dispatcher, stateLabel, state, workers, workerState, workerStateLabel }: Props) {
  const { folder } = dispatcher;
  const sessionName = `${dispatcher.project}.${dispatcher.name}`;
  const [result, setResult] = useState<{ tasks: BoardTask[] } | { error: string } | null>(null);
  const [flight, setFlight] = useState<Flight | null>(null);
  // The completion shown once cards have landed, while energy is on its way; null shows what the read found.
  const [shownDone, setShownDone] = useState<number | null>(null);
  const [doneMotion, setDoneMotion] = useState(false);
  const [landing, setLanding] = useState<{ id: number; numbers: number[] } | null>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const shownTasks = useRef<BoardTask[] | null>(null);
  const energies = useRef(new Set<() => void>());
  const reads = useRef<BoardReads | null>(null);
  const flights = useRef(0);

  const dropEnergy = useCallback(() => {
    for (const cancel of energies.current) cancel();
    energies.current.clear();
  }, []);

  // session-workspace-task-board::US-005/AC-07: shows a read, with its cards' moves unless the system asks for reduced motion
  // (session-workspace-task-board::US-005/AC-09).
  const show = useCallback((tasks: BoardTask[]) => {
    dropEnergy();
    const before = shownTasks.current;
    shownTasks.current = tasks;
    const root = columnsRef.current;
    const moves: Flying[] = before && root && !motionReduced() ? movesBetween(before, tasks).flatMap((move) => {
      const card = root.querySelector<HTMLElement>(`[data-task="${move.number}"]`);
      return card ? [{ ...move, rect: card.getBoundingClientRect(), height: card.offsetHeight }] : [];
    }) : [];
    setDoneMotion(false);
    setShownDone(null);
    setLanding(null);
    if (moves.length) {
      reads.current?.hold();
      setFlight({ id: (flights.current += 1), moves, held: heldCounts(countsOf(tasks), moves) });
    } else setFlight(null);
    setResult({ tasks });
  }, [dropEnergy]);

  useEffect(() => {
    let current = true;
    let key: string | undefined;
    const early: string[] = [];
    const queue = new BoardReads(() => readTaskBoard(folder, sessionName).then(tasks => {
      if (current) show([...tasks].sort((a, b) => a.number - b.number));
    }, error => {
      if (!current) return;
      dropEnergy();
      shownTasks.current = null;
      setFlight(null);
      setResult({ error: error instanceof Error ? error.message : String(error) });
    }));
    reads.current = queue;
    // Listening starts before the first read, so that no change between the two goes unread.
    const listening = onBoardMessage((board) => {
      if (key === undefined) early.push(board);
      else if (board === key) queue.message();
    }).catch(() => undefined);
    queue.start();
    taskBoardKey(folder, sessionName).then((found) => {
      key = found;
      if (early.includes(found)) queue.message();
    }, () => undefined);
    return () => {
      current = false;
      queue.stop();
      void listening.then((unlisten) => unlisten?.());
    };
  }, [folder, sessionName, show, dropEnergy]);

  useEffect(() => dropEnergy, [dropEnergy]);

  // The flight: each moving card flies above the others from its old place to its new one, while its old place closes
  // and its new one opens; the counts change when it lands. Nothing scrolls: the flyer is clipped by the board's edge.
  useLayoutEffect(() => {
    const root = columnsRef.current;
    if (!flight || !root) return;
    const parts = flight.moves.map((move) => ({
      move,
      closing: root.querySelector<HTMLElement>(`[data-closing="${move.number}"]`)!,
      opening: root.querySelector<HTMLElement>(`[data-opening="${move.number}"]`)!,
      flyer: root.querySelector<HTMLElement>(`[data-flyer="${move.number}"]`)!,
    }));
    // The new places as they are once every old place has closed.
    for (const { closing } of parts) Object.assign(closing.style, { height: "0px", marginBottom: `-${GAP}px` });
    const base = root.getBoundingClientRect();
    const measured = parts.map((part) => {
      const card = part.opening.firstElementChild as HTMLElement;
      return { ...part, to: card.getBoundingClientRect(), height: card.offsetHeight };
    });
    const offset = { x: root.scrollLeft - base.left - root.clientLeft, y: root.scrollTop - base.top - root.clientTop };
    for (const { move, flyer } of measured) Object.assign(flyer.style, { left: `${move.rect.left + offset.x}px`, top: `${move.rect.top + offset.y}px`, width: `${move.rect.width}px` });
    const run = tween(FLIGHT.ms, FLIGHT.ease, (p) => {
      for (const { move, closing, opening, flyer, to, height } of measured) {
        Object.assign(closing.style, { height: `${move.height * (1 - p)}px`, marginBottom: `${-GAP * p}px` });
        Object.assign(opening.style, { height: `${height * p}px`, marginBottom: `${-GAP * (1 - p)}px` });
        flyer.style.transform = `translate(${(to.left - move.rect.left) * p}px, ${(to.top - move.rect.top) * p}px)`;
        flyer.style.height = `${move.height + (height - move.height) * p}px`;
      }
    });
    void run.done.then((landed) => {
      if (!landed) return;
      const tasks = shownTasks.current ?? [];
      const arrivals = flight.moves.filter((move) => move.to === "completed").map((move) => move.number);
      setFlight(null);
      // A card that leaves 已完成 shrinks the fill as it lands; one that lands there grows it once its energy arrives.
      setDoneMotion(true);
      setShownDone(countsOf(tasks).completed - arrivals.length);
      setLanding(arrivals.length ? { id: flight.id, numbers: arrivals } : null);
      reads.current?.release();
    });
    return () => run.cancel();
  }, [flight]);

  // Each card that landed in 已完成 sends its own dot.
  useLayoutEffect(() => {
    const root = columnsRef.current;
    if (!landing || !root) return;
    for (const number of landing.numbers) {
      const card = root.querySelector<HTMLElement>(`[data-task="${number}"]`);
      if (!card) continue;
      const cancel = sendEnergy(root, card, () => {
        energies.current.delete(cancel);
        setShownDone((done) => (done === null ? null : done + 1));
      });
      energies.current.add(cancel);
    }
  }, [landing]);

  const tasks = result && "tasks" in result ? result.tasks : [];
  const byNumber = new Map(tasks.map(task => [task.number, task]));
  const counts = flight?.held ?? countsOf(tasks);
  const done = flight ? flight.held.completed : (shownDone ?? countsOf(tasks).completed);
  const moving = new Map(flight?.moves.map((move) => [move.number, move]));
  const renderCard = (task: BoardTask) => {
    const card = <Card key={task.number} task={task} byNumber={byNumber} workers={workers} workerState={workerState} workerStateLabel={workerStateLabel} />;
    return moving.has(task.number) ? <div key={task.number} className="swboard-opening" data-opening={task.number}>{card}</div> : card;
  };
  /** A list's cards in number order, with the old places of the cards leaving it, closing, among them; `none` marks an empty list. */
  const list = (statuses: Status[], none: boolean): ReactNode => {
    const cards = tasks.filter(task => statuses.includes(task.status));
    const leaving = flight?.moves.filter(move => statuses.includes(move.from)) ?? [];
    const items: [number, ReactNode][] = [
      ...cards.map((task): [number, ReactNode] => [task.number, renderCard(task)]),
      ...leaving.map((move): [number, ReactNode] => [move.number, <div key={`closing-${move.number}`} className="swboard-closing" data-closing={move.number} />]),
    ].sort((a, b) => a[0] - b[0]);
    // A list the last card leaves shows 无 when the card lands.
    return <>{items.map(([, item]) => item)}{none && !cards.length && <div className="swboard-none" data-waiting={leaving.length > 0 || undefined}>无</div>}</>;
  };
  return <div className="swboard-view" aria-busy={!result}>
    <Header dispatcher={dispatcher} state={state} stateLabel={stateLabel} total={tasks.length} done={done} motion={doneMotion} />
    {result && (tasks.length ? <div className="swboard-columns" ref={columnsRef}>{columns.map(column => {
      const statuses: Status[] = column === "todo" ? ["ready", "pending"] : [column];
      const title = column === "todo" ? "待开工" : statusLabels[column];
      const count = statuses.reduce((sum, status) => sum + counts[status], 0);
      const anyShown = tasks.some(t => statuses.includes(t.status)) || flight?.moves.some(move => statuses.includes(move.from));
      return <section key={column} className="swboard-column" aria-label={title}>
        <h3><span className="swboard-mark" data-column={column} />{title}<span className="swboard-count">{count}</span></h3>
        <div className="swboard-cards">{column !== "todo" ? list(statuses, true) : !anyShown ? <div className="swboard-none">无</div> : (["ready", "pending"] as const).map(status =>
          <Fragment key={status}><h4>{statusLabels[status]} {counts[status]}</h4>{list([status], false)}</Fragment>)}</div>
      </section>;
    })}{flight?.moves.map(move => <Card key={`flyer-${flight.id}-${move.number}`} task={move.old} byNumber={byNumber} workers={workers} workerState={workerState} workerStateLabel={workerStateLabel} flyer />)}</div>
      : <div className="swboard-message">{"error" in result ? <Alert aria-label="无法读取任务板" messages={[{id: "read-error", text: `无法读取任务板（${result.error}）。`}]} /> : <><strong>还没有任务</strong><span>主会话建立的任务会按状态列在这里。</span></>}</div>)}
  </div>;
}
