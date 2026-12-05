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
  checkTools,
  chooseFolder,
  resolveFolder,
  startDispatcher,
  workspaceSnapshot,
  type Project,
  type Session,
  type SessionState,
  type TerminalSize,
  type Tool,
  type ToolState,
} from "./backend.ts";
import { checkName, prefilledName } from "./dispatcherName.ts";
import { FolderIcon, PlusIcon, SearchIcon, SettingsIcon, WorkspaceIcon } from "./icons.tsx";
import { ancestorsOf, rosterProjects, shownState, stateLabels, workspaceCounts } from "./roster.ts";
import { TerminalView } from "./TerminalView.tsx";

/** How often the window asks for the workspace's sessions and their states. */
const REFRESH_MS = 2000;

export function App() {
  // Undefined until the first check of the tools answers (session-workspace::US-001/AC-02).
  const [tools, setTools] = useState<ToolState[]>();
  // Whether the owner chose Recheck. Kept here, not in the card: a recheck that finds tmux takes the card away until the
  // first snapshot answers, and the card shown then still says what the recheck found.
  const [rechecked, setRechecked] = useState(false);
  // Undefined until the first snapshot arrives, so that a workspace with sessions never flashes the creation card.
  const [snapshot, setSnapshot] = useState<Session[]>();
  const [selected, setSelected] = useState<string | null>(null);
  // Whether the owner opened the creation card over the selected session.
  const [creating, setCreating] = useState(false);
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
  const recheck = useCallback(
    () =>
      checkTools().then((found) => {
        setTools(found);
        setRechecked(true);
      }),
    [],
  );

  useEffect(() => {
    checkTools().then(setTools, (error: unknown) => console.error("Checking the tools failed:", error));
  }, []);

  useEffect(() => {
    if (!listable) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [listable, refresh]);

  if (!tools || (listable && !snapshot)) return <Shell roster={null} detail={null} />;
  const sessions = (listable && snapshot) || [];
  const stateOf = (session: Session) => (statesKnown ? shownState(session.state) : null);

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
          <div className="swdesk-emptyroster">
            <strong>找不到 tmux</strong>
            <span>无法列出会话。</span>
          </div>
        ) : projects.length === 0 ? (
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
                    state={stateOf(session)}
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
                          state={stateOf(worker)}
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

  // While a tool is missing the card shows the tools in place of folder and name (session-workspace::US-001/AC-02).
  const detail = showCard ? (
    ready ? (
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
      <ToolsCard
        tools={tools}
        rechecked={rechecked}
        onRecheck={recheck}
        onCancel={active ? () => setCreating(false) : undefined}
      />
    )
  ) : (
    <>
      <SessionHeader session={active} ancestors={ancestorsOf(active, sessions)} state={stateOf(active)} />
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

function StateDot({ state }: { state: SessionState }) {
  return <span className="swdesk-dot" data-s={state} />;
}

function SessionRow({
  ancestors,
  session,
  state,
  selected,
  onSelect,
}: {
  /** The project, and for a worker its dispatcher's name. */
  ancestors: string[];
  session: Session;
  /** The state the row shows, or null while none is known. */
  state: SessionState | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const path = [...ancestors, session.name].join(" / ");
  return (
    <button
      type="button"
      className="swdesk-row"
      data-s={state ?? undefined}
      title={`${session.name} · ${session.title}`}
      aria-pressed={selected}
      aria-label={[path, session.title, ...(state ? [stateLabels[state]] : [])].join(" · ")}
      onClick={onSelect}
    >
      {/* Without a state the dot's column stays, so that the names line up with those of rows that have one. */}
      {state ? <StateDot state={state} /> : <span aria-hidden="true" />}
      <span className="swdesk-rowtext">
        <strong>{session.name}</strong>
        <small>{session.title}</small>
      </span>
      {state && (
        <span className="swdesk-pill" data-s={state}>
          {stateLabels[state]}
        </span>
      )}
    </button>
  );
}

function SessionHeader({
  session,
  ancestors,
  state,
}: {
  session: Session;
  ancestors: string[];
  /** The state the header shows, or null while none is known. */
  state: SessionState | null;
}) {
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
      {state && (
        <span className="swdesk-pill" data-s={state}>
          <StateDot state={state} />
          {stateLabels[state]}
        </span>
      )}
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
  rechecked,
  onRecheck,
  onCancel,
}: {
  tools: readonly ToolState[];
  /** Whether the owner chose Recheck since the window opened. */
  rechecked: boolean;
  onRecheck: () => Promise<void>;
  /** Returns to the selected session; absent when no session is listed (session-workspace::US-001/AC-05). */
  onCancel: (() => void) | undefined;
}) {
  const [checking, setChecking] = useState(false);
  const missing = tools.filter((tool) => !tool.found).map((tool) => toolNames[tool.tool]);
  const note = rechecked && missing.length > 0 ? `已重新检测：仍未找到 ${missing.join("、")}。` : "";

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
        <p className="swdesk-recheck" aria-live="polite" hidden={!note}>
          {note}
        </p>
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
