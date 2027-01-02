// A project of the sidebar, drawn as a card: its strip, and under it its pools and standalone sessions, each with its rows
// (session-workspace::US-002/AC-01).

import { Button } from "@aloong-planet/ui";
import { useRef, type ReactNode } from "react";
import type { Ask } from "./asks.ts";
import type { Session } from "./backend.ts";
import type { Completion } from "./boards.ts";
import { byWord, dotOf, isFree, type Placed } from "./freeWorkers.ts";
import { BoardIcon, ChevronRightIcon, CloseIcon, CommandLineIcon, FolderIcon, LoaderIcon, PlusIcon, RestoreIcon, TopologyIcon } from "./icons.tsx";
import { SessionIcon, StateDot, StateLabel } from "./SessionState.tsx";
import type { Shown } from "./shown.ts";
import { joined } from "./sidebar.ts";

/** What a session's row and its detail header show of it. */
export interface InRow {
  session: Session;
  /** The project, and for a worker its dispatcher's name. */
  ancestors: string[];
  shown: Shown;
  subtitle: string | null;
}

/** What a worker's place under its dispatcher shows of it beside that. */
export interface InPool extends InRow, Placed {
  /** The title of the task it holds, or else its subtitle (session-workspace::US-002/AC-11). */
  title: string | null;
  /** How its session ended (session-workspace::US-002/AC-02); null while it runs. */
  ended: string | null;
  /** What stands before its name while it is free (session-workspace::US-002/AC-12). */
  word: string | null;
}

/** A restore button: what it does and whether its restore runs or waits (session-workspace::US-003/AC-11). */
export type Restore = { state: "running" | "waiting" | null; onChoose: () => void };

/** What a session's button in the sidebar has whichever form it takes; `ProjectList` finds it by its session's id. */
function rowProps({ session, ancestors, shown, subtitle }: InRow, selected: boolean, onSelect: () => void) {
  return {
    type: "button",
    "data-session": session.id,
    "data-s": shown.state ?? undefined,
    title: joined(session.name, subtitle, shown.hint),
    "aria-pressed": selected,
    "aria-label": joined([...ancestors, session.name].join(" / "), subtitle, shown.label),
    onClick: onSelect,
  } as const;
}

/**
 * The card of the project named `name`, with its rows as `children`. Its strip collapses it to the strip alone and
 * expands it; the strip of a collapsed project gives how many of the project's `asks` wait for an answer, how many are
 * sessions that an error stopped and how many are done, and how many of its other sessions are `busy`
 * (session-workspace-waiting::US-007/AC-07).
 */
export function ProjectCard({
  name,
  open,
  onToggle,
  asks,
  busy,
  restore,
  topology,
  commandLine,
  menuOpen,
  onMenu,
  children,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
  asks: readonly Ask[];
  busy: number;
  /** The project's restore button, while it is shown (session-workspace::US-003/AC-10). */
  restore: Restore | null;
  /** Whether the drawer shows the project's topology, and what its button does (session-workspace-topology::US-001/AC-01). */
  topology: { shown: boolean; onToggle: () => void };
  /**
   * Whether the drawer shows the project's command lines, whether ⌃` does what their button does, and what that is
   * (session-workspace-command-line::US-001/AC-01).
   */
  commandLine: { shown: boolean; byKey: boolean; onToggle: () => void };
  /** Whether the menu of the create button is open, and what the button does with itself as the menu's anchor (session-workspace-creation::US-006/AC-02). */
  menuOpen: boolean;
  onMenu: (anchor: HTMLElement) => void;
  children: ReactNode;
}) {
  const card = useRef<HTMLElement>(null);
  const asking = (stopped: Ask["stopped"]) => asks.filter((ask) => ask.stopped === stopped).length;
  const counted = [
    { dot: { "data-s": "waiting" }, count: asking(null), is: "件等你批准或回答" },
    { dot: { "data-work": "broke" }, count: asking("broke"), is: "个出错停下" },
    { dot: { "data-work": "done" }, count: asking("done"), is: "个做完了" },
    { dot: { "data-s": "busy" }, count: busy, is: "个工作中" },
  ].filter(({ count }) => !open && count > 0);
  const counts = counted.map(({ count, is }) => `${count} ${is}`).join("，");

  function toggle() {
    // A project collapsed while its rows pass under its strip keeps the strip where it is, at the list's top.
    const list = card.current?.closest(".swdesk-projects");
    if (open && card.current && list) list.scrollTop += Math.min(0, card.current.getBoundingClientRect().top - list.getBoundingClientRect().top);
    onToggle();
  }

  return (
    <section ref={card} className="swdesk-project" data-open={open} aria-label={name}>
      <div className="swdesk-strip">
        {/* It spans the strip; the project's buttons are its siblings on it, as a button cannot hold another. */}
        <button type="button" className="swdesk-projecttoggle" title={name} aria-label={joined(name, counts || null)} aria-expanded={open} onClick={toggle}>
          <span className="swdesk-projecttitle">
            <FolderIcon size={14} />
            <span className="swdesk-projectname">{name}</span>
            <span className="swdesk-chevron">
              <ChevronRightIcon size={12} />
            </span>
          </span>
          {counts && (
            <span className="swdesk-projectcounts" title={counts}>
              {counted.map(({ dot, count, is }) => (
                <span key={is}>
                  <span className="swdesk-dot" {...dot} />
                  {count}
                </span>
              ))}
            </span>
          )}
        </button>
        <RestoreButton restore={restore} name="恢复项目" path={name} />
        <Button
          variant="ghost"
          size="icon-sm"
          className="swdesk-projecttopology"
          aria-label={joined("拓扑", name)}
          title="拓扑"
          aria-pressed={topology.shown}
          onClick={topology.onToggle}
        >
          <TopologyIcon size={14} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="swdesk-projectcli"
          aria-label={joined("命令行", name)}
          title={commandLine.byKey ? "命令行（⌃`）" : "命令行"}
          aria-pressed={commandLine.shown}
          onClick={commandLine.onToggle}
          // It gets the keyboard focus as the drawer closes, and a Return that is held down since would open the drawer again
          // (session-workspace-command-line::REQ-001/AC-08).
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
          }}
        >
          <CommandLineIcon size={14} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="swdesk-projectadd"
          aria-label={`在 ${name} 新建会话`}
          title="新建会话"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => onMenu(event.currentTarget)}
        >
          <PlusIcon size={14} />
        </Button>
      </div>
      {open && <div className="swdesk-projectbody on-card">{children}</div>}
    </section>
  );
}

/** A dispatcher's task-board button (session-workspace-task-board::US-005/AC-01). */
export interface BoardButton {
  /** Whether the drawer shows its board. */
  shown: boolean;
  completion: Completion | null;
  onToggle: () => void;
}

/**
 * A dispatcher's or a standalone session's row: one line, with its icon, its name, its restore button, a dispatcher's
 * task-board button and its label (session-workspace::US-002/AC-08, session-workspace::US-006/AC-06).
 */
export function SessionRow({
  selected,
  onSelect,
  restore,
  board,
  ...row
}: InRow & {
  selected: boolean;
  onSelect: () => void;
  /** The row's restore button, while it is shown (session-workspace::US-003/AC-10). */
  restore: Restore | null;
  board?: BoardButton;
}) {
  const { session, ancestors, shown } = row;
  const path = [...ancestors, session.name].join(" / ");
  const done = board?.completion ? `${board.completion.done}/${board.completion.total}` : null;
  return (
    <div className="swdesk-rowline">
      <button className="swdesk-row" {...rowProps(row, selected, onSelect)}>
        <SessionIcon kind={session.kind} shown={shown} />
        <span className="swdesk-rowname">{session.name}</span>
        <StateLabel shown={shown} />
      </button>
      {/* The buttons are the row's siblings on its line, between the name and the label. */}
      <RestoreButton restore={restore} name={session.kind === "dispatcher" ? "恢复会话池" : "恢复会话"} path={path} />
      {board && (
        <button
          type="button"
          className="swdesk-boardbtn"
          title={joined("任务板", done && `${done} 已完成`)}
          aria-label={joined("任务板", path, done && `${done} 已完成`)}
          aria-pressed={board.shown}
          onClick={board.onToggle}
        >
          <BoardIcon size={13} />
          {done && <span className="swdesk-boardcount">{done}</span>}
        </button>
      )}
    </div>
  );
}

/**
 * A pool's workers under its dispatcher's row: each that has something to do on two lines of its own, in the order given,
 * and the free ones together on one line under them (session-workspace::US-002/AC-11, AC-12). `selected` is the id of
 * the session whose row shows as selected.
 */
export function Workers({ workers, selected, onSelect }: { workers: readonly InPool[]; selected: string | undefined; onSelect: (session: Session) => void }) {
  const free = workers.filter(isFree);
  const dot = dotOf(free)?.shown;
  return (
    <>
      {workers
        .filter((worker) => !isFree(worker))
        .map((worker) => (
          <WorkerRow key={worker.session.id} worker={worker} selected={worker.session.id === selected} onSelect={() => onSelect(worker.session)} />
        ))}
      {dot && (
        <div className="swdesk-free">
          <Lead shown={dot} />
          <div className="swdesk-freegroups">
            {byWord(free).map(([word, members]) => (
              <span key={word} className="swdesk-freegroup">
                {word !== null && <span className="swdesk-freeword">{word}</span>}
                {members.map((worker) => (
                  <button
                    key={worker.session.id}
                    className="swdesk-row swdesk-freeworker"
                    {...rowProps(worker, worker.session.id === selected, () => onSelect(worker.session))}
                  >
                    {worker.session.name}
                  </button>
                ))}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The row of a worker that has something to do: what that is, and under it the worker's name, its task's number, how its
 * session ended where its label does not say so, and at the end its label (session-workspace::US-002/AC-11).
 */
function WorkerRow({ worker, selected, onSelect }: { worker: InPool; selected: boolean; onSelect: () => void }) {
  const { session, shown, title, holds, ended } = worker;
  return (
    <button className="swdesk-row swdesk-worker" {...rowProps(worker, selected, onSelect)}>
      <Lead shown={shown} />
      <span className="swdesk-workertext">
        <span className="swdesk-workertitle">{title ?? session.name}</span>
        <span className="swdesk-workerline">
          <span className="swdesk-workerwho">
            {title !== null && <span className="swdesk-workername">{session.name}</span>}
            <span className="swdesk-workermore">
              {holds !== null && ` · #${holds}`}
              {ended !== null && ended !== shown.label && ` · ${ended}`}
            </span>
          </span>
          <StateLabel shown={shown} />
        </span>
      </span>
    </button>
  );
}

/** The column under the dispatcher's icon: the dot, on the line that runs from the icon through the dots of its workers. */
function Lead({ shown }: { shown: Shown }) {
  return <span className="swdesk-lead">{shown.state && <StateDot shown={shown} />}</span>;
}

/**
 * The restore button of a project's strip or a session's row (session-workspace::US-003/AC-10, AC-11), named `name`, for
 * the project or session at `path`; nothing while `restore` is null. A waiting restore's button takes it off the queue;
 * a running one's cannot be chosen.
 */
function RestoreButton({ restore, name, path }: { restore: Restore | null; name: string; path: string }) {
  if (!restore) return null;
  const { state, onChoose } = restore;
  const title = state === "running" ? "正在恢复" : state === "waiting" ? "取消等待" : name;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="swdesk-restorebtn"
      aria-label={`${title} · ${path}`}
      title={title}
      disabled={state === "running"}
      data-restore={state ?? undefined}
      onClick={onChoose}
    >
      {state === "running" ? <LoaderIcon size={14} /> : state === "waiting" ? <CloseIcon size={14} /> : <RestoreIcon size={14} />}
    </Button>
  );
}
