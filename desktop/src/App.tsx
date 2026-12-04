import { Button, Card, TextField } from "@aloong-planet/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  chooseFolder,
  resolveFolder,
  startDispatcher,
  workspaceSnapshot,
  type Project,
  type Session,
  type TerminalSize,
} from "./backend.ts";
import { checkName, prefilledName } from "./dispatcherName.ts";
import { FolderIcon, PlusIcon, SearchIcon, SettingsIcon, WorkspaceIcon } from "./icons.tsx";
import { ancestorsOf, rosterProjects, shownState, stateLabels, workspaceCounts } from "./roster.ts";
import { TerminalView } from "./TerminalView.tsx";

/** How often the window asks for the workspace's sessions and their states. */
const REFRESH_MS = 2000;

export function App() {
  // Undefined until the first snapshot arrives, so that a workspace with sessions never flashes the creation card.
  const [sessions, setSessions] = useState<Session[]>();
  const [selected, setSelected] = useState<string | null>(null);
  // Whether the owner opened the creation card over the selected session.
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const sizeRef = useRef<TerminalSize>({ cols: 80, rows: 24 });

  const refresh = useCallback(
    () =>
      workspaceSnapshot().then(setSessions, (error: unknown) =>
        console.error("Listing the workspace failed:", error),
      ),
    [],
  );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!sessions) return <Shell roster={null} detail={null} />;

  const projects = rosterProjects(sessions);
  // The selected session, or the first in the roster when none is selected or the selected one has gone.
  const active =
    sessions.find((session) => session.id === selected) ?? projects[0]?.dispatchers[0]?.session ?? null;

  // The card takes the terminal area while the owner creates a dispatcher, and always in a workspace without sessions
  // (session-workspace::US-001/AC-05).
  const showCard = creating || !active;
  const counts = workspaceCounts(sessions);
  const roster = (
    <>
      <header className="swdesk-top">
        <div className="swdesk-brandrow">
          <h1>会话工作区</h1>
          <span className="swdesk-meta">本机会话</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="swdesk-add"
            aria-label="新建主会话"
            title="新建主会话"
            aria-expanded={showCard}
            onClick={() => setCreating(true)}
          >
            <PlusIcon size={14} />
          </Button>
        </div>
        <span className="swdesk-summary">
          <span data-alert="false">
            <b>{counts.online}</b> 在线
          </span>
          <span data-alert={String(counts.waiting > 0)}>
            <b>{counts.waiting}</b> 等待处理
          </span>
        </span>
      </header>
      <div className="swdesk-projects">
        {projects.length === 0 ? (
          <div className="swdesk-emptyroster">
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
              <summary>
                {project.name}
                <small>{project.dispatchers.length} 个主会话</small>
              </summary>
              {project.dispatchers.map(({ session, workers }) => (
                <div key={session.id} className="swdesk-branch">
                  <SessionRow
                    ancestors={ancestorsOf(session, sessions)}
                    session={session}
                    selected={!showCard && session.id === active?.id}
                    onSelect={() => {
                      setSelected(session.id);
                      setCreating(false);
                    }}
                  />
                  {workers.length > 0 && (
                    <div className="swdesk-rows swdesk-children">
                      {workers.map((worker) => (
                        <SessionRow
                          key={worker.id}
                          ancestors={ancestorsOf(worker, sessions)}
                          session={worker}
                          selected={!showCard && worker.id === active?.id}
                          onSelect={() => {
                            setSelected(worker.id);
                            setCreating(false);
                          }}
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

  const detail = showCard ? (
    <CreateCard
      sessions={sessions}
      sizeRef={sizeRef}
      onCancel={active ? () => setCreating(false) : undefined}
      onStarted={async (id) => {
        await refresh();
        setSelected(id);
        setCreating(false);
      }}
    />
  ) : (
    <>
      <SessionHeader session={active} ancestors={ancestorsOf(active, sessions)} />
      <TerminalView sessionId={active.id} sizeRef={sizeRef} />
    </>
  );

  return <Shell roster={roster} detail={detail} />;
}

function Shell({ roster, detail }: { roster: ReactNode; detail: ReactNode }) {
  return (
    <div className="swdesk-app">
      <nav className="swdesk-rail" aria-label="主导航">
        <span className="swdesk-mark" title="Session Dispatcher" aria-hidden="true" />
        <button type="button" className="swdesk-railbtn" aria-current="page" aria-label="会话工作区" title="会话工作区">
          <WorkspaceIcon size={20} />
        </button>
        <button type="button" className="swdesk-railbtn" aria-label="项目" title="项目（占位）">
          <FolderIcon size={17} />
        </button>
        <button type="button" className="swdesk-railbtn" aria-label="搜索" title="搜索（占位）">
          <SearchIcon size={17} />
        </button>
        <span className="swdesk-railgap" />
        <button type="button" className="swdesk-railbtn" aria-label="设置" title="设置（占位）">
          <SettingsIcon size={17} />
        </button>
      </nav>
      <nav className="swdesk-nav" aria-label="会话">
        {roster}
      </nav>
      <main className="swdesk-content">{detail}</main>
    </div>
  );
}

function StateDot({ state }: { state: Session["state"] }) {
  return <span className="swdesk-dot" data-s={shownState(state)} />;
}

function SessionRow({
  ancestors,
  session,
  selected,
  onSelect,
}: {
  /** The project, and for a worker its dispatcher's name. */
  ancestors: string[];
  session: Session;
  selected: boolean;
  onSelect: () => void;
}) {
  const state = shownState(session.state);
  return (
    <button
      type="button"
      className="swdesk-row"
      data-s={state}
      title={`${session.name} · ${session.title}`}
      aria-pressed={selected}
      aria-label={`${[...ancestors, session.name].join(" / ")} · ${session.title} · ${stateLabels[state]}`}
      onClick={onSelect}
    >
      <StateDot state={session.state} />
      <span className="swdesk-rowtext">
        <strong>{session.name}</strong>
        <small>{session.title}</small>
      </span>
      <span className="swdesk-pill" data-s={state}>
        {stateLabels[state]}
      </span>
    </button>
  );
}

function SessionHeader({ session, ancestors }: { session: Session; ancestors: string[] }) {
  const state = shownState(session.state);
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
      <span className="swdesk-pill" data-s={state}>
        <StateDot state={session.state} />
        {stateLabels[state]}
      </span>
    </header>
  );
}

const projectKinds: Record<Project["kind"], string> = { git: "Git 仓库", plain: "普通文件夹" };

/** What the card says of the project a chosen folder belongs to (session-workspace::US-001/AC-06). */
function projectKind(project: Project): string {
  if (project.joins) return project.kind === "git" ? "加入已有项目（同一 Git 仓库）" : "加入已有项目";
  if (project.renamedFrom !== null) return `已有另一个 ${project.renamedFrom}，自动编号`;
  return projectKinds[project.kind];
}

/**
 * The creation card (session-workspace::US-001/AC-05, AC-06): the owner chooses a folder, sees the project it belongs
 * to, confirms or types the dispatcher's name, and starts it there. In an empty workspace it is the only way on, so it
 * has no Cancel.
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
  // The chosen folder, its project and the roster's projects it was placed among.
  const [folder, setFolder] = useState<{ path: string; project: Project; roster: string } | null>(null);
  // How many times a folder was chosen, so that each choice offers its name selected.
  const [chosen, setChosen] = useState(0);
  const [name, setName] = useState("");
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const taken = (project: Project) =>
    sessions.filter((session) => session.projectKey === project.key).map((session) => session.name);
  const checked = folder ? checkName(name, folder.project.name, taken(folder.project)) : checkName(name, "", []);
  // The roster's projects, which decide the project a folder is placed in (session-workspace::REQ-001/AC-03).
  const roster = [...new Set(sessions.map((session) => `${session.projectKey}\t${session.project}`))].sort().join("\n");

  // A chosen folder offers its prefilled name selected, to confirm with Return or type over.
  useEffect(() => {
    nameField.current?.focus();
    nameField.current?.select();
  }, [chosen]);

  // Once the roster's projects change, the chosen folder may go elsewhere at Start: a project it joined has left, or the
  // one it was numbered for. The card shows where it would go now, and keeps what it shows when that cannot be found.
  useEffect(() => {
    if (!folder || folder.roster === roster) return;
    const { path } = folder;
    let current = true;
    resolveFolder(path).then(
      (project) => {
        if (current) setFolder((shown) => (shown?.path === path ? { path, project, roster } : shown));
      },
      (error: unknown) => console.error("Placing the chosen folder again failed:", error),
    );
    return () => {
      current = false;
    };
  }, [folder, roster]);

  async function choose() {
    const path = await chooseFolder();
    if (path === null) return;
    setFailure(null);
    const project = await resolveFolder(path);
    setName(prefilledName(taken(project)));
    setFolder({ path, project, roster });
    setChosen((count) => count + 1);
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
    // The Return that commits an input method's text belongs to the input method: Chromium marks it as composing, and
    // WebKit, the window's engine on macOS, sends it after the composition has ended, marked only by key code 229, in
    // versions without the fix for its bug 165004.
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    void start();
  }

  return (
    <section className="swdesk-create" aria-label="新建主会话">
      <Card className="swdesk-card">
        <div>
          <h2 className="swdesk-cardtitle">新建主会话</h2>
          <p className="swdesk-cardhint">在所选文件夹启动一个 dispatcher，它会为任务开启自己的 worker。</p>
        </div>
        <div className="swdesk-field">
          <span className="swdesk-label">文件夹</span>
          <div className="swdesk-pick">
            <span className="swdesk-path" data-empty={String(!folder)}>
              {folder ? folder.path : "尚未选择文件夹"}
            </span>
            <Button size="sm" onClick={() => void choose()}>
              {folder ? "更换…" : "选择…"}
            </Button>
          </div>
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
