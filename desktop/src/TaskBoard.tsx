import { Alert } from "@aloong-planet/ui";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { readTaskBoard, type BoardTask, type Session, type SessionState } from "./backend.ts";
import { shownState } from "./roster.ts";
import "./TaskBoard.css";

type Props = {
  dispatcher: Session;
  stateLabel: string | null;
  state: SessionState | "offline" | null;
  workers: Session[];
  workerStateLabel: (worker: Session) => string | null;
};

const statusLabels = {
  ready: "可开工", pending: "等待依赖", dispatched: "进行中", awaiting_acceptance: "待验收",
  gated: "闸门", failed: "失败", completed: "已完成",
} satisfies Record<BoardTask["status"], string>;
const columns = ["todo", "dispatched", "awaiting_acceptance", "gated", "failed", "completed"] as const;
const tierLabels = { core: "核心档", standard: "标准档", light: "轻档" };

function Header({ dispatcher, state, stateLabel, total, done }: Pick<Props, "dispatcher" | "state" | "stateLabel"> & { total: number; done: number }) {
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
          <div style={{ width: `${100 * done / total}%` }} />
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

function Card({ task, byNumber, workers, workerStateLabel }: Pick<Props, "workers" | "workerStateLabel"> & { task: BoardTask; byNumber: Map<number, BoardTask> }) {
  const worker = task.status === "dispatched" ? workers.find(w => w.name === task.slot) : undefined;
  const state = worker && (worker.offline ? "offline" : shownState(worker.state));
  const label = worker && workerStateLabel(worker);
  return <article className="swboard-card" data-status={task.status}>
    <div className="swboard-task-title"><span className="swboard-number">#{task.number}</span>{task.tier && <span className="swboard-tier" data-tier={task.tier}>{tierLabels[task.tier]}</span>}{task.title}</div>
    {task.status === "pending" && <div className="swboard-meta">等待 {task.dependencies.map(number => {
      const dependency = byNumber.get(number);
      if (dependency?.status === "completed") return null;
      return <span className="swboard-dep" key={number} title={dependency && `#${number} ${dependency.title} · ${statusLabels[dependency.status]}`}>#{number}</span>;
    })}</div>}
    {task.status === "dispatched" && task.slot && <div className="swboard-meta">工位 {label && <span className="swdesk-dot" data-s={state} />}<span className="swboard-slot">{task.slot}</span>{label}</div>}
    {(task.status === "awaiting_acceptance" || task.status === "failed") && task.report && <Report report={task.report} />}
    {task.status === "gated" && task.gate && <div className="swboard-gate"><strong>{task.gate.question}</strong><ol>{task.gate.options.map((option, i) => <li key={i}>{option}</li>)}</ol></div>}
  </article>;
}

export function TaskBoard({ dispatcher, stateLabel, state, workers, workerStateLabel }: Props) {
  const { folder } = dispatcher;
  const sessionName = `${dispatcher.project}.${dispatcher.name}`;
  const [result, setResult] = useState<{ tasks: BoardTask[] } | { error: string } | null>(null);
  useEffect(() => {
    let current = true;
    readTaskBoard(folder, sessionName).then(tasks => {
      if (current) setResult({ tasks: [...tasks].sort((a, b) => a.number - b.number) });
    }, error => {
      if (current) setResult({ error: error instanceof Error ? error.message : String(error) });
    });
    return () => { current = false; };
  }, [folder, sessionName]);
  const tasks = result && "tasks" in result ? result.tasks : [];
  const byNumber = new Map(tasks.map(task => [task.number, task]));
  const renderCard = (task: BoardTask) => <Card key={task.number} task={task} byNumber={byNumber} workers={workers} workerStateLabel={workerStateLabel} />;
  return <div className="swboard-view" aria-busy={!result}>
    <Header dispatcher={dispatcher} state={state} stateLabel={stateLabel} total={tasks.length} done={tasks.filter(t => t.status === "completed").length} />
    {result && (tasks.length ? <div className="swboard-columns">{columns.map(column => {
      const items = tasks.filter(t => column === "todo" ? t.status === "ready" || t.status === "pending" : t.status === column);
      const title = column === "todo" ? "待开工" : statusLabels[column];
      return <section key={column} className="swboard-column" aria-label={title}>
        <h3><span className="swboard-mark" data-column={column} />{title}<span className="swboard-count">{items.length}</span></h3>
        <div className="swboard-cards">{!items.length ? <div className="swboard-none">无</div> : column !== "todo" ? items.map(renderCard) : (["ready", "pending"] as const).map(status => {
          const group = items.filter(task => task.status === status);
          return <Fragment key={status}><h4>{statusLabels[status]} {group.length}</h4>{group.map(renderCard)}</Fragment>;
        })}</div>
      </section>;
    })}</div> : <div className="swboard-message">{"error" in result ? <Alert aria-label="无法读取任务板" messages={[{id: "read-error", text: `无法读取任务板（${result.error}）。`}]} /> : <><strong>还没有任务</strong><span>主会话建立的任务会按状态列在这里。</span></>}</div>)}
  </div>;
}
