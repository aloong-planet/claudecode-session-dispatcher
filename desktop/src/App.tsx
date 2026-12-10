import { Alert, Button, Card, SearchBox, SegmentedControl, Select, TextField } from "@aloong-planet/ui";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  checkTools,
  chooseFolder,
  gatewayModels,
  modelSettings,
  knownProjects,
  onRestoreProgress,
  resolveFolder,
  restoreAll,
  saveWorkerSettings,
  startDispatcher,
  workerSettings,
  workspaceSnapshot,
  type GatewayFailure,
  type GatewayModel,
  type ModelSettings,
  type KnownProject,
  type Project,
  type RestoreProgress,
  type RestoreResult,
  type Session,
  type SettingsFile,
  type SessionState,
  type Snapshot,
  type TerminalSize,
  type Tool,
  type ToolState,
  type WorkerSettings,
} from "./backend.ts";
import { checkName, prefilledName } from "./dispatcherName.ts";
import { Part, shared, testThrow, useTestThrow } from "./fault.tsx";
import { TaskBoard } from "./TaskBoard.tsx";
import {
  BoardIcon,
  CheckIcon,
  CloseIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  FolderIcon,
  NetworkIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  WorkspaceIcon,
} from "./icons.tsx";
import { matching, moved, sourceLabels } from "./knownProjects.ts";
import { gatewayNote, modelChoices, type Choice, type GatewayState } from "./modelChoices.ts";
import {
  failureText,
  missingToolsReason,
  noticeText,
  offlineLabels,
  offlineReason,
  progressText,
  resultText,
} from "./offline.ts";
import { ancestorsOf, sidebarProjects, selectionOf, sessionKey, shownState, stateLabels, workspaceCounts } from "./sidebar.ts";
import { TerminalView } from "./TerminalView.tsx";
import {
  defaultWorkerSettings,
  efforts,
  permissionModes,
  saveFailureText,
  unusableText,
  worthSaving,
} from "./workerSettings.ts";

/** How often the window asks for the workspace's sessions and their states. */
const REFRESH_MS = 2000;

/** The tools Restore all needs that are missing (session-workspace::US-001/AC-08), as the creation card names them. */
function missingForRestore(tools: readonly ToolState[]): string[] {
  return tools.filter((tool) => (tool.tool === "claude" || tool.tool === "node") && !tool.found).map((tool) => toolNames[tool.tool]);
}

/** How many offline sessions Restore all would bring back once the tools it needs are found (session-workspace::US-003/AC-10). */
function restorableCount(snapshot: Snapshot | undefined, tools: readonly ToolState[] | undefined): number {
  if (!snapshot || !tools || missingForRestore(tools).length > 0) return 0;
  return snapshot.sessions.filter((session) => session.offline?.code === "restorable").length;
}

// What the window draws, and what it computes for one part, is drawn and computed within that part; the rest is
// contained by the window's own box (session-workspace::REQ-005).
export function App() {
  useTestThrow("window");
  // Undefined until the first check of the tools answers (session-workspace::US-001/AC-02).
  const [tools, setTools] = useState<ToolState[]>();
  // Undefined until the first snapshot arrives, so that a workspace with sessions never flashes the creation card.
  const [snapshot, setSnapshot] = useState<Snapshot>();
  // The notice that offers Restore all while an offline session is one it would bring back (session-workspace::US-003/AC-10):
  // whether it arose as the app opened without its tmux server, and whether the owner dismissed its explanation.
  const [notice, setNotice] = useState<{ aroseWithoutServer: boolean; dismissed: boolean } | null>(null);
  const seenSnapshot = useRef(false);
  // How far Restore all has got while it runs (session-workspace::US-003/AC-07).
  const [progress, setProgress] = useState<RestoreProgress | null>(null);
  // The latest result of Restore all, which labels the sessions it left offline until it is chosen again.
  const [outcome, setOutcome] = useState<RestoreResult | null>(null);
  // Whether the notice holds that result, until the owner dismisses it.
  const [resultShown, setResultShown] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // What the session shown last is known by, so that the selection follows it when its id changes.
  const [shownKey, setShownKey] = useState<string | undefined>(undefined);
  // Whether the owner opened the creation card over the selected session.
  const [creating, setCreating] = useState(false);
  // The rail destination is independent of the workspace selection and its creation draft.
  const [destination, setDestination] = useState<"workspace" | "settings">("workspace");
  const settingsOpen = destination === "settings";
  // The dispatcher whose task board the drawer shows, by what it is known by, so that the drawer stays while the
  // dispatcher's id changes; null while the drawer is closed (session-workspace::US-005/AC-01).
  const [board, setBoard] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const sizeRef = useRef<TerminalSize>({ cols: 80, rows: 24 });

  // A dispatcher can be started once every tool is found (session-workspace::US-001/AC-08).
  const ready = tools?.every((tool) => tool.found) ?? false;
  // The sessions running are listed and shown while tmux is found, whatever else is missing; without Claude Code they
  // have no state (session-workspace::US-001/AC-08).
  const listable = tools?.some((tool) => tool.tool === "tmux" && tool.found) ?? false;
  const statesKnown = tools?.some((tool) => tool.tool === "claude" && tool.found) ?? false;
  const refresh = useCallback(
    () =>
      workspaceSnapshot().then(setSnapshot, (error: unknown) =>
        console.error("Listing the workspace failed:", error),
      ),
    [],
  );
  const recheck = useCallback(() => checkTools().then(setTools), []);

  useEffect(() => {
    checkTools(false).then(setTools, (error: unknown) => console.error("Checking the tools failed:", error));
  }, []);

  useEffect(() => {
    if (!listable) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [listable, refresh]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let stopped = false;
    onRestoreProgress((got) => setProgress((running) => (running ? got : running))).then(
      (unlisten) => (stopped ? unlisten() : (stop = unlisten)),
      (error: unknown) => console.error("Listening to Restore all failed:", error),
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }, []);

  // At every refresh: the notice arises once an offline session is one Restore all would bring back, and ends once none
  // is (session-workspace::US-003/AC-10).
  useEffect(() => {
    if (!snapshot) return;
    const restorable = restorableCount(snapshot, tools);
    const first = !seenSnapshot.current;
    seenSnapshot.current = true;
    setNotice((was) => {
      if (restorable === 0) return null;
      return was ?? { aroseWithoutServer: first && snapshot.serverAbsentAtOpen, dismissed: false };
    });
  }, [snapshot, tools]);

  // Escape closes the task-board drawer (session-workspace::US-005/AC-01).
  useEffect(() => {
    if (board === null) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") closeBoard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [board]);

  /** Closes the drawer; the focus goes to the button of the dispatcher whose board it showed, whichever way it closes. */
  function closeBoard() {
    document.querySelector<HTMLElement>('.swdesk-boardbtn[aria-pressed="true"]')?.focus();
    setBoard(null);
  }

  async function restoreEverything() {
    // Choosing Restore all ends the notice, and with it the labels of the one before (session-workspace::US-003/AC-07).
    setNotice(null);
    setOutcome(null);
    setResultShown(false);
    setProgress({ done: 0, total: restorableCount(snapshot, tools) });
    try {
      const result = await restoreAll();
      setOutcome(result);
      setResultShown(true);
    } catch (error) {
      console.error("Restore all failed:", error);
    } finally {
      setProgress(null);
      void refresh();
    }
  }

  // In an empty workspace the creation card opens implicitly. Keep that draft open while settings shows
  // even if a session appears before the owner returns.
  function visitSettings() {
    if (destination === "workspace" && tools && (!listable || snapshot?.sessions.length === 0)) setCreating(true);
    setDestination("settings");
  }
  // Each destination is a part of its own (session-workspace::REQ-005), keyed so that leaving it and returning draws it
  // anew (session-workspace::REQ-005/AC-03).
  const settings = (
    <Part key="settings" name="settings">
      {() => <SettingsCard onLeave={() => setDestination("workspace")} />}
    </Part>
  );
  // The rail's buttons close the task-board drawer and then act as without it (session-workspace::US-005/AC-01).
  const rail = {
    destination,
    onWorkspace: () => {
      setBoard(null);
      setDestination("workspace");
    },
    onSettings: () => {
      setBoard(null);
      visitSettings();
    },
  };

  if (!tools || (listable && !snapshot)) return <Shell {...rail} sidebar={() => null} detail={settingsOpen ? settings : null} />;
  const sessions = (listable && snapshot?.sessions) || [];
  const stateOf = (session: Session) => (statesKnown ? shownState(session.state) : null);
  // An offline session's label and reason (session-workspace::US-002/AC-02, session-workspace::US-003/AC-09); after a
  // Restore all, those of a session it left offline.
  const offlineOf = (session: Session) => {
    if (!session.offline) return null;
    const left = outcome?.left.find((each) => each.id === session.id);
    const missing = missingForRestore(tools);
    const reason =
      missing.length > 0
        ? missingToolsReason(missing)
        : left?.failure
          ? failureText(left.failure)
          : offlineReason(session.offline);
    return { label: left ? offlineLabels[left.label] : offlineLabels.offline, reason };
  };

  // The selection, which the sidebar, the session and the creation card need: an error in it is thrown within each of
  // them, and the rail, settings and the task board are drawn (session-workspace::REQ-005).
  const selection = shared(() => {
    testThrow?.("selection");
    return selectionOf(sessions, selected, shownKey);
  });
  if (!selection.failed) {
    const { activeKey, followed } = selection.value;
    if (activeKey !== shownKey) setShownKey(activeKey);
    // Selected by its new id, as a tmux server started anew gives its sessions ids an earlier one gave others.
    if (followed && selected !== null) setSelected(followed.id);
  }

  // Without a selection the card is not opened for the owner: the session's part shows the selection's error.
  const cardOpen = creating || (!selection.failed && !selection.value.active);
  const showCard = destination === "workspace" && cardOpen;
  // Whether the terminal area shows the selected session, which its row then shows as selected.
  const sessionShown = !settingsOpen && !showCard;
  // Choosing a row shows its session in place of the creation card, settings and the task-board drawer
  // (session-workspace::US-001/AC-05, session-workspace::US-005/AC-01).
  const choose = (session: Session) => {
    setSelected(session.id);
    setBoard(null);
    setCreating(false);
    if (settingsOpen) setDestination("workspace");
  };
  const sidebar = () => {
    const { active } = selection.get();
    testThrow?.("sidebar projects");
    const projects = sidebarProjects(sessions);
    const counts = workspaceCounts(sessions);
    // The sidebar header's button collapses every project while one is open, and expands them all while none is.
    const anyOpen = projects.some((project) => !collapsed.has(project.key));
    return (
      <>
        <header className="swdesk-top">
          <div className="swdesk-brandrow">
            <h1>会话工作区</h1>
            {projects.length > 0 && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="swdesk-foldall"
                aria-label={anyOpen ? "折叠所有项目" : "展开所有项目"}
                title={anyOpen ? "折叠所有项目" : "展开所有项目"}
                onClick={() => setCollapsed(anyOpen ? new Set(projects.map((project) => project.key)) : new Set())}
              >
                {anyOpen ? <CollapseAllIcon size={14} /> : <ExpandAllIcon size={14} />}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              className="swdesk-add"
              aria-label="新建主会话"
              title="新建主会话"
              aria-expanded={showCard}
              onClick={() => {
                setBoard(null);
                setCreating(true);
                setDestination("workspace");
              }}
            >
              <PlusIcon size={14} />
            </Button>
          </div>
          {/* Without tmux nothing is listed, and nothing is counted (session-workspace::US-001/AC-08). */}
          <span className="swdesk-summary">
            {listable && (
              <span data-alert="false">
                <b>{counts.online}</b> 在线
              </span>
            )}
            {listable && statesKnown && (
              <span data-alert={String(counts.waiting > 0)}>
                <b>{counts.waiting}</b> 等待处理
              </span>
            )}
          </span>
        </header>
        <div className="swdesk-projects">
          {!listable ? (
            <div className="swdesk-emptysidebar">
              <strong>找不到 tmux</strong>
              <span>无法列出会话。</span>
            </div>
          ) : projects.length === 0 ? (
            <div className="swdesk-emptysidebar">
              <strong>还没有项目</strong>
              <span>新建的主会话会按项目列在这里。</span>
            </div>
          ) : (
            projects.map((project) => (
              <details
                key={project.key}
                className="swdesk-project"
                open={!collapsed.has(project.key)}
                onToggle={(event) => {
                  const open = event.currentTarget.open;
                  setCollapsed((was) => {
                    if (open !== was.has(project.key)) return was;
                    const now = new Set(was);
                    if (open) now.delete(project.key);
                    else now.add(project.key);
                    return now;
                  });
                }}
              >
                <summary title={project.name}>
                  <span className="swdesk-projecticon" aria-hidden="true">
                    <FolderIcon size={14} />
                  </span>
                  <span className="swdesk-projectname">{project.name}</span>
                </summary>
                {project.dispatchers.map(({ session, workers }) => (
                  <div key={session.id} className="swdesk-branch">
                    <SessionRow
                      ancestors={ancestorsOf(session, sessions)}
                      session={session}
                      state={stateOf(session)}
                      offline={offlineOf(session)}
                      selected={sessionShown && session.id === active?.id}
                      onSelect={() => choose(session)}
                      board={{
                        shown: sessionKey(session, sessions) === board,
                        onToggle: () => (sessionKey(session, sessions) === board ? closeBoard() : setBoard(sessionKey(session, sessions))),
                      }}
                    />
                    {workers.length > 0 && (
                      <div className="swdesk-rows swdesk-children">
                        {workers.map((worker) => (
                          <SessionRow
                            key={worker.id}
                            ancestors={ancestorsOf(worker, sessions)}
                            session={worker}
                            state={stateOf(worker)}
                            offline={offlineOf(worker)}
                            selected={sessionShown && worker.id === active?.id}
                            onSelect={() => choose(worker)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </details>
            ))
          )}
        </div>
      </>
    );
  };

  const stateLabelOf = (session: Session) => {
    const state = stateOf(session);
    return offlineOf(session)?.label ?? (state ? stateLabels[state] : null);
  };
  // The session's part is drawn anew when the owner selects a session it does not show yet, known by what was shown,
  // which stays while the selection fails (session-workspace::REQ-005/AC-07).
  const detail = settingsOpen ? (
    settings
  ) : cardOpen ? null : (
    <Part key="session" name="session" resetKey={shownKey}>
      {() => {
        const active = selection.get().active!;
        return (
          <>
            <SessionHeader
              session={active}
              ancestors={ancestorsOf(active, sessions)}
              state={stateOf(active)}
              offline={offlineOf(active)}
              notice={
                progress ? (
                  <WorkspaceNotice message={progressText(progress)} restoring onRestore={() => undefined} />
                ) : resultShown && outcome ? (
                  <WorkspaceNotice message={resultText(outcome)} onDismiss={() => setResultShown(false)} />
                ) : notice ? (
                  <WorkspaceNotice
                    message={notice.dismissed ? null : noticeText(notice.aroseWithoutServer, restorableCount(snapshot, tools))}
                    onRestore={() => void restoreEverything()}
                    onDismiss={() => setNotice({ ...notice, dismissed: true })}
                  />
                ) : null
              }
            />
            {active.offline ? (
              <OfflineView offline={offlineOf(active)!} />
            ) : (
              <TerminalView sessionId={active.id} sizeRef={sizeRef} />
            )}
          </>
        );
      }}
    </Part>
  );

  // The card keeps its fields, scroll position and pending start while another destination is visible. Being kept, it is
  // drawn anew each time it is shown or hidden, which a failed card needs to be drawn again on returning to it
  // (session-workspace::REQ-005/AC-03).
  const draft = cardOpen ? (
    <div hidden={!showCard} style={showCard ? { display: "contents" } : undefined}>
      <Part name="creation card" resetKey={showCard}>
        {() => {
          // The card can be left for the selected session, while there is one.
          const cancel = selection.get().active ? () => setCreating(false) : undefined;
          // While a tool is missing the card shows the tools in place of folder and name (session-workspace::US-001/AC-02).
          return ready ? (
            <CreateCard
              sessions={sessions}
              sizeRef={sizeRef}
              onCancel={cancel}
              onStarted={async (id) => {
                await refresh();
                setSelected(id);
                setCreating(false);
              }}
            />
          ) : (
            <ToolsCard tools={tools} onRecheck={recheck} onCancel={cancel} />
          );
        }}
      </Part>
    </div>
  ) : null;
  // The task-board drawer (session-workspace::US-005/AC-01), drawn while a listed dispatcher is the one it shows. Its
  // close button is outside the board's part, so that a board that failed can be closed, and the part is drawn anew
  // when the drawer is opened again or changed to another dispatcher's board (session-workspace::REQ-005/AC-07).
  const boardOf = board === null ? undefined : sessions.find((s) => s.kind === "dispatcher" && sessionKey(s, sessions) === board);
  const drawer = boardOf ? (
    <aside className="swdesk-drawer" role="dialog" aria-label={`${boardOf.project} / ${boardOf.name} · 任务板`}>
      <Button variant="ghost" size="icon-sm" className="swdesk-drawerclose" aria-label="关闭任务板" title="关闭任务板" onClick={closeBoard}>
        <CloseIcon size={14} />
      </Button>
      <Part key={board} name="task board">
        {() => (
          <TaskBoard key={JSON.stringify([boardOf.folder, boardOf.project, boardOf.name])} dispatcher={boardOf}
            workers={sessions.filter((s) => s.dispatcherId === boardOf.id)} state={boardOf.offline ? "offline" : stateOf(boardOf) ?? null}
            stateLabel={stateLabelOf(boardOf)} workerStateLabel={stateLabelOf} />
        )}
      </Part>
    </aside>
  ) : null;
  return <Shell {...rail} sidebar={sidebar} detail={<>{detail}{draft}</>} drawer={drawer} />;
}

function Shell({
  destination,
  onWorkspace,
  onSettings,
  sidebar,
  detail,
  drawer = null,
}: {
  destination: "workspace" | "settings";
  onWorkspace: () => void;
  onSettings: () => void;
  /** Draws the sidebar's part. */
  sidebar: () => ReactNode;
  /** The terminal area: the part of each destination shown. */
  detail: ReactNode;
  /** The task-board drawer over the terminal area, while it is open. */
  drawer?: ReactNode;
}) {
  return (
    <div className="swdesk-app">
      <nav className="swdesk-rail" aria-label="主导航">
        <Part name="rail">
          {() => (
            <>
              <span className="swdesk-mark" title="Session Dispatcher" aria-hidden="true" />
              <button
                type="button"
                className="swdesk-railbtn"
                aria-current={destination === "workspace" ? "page" : undefined}
                aria-label="会话工作区"
                title="会话工作区"
                onClick={onWorkspace}
              >
                <WorkspaceIcon size={20} />
              </button>
              <button type="button" className="swdesk-railbtn" aria-label="项目" title="项目（占位）">
                <FolderIcon size={17} />
              </button>
              <button type="button" className="swdesk-railbtn" aria-label="搜索" title="搜索（占位）">
                <SearchIcon size={17} />
              </button>
              <span className="swdesk-railgap" />
              <button
                type="button"
                className="swdesk-railbtn"
                aria-current={destination === "settings" ? "page" : undefined}
                aria-label="设置"
                title="设置"
                onClick={onSettings}
              >
                <SettingsIcon size={17} />
              </button>
            </>
          )}
        </Part>
      </nav>
      <nav className="swdesk-nav" aria-label="会话">
        <Part name="sidebar">{sidebar}</Part>
      </nav>
      <main className="swdesk-content">
        {/* What the terminal area shows keeps its state under the drawer and takes no input while the drawer is open
            (session-workspace::US-005/AC-01). */}
        <div className="swdesk-under" inert={drawer !== null}>
          {detail}
        </div>
        {drawer}
      </main>
    </div>
  );
}

function StateDot({ state }: { state: SessionState | "offline" }) {
  return <span className="swdesk-dot" data-s={state} />;
}

/** How an offline session is shown: its label and why it is offline. */
type Offline = { label: string; reason: string };

function SessionRow({
  ancestors,
  session,
  state,
  offline,
  selected,
  onSelect,
  board,
}: {
  /** The project, and for a worker its dispatcher's name. */
  ancestors: string[];
  session: Session;
  /** The state the row shows, or null while none is known. */
  state: SessionState | null;
  /** How the row shows an offline session; null while it runs. */
  offline: Offline | null;
  selected: boolean;
  onSelect: () => void;
  /** A dispatcher's task-board button (session-workspace::US-005/AC-01): whether the drawer shows its board, and what the button does. */
  board?: { shown: boolean; onToggle: () => void };
}) {
  const path = [...ancestors, session.name].join(" / ");
  const shown = offline ? "offline" : state;
  const label = offline ? offline.label : state ? stateLabels[state] : null;
  const row = (
    <button
      type="button"
      className="swdesk-row"
      data-s={shown ?? undefined}
      title={`${session.name} · ${session.title}`}
      aria-pressed={selected}
      aria-label={[path, session.title, ...(label ? [label] : [])].join(" · ")}
      onClick={onSelect}
    >
      {/* A dispatcher has its icon, grey without a state. A worker has its state's dot; without a state the dot's
          column stays, so that the names line up with those of rows that have one. */}
      {session.kind === "dispatcher" ? (
        <span className="swdesk-rowicon" data-s={shown ?? undefined} aria-hidden="true">
          <NetworkIcon size={14} />
        </span>
      ) : shown ? (
        <StateDot state={shown} />
      ) : (
        <span aria-hidden="true" />
      )}
      <strong>{session.name}</strong>
      {/* A worker's task name; a dispatcher's latest prompt is in the detail header and the row's tooltip alone. */}
      {session.kind === "worker" && <small>{session.title}</small>}
      {shown && (
        <span className="swdesk-pill" data-s={shown}>
          {label}
        </span>
      )}
    </button>
  );
  if (!board) return row;
  // The button is the row's sibling on the row's own line, between the name and the state's label: a button cannot
  // hold another.
  return (
    <div className="swdesk-rowline">
      {row}
      <Button
        variant="ghost"
        size="icon-sm"
        className="swdesk-boardbtn"
        aria-label={`任务板 · ${path}`}
        title="任务板"
        aria-pressed={board.shown}
        onClick={board.onToggle}
      >
        <BoardIcon size={14} />
      </Button>
    </div>
  );
}

function SessionHeader({
  session,
  ancestors,
  state,
  offline,
  notice,
}: {
  session: Session;
  ancestors: string[];
  /** The state the header shows, or null while none is known. */
  state: SessionState | null;
  /** How the header shows an offline session; null while it runs. */
  offline: Offline | null;
  /** The workspace notice, which shares the header at desktop width (session-workspace::US-003/AC-07). */
  notice: ReactNode;
}) {
  const shown = offline ? "offline" : state;
  return (
    <header className="swdesk-head">
      <div>
        <div className="swdesk-kicker" aria-label="当前会话位置">
          {ancestors.join(" / ")} /
        </div>
        <div className="swdesk-titleline">
          <h2>{session.name}</h2>
          <span className="swdesk-task">{session.title}</span>
        </div>
      </div>
      {notice}
      {shown && (
        <span className="swdesk-pill" data-s={shown}>
          <StateDot state={shown} />
          {offline ? offline.label : stateLabels[shown as SessionState]}
        </span>
      )}
    </header>
  );
}

/**
 * The workspace notice (session-workspace::US-003/AC-07, AC-10): an explanation, Restore all, and a button that dismisses
 * the explanation, or the whole notice when it holds a result. Each part is left out where its handler or text is.
 */
function WorkspaceNotice({
  message,
  restoring = false,
  onRestore,
  onDismiss,
}: {
  message: string | null;
  /** Whether Restore all runs, so that it cannot be chosen again. */
  restoring?: boolean;
  onRestore?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="swdesk-banner" role="status">
      {message !== null && (
        <span className="swdesk-message" title={message}>
          {message}
        </span>
      )}
      {onRestore && (
        <Button variant="primary" size="sm" disabled={restoring} onClick={onRestore}>
          恢复所有项目
        </Button>
      )}
      {onDismiss && message !== null && (
        <Button variant="ghost" size="icon-sm" className="swdesk-x" aria-label="关闭提示" title="关闭提示" onClick={onDismiss}>
          <CloseIcon size={14} />
        </Button>
      )}
    </div>
  );
}

/** An offline selection: its label and its reason in place of the terminal; it takes no input (session-workspace::US-002/AC-04). */
function OfflineView({ offline }: { offline: Offline }) {
  return (
    <section className="swdesk-terminal" aria-label="离线会话">
      <div className="swdesk-offline">
        <strong>{offline.label}</strong>
        <span>{offline.reason}</span>
      </div>
    </section>
  );
}

const projectKinds: Record<Project["kind"], string> = { git: "Git 仓库", plain: "普通文件夹" };

/** What the card says of the project a chosen folder belongs to (session-workspace::US-001/AC-06). */
function projectKind(project: Project): string {
  if (project.joins) return project.kind === "git" ? "加入已有项目（同一 Git 仓库）" : "加入已有项目";
  if (project.renamedFrom !== null) return `已有另一个 ${project.renamedFrom}，自动编号`;
  return projectKinds[project.kind];
}

const toolNames: Record<Tool, string> = { tmux: "tmux", claude: "Claude Code", node: "Node", git: "Git" };

/** How the owner installs a missing tool: a command to copy, or a pointer to its official instructions. */
const installs: Record<Tool, { command: string } | { help: string }> = {
  tmux: { command: "brew install tmux" },
  claude: { help: "按 Claude Code 官方安装说明安装，确认终端里能运行 claude。" },
  node: { help: "按 Node 官方安装说明安装，确认终端里能运行 node。" },
  git: { command: "xcode-select --install" },
};

/**
 * The creation card while a tool the workspace needs is missing (session-workspace::US-001/AC-02): in place of folder
 * and name, each tool with its state and how to install a missing one, and Recheck in place of Start. The app installs
 * nothing.
 */
function ToolsCard({
  tools,
  onRecheck,
  onCancel,
}: {
  tools: readonly ToolState[];
  onRecheck: () => Promise<void>;
  /** Returns to the selected session; absent when no session is listed (session-workspace::US-001/AC-05). */
  onCancel: (() => void) | undefined;
}) {
  const [checking, setChecking] = useState(false);

  async function recheck() {
    setChecking(true);
    try {
      await onRecheck();
    } catch (error) {
      console.error("Checking the tools again failed:", error);
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className="swdesk-create" aria-label="新建主会话">
      <Card className="swdesk-card">
        <div>
          <h2 className="swdesk-cardtitle">启动前需要安装</h2>
          <p className="swdesk-cardhint">新建主会话需要本机装有下列工具。App 不会替你安装。</p>
        </div>
        <ul className="swdesk-tools" aria-label="所需工具">
          {tools.map(({ tool, found }) => {
            const install = installs[tool];
            return (
              <li key={tool} className="swdesk-tool" data-ok={String(found)}>
                <span className="swdesk-tooldot" />
                <b>{toolNames[tool]}</b>
                <span className="swdesk-toolstate">{found ? "已安装" : "未找到"}</span>
                {!found && (
                  <div className="swdesk-toolfix">
                    {"command" in install ? (
                      <>
                        <code>{install.command}</code>
                        <CopyButton text={install.command} />
                      </>
                    ) : (
                      <span className="swdesk-help">{install.help}</span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="swdesk-actions">
          {onCancel && <Button onClick={onCancel}>取消</Button>}
          <Button variant="primary" disabled={checking} onClick={() => void recheck()}>
            重新检测
          </Button>
        </div>
      </Card>
    </section>
  );
}

/** Copies `text` to the clipboard, and says for a moment whether that worked. */
function CopyButton({ text }: { text: string }) {
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);

  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => setOutcome(null), 1500);
    return () => clearTimeout(timer);
  }, [outcome]);

  function copy() {
    // Written within the click, which is what lets the page write to the clipboard.
    let written: Promise<void>;
    try {
      written = navigator.clipboard.writeText(text);
    } catch (error) {
      // A page without the clipboard, as one outside a secure context is.
      written = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    written.then(
      () => setOutcome("copied"),
      () => setOutcome("failed"),
    );
  }

  return (
    <Button size="sm" onClick={copy}>
      {outcome === "copied" ? "已复制" : outcome === "failed" ? "复制失败" : "复制"}
    </Button>
  );
}

/**
 * The creation card (session-workspace::US-001/AC-05, AC-06): the owner chooses a folder, in the list of the known
 * projects or in the macOS folder picker, sees the project it belongs to, confirms or types the dispatcher's name, and
 * starts it there. In an empty workspace it is the only way on, so it has no Cancel.
 */
function CreateCard({
  sessions,
  sizeRef,
  onCancel,
  onStarted,
}: {
  sessions: readonly Session[];
  sizeRef: RefObject<TerminalSize>;
  onCancel: (() => void) | undefined;
  onStarted: (id: string) => Promise<void>;
}) {
  // The chosen folder, its project and the sidebar's projects it was placed among.
  const [folder, setFolder] = useState<{ path: string; project: Project; listedProjects: string } | null>(null);
  // How many times a folder was chosen, so that each choice offers its name selected.
  const [chosen, setChosen] = useState(0);
  const [name, setName] = useState("");
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  // The known projects, read each time the card opens (session-workspace::US-001/AC-10); none until they are read.
  const [known, setKnown] = useState<KnownProject[]>([]);
  // What the owner typed in the search box, and the row Return chooses (session-workspace::US-001/AC-12).
  const [typed, setTyped] = useState("");
  const [highlight, setHighlight] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const rowsElement = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const listId = useId();
  // The names of the project's dispatchers, running or offline; a worker's slot name is not a dispatcher name
  // (session-workspace::US-001/AC-03).
  const taken = (project: Project) =>
    sessions
      .filter((session) => session.kind === "dispatcher" && session.projectKey === project.key)
      .map((session) => session.name);
  const checked = folder ? checkName(name, folder.project.name, taken(folder.project)) : checkName(name, "", []);
  // The sidebar's projects, which decide the project a folder is placed in (session-workspace::REQ-001/AC-03).
  const listedProjects = [...new Set(sessions.map((session) => `${session.projectKey}\t${session.project}`))].sort().join("\n");

  // A chosen folder offers its prefilled name selected, to confirm with Return or type over.
  useEffect(() => {
    nameField.current?.focus();
    nameField.current?.select();
  }, [chosen]);

  useEffect(() => {
    let current = true;
    knownProjects().then(
      (projects) => {
        if (current) setKnown(projects);
      },
      (error: unknown) => console.error("Reading the known projects failed:", error),
    );
    return () => {
      current = false;
    };
  }, []);

  // The search box has the focus when the card opens with a list, unless a folder was chosen before the list came.
  const listed = known.length > 0;
  useEffect(() => {
    if (listed && nameField.current === null) searchField.current?.focus();
  }, [listed]);

  const rows = matching(known, typed);
  const active = Math.min(highlight, rows.length - 1);
  // The highlighted row stays in view as the arrow keys move it.
  useEffect(() => {
    rowsElement.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Once the sidebar's projects change, the chosen folder may go elsewhere at Start: a project it joined has left, or the
  // one it was numbered for. The card shows where it would go now, and keeps what it shows when that cannot be found.
  useEffect(() => {
    if (!folder || folder.listedProjects === listedProjects) return;
    const { path } = folder;
    let current = true;
    resolveFolder(path).then(
      (project) => {
        if (current) setFolder((shown) => (shown?.path === path ? { path, project, listedProjects } : shown));
      },
      (error: unknown) => console.error("Placing the chosen folder again failed:", error),
    );
    return () => {
      current = false;
    };
  }, [folder, listedProjects]);

  async function chooseInPicker() {
    const path = await chooseFolder();
    if (path !== null) await choose(path);
  }

  async function choose(path: string) {
    setFailure(null);
    const project = await resolveFolder(path);
    setName(prefilledName(taken(project)));
    setFolder({ path, project, listedProjects });
    setChosen((count) => count + 1);
  }

  function changeSearch(text: string) {
    setTyped(text);
    setHighlight(0);
    rowsElement.current?.parentElement?.scrollTo({ top: 0 });
  }

  function searchOnKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight(moved(active, rows.length, event.key));
    } else if (isReturn(event)) {
      event.preventDefault();
      if (rows[active]) void choose(rows[active].path);
    }
  }

  async function start() {
    if (!folder || checked.name === undefined || starting) return;
    setStarting(true);
    setFailure(null);
    try {
      const id = await startDispatcher(folder.path, checked.name, sizeRef.current);
      await onStarted(id);
    } catch (error) {
      setFailure(String(error));
      setStarting(false);
    }
  }

  function startOnReturn(event: KeyboardEvent<HTMLInputElement>) {
    if (isReturn(event)) void start();
  }

  return (
    <section className="swdesk-create" aria-label="新建主会话">
      <Card className="swdesk-card">
        <div>
          <h2 className="swdesk-cardtitle">新建主会话</h2>
          <p className="swdesk-cardhint">在所选文件夹启动一个 dispatcher，它会为任务开启自己的 worker。</p>
        </div>
        <div className="swdesk-field">
          {listed ? (
            <>
              <span className="swdesk-label" id={labelId}>
                项目
              </span>
              <SearchBox
                ref={searchField}
                value={typed}
                onValueChange={changeSearch}
                onKeyDown={searchOnKey}
                placeholder="搜索项目名或路径…"
                aria-labelledby={labelId}
                aria-controls={rows.length > 0 ? listId : undefined}
                aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="swdesk-known">
                {rows.length === 0 ? (
                  <p className="swdesk-help swdesk-knownnone">没有匹配的项目。</p>
                ) : (
                  <div ref={rowsElement} id={listId} role="listbox" aria-labelledby={labelId}>
                    {rows.map((project, index) => (
                      <KnownRow
                        key={project.path}
                        id={`${listId}-${index}`}
                        project={project}
                        chosen={folder?.path === project.path}
                        highlighted={index === active}
                        onChoose={() => void choose(project.path)}
                      />
                    ))}
                  </div>
                )}
              </div>
              <Button size="sm" className="swdesk-more" onClick={() => void chooseInPicker()}>
                选择其他文件夹…
              </Button>
              {folder && (
                <p className="swdesk-help">
                  <span className="swdesk-wherelabel">文件夹：</span>
                  <code className="swdesk-wherepath">{folder.path}</code>
                </p>
              )}
            </>
          ) : (
            <>
              <span className="swdesk-label">文件夹</span>
              <div className="swdesk-pick">
                <span className="swdesk-path" data-empty={String(!folder)}>
                  {folder ? folder.path : "尚未选择文件夹"}
                </span>
                <Button size="sm" onClick={() => void chooseInPicker()}>
                  {folder ? "更换…" : "选择…"}
                </Button>
              </div>
            </>
          )}
          {folder && (
            <p className="swdesk-help">
              项目：<b>{folder.project.name}</b> · {projectKind(folder.project)}
            </p>
          )}
        </div>
        {folder && (
          <TextField
            ref={nameField}
            label="名称"
            value={name}
            onValueChange={setName}
            onKeyDown={startOnReturn}
            error={checked.refusal}
            autoComplete="off"
            spellCheck={false}
            monospace
          />
        )}
        {failure && <p className="swdesk-error">{failure}</p>}
        <div className="swdesk-actions">
          {onCancel && <Button onClick={onCancel}>取消</Button>}
          <Button
            variant="primary"
            disabled={!folder || checked.name === undefined || starting}
            onClick={() => void start()}
          >
            启动
          </Button>
        </div>
      </Card>
    </section>
  );
}

/** A known project's row (session-workspace::US-001/AC-09): its name, the tools that list it, its path and a check mark. */
function KnownRow({
  id,
  project,
  chosen,
  highlighted,
  onChoose,
}: {
  id: string;
  project: KnownProject;
  chosen: boolean;
  highlighted: boolean;
  onChoose: () => void;
}) {
  // The search box keeps the keyboard focus and chooses the highlighted row with Return; a click is the pointer's way.
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      data-active={highlighted}
      className="swdesk-knownrow"
      onClick={onChoose}
    >
      <div className="swdesk-knownline">
        <b className="swdesk-knownname">{project.name}</b>
        <span className="swdesk-chips">
          {project.sources.map((source) => (
            <span key={source} className="swdesk-chip">
              {sourceLabels[source]}
            </span>
          ))}
        </span>
      </div>
      <span className="swdesk-knownpath" title={project.path}>
        {project.display}
      </span>
      {chosen && (
        <span className="swdesk-knowncheck">
          <CheckIcon size={14} />
        </span>
      )}
    </div>
  );
}

/**
 * Whether `event` is a Return of the owner's own. The Return that commits an input method's text belongs to the input
 * method: Chromium marks it as composing, and WebKit, the window's engine on macOS, sends it after the composition has
 * ended, marked only by key code 229, in versions without the fix for its bug 165004.
 */
function isReturn(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

/**
 * The worker settings card (worker-settings::US-004): the default model, effort and permission mode for new
 * worker sessions, as the worker settings file holds them when the card opens. **Cancel**
 * leaves it, dropping the changes not saved, and a save that succeeds leaves it as **Cancel** does
 * (worker-settings::US-004/AC-06). The model is chosen from the model choices (worker-settings::US-004/AC-09); the
 * gateway's models are requested each time the card opens, and added when they arrive (worker-settings::US-004/AC-10).
 */
function SettingsCard({ onLeave }: { onLeave: () => void }) {
  // What the file holds, as read when the card opened; undefined until it is read.
  const [file, setFile] = useState<SettingsFile>();
  // Claude Code's model settings, as read when the card opened; undefined until they are read.
  const [modelSource, setModelSource] = useState<ModelSettings>();
  const [gateway, setGateway] = useState<GatewayModel[]>([]);
  const [gatewayState, setGatewayState] = useState<GatewayState>({ kind: "none" });
  // The values the card shows.
  const [values, setValues] = useState<WorkerSettings>(defaultWorkerSettings);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const modelField = useRef<HTMLDivElement>(null);
  const modelLabel = useId();
  const effortLabel = useId();
  const modeLabel = useId();

  useEffect(() => {
    let current = true;
    const deadline = performance.now() + GATEWAY_BUDGET_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let helperRunning = false;
    let sourceReady = false;
    let requested = false;
    const timedOut = () => {
      let failure: GatewayFailure = { kind: "timeout" };
      if (!requested) failure = { kind: "connect", text: "读取登录环境超时" };
      else if (helperRunning) failure = { kind: "helper", text: "3 秒内没有结束" };
      setGatewayState({ kind: "failed", failure });
    };
    workerSettings().then(
      (read) => {
        if (!current) return;
        setFile(read);
        setValues(read.state === "usable" ? read.values : defaultWorkerSettings);
      },
      (error: unknown) => console.error("Reading the worker settings failed:", error),
    );
    void modelSettings((source) => {
      if (!current || sourceReady) return;
      setModelSource(source);
      if (source.gateway && !source.replaceBuiltInOptions) {
        timer = setTimeout(timedOut, Math.max(0, deadline - performance.now()));
      }
    })
      .catch((error: unknown) => {
        console.error("Reading the model settings failed:", error);
        return { source: noModelSettings, request: null };
      })
      .then(({ source, request }) => {
        if (!current) {
          return request?.close();
        }
        sourceReady = true;
        clearTimeout(timer);
        setModelSource(source);
        if (!request) {
          setGatewayState({ kind: "none" });
          return;
        }
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) {
          timedOut();
          return request.close();
        }
        requested = true;
        setGatewayState({ kind: "loading" });
        let expired = false;
        timer = setTimeout(() => {
          expired = true;
          timedOut();
        }, remaining);
        const canApply = () => {
          if (!current || expired) return false;
          clearTimeout(timer);
          if (performance.now() < deadline) return true;
          timedOut();
          return false;
        };
        gatewayModels(request, remaining, (running) => { helperRunning = running; }).then(
          (models) => {
            if (!canApply()) return;
            setGateway(models);
            setGatewayState({ kind: "loaded" });
          },
          (failed: unknown) => {
            if (canApply()) setGatewayState({ kind: "failed", failure: asGatewayFailure(failed) });
          },
        );
      }).catch((error: unknown) => console.error("Releasing the model request failed:", error));
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, []);

  // Whether the card is still shown: a save that ends after the owner left it must not leave the card opened since.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const loaded = file !== undefined && modelSource !== undefined;
  useEffect(() => {
    if (loaded) modelField.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
  }, [loaded]);

  const initialModel = file?.state === "usable" ? file.values.model : defaultWorkerSettings.model;
  const { groups, gatewayOffered } = modelChoices(initialModel, modelSource ?? noModelSettings, gateway, values.model);
  const note = gatewayNote(gatewayState, gatewayOffered);
  const canSave = loaded && !saving && worthSaving(file, values);

  // A change removes the message of a save that failed (worker-settings::US-004/AC-08).
  function change(next: Partial<WorkerSettings>) {
    setValues((was) => ({ ...was, ...next }));
    setFailure(null);
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      await saveWorkerSettings(values);
    } catch (error) {
      setFailure(saveFailureText(String(error)));
      setSaving(false);
      return;
    }
    if (shown.current) onLeave();
  }

  return (
    <section className="swdesk-create" aria-label="工作者设置">
      {loaded && (
        <Card className="swdesk-card">
          <div>
            <h2 className="swdesk-cardtitle">工作者设置</h2>
            <p className="swdesk-cardhint">
              这里设置的是新 worker 的默认值。App 里和终端窗口里的主会话都适用；已在运行的
              worker 不受影响。
            </p>
            {file.state === "missing" && <p className="swdesk-help">还没有保存过设置，下面是默认值。</p>}
          </div>
          {file.state === "unusable" && (
            <Alert aria-label="工作者设置文件无法使用" messages={[{ id: "unusable", text: unusableText(file.problem) }]} />
          )}
          <div className="swdesk-setting" ref={modelField}>
            <span className="swdesk-label" id={modelLabel}>
              模型
            </span>
            <Select
              aria-labelledby={modelLabel}
              groups={groups.map((group) => ({
                heading: group.heading,
                options: group.options.map((choice) => ({ value: choice.value, label: <ModelChoice choice={choice} /> })),
              }))}
              value={values.model}
              onValueChange={(model) => change({ model })}
            />
            {note && <p className="swdesk-help">{note}</p>}
          </div>
          <div className="swdesk-setting">
            <span className="swdesk-label" id={effortLabel}>
              强度
            </span>
            <SegmentedControl
              aria-labelledby={effortLabel}
              options={efforts}
              value={values.effort}
              onValueChange={(effort) => change({ effort })}
            />
            <p className="swdesk-help">自动：不指定强度，worker 用你在 Claude Code 里设定的。</p>
          </div>
          <div className="swdesk-setting">
            <span className="swdesk-label" id={modeLabel}>
              权限模式
            </span>
            <Select
              aria-labelledby={modeLabel}
              options={permissionModes}
              value={values.permissionMode}
              onValueChange={(permissionMode) => change({ permissionMode })}
            />
            <p className="swdesk-help">
              {permissionModes.find((mode) => mode.value === values.permissionMode)?.description}
            </p>
          </div>
          {failure && <p className="swdesk-error">{failure}</p>}
          <div className="swdesk-actions">
            <Button onClick={onLeave}>取消</Button>
            <Button variant="primary" disabled={!canSave} onClick={() => void save()}>
              保存
            </Button>
          </div>
        </Card>
      )}
    </section>
  );
}

/** How long after the card opened its request for the gateway's models is given up (worker-settings::US-004/AC-10). */
const GATEWAY_BUDGET_MS = 3000;

/** The model settings before they are read, or when they cannot be: none, and no gateway. */
const noModelSettings: ModelSettings = { families: {}, pickerRows: [], replaceBuiltInOptions: false, gateway: false };

/** The failure the Rust side rejected with; any other rejection is a failure to reach the gateway. */
function asGatewayFailure(rejection: unknown): GatewayFailure {
  if (typeof rejection === "object" && rejection !== null && "kind" in rejection) return rejection as GatewayFailure;
  return { kind: "connect", text: String(rejection) };
}

/**
 * A model choice: its label, and its value in grey. Each stays on one line, cut with …, and shows its full text on
 * hover when it is cut (worker-settings.md, the failure-mode row for a model wider than the drop-down).
 */
function ModelChoice({ choice }: { choice: Choice }) {
  const full = choice.detail === undefined ? choice.label : `${choice.label} ${choice.detail}`;
  return (
    <span
      className="swdesk-choice"
      onPointerEnter={(event) => {
        const row = event.currentTarget;
        const cut = [...row.children].some((part) => part.scrollWidth > part.clientWidth);
        if (cut) row.title = full;
        else row.removeAttribute("title");
      }}
    >
      <span className="swdesk-choice-label">{choice.label}</span>
      {choice.detail !== undefined && <span className="swdesk-choice-detail">{choice.detail}</span>}
    </span>
  );
}
