import { Alert, Button, Card, SearchBox, SegmentedControl, Select, TextField } from "@aloong-planet/ui";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  checkTools,
  chooseFolder,
  gatewayModels,
  modelSettings,
  knownProjects,
  onRestoreProgress,
  resolveFolder,
  restore,
  hibernationSettings,
  saveSettings,
  startDispatcher,
  startStandalone,
  workerSettings,
  workspaceSnapshot,
  type GatewayFailure,
  type GatewayModel,
  type HibernationFile,
  type HibernationHours,
  type ModelSettings,
  type KnownProject,
  type Project,
  type RestoreLeft,
  type RestoreScope,
  type SaveFailure,
  type Session,
  type SettingsFile,
  type Snapshot,
  type TerminalSize,
  type Tool,
  type ToolState,
  type WorkerSettings,
} from "./backend.ts";
import { checkName, prefilledName, type StartKind, type TakenName } from "./dispatcherName.ts";
import { Part, shared, testThrow, useTestThrow } from "./fault.tsx";
import { TaskBoard } from "./TaskBoard.tsx";
import {
  BoardIcon,
  CheckIcon,
  CloseIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  FolderIcon,
  LoaderIcon,
  MessageSquareIcon,
  NetworkIcon,
  PlusIcon,
  RestoreIcon,
  SearchIcon,
  SettingsIcon,
  WorkspaceIcon,
} from "./icons.tsx";
import { matching, moved, sourceLabels } from "./knownProjects.ts";
import { gatewayNote, modelChoices, type Choice, type GatewayState } from "./modelChoices.ts";
import { failureText, hibernationReason, missingToolsReason, offlineLabels, offlineReason } from "./offline.ts";
import {
  covers,
  noRestores,
  onlyOf,
  restoreLabel,
  restoreShown,
  restoreState,
  rowScope,
  sameScope,
  setsOutFor,
  startScope,
  viewScope,
  type Restores,
} from "./restoring.ts";
import { ancestorsOf, sidebarProjects, selectionOf, sessionKey, shownState, stateLabels, workspaceCounts, type ShownState } from "./sidebar.ts";
import { TerminalView } from "./TerminalView.tsx";
import {
  defaultWorkerSettings,
  efforts,
  hibernationChoices,
  hibernationUnusableText,
  permissionModes,
  saveFailureText,
  shownHours,
  unusableText,
  worthSaving,
} from "./workerSettings.ts";

/** How often the window asks for the workspace's sessions and their states. */
const REFRESH_MS = 2000;

/** Whether a session of `kind` needs `tool`: a standalone session needs no Node (session-workspace-creation::US-006/AC-05). */
function needs(kind: StartKind, tool: Tool): boolean {
  return kind === "dispatcher" || tool !== "node";
}

/**
 * The tools that restoring a session of `kind` needs and that are missing (session-workspace-creation::US-001/AC-08), as the
 * creation card names them: Claude Code, and for a dispatcher or a worker Node.
 */
function missingForRestore(tools: readonly ToolState[], kind: Session["kind"]): string[] {
  const needed = (tool: Tool) => tool === "claude" || (tool === "node" && kind !== "standalone");
  return tools.filter((tool) => needed(tool.tool) && !tool.found).map((tool) => toolNames[tool.tool]);
}

/**
 * Whether a restore would bring back `session` with the tools that are found (session-workspace::US-003/AC-09); a
 * hibernated session is none (session-workspace-idle-stop::REQ-002/AC-01).
 */
function wouldRestore(session: Session, tools: readonly ToolState[] | undefined): boolean {
  return session.hibernated === null && session.offline?.code === "restorable" && canRestore(session, tools);
}

/** Whether the tools that restoring `session` needs are found. */
function canRestore(session: Session, tools: readonly ToolState[] | undefined): boolean {
  return tools !== undefined && missingForRestore(tools, session.kind).length === 0;
}

/** A session a restore left offline, with whether that restore was its 启动 (session-workspace-idle-stop::US-005/AC-01). */
type Left = RestoreLeft & { started: boolean };

// What the window draws, and what it computes for one part, is drawn and computed within that part; the rest is
// contained by the window's own box (session-workspace-part-failures::REQ-005).
export function App() {
  useTestThrow("window");
  // Undefined until the first check of the tools answers (session-workspace-creation::US-001/AC-02).
  const [tools, setTools] = useState<ToolState[]>();
  // Undefined until the first snapshot arrives, so that a workspace with sessions never flashes the creation card.
  const [snapshot, setSnapshot] = useState<Snapshot>();
  // The restore that runs and those that wait (session-workspace::US-003/AC-11); whether a call to restore is under way,
  // which the state shows only once it is drawn again.
  const [restores, setRestores] = useState<Restores>(noRestores);
  const restoreRuns = useRef(false);
  // The sessions restores left offline, each with its label until a later restore covers it (session-workspace::US-003/AC-07).
  const [left, setLeft] = useState<ReadonlyMap<string, Left>>(new Map());
  const [selected, setSelected] = useState<string | null>(null);
  // What the session shown last is known by, so that the selection follows it when its id changes.
  const [shownKey, setShownKey] = useState<string | undefined>(undefined);
  // Whether the owner opened the creation card over the selected session.
  const [creating, setCreating] = useState(false);
  // The kind the creation card starts (session-workspace-creation::US-006/AC-03), and the folder a project's menu opened the
  // card for, until the card has taken it; the count tells one opening from the next.
  const [kind, setKind] = useState<StartKind>("dispatcher");
  const [seed, setSeed] = useState<{ path: string | null; serial: number }>({ path: null, serial: 0 });
  // The project whose band's menu is open, and the button it opened from (session-workspace-creation::US-006/AC-02).
  const [menu, setMenu] = useState<{ key: string; name: string; anchor: HTMLElement } | null>(null);
  // The rail destination is independent of the workspace selection and its creation draft.
  const [destination, setDestination] = useState<"workspace" | "settings">("workspace");
  const settingsOpen = destination === "settings";
  // The dispatcher whose task board the drawer shows, by what it is known by, so that the drawer stays while the
  // dispatcher's id changes; null while the drawer is closed (session-workspace-task-board::US-005/AC-01).
  const [board, setBoard] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const sizeRef = useRef<TerminalSize>({ cols: 80, rows: 24 });

  // A session can be started once every tool its kind needs is found (session-workspace-creation::US-001/AC-08,
  // session-workspace-creation::US-006/AC-05).
  const ready = tools?.every((tool) => tool.found || !needs(kind, tool.tool)) ?? false;
  // The sessions running are listed and shown while tmux is found, whatever else is missing; without Claude Code they
  // have no state (session-workspace-creation::US-001/AC-08).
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

  // The running restore's progress names the sessions it has still to finish with; the sessions it has brought back are
  // listed at once.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let stopped = false;
    onRestoreProgress((got) => {
      setRestores((was) => (was.running ? { ...was, running: { ...was.running, pending: got.pending } } : was));
      void refresh();
    }).then(
      (unlisten) => (stopped ? unlisten() : (stop = unlisten)),
      (error: unknown) => console.error("Listening to restores failed:", error),
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }, [refresh]);

  /**
   * Starts the restore of `scope` (session-workspace::US-003/AC-11), which sets out from the sessions it covers as they are
   * now; until its progress says otherwise, those it would bring back are the ones it has still to finish with.
   */
  function startRestore(scope: RestoreScope) {
    if (restoreRuns.current) return;
    restoreRuns.current = true;
    const listed = snapshot?.sessions ?? [];
    const covered = new Set(listed.filter((session) => covers(scope, session, listed)).map((session) => session.id));
    const pending = setsOutFor(scope, listed, (session) => wouldRestore(session, tools));
    setRestores((was) => ({ running: { scope, pending }, waiting: was.waiting.filter((each) => !sameScope(each, scope)) }));
    // It takes away the labels earlier restores gave the sessions it covers (session-workspace::US-003/AC-07).
    setLeft((was) => new Map([...was].filter(([id]) => !covered.has(id))));
    restore(scope)
      .then(
        (result) =>
          setLeft((was) => new Map([...was, ...result.left.map((each) => [each.id, { ...each, started: scope.kind === "start" }] as const)])),
        (error: unknown) => console.error("Restoring failed:", error),
      )
      .finally(() => {
        restoreRuns.current = false;
        setRestores((was) => ({ ...was, running: null }));
        void refresh();
      });
  }

  // Once none runs, the restore that has waited longest starts.
  const startWaiting = useEffectEvent(() => {
    const next = restores.waiting[0];
    if (restores.running === null && next) startRestore(next);
  });
  useEffect(() => startWaiting(), [restores]);

  /**
   * What a restore button does (session-workspace::US-003/AC-11): it starts the restore while none runs or waits, puts it
   * in the queue while one does, and takes a waiting restore off the queue; a running one cannot be chosen.
   */
  function chooseRestore(scope: RestoreScope) {
    switch (restoreState(scope, restores)) {
      case "running":
        return;
      case "waiting":
        setRestores((was) => ({ ...was, waiting: was.waiting.filter((each) => !sameScope(each, scope)) }));
        return;
      case null:
        if (restores.running === null && restores.waiting.length === 0) startRestore(scope);
        else setRestores((was) => ({ ...was, waiting: [...was.waiting, scope] }));
    }
  }

  // Escape closes the task-board drawer (session-workspace-task-board::US-005/AC-01).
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

  // In an empty workspace the creation card opens implicitly. Keep that draft open while settings shows
  // even if a session appears before the owner returns.
  function visitSettings() {
    if (destination === "workspace" && tools && (!listable || snapshot?.sessions.length === 0)) setCreating(true);
    setDestination("settings");
  }
  // Each destination is a part of its own (session-workspace-part-failures::REQ-005), keyed so that leaving it and returning draws it
  // anew (session-workspace-part-failures::REQ-005/AC-03).
  const settings = (
    <Part key="settings" name="settings">
      {() => <SettingsCard onLeave={() => setDestination("workspace")} />}
    </Part>
  );
  // The rail's buttons close the task-board drawer and then act as without it (session-workspace-task-board::US-005/AC-01).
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
  const projectOrder = snapshot?.projects ?? [];
  // The time of this drawing, in seconds; the window is drawn again at each refresh, so a session's starting seconds end
  // within one refresh of their end (session-workspace::US-002/AC-02).
  const now = Date.now() / 1000;
  const stateOf = (session: Session) => (statesKnown ? shownState(session, now) : null);
  const restorable = (session: Session) => wouldRestore(session, tools);
  // An offline session's label and reason (session-workspace::US-002/AC-02, session-workspace::US-003/AC-07, AC-09): while a
  // restore runs or waits to bring it back, and after a restore that left it offline.
  const offlineOf = (session: Session) => {
    if (!session.offline) return null;
    const start = startScope(session);
    if (session.hibernated && start) {
      // Hibernated, it shows only its own 启动's labels and result (session-workspace-idle-stop::US-002/AC-01, US-005/AC-01),
      // also while a project's or pool's restore brings a dispatcher back before its worker (REQ-002/AC-02); while a tool
      // starting it needs is missing, that tool's reason (US-002/AC-02).
      const now = restoreLabel(session, sessions, onlyOf(start, restores), restorable);
      const after = left.get(session.id)?.started ? left.get(session.id) : undefined;
      const missing = missingForRestore(tools, session.kind);
      return {
        label: offlineLabels[now ?? after?.label ?? "hibernated"],
        reason:
          missing.length > 0
            ? missingToolsReason(missing)
            : after?.failure
              ? failureText(after.failure)
              : hibernationReason(session.kind, session.hibernated.afterHours),
      };
    }
    if (session.hibernated) return { label: offlineLabels.hibernated, reason: hibernationReason(session.kind, session.hibernated.afterHours) };
    const now = restoreLabel(session, sessions, restores, restorable);
    const after = left.get(session.id);
    const missing = missingForRestore(tools, session.kind);
    const reason =
      missing.length > 0
        ? missingToolsReason(missing)
        : after?.failure
          ? failureText(after.failure)
          : offlineReason(session.offline);
    return { label: offlineLabels[now ?? after?.label ?? "offline"], reason };
  };
  // The restore button of a project's band or a session's row, and of an offline session's view, while it is shown
  // (session-workspace::US-003/AC-10).
  const restoreOf = (scope: RestoreScope | null) =>
    scope && restoreShown(scope, sessions, restores, restorable)
      ? { state: restoreState(scope, restores), onChoose: () => chooseRestore(scope) }
      : null;
  // The button of an offline session's view: 启动 for a hibernated dispatcher or standalone session while the tools it needs
  // are found, and while its 启动 runs or waits (session-workspace-idle-stop::US-005/AC-01); none for a hibernated worker
  // (US-005/AC-02); otherwise its row's or its pool's restore.
  const viewRestoreOf = (session: Session) => {
    const start = startScope(session);
    const starting = start !== null && restoreState(start, restores) !== null;
    if (session.hibernated === null && !starting) {
      return { restore: restoreOf(viewScope(session, sessions)), name: session.kind === "standalone" ? "恢复会话" : "恢复会话池" };
    }
    const shown = start !== null && (starting || canRestore(session, tools));
    return { restore: shown ? { state: restoreState(start, restores), onChoose: () => chooseRestore(start) } : null, name: "启动" };
  };

  // The selection, which the sidebar, the session and the creation card need: an error in it is thrown within each of
  // them, and the rail, settings and the task board are drawn (session-workspace-part-failures::REQ-005).
  const selection = shared(() => {
    testThrow?.("selection");
    return selectionOf(sessions, projectOrder, selected, shownKey);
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
  // (session-workspace-creation::US-001/AC-05, session-workspace-task-board::US-005/AC-01).
  const choose = (session: Session) => {
    setSelected(session.id);
    setBoard(null);
    setCreating(false);
    if (settingsOpen) setDestination("workspace");
  };
  // Opens the creation card with `kind` chosen, in place of settings and the task-board drawer, for the folder `path`
  // when a project's menu opens it (session-workspace-creation::US-006/AC-02).
  const openCard = (kind: StartKind, path: string | null) => {
    setBoard(null);
    setKind(kind);
    setSeed((was) => ({ path, serial: was.serial + 1 }));
    setCreating(true);
    setDestination("workspace");
  };
  const sidebar = () => {
    const { active } = selection.get();
    testThrow?.("sidebar projects");
    const projects = sidebarProjects(sessions, projectOrder);
    const counts = workspaceCounts(sessions, now);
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
              aria-label="新建会话池"
              title="新建会话池"
              aria-expanded={showCard}
              onClick={() => openCard("dispatcher", null)}
            >
              <PlusIcon size={14} />
            </Button>
          </div>
          {/* Without tmux nothing is listed, and nothing is counted (session-workspace-creation::US-001/AC-08). */}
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
              <span>新建的会话会按项目列在这里。</span>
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
                  <RestoreButton
                    restore={restoreOf({ kind: "project", key: project.key })}
                    name="恢复项目"
                    path={project.name}
                    band
                  />
                  {/* The band's create button opens its menu and does not collapse the project
                      (session-workspace-creation::US-006/AC-02). */}
                  <button
                    type="button"
                    className="swdesk-projectadd"
                    aria-label={`在 ${project.name} 新建会话`}
                    title="新建会话"
                    aria-haspopup="menu"
                    aria-expanded={menu?.key === project.key}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const anchor = event.currentTarget;
                      setMenu((was) => (was?.key === project.key ? null : { key: project.key, name: project.name, anchor }));
                    }}
                  >
                    <PlusIcon size={14} />
                  </button>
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
                      restore={restoreOf(rowScope(session))}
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
                {/* The project's standalone sessions, each at a dispatcher's level (session-workspace::US-006/AC-06). */}
                {project.sessions.map((session) => (
                  <div key={session.id} className="swdesk-branch">
                    <SessionRow
                      ancestors={ancestorsOf(session, sessions)}
                      session={session}
                      state={stateOf(session)}
                      offline={offlineOf(session)}
                      selected={sessionShown && session.id === active?.id}
                      onSelect={() => choose(session)}
                      restore={restoreOf(rowScope(session))}
                    />
                  </div>
                ))}
              </details>
            ))
          )}
        </div>
        {menu && projects.some((project) => project.key === menu.key) && (
          <CreateMenu
            anchor={menu.anchor}
            label={`在 ${menu.name} 新建会话`}
            onChoose={(kind) => {
              setMenu(null);
              openCard(kind, menu.key);
            }}
            onClose={(refocus) => {
              if (refocus) menu.anchor.focus();
              setMenu(null);
            }}
          />
        )}
      </>
    );
  };

  const stateLabelOf = (session: Session) => {
    const state = stateOf(session);
    return offlineOf(session)?.label ?? (state ? stateLabels[state] : null);
  };
  // The session's part is drawn anew when the owner selects a session it does not show yet, known by what was shown,
  // which stays while the selection fails (session-workspace-part-failures::REQ-005/AC-07).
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
            />
            {active.offline ? (
              <OfflineView offline={offlineOf(active)!} {...viewRestoreOf(active)} />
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
  // (session-workspace-part-failures::REQ-005/AC-03).
  const draft = cardOpen ? (
    <div hidden={!showCard} style={showCard ? { display: "contents" } : undefined}>
      <Part name="creation card" resetKey={showCard}>
        {() => {
          // The card can be left for the selected session, while there is one.
          const cancel = selection.get().active ? () => setCreating(false) : undefined;
          // While a tool is missing the card shows the tools in place of folder and name (session-workspace-creation::US-001/AC-02).
          return (
            <Draft
              ready={ready}
              tools={tools}
              onRecheck={recheck}
              kind={kind}
              onKind={setKind}
              seed={seed}
              onSeedTaken={() => setSeed((was) => ({ ...was, path: null }))}
              sessions={sessions}
              sizeRef={sizeRef}
              onCancel={cancel}
              onStarted={async (id) => {
                await refresh();
                setSelected(id);
                setCreating(false);
              }}
            />
          );
        }}
      </Part>
    </div>
  ) : null;
  // The task-board drawer (session-workspace-task-board::US-005/AC-01), drawn while a listed dispatcher is the one it shows. Its
  // close button is outside the board's part, so that a board that failed can be closed, and the part is drawn anew
  // when the drawer is opened again or changed to another dispatcher's board (session-workspace-part-failures::REQ-005/AC-07).
  const boardOf = board === null ? undefined : sessions.find((s) => s.kind === "dispatcher" && sessionKey(s, sessions) === board);
  const drawer = boardOf ? (
    <aside className="swdesk-drawer" role="dialog" aria-label={`${boardOf.project} / ${boardOf.name} · 任务板`}>
      <Button variant="ghost" size="icon-sm" className="swdesk-drawerclose" aria-label="关闭任务板" title="关闭任务板" onClick={closeBoard}>
        <CloseIcon size={14} />
      </Button>
      <Part key={board} name="task board">
        {() => (
          <TaskBoard key={JSON.stringify([boardOf.folder, boardOf.project, boardOf.name])} dispatcher={boardOf}
            workers={sessions.filter((s) => s.dispatcherId === boardOf.id)} state={boardOf.offline ? "offline" : stateOf(boardOf)}
            stateLabel={stateLabelOf(boardOf)} workerState={(worker) => (worker.offline ? "offline" : stateOf(worker))}
            workerStateLabel={stateLabelOf} />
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
            (session-workspace-task-board::US-005/AC-01). */}
        <div className="swdesk-under" inert={drawer !== null}>
          {detail}
        </div>
        {drawer}
      </main>
    </div>
  );
}

/** A worker's dot, or while it is starting a turning loader in the dot's place (session-workspace::US-002/AC-02). */
function StateDot({ state }: { state: ShownState | "offline" }) {
  return state === "starting" ? (
    <span className="swdesk-starting" aria-hidden="true">
      <LoaderIcon size={10} />
    </span>
  ) : (
    <span className="swdesk-dot" data-s={state} />
  );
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
  restore = null,
  board,
}: {
  /** The project, and for a worker its dispatcher's name. */
  ancestors: string[];
  session: Session;
  /** The state the row shows, or null while none is known. */
  state: ShownState | null;
  /** How the row shows an offline session; null while it runs. */
  offline: Offline | null;
  selected: boolean;
  onSelect: () => void;
  /** The row's restore button, while it is shown (session-workspace::US-003/AC-10). */
  restore?: Restore | null;
  /** A dispatcher's task-board button (session-workspace-task-board::US-005/AC-01): whether the drawer shows its board, and what the button does. */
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
      {/* A dispatcher and a standalone session have their icons, grey without a state, and a turning loader in their
          place while starting. A worker has its state's dot; without a state the dot's column stays, so that the names
          line up with those of rows that have one. */}
      {session.kind !== "worker" ? (
        <span className="swdesk-rowicon" data-s={shown ?? undefined} aria-hidden="true">
          {shown === "starting" ? (
            <LoaderIcon size={14} />
          ) : session.kind === "dispatcher" ? (
            <NetworkIcon size={14} />
          ) : (
            <MessageSquareIcon size={14} />
          )}
        </span>
      ) : shown ? (
        <StateDot state={shown} />
      ) : (
        <span aria-hidden="true" />
      )}
      <strong>{session.name}</strong>
      {/* A worker's task name; a dispatcher's latest prompt is in the detail header and the row's tooltip alone. */}
      {session.kind === "worker" && <small>{session.title}</small>}
      {shown && label && (
        <span className="swdesk-pill" data-s={shown}>
          {label}
        </span>
      )}
    </button>
  );
  // A worker's row has neither button. A standalone session's row is laid out on a dispatcher's line, without the
  // task-board button (session-workspace::US-006/AC-06).
  if (session.kind === "worker") return row;
  // The buttons are the row's siblings on the row's own line, between the name and the state's label: a button cannot
  // hold another.
  const restoreName = session.kind === "dispatcher" ? "恢复会话池" : "恢复会话";
  return (
    <div className="swdesk-rowline">
      {row}
      <RestoreButton restore={restore} name={restoreName} path={path} />
      {board && (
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
      )}
    </div>
  );
}

/** A restore button: what it does and whether its restore runs or waits (session-workspace::US-003/AC-11). */
type Restore = { state: "running" | "waiting" | null; onChoose: () => void };

/**
 * The restore button of a project's band or a session's row (session-workspace::US-003/AC-10, AC-11), named `name`, for
 * the project or session at `path`; nothing while `restore` is null. A waiting restore's button takes it off the queue;
 * a running one's cannot be chosen.
 */
function RestoreButton({ restore, name, path, band = false }: { restore: Restore | null; name: string; path: string; band?: boolean }) {
  if (!restore) return null;
  const title = restore.state === "running" ? "正在恢复" : restore.state === "waiting" ? "取消等待" : name;
  const icon =
    restore.state === "running" ? <LoaderIcon size={14} /> : restore.state === "waiting" ? <CloseIcon size={14} /> : <RestoreIcon size={14} />;
  const shared = {
    "aria-label": `${title} · ${path}`,
    title,
    disabled: restore.state === "running",
    "data-restore": restore.state ?? undefined,
  };
  // The band's button does not collapse the project, as its create button does not.
  return band ? (
    <button
      type="button"
      className="swdesk-projectadd swdesk-projectrestore"
      {...shared}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        restore.onChoose();
      }}
    >
      {icon}
    </button>
  ) : (
    <Button variant="ghost" size="icon-sm" className="swdesk-restorebtn" {...shared} onClick={restore.onChoose}>
      {icon}
    </Button>
  );
}

function SessionHeader({
  session,
  ancestors,
  state,
  offline,
}: {
  session: Session;
  ancestors: string[];
  /** The state the header shows, or null while none is known. */
  state: ShownState | null;
  /** How the header shows an offline session; null while it runs. */
  offline: Offline | null;
}) {
  const shown = offline ? "offline" : state;
  // A starting session's header shows no state (session-workspace::US-002/AC-02).
  const label = offline ? offline.label : state ? stateLabels[state] : null;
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
      {shown && label && (
        <span className="swdesk-pill" data-s={shown}>
          <StateDot state={shown} />
          {label}
        </span>
      )}
    </header>
  );
}

/**
 * An offline selection: its label and its reason in place of the terminal; it takes no input (session-workspace::US-002/AC-04).
 * While its row's restore button, or its pool's, is shown, so is a button named `name` below the reason that does what
 * that one does (session-workspace::US-003/AC-10).
 */
function OfflineView({ offline, restore, name }: { offline: Offline; restore: Restore | null; name: string }) {
  return (
    <section className="swdesk-terminal" aria-label="离线会话">
      <div className="swdesk-offline">
        <strong>{offline.label}</strong>
        <span>{offline.reason}</span>
        {restore && (
          <Button
            variant={restore.state === "waiting" ? "default" : "primary"}
            size="sm"
            disabled={restore.state === "running"}
            onClick={restore.onChoose}
          >
            {restore.state === "running" ? "正在恢复…" : restore.state === "waiting" ? "取消等待" : name}
          </Button>
        )}
      </div>
    </section>
  );
}

const projectKinds: Record<Project["kind"], string> = { git: "Git 仓库", plain: "普通文件夹" };

/** What the card says of the project a chosen folder belongs to (session-workspace-creation::US-001/AC-06). */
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

/** What the creation card says of each kind it starts (session-workspace-creation::US-006/AC-03). */
const kinds: Record<StartKind, { create: string; hint: string }> = {
  dispatcher: { create: "会话池", hint: "在所选文件夹启动一个会话池：一个主会话，它会为任务开启自己的 worker。" },
  standalone: { create: "普通会话", hint: "在所选文件夹启动一个 Claude Code 会话，没有 worker，也不加载 App 的插件。" },
};
const kindOptions: readonly { value: StartKind; label: string }[] = [
  { value: "dispatcher", label: kinds.dispatcher.create },
  { value: "standalone", label: kinds.standalone.create },
];

/** The creation card's control 类型, also while the card shows missing tools (session-workspace-creation::US-006/AC-03). */
function KindControl({ kind, onKind }: { kind: StartKind; onKind: (kind: StartKind) => void }) {
  const label = useId();
  return (
    <div className="swdesk-setting">
      <span className="swdesk-label" id={label}>
        类型
      </span>
      <SegmentedControl aria-labelledby={label} options={kindOptions} value={kind} onValueChange={onKind} />
    </div>
  );
}

/** How long after the window was resized a scroll is taken as the resize's own, which moves the menu and does not close it. */
const RESIZE_SCROLL_MS = 200;

/**
 * The menu of a project band's create button (session-workspace-creation::US-006/AC-02): 会话池 and 普通会话, each after its row's
 * icon. It is placed under the button by the button's measured box and outside the band, whose glass would otherwise
 * hold it; it follows the button when the window is resized and closes when the sidebar scrolls, on a press elsewhere,
 * on Tab and on Escape, which returns the focus to the button.
 */
function CreateMenu({
  anchor,
  label,
  onChoose,
  onClose,
}: {
  anchor: HTMLElement;
  label: string;
  onChoose: (kind: StartKind) => void;
  /** Closes the menu; `refocus` when the focus goes back to the button. */
  onClose: (refocus: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const close = useEffectEvent(onClose);

  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const width = list.current?.offsetWidth ?? 0;
      setAt({ left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)), top: box.bottom + 4 });
    };
    place();
    let resized = -Infinity;
    const onResize = () => {
      resized = performance.now();
      place();
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && list.current?.contains(event.target)) return;
      if (performance.now() - resized < RESIZE_SCROLL_MS) place();
      else close(false);
    };
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && (list.current?.contains(event.target) || anchor.contains(event.target))) return;
      close(false);
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onPress, true);
    };
  }, [anchor]);

  // Once the menu is placed, which makes it visible, its first item has the focus.
  const placed = at !== null;
  useEffect(() => {
    if (placed) list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [placed]);

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const focused = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(focused + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (event.key === "Escape") {
      // The menu's own Escape: the task-board drawer under it stays (session-workspace-task-board::US-005/AC-01).
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      onClose(true);
    } else if (event.key === "Tab") {
      onClose(false);
    }
  }

  return (
    <div
      ref={list}
      className="swdesk-menu"
      role="menu"
      aria-label={label}
      style={at ? { left: at.left, top: at.top } : { visibility: "hidden" }}
      onKeyDown={onKey}
    >
      {kindOptions.map(({ value, label }) => (
        <button key={value} type="button" role="menuitem" tabIndex={-1} className="swdesk-menuitem" onClick={() => onChoose(value)}>
          <span className="swdesk-menuicon" aria-hidden="true">
            {value === "dispatcher" ? <NetworkIcon size={14} /> : <MessageSquareIcon size={14} />}
          </span>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * The creation card while a tool the workspace needs is missing (session-workspace-creation::US-001/AC-02): in place of folder
 * and name, each tool the chosen kind needs (session-workspace-creation::US-006/AC-05) with its state and how to install a
 * missing one, and Recheck in place of Start. The app installs nothing.
 */
function ToolsCard({
  kind,
  onKind,
  tools,
  onRecheck,
  onCancel,
}: {
  kind: StartKind;
  onKind: (kind: StartKind) => void;
  tools: readonly ToolState[];
  onRecheck: () => Promise<void>;
  /** Returns to the selected session; absent when no session is listed (session-workspace-creation::US-001/AC-05). */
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
    <section className="swdesk-create" aria-label={`新建${kinds[kind].create}`}>
      <Card className="swdesk-card">
        <div>
          <h2 className="swdesk-cardtitle">启动前需要安装</h2>
          <p className="swdesk-cardhint">新建{kinds[kind].create}需要本机装有下列工具。App 不会替你安装。</p>
        </div>
        <KindControl kind={kind} onKind={onKind} />
        <ul className="swdesk-tools" aria-label="所需工具">
          {tools.filter(({ tool }) => needs(kind, tool)).map(({ tool, found }) => {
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

/** What the owner chose and typed on the creation card, which the card keeps while it shows missing tools. */
type DraftFields = {
  /** The chosen folder, its project and the sidebar's projects it was placed among. */
  folder: { path: string; project: Project; listedProjects: string } | null;
  setFolder: Dispatch<SetStateAction<DraftFields["folder"]>>;
  /** What the owner typed in the name field; null until they type, while the field holds the prefilled name. */
  typedName: string | null;
  setTypedName: (name: string | null) => void;
  /** What the owner typed in the search box (session-workspace-creation::US-001/AC-12). */
  typed: string;
  setTyped: (text: string) => void;
  /** Whether a start is pending, which leaves no second one to choose, and why the last one failed. */
  starting: boolean;
  setStarting: (starting: boolean) => void;
  failure: string | null;
  setFailure: (failure: string | null) => void;
};

/**
 * The creation card in either form: the tools while one the chosen kind needs is missing, else folder and name. It
 * holds the folder, the typed name, the search text and the pending start, so that changing the kind to one that lacks
 * a tool and back keeps them (session-workspace-creation::US-001/AC-05).
 */
function Draft({
  ready,
  tools,
  onRecheck,
  ...card
}: {
  /** Whether every tool the chosen kind needs is found. */
  ready: boolean;
  tools: readonly ToolState[];
  onRecheck: () => Promise<void>;
} & Omit<Parameters<typeof CreateCard>[0], "fields">) {
  const [folder, setFolder] = useState<DraftFields["folder"]>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const fields = { folder, setFolder, typedName, setTypedName, typed, setTyped, starting, setStarting, failure, setFailure };
  return ready ? (
    <CreateCard {...card} fields={fields} />
  ) : (
    <ToolsCard kind={card.kind} onKind={card.onKind} tools={tools} onRecheck={onRecheck} onCancel={card.onCancel} />
  );
}

/**
 * The creation card (session-workspace-creation::US-001/AC-05, AC-06): the owner chooses a folder, in the list of the known
 * projects or in the macOS folder picker, sees the project it belongs to, confirms or types the session's name, and
 * starts a session of the chosen kind there (session-workspace-creation::US-006/AC-03). In an empty workspace it is the only way
 * on, so it has no Cancel.
 */
function CreateCard({
  kind,
  onKind,
  seed,
  onSeedTaken,
  sessions,
  sizeRef,
  onCancel,
  onStarted,
  fields: { folder, setFolder, typedName, setTypedName, typed, setTyped, starting, setStarting, failure, setFailure },
}: {
  kind: StartKind;
  onKind: (kind: StartKind) => void;
  fields: DraftFields;
  /** The folder a project's menu opened the card for, which the card chooses and then takes (session-workspace-creation::US-006/AC-02). */
  seed: { path: string | null; serial: number };
  onSeedTaken: () => void;
  sessions: readonly Session[];
  sizeRef: RefObject<TerminalSize>;
  onCancel: (() => void) | undefined;
  onStarted: (id: string) => Promise<void>;
}) {
  // How many times a folder was chosen, so that each choice offers its name selected.
  const [chosen, setChosen] = useState(0);
  const nameField = useRef<HTMLInputElement>(null);
  // The known projects, read each time the card opens (session-workspace-creation::US-001/AC-10); none until they are read.
  const [known, setKnown] = useState<KnownProject[]>([]);
  // The row Return chooses in the list (session-workspace-creation::US-001/AC-12).
  const [highlight, setHighlight] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const rowsElement = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const listId = useId();
  // The names of the project's dispatchers and standalone sessions, running or offline, which share its names; a
  // worker's slot name is not one of them (session-workspace-creation::US-001/AC-03, session-workspace-creation::US-006/AC-04).
  const taken = (project: Project) =>
    sessions.flatMap((session): TakenName[] =>
      session.kind !== "worker" && session.projectKey === project.key ? [{ name: session.name, kind: session.kind }] : [],
    );
  // The name field holds the prefilled name of the chosen kind until the owner types in it
  // (session-workspace-creation::US-006/AC-03).
  const name =
    typedName ?? (folder ? prefilledName(taken(folder.project).map((each) => each.name), kind) : "");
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
  }, [folder, listedProjects, setFolder]);

  async function chooseInPicker() {
    const path = await chooseFolder();
    if (path !== null) await choose(path);
  }

  async function choose(path: string) {
    setFailure(null);
    const project = await resolveFolder(path);
    setTypedName(null);
    setFolder({ path, project, listedProjects });
    setChosen((count) => count + 1);
  }

  // A project's menu opens the card for the project's folder (session-workspace-creation::US-006/AC-02).
  const chooseSeed = useEffectEvent(() => {
    if (seed.path === null) return;
    const path = seed.path;
    onSeedTaken();
    choose(path).catch((error: unknown) => setFailure(String(error)));
  });
  useEffect(() => chooseSeed(), [seed.serial]);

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
      const startSession = kind === "dispatcher" ? startDispatcher : startStandalone;
      const id = await startSession(folder.path, checked.name, sizeRef.current);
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
    <section className="swdesk-create" aria-label={`新建${kinds[kind].create}`}>
      <Card className="swdesk-card">
        <div>
          <h2 className="swdesk-cardtitle">新建{kinds[kind].create}</h2>
          <p className="swdesk-cardhint">{kinds[kind].hint}</p>
        </div>
        <KindControl kind={kind} onKind={onKind} />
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
            onValueChange={setTypedName}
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

/** A known project's row (session-workspace-creation::US-001/AC-09): its name, the tools that list it, its path and a check mark. */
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
 * The settings card (worker-settings::US-004): the default model, effort and permission mode for new worker sessions,
 * and the hibernation timeout (session-workspace-idle-stop::US-003), as their files hold them when the card opens.
 * **Cancel** leaves it, dropping the changes not saved, and a save, which writes both files at once, leaves it as
 * **Cancel** does when it succeeds (worker-settings::US-004/AC-06). The model is chosen from the model choices
 * (worker-settings::US-004/AC-09); the gateway's models are requested each time the card opens, and added when they
 * arrive (worker-settings::US-004/AC-10).
 */
function SettingsCard({ onLeave }: { onLeave: () => void }) {
  // What the file holds, as read when the card opened; undefined until it is read.
  const [file, setFile] = useState<SettingsFile>();
  // Claude Code's model settings, as read when the card opened; undefined until they are read.
  const [modelSource, setModelSource] = useState<ModelSettings>();
  const [gateway, setGateway] = useState<GatewayModel[]>([]);
  const [gatewayState, setGatewayState] = useState<GatewayState>({ kind: "none" });
  // What the hibernation settings file holds, as read when the card opened; undefined until it is read.
  const [hibernationFile, setHibernationFile] = useState<HibernationFile>();
  // The values the card shows.
  const [values, setValues] = useState<WorkerSettings>(defaultWorkerSettings);
  const [hours, setHours] = useState<HibernationHours>(1);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const modelField = useRef<HTMLDivElement>(null);
  const modelLabel = useId();
  const effortLabel = useId();
  const modeLabel = useId();
  const workerGroup = useId();
  const hibernationGroup = useId();
  const hoursLabel = useId();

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
    hibernationSettings().then(
      (read) => {
        if (!current) return;
        setHibernationFile(read);
        setHours(shownHours(read));
      },
      (error: unknown) => console.error("Reading the hibernation settings failed:", error),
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

  const loaded = file !== undefined && hibernationFile !== undefined && modelSource !== undefined;
  useEffect(() => {
    if (loaded) modelField.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
  }, [loaded]);

  const initialModel = file?.state === "usable" ? file.values.model : defaultWorkerSettings.model;
  const { groups, gatewayOffered } = modelChoices(initialModel, modelSource ?? noModelSettings, gateway, values.model);
  const note = gatewayNote(gatewayState, gatewayOffered);
  const canSave = loaded && !saving && worthSaving(file, values, hibernationFile, hours);

  // A change removes the message of a save that failed (worker-settings::US-004/AC-08).
  function change(next: Partial<WorkerSettings>) {
    setValues((was) => ({ ...was, ...next }));
    setFailure(null);
  }

  function changeHours(next: HibernationHours) {
    setHours(next);
    setFailure(null);
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      await saveSettings(values, hours);
    } catch (error) {
      setFailure(saveFailureText(asSaveFailure(error)));
      setSaving(false);
      return;
    }
    if (shown.current) onLeave();
  }

  return (
    <section className="swdesk-create" aria-label="设置">
      {loaded && (
        <Card className="swdesk-card">
          <h2 className="swdesk-cardtitle">设置</h2>
          <section className="swdesk-settingsgroup" aria-labelledby={workerGroup}>
            <div>
              <h3 className="swdesk-grouptitle" id={workerGroup}>
                新 worker 的默认值
              </h3>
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
          </section>
          <section className="swdesk-settingsgroup" aria-labelledby={hibernationGroup}>
            <h3 className="swdesk-grouptitle" id={hibernationGroup}>
              会话休眠
            </h3>
            {hibernationFile.state === "unusable" && (
              <Alert
                aria-label="休眠设置文件无法使用"
                messages={[{ id: "unusable", text: hibernationUnusableText(hibernationFile.problem) }]}
              />
            )}
            <div className="swdesk-setting">
              <span className="swdesk-label" id={hoursLabel}>
                空闲多久后休眠
              </span>
              <Select
                aria-labelledby={hoursLabel}
                options={hibernationChoices}
                value={hibernationChoices.find((choice) => choice.hours === hours)?.value ?? "1"}
                onValueChange={(value) => {
                  const chosen = hibernationChoices.find((choice) => choice.value === value);
                  if (chosen) changeHours(chosen.hours);
                }}
              />
              <p className="swdesk-help">
                主会话、worker 和普通会话空闲超过这个时长后自动停止，对话保留，需要时再启动；主会话要等它的 worker
                都停了才停。修改立即对正在运行的会话生效。
              </p>
            </div>
          </section>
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

/** The failure the Rust side rejected a save with; any other rejection is a failure to write the worker settings file. */
function asSaveFailure(rejection: unknown): SaveFailure {
  if (typeof rejection === "object" && rejection !== null && "kind" in rejection) return rejection as SaveFailure;
  return { kind: "worker", text: String(rejection) };
}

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
