// The workspace window against a stand-in for the Rust side: every command and event crosses the real Tauri IPC
// boundary of `@tauri-apps/api`, answered here instead of by `src-tauri`. The sessions the stand-in lists have the
// shape `src-tauri/tests/snapshot.rs` checks on the Rust side.
//
// Gaps, each seen only in the running app:
// - The command names and argument names the window sends are checked on neither side; checking them on the Rust
//   side needs Tauri's mock runtime.
// - The Return that commits an input method's text is dispatched here in the two shapes browsers are known to send
//   (WebKit bug 165004); which one the app's WebKit sends needs a real input method in the running app.
// - The creation card drops a new placement of its folder that answers after the owner chose another folder; the
//   stand-in answers at once, so no test holds an answer back until then.
// - Headless Chromium draws no scroll bar, which in the app's WebKit takes 6 px of an offline view at all times, so that
//   its buttons stay in their places.

import { ThemeProvider } from "@aloong-planet/ui";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { cdp, page, userEvent, type Locator } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { App } from "../src/App.tsx";
import type {
  Board,
  BoardSlot,
  BoardTask,
  CommandLine,
  GatewayFailure,
  GatewayModel,
  HibernationFile,
  HibernationHours,
  KnownProject,
  ModelSettings,
  NotOpened,
  Project,
  RestoreResult,
  SaveFailure,
  Session,
  SettingsFile,
  Tool,
  WorkerSettings,
} from "../src/backend.ts";
import "../src/styles.css";

type Call = { command: string; args: Record<string, unknown> };

/** The model settings of an owner whose Claude Code has none, and no model gateway. */
const noModelSource: ModelSettings = { families: {}, pickerRows: [], replaceBuiltInOptions: false, gateway: false };

/** What `check_tools` answers when it finds every tool but `missing`. */
function toolsWithout(missing: Tool[]) {
  return (["tmux", "claude", "node", "git"] as const).map((tool) => ({ tool, found: !missing.includes(tool) }));
}

/**
 * A Rust side holding `sessions`, listing the projects `known`, whose folder picker returns `chosen`, resolved to
 * `project`, and whose checks of the tools find all but `missing[0]`, then all but `missing[1]` and so on, the last
 * one again once each was given. Its snapshot names the projects in `projectOrder`, or without it in the order of their first sessions. Its
 * worker settings file holds
 * `settingsFile` and its hibernation settings file `hibernationFile`, and a save of them fails with `saveFailure` while
 * that is given. A test can end a session, list others in place of
 * them, change the known projects, change what the folder resolves to, which a failure makes the resolution fail with, answer the restore that
 * runs, which waits until it does, make removals fail, have the next snapshot wait, change the worker settings file as from
 * outside the app, make saves fail or succeed, and hold saves until it answers them. Its model settings are `modelSource`, and its model gateway, which `modelSource` says is
 * set or not, answers a request for the models with `gatewayAnswer` at once, or when the test answers it after
 * `holdGateway`. The task board of the dispatcher with the session name `name` is `boards[name]`, a text where it cannot be
 * read for that reason, and without tasks where `boards` has none; a test can change it, as the plugin's server does. A read
 * waits for `waitForBoards`. The home folder is `/Users/me`, and the command lines `commandLines` are open, beside those the
 * window opens; a test can have the one the window shows end, its shell go to another folder, and none be opened.
 */
function backend({
  sessions = [],
  boards = {},
  projectOrder,
  waitForSnapshot,
  waitForBoards,
  known = [],
  chosen = null,
  project,
  missing = [[]],
  settingsFile = { state: "missing" },
  hibernationFile = { state: "missing" },
  saveFailure,
  modelSource = noModelSource,
  gatewayAnswer = [],
  commandLines = [],
}: {
  sessions?: Session[];
  boards?: Record<string, Board | string>;
  projectOrder?: string[];
  waitForSnapshot?: Promise<void>;
  waitForBoards?: Promise<void>;
  known?: KnownProject[];
  chosen?: string | null;
  project?: Project;
  missing?: Tool[][];
  settingsFile?: SettingsFile;
  hibernationFile?: HibernationFile;
  saveFailure?: SaveFailure;
  modelSource?: ModelSettings;
  gatewayAnswer?: GatewayModel[] | GatewayFailure;
  commandLines?: CommandLine[];
}) {
  const listed = [...sessions];
  const lines = commandLines.map((line) => ({ ...line, openedIn: line.folder }));
  let notOpened: NotOpened | undefined;
  const held = { ...boards };
  let projects = known;
  let file = settingsFile;
  let hibernation = hibernationFile;
  let failure = saveFailure;
  let checks = 0;
  let resolved: Project | Error | undefined = project;
  let answerRestore: ((result: RestoreResult) => void) | undefined;
  let removalFailure: string | undefined;
  let nextSnapshot: Promise<void> | undefined;
  let savesHeld = false;
  let answerSave: (() => void) | undefined;
  let gatewayHeld = false;
  let answerGateway: ((answer: GatewayModel[] | GatewayFailure) => void) | undefined;
  const calls: Call[] = [];
  mockIPC(
    (command, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      calls.push({ command, args });
      switch (command) {
        case "check_tools":
          return toolsWithout(missing[Math.min(checks++, missing.length - 1)]!);
        case "workspace_snapshot": {
          // A new list each time, as from the Rust side.
          // Without `projectOrder`, the projects in the order of their first session, as in a workspace whose projects
          // each began with a dispatcher.
          const snapshot = () => ({
            sessions: [...listed],
            projects: projectOrder ?? [...new Set(listed.filter((each) => each.kind !== "worker").map((each) => each.projectKey))],
            commandLines: lines.map(({ id, projectKey, folder }) => ({ id, projectKey, folder })),
            home: "/Users/me",
          });
          if (!nextSnapshot) return Promise.resolve(waitForSnapshot).then(snapshot);
          const [held, taken] = [nextSnapshot, snapshot()];
          nextSnapshot = undefined;
          return held.then(() => taken);
        }
        case "read_task_board":
          return Promise.resolve(waitForBoards).then(() => {
            const board = held[args.dispatcher as string] ?? { tasks: [], slots: [] };
            // The Rust side rejects with the error's text.
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            return typeof board === "string" ? Promise.reject(board) : structuredClone(board);
          });
        case "known_projects":
          // A new list each time, as from the Rust side.
          return [...projects];
        case "restore":
          return new Promise<RestoreResult>((resolve) => (answerRestore = resolve));
        case "remove_session": {
          // The Rust side rejects with the reason.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          if (removalFailure !== undefined) return Promise.reject(removalFailure);
          const removed = listed.find((each) => each.kind !== "worker" && each.projectKey === args.key && each.name === args.name);
          const left = listed.filter((each) => each !== removed && each.dispatcherId !== removed?.id);
          listed.splice(0, listed.length, ...left);
          return null;
        }
        case "show_command_line": {
          // The Rust side rejects with the reason.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          if (notOpened) return Promise.reject(notOpened);
          const { key, folder, id } = args as { key: string; folder: string; id: string | null };
          const found = lines.find((each) => (id === null ? each.projectKey === key && each.openedIn === folder : each.id === id));
          if (!found && id !== null) return null;
          const line = found ?? { id: `$${100 + lines.length}`, projectKey: key, folder, openedIn: folder };
          if (!found) lines.push(line);
          return { id: line.id, projectKey: line.projectKey, folder: line.folder };
        }
        case "worker_settings":
          return file;
        case "hibernation_settings":
          return hibernation;
        case "model_settings":
          return { source: modelSource, request: modelSource.gateway && !modelSource.replaceBuiltInOptions ? 1 : null };
        case "plugin:resources|close":
          return;
        case "gateway_models": {
          // The Rust side rejects with the failure.
          const answer = (models: GatewayModel[] | GatewayFailure) =>
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            Array.isArray(models) ? Promise.resolve(models) : Promise.reject(models);
          if (gatewayHeld) {
            return new Promise((resolve, reject) => {
              // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
              answerGateway = (models) => (Array.isArray(models) ? resolve(models) : reject(models));
            });
          }
          return answer(gatewayAnswer);
        }
        case "save_settings": {
          // The Rust side rejects with the failure.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          if (failure !== undefined) return Promise.reject(failure);
          const write = () => {
            file = { state: "usable", values: args.values as WorkerSettings };
            hibernation = { state: "usable", hours: args.hours as HibernationHours };
            return { workerRenamedTo: null, hibernationRenamedTo: null };
          };
          if (savesHeld) return new Promise((resolve) => (answerSave = () => resolve(write())));
          return write();
        }
        case "plugin:dialog|open":
          return chosen;
        case "resolve_folder":
          if (resolved instanceof Error) throw resolved;
          return resolved;
        case "start_dispatcher":
        case "start_standalone": {
          const placed = resolved instanceof Error ? undefined : resolved;
          const id = `$${listed.length + 1}`;
          listed.push({
            id,
            kind: command === "start_dispatcher" ? "dispatcher" : "standalone",
            dispatcherId: null,
            project: placed?.name ?? "",
            projectKey: placed?.key ?? "",
            name: args.name as string,
            folder: args.path as string,
            created: 1000,
            state: null,
            waitingFor: null,
            board: command === "start_dispatcher" ? `${placed?.name ?? ""}.${args.name as string}` : null,
            task: null,
            title: "search-fix",
            turnEndedAt: null,
            unseen: null,
            offline: null,
            hibernated: null,
          });
          return id;
        }
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  return {
    calls: (command: string) => calls.filter((call) => call.command === command).map((call) => call.args),
    /** The names of the commands that came for the window's terminal of the number `terminal`, in their order. */
    commandsOf: (terminal: unknown) => calls.filter((call) => call.args.terminal === terminal).map((call) => call.command),
    end: (id: string) => listed.splice(listed.findIndex((session) => session.id === id), 1),
    list: (sessions: Session[]) => listed.splice(0, listed.length, ...sessions),
    changeBoard: (name: string, board: Board | string) => (held[name] = board),
    listKnown: (changed: KnownProject[]) => (projects = changed),
    resolveTo: (outcome: Project | Error) => (resolved = outcome),
    answerRestore: (result: RestoreResult) => answerRestore?.(result),
    failRemovals: (reason: string | undefined) => (removalFailure = reason),
    /** The next snapshot is of what is listed when it is asked for, and comes once the function this returns is called. */
    holdNextSnapshot: () => {
      let answer!: () => void;
      nextSnapshot = new Promise((resolve) => (answer = resolve));
      return answer;
    },
    holdSettings: (held: SettingsFile) => (file = held),
    failSaves: (failed: SaveFailure | undefined) => (failure = failed),
    holdSaves: () => (savesHeld = true),
    answerSave: () => answerSave?.(),
    holdGateway: () => (gatewayHeld = true),
    answerGateway: (answer: GatewayModel[] | GatewayFailure) => answerGateway?.(answer),
    /** The command line that the window shows ends, and the one with the id `next` is to take its place. */
    endCommandLine: ({ atStart = null, next = null }: { atStart?: string | null; next?: string | null } = {}) => {
      const { terminal } = calls.filter((call) => call.command === "show_command_line").at(-1)!.args;
      return emit("command-line-ended", { terminal, atStart, next });
    },
    moveShell: (id: string, folder: string) => (lines.find((each) => each.id === id)!.folder = folder),
    openNoCommandLine: (why: NotOpened) => (notOpened = why),
  };
}

/** The first path of Lucide's loader-circle. */
const loaderCircle = "M21 12a9 9 0 1 1-6.219-8.56";

/** The first path of the first icon in `element`, and whether it turns: an animation of it runs and repeats without end. */
function icon(element: Locator) {
  const svg = element.element().querySelector("svg")!;
  const turns = svg
    .getAnimations()
    .some((each) => each.playState === "running" && each.effect?.getComputedTiming().iterations === Infinity);
  return [svg.querySelector("path")!.getAttribute("d"), turns];
}

/** Runs `check` while the system asks for reduced motion. */
async function underReducedMotion(check: () => unknown) {
  await cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  try {
    await check();
  } finally {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  }
}

async function expectShown(element: Locator, shown: boolean) {
  if (shown) await expect.element(element).toBeVisible();
  else await expect.element(element).not.toBeVisible();
}

function showApp() {
  return render(
    <ThemeProvider theme="purple" mode="light">
      <App />
    </ThemeProvider>,
  );
}

const atlasDispatcher: Session = {
  id: "$1",
  kind: "dispatcher",
  dispatcherId: null,
  project: "atlas",
  projectKey: "/work/atlas",
  name: "dispatcher",
  folder: "/work/atlas",
  created: 100,
  state: "idle",
  waitingFor: null,
  // The key that names its board in board messages: a hash in the app, here the session name.
  board: "atlas.dispatcher",
  task: null,
  title: "调度与派工",
  turnEndedAt: null,
  unseen: null,
  offline: null,
  hibernated: null,
};
const atlasQa: Session = {
  id: "$3",
  kind: "dispatcher",
  dispatcherId: null,
  project: "atlas",
  projectKey: "/work/atlas",
  name: "dispatcher-qa",
  folder: "/wt/atlas/search-fix",
  created: 300,
  // Claude Code does not list it yet, so it has no state and no prompt.
  state: null,
  waitingFor: null,
  board: "atlas.dispatcher-qa",
  task: null,
  title: "search-fix",
  turnEndedAt: null,
  unseen: null,
  offline: null,
  hibernated: null,
};
const harborDispatcher: Session = {
  id: "$2",
  kind: "dispatcher",
  dispatcherId: null,
  project: "harbor",
  projectKey: "/work/harbor",
  name: "dispatcher",
  folder: "/work/harbor",
  created: 200,
  state: "busy",
  waitingFor: null,
  board: "harbor.dispatcher",
  task: null,
  title: "发布调度",
  turnEndedAt: null,
  unseen: null,
  offline: null,
  hibernated: null,
};
// In the order the app first started or found them.
const workspace = [atlasDispatcher, atlasQa, harborDispatcher];

/** A worker of `owner` with the task name `task`, as the snapshot lists it after its dispatcher. */
function workerOf(owner: Session, fields: Pick<Session, "id" | "name" | "state" | "task"> & Partial<Session>): Session {
  return { ...owner, kind: "worker", dispatcherId: owner.id, created: 900, waitingFor: null, title: null, ...fields };
}

/** A task of a board: `ready` with no dependency, report or gate, but for `fields`. */
const task = (number: number, title: string, fields: Partial<BoardTask> = {}): BoardTask => ({ number, title, tier: null, status: "ready", dependencies: [], slot: null, report: null, gate: null, ...fields });

/** What a board says of `slot`, which holds the task `number`, dispatched long ago unless `dispatchedAt` says when. */
const holding = (slot: string, number: number, reported = false, dispatchedAt = "2026-12-01T09:00:00.000Z"): BoardSlot => ({
  slot,
  dispatched: [number],
  holds: { task: number, reported, dispatchedAt },
});
// Two dispatchers of one project, each with a worker-01; one worker waits on a permission prompt.
const atlasWorkers = [
  workerOf(atlasDispatcher, { id: "$5", name: "worker-01", state: "busy", task: "修复登录" }),
  workerOf(atlasDispatcher, { id: "$6", name: "worker-02", state: "waiting", task: "整理发布说明" }),
  workerOf(atlasQa, { id: "$7", name: "worker-01", state: "idle", task: "键盘验收" }),
];
const workspaceWithWorkers = [atlasDispatcher, ...atlasWorkers.slice(0, 2), atlasQa, atlasWorkers[2]!, harborDispatcher];

beforeEach(async () => {
  // The window's size when it opens; a test of narrow windows sets its own.
  await page.viewport(1200, 780);
  // The app keeps the sidebar's width here.
  localStorage.clear();
});

afterEach(async () => {
  // The window stops listening to the terminal as it closes, which needs the stand-in still in place.
  await cleanup();
  clearMocks();
});

describe("an empty workspace", () => {
  // session-workspace-creation::US-001/AC-05, session-workspace::US-002/AC-01
  test("says there are no projects yet and shows the creation card without Cancel", async () => {
    backend({});
    const screen = await showApp();

    await expect.element(screen.getByText("还没有项目")).toBeVisible();
    await expect.element(screen.getByText("新建的会话会按项目列在这里。")).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
    await expect.element(screen.getByText("尚未选择文件夹")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" }).query()).toBeNull();
    expect(screen.getByRole("textbox", { name: "名称" }).query()).toBeNull();
    expect(screen.getByRole("region", { name: "终端" }).query()).toBeNull();
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
  });

  // session-workspace-creation::US-001/AC-06, session-workspace::REQ-001/AC-01, session-workspace::REQ-001/AC-02
  test.each([
    { chosen: "/wt/atlas/search-fix", project: { name: "atlas", key: "/work/atlas", kind: "git", joins: false, renamedFrom: null }, shown: "atlas · Git 仓库" },
    { chosen: "/notes", project: { name: "notes", key: "/notes", kind: "plain", joins: false, renamedFrom: null }, shown: "notes · 普通文件夹" },
  ] satisfies { chosen: string; project: Project; shown: string }[])(
    "shows the chosen folder $chosen with the project it belongs to",
    async ({ chosen, project, shown }) => {
      const rust = backend({ chosen, project });
      const screen = await showApp();

      await screen.getByRole("button", { name: "选择…" }).click();

      await expect.element(screen.getByText(chosen, { exact: true })).toBeVisible();
      await expect.element(screen.getByText(`项目：${shown}`)).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "更换…" })).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
      expect(rust.calls("resolve_folder")).toEqual([{ path: chosen }]);
      const name = screen.getByRole("textbox", { name: "名称" });
      await expect.element(name).toHaveValue("dispatcher");
      await expect.element(name).toHaveFocus();
      const typed = name.element() as HTMLInputElement;
      expect([typed.selectionStart, typed.selectionEnd]).toEqual([0, "dispatcher".length]);
    },
  );

  // session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-06
  test("starts the first dispatcher in the chosen folder and selects it", async () => {
    const rust = backend({
      chosen: "/wt/atlas/search-fix",
      project: { name: "atlas", key: "/work/atlas", kind: "git", joins: false, renamedFrom: null },
    });
    const screen = await showApp();
    await screen.getByRole("button", { name: "选择…" }).click();

    await screen.getByRole("button", { name: "启动" }).click();

    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("atlas /");
    await expect.element(screen.getByRole("heading", { name: "dispatcher", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher · / })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "新建会话池" }).query()).toBeNull();
    const [start] = rust.calls("start_dispatcher");
    expect(start).toMatchObject({ path: "/wt/atlas/search-fix", name: "dispatcher" });
    expect(start?.cols).toBeGreaterThan(0);
    expect(start?.rows).toBeGreaterThan(0);
  });
});

describe("a Mac missing a tool the workspace needs", () => {
  /** The text of each row of the card's tool list. */
  async function toolRows(screen: Awaited<ReturnType<typeof showApp>>): Promise<string[]> {
    const list = screen.getByRole("list", { name: "所需工具" });
    await expect.element(list).toBeVisible();
    return list.getByRole("listitem").elements().map((row) => row.textContent);
  }

  // session-workspace-creation::US-001/AC-02, session-workspace::REQ-004
  test.each([
    {
      missing: ["tmux", "node"],
      rows: ["tmux未找到brew install tmux复制", "Claude Code已安装", "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。", "Git已安装"],
      sidebar: ["找不到 tmux", "无法列出会话。"],
    },
    {
      missing: ["claude", "git"],
      rows: ["tmux已安装", "Claude Code未找到按 Claude Code 官方安装说明安装，确认终端里能运行 claude。", "Node已安装", "Git未找到xcode-select --install复制"],
      sidebar: ["还没有项目", "新建的会话会按项目列在这里。"],
    },
  ] satisfies { missing: Tool[]; rows: string[]; sidebar: string[] }[])(
    "with $missing missing, the card lists each tool's state and how to install the missing ones, and offers only Recheck",
    async ({ missing, rows, sidebar }) => {
      backend({ missing: [missing] });
      const screen = await showApp();

      expect(await toolRows(screen)).toEqual(rows);
      await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "重新检测" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "启动" }).query()).toBeNull();
      expect(screen.getByRole("button", { name: "选择…" }).query()).toBeNull();
      for (const line of sidebar) await expect.element(screen.getByText(line, { exact: true })).toBeVisible();
      // While no project is listed, the sidebar's foot counts nothing either.
      expect(screen.container.querySelector(".swdesk-foot")!.textContent).toBe("设置");
    },
  );

  // session-workspace-creation::US-001/AC-02, session-workspace::US-002/AC-02. With Claude Code missing, the Rust side lists
  // every session without a state, and titles a dispatcher by its folder.
  test.each([
    {
      missing: ["git"],
      sessions: [harborDispatcher, atlasQa],
      rows: ["harbor / dispatcher · 发布调度 · 工作中", "atlas / dispatcher-qa · search-fix · 等你处理"],
      header: "harbor /dispatcher发布调度工作中",
    },
    {
      missing: ["claude"],
      sessions: [{ ...harborDispatcher, state: null, title: "harbor" }, atlasQa],
      rows: ["harbor / dispatcher · harbor", "atlas / dispatcher-qa · search-fix"],
      header: "harbor /dispatcherharbor",
    },
  ] satisfies { missing: Tool[]; sessions: Session[]; rows: string[]; header: string }[])(
    "with $missing missing, the sidebar lists the sessions running, and a new dispatcher waits for the tools until Cancel",
    async ({ missing, sessions, rows, header }) => {
      backend({ sessions, missing: [missing] });
      const screen = await showApp();

      await expect.element(screen.getByLabelText("当前会话位置")).toBeVisible();
      const shown = screen.getByRole("navigation", { name: "会话" });
      expect(shown.getByRole("button", { name: /^(atlas|harbor) \/ / }).elements().map((row) => row.getAttribute("aria-label"))).toEqual(rows);
      await expect.element(shown.getByText("2 在线", { exact: true })).toBeVisible();
      expect(screen.container.querySelector(".swdesk-head")?.textContent).toBe(header);

      await screen.getByRole("button", { name: "新建会话池" }).click();

      await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
      expect(screen.getByRole("button", { name: "启动" }).query()).toBeNull();

      await screen.getByRole("button", { name: "取消" }).click();

      expect(screen.getByRole("list", { name: "所需工具" }).query()).toBeNull();
      await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("harbor /");
    },
  );

  // session-workspace-creation::US-001/AC-02
  test("a recheck that still finds a tool missing shows each tool's new state and no note", async () => {
    backend({ missing: [["tmux", "node"], ["node"]] });
    const screen = await showApp();
    await toolRows(screen);

    await screen.getByRole("button", { name: "重新检测" }).click();

    // The rows change once the recheck answers, so the note is looked for after it has.
    await expect.poll(() => toolRows(screen)).toEqual([
      "tmux已安装",
      "Claude Code已安装",
      "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。",
      "Git已安装",
    ]);
    // Besides the tools, the card still says only what it said before the recheck: no note was added.
    const card = screen.container.querySelector(".swdesk-card");
    const list = card?.querySelector("ul")?.textContent ?? "";
    expect(card?.textContent?.replace(list, "")).toBe("启动前需要安装新建会话池需要本机装有下列工具。App 不会替你安装。类型会话池普通会话重新检测");
  });

  // session-workspace-creation::US-001/AC-02, session-workspace-creation::US-001/AC-05
  test("a recheck that finds every tool offers the folder and Start", async () => {
    backend({ missing: [["tmux"], []] });
    const screen = await showApp();
    await toolRows(screen);

    await screen.getByRole("button", { name: "重新检测" }).click();

    await expect.element(screen.getByRole("heading", { name: "新建会话池" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "选择…" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(screen.getByRole("list", { name: "所需工具" }).query()).toBeNull();
  });

  // session-workspace-creation::US-001/AC-02. The clipboard is the Mac's own: a test that wrote to it would replace what the
  // owner copied, so the page's clipboard is a stand-in that takes or refuses the text.
  test.each([
    { missing: ["tmux"], command: "brew install tmux", refused: false, shown: "已复制" },
    { missing: ["git"], command: "xcode-select --install", refused: true, shown: "复制失败" },
  ] satisfies { missing: Tool[]; command: string; refused: boolean; shown: string }[])(
    "copying $command says for 1.5 s whether the clipboard took it",
    async ({ missing, command, refused, shown }) => {
      const written: string[] = [];
      vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
        written.push(text);
        return refused ? Promise.reject(new DOMException("refused", "NotAllowedError")) : Promise.resolve();
      });
      // A locator's click and expect.element move a faked clock on while they wait, so once the clock is faked this case
      // clicks through the DOM, lets React render and run its effects within act, and reads the page once.
      const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      try {
        backend({ missing: [missing] });
        const screen = await showApp();
        const label = () => screen.getByRole("button", { name: /复制/ }).element().textContent;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

        await acted(async () => {
          screen.getByRole("button", { name: "复制" }).element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
          await frame();
        });
        expect(label()).toBe(shown);
        expect(written).toEqual([command]);

        await acted(() => vi.advanceTimersByTime(1499));
        expect(label()).toBe(shown);

        await acted(() => vi.advanceTimersByTime(1));
        expect(label()).toBe("复制");
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    },
  );
});

/** Runs `change` within React's act: when this returns, the page shows what it changed and its effects have run. */
async function acted(change: () => unknown) {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => {
      await change();
    });
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

/** The creation card after choosing a folder of `atlas`, with its name field focused. */
async function cardForAtlas() {
  const rust = backend({
    chosen: "/wt/atlas/search-fix",
    project: { name: "atlas", key: "/work/atlas", kind: "git", joins: false, renamedFrom: null },
  });
  const screen = await showApp();
  await screen.getByRole("button", { name: "选择…" }).click();
  const name = screen.getByRole("textbox", { name: "名称" });
  await expect.element(name).toHaveFocus();
  return { rust, screen, name };
}

describe("the dispatcher name", () => {
  // session-workspace-creation::US-001/AC-03
  test("refuses an empty name before anything starts", async () => {
    const { rust, screen, name } = await cardForAtlas();

    await name.fill("");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByText("请输入名称。")).toBeVisible();
    await expect.element(name).toHaveAccessibleDescription("请输入名称。");
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(rust.calls("start_dispatcher")).toEqual([]);
  });

  // session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-06
  test("starts the dispatcher under the typed name when Return is pressed", async () => {
    const { rust, screen, name } = await cardForAtlas();

    await name.fill("  lead ");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByRole("heading", { name: "lead", exact: true })).toBeVisible();
    expect(rust.calls("start_dispatcher")).toMatchObject([{ path: "/wt/atlas/search-fix", name: "lead" }]);
  });

  // session-workspace-creation::US-001/AC-06
  test("starts one dispatcher however often Return is pressed while it starts", async () => {
    const starts: unknown[] = [];
    mockIPC(
      (command, payload) => {
        if (command === "check_tools") return toolsWithout([]);
        if (command === "workspace_snapshot") return { sessions: [], projects: [] };
        if (command === "known_projects") return [];
        if (command === "plugin:dialog|open") return "/notes";
        if (command === "resolve_folder") return { name: "notes", key: "/notes", kind: "plain", joins: false, renamedFrom: null } satisfies Project;
        if (command === "start_dispatcher") {
          starts.push(payload);
          // The dispatcher is still starting.
          return new Promise(() => undefined);
        }
        return null;
      },
      { shouldMockEvents: true },
    );
    const screen = await showApp();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(starts).toHaveLength(1);
  });

  // session-workspace-creation::US-001/AC-06: Chromium marks the Return that commits an input method's text as composing;
  // WebKit without the fix for its bug 165004 sends it after the composition ends, with key code 229.
  test.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves a Return that commits an input method's text to the input method: %o",
    async (composing) => {
      const { rust, name } = await cardForAtlas();
      await name.fill("调度");
      const returnKey = (init: KeyboardEventInit) =>
        name.element().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }));

      returnKey(composing);
      expect(rust.calls("start_dispatcher")).toEqual([]);

      // The same Return outside a composition starts, so the one above did reach the field.
      returnKey({});
      expect(rust.calls("start_dispatcher")).toMatchObject([{ name: "调度" }]);
    },
  );
});

describe("a failed start", () => {
  // session-workspace-creation::US-001/AC-07
  test("keeps the card with the reason and lets the owner start again", async () => {
    mockIPC(
      (command) => {
        if (command === "check_tools") return toolsWithout([]);
        if (command === "workspace_snapshot") return { sessions: [], projects: [] };
        if (command === "known_projects") return [];
        if (command === "plugin:dialog|open") return "/notes";
        if (command === "resolve_folder") return { name: "notes", key: "/notes", kind: "plain", joins: false, renamedFrom: null } satisfies Project;
        // A command whose Rust side returns an error rejects with that error's text, not with an Error.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        if (command === "start_dispatcher") throw "tmux: server exited unexpectedly";
        return null;
      },
      { shouldMockEvents: true },
    );
    const screen = await showApp();
    await screen.getByRole("button", { name: "选择…" }).click();
    await screen.getByRole("textbox", { name: "名称" }).fill("lead");

    await screen.getByRole("button", { name: "启动" }).click();

    await expect.element(screen.getByText("tmux: server exited unexpectedly")).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
    await expect.element(screen.getByText("/notes", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("lead");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
  });
});

describe("the known projects of Claude Code and Codex", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  // In the order the Rust side lists them; two folders are named atlas.
  const known: KnownProject[] = [
    { name: "atlas", path: "/Users/owner/work/atlas", display: "~/work/atlas", sources: ["claude", "codex"] },
    { name: "harbor", path: "/Users/owner/work/harbor", display: "~/work/harbor", sources: ["claude"] },
    { name: "notes 项目", path: "/Users/owner/Documents/notes 项目", display: "~/Documents/notes 项目", sources: ["codex"] },
    { name: "atlas", path: "/Users/owner/play/atlas", display: "~/play/atlas", sources: ["claude"] },
  ];
  const harbor: Project = { name: "harbor", key: "/Users/owner/work/harbor", kind: "git", joins: false, renamedFrom: null };
  const search = (screen: Screen) => screen.getByRole("searchbox", { name: "项目" });
  const rows = (screen: Screen) => screen.getByRole("option").all();
  const row = (screen: Screen, shownPath: string) => screen.getByRole("option", { name: new RegExp(`${shownPath}$`) });
  const picker = (screen: Screen) => screen.getByRole("button", { name: "选择其他文件夹…" });
  const text = (element: Locator) => element.element().textContent;
  /** The paths that the rows show, in order. */
  const shownPaths = (screen: Screen) => rows(screen).map((each) => text(each.getByText(/^[~/]/)));

  async function opened(options: Parameters<typeof backend>[0] = {}) {
    const rust = backend({ known, ...options });
    const screen = await showApp();
    await expect.element(search(screen)).toBeVisible();
    return { rust, screen };
  }

  // session-workspace-creation::US-001/AC-09, session-workspace-creation::US-001/AC-12
  test("offers the projects in a list, in the order they are given, under a search box with the cursor in it, and the folder picker under the list", async () => {
    const { screen } = await opened();

    await expect.element(screen.getByText("项目", { exact: true })).toBeVisible();
    await expect.element(search(screen)).toHaveFocus();
    await expect.element(search(screen)).toHaveAttribute("placeholder", "搜索项目名或路径…");
    expect(rows(screen).map(text)).toEqual([
      "atlasClaude CodeCodex~/work/atlas",
      "harborClaude Code~/work/harbor",
      "notes 项目Codex~/Documents/notes 项目",
      "atlasClaude Code~/play/atlas",
    ]);
    await expect.element(picker(screen)).toBeVisible();
    expect(screen.getByRole("button", { name: "选择…" }).query()).toBeNull();
    expect(screen.getByRole("textbox", { name: "名称" }).query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
  });

  // Fifteen projects, so that the list scrolls.
  const many: KnownProject[] = Array.from({ length: 15 }, (_, index) => ({
    name: `project-${String(index).padStart(2, "0")}`,
    path: `/Users/owner/work/project-${String(index).padStart(2, "0")}`,
    display: `~/work/project-${String(index).padStart(2, "0")}`,
    sources: ["claude"],
  }));
  const scrollBox = (screen: Screen) => screen.getByRole("listbox", { name: "项目" }).element().parentElement!;

  // session-workspace-creation::US-001/AC-09
  test("shows at most 253 px of the list and scrolls the rest, and keeps its scroll position after a choice", async () => {
    const { screen } = await opened({ known: many, project: harbor });
    const box = scrollBox(screen);
    expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(253);
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);

    // A row that shows at this position, so that clicking it does not scroll the list.
    box.scrollTop = 120;
    await row(screen, "~/work/project-05").click();

    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveFocus();
    expect(box.scrollTop).toBe(120);
  });

  // session-workspace-creation::US-001/AC-09, session-workspace-creation::US-001/AC-06
  test("chooses the folder of a row as the picker does, with its path in full above its project, and a check mark on the row", async () => {
    const { rust, screen } = await opened({ project: harbor });

    await row(screen, "~/work/harbor").click();

    expect(rust.calls("resolve_folder")).toEqual([{ path: "/Users/owner/work/harbor" }]);
    expect(rust.calls("plugin:dialog|open")).toEqual([]);
    const folder = screen.getByText("文件夹：/Users/owner/work/harbor");
    const project = screen.getByText("项目：harbor · Git 仓库");
    await expect.element(folder).toBeVisible();
    await expect.element(project).toBeVisible();
    expect(folder.element().compareDocumentPosition(project.element()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const name = screen.getByRole("textbox", { name: "名称" });
    await expect.element(name).toHaveValue("dispatcher");
    await expect.element(name).toHaveFocus();
    const typed = name.element() as HTMLInputElement;
    expect([typed.selectionStart, typed.selectionEnd]).toEqual([0, "dispatcher".length]);
    // The check mark is the only drawing in a row.
    const marked = rows(screen).filter((each) => each.element().querySelector("svg") !== null);
    expect(marked.map(text)).toEqual(["harborClaude Code~/work/harbor"]);
    await expect.element(row(screen, "~/work/harbor")).toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();

    await userEvent.keyboard("{Enter}");

    await expect.poll(() => rust.calls("start_dispatcher")).toMatchObject([{ path: "/Users/owner/work/harbor", name: "dispatcher" }]);
  });

  // session-workspace-creation::US-001/AC-09
  test("keeps the label of the folder line on one line however long the path is", async () => {
    // No character of the path is a place for a line to break, so that the label is what the browser may split.
    const path = `/Users/owner/${"nested".repeat(30)}/atlas`;
    const { screen } = await opened({ known: [{ name: "atlas", path, display: `~${path.slice(11)}`, sources: ["claude"] }], project: harbor });

    await rows(screen)[0]!.click();

    await expect.element(screen.getByText(`文件夹：${path}`)).toBeVisible();
    // A line of the 12 px text is 18 px high; the label split between two lines is twice that.
    expect(screen.getByText("文件夹：", { exact: true }).element().getBoundingClientRect().height).toBeLessThan(20);
  });

  // session-workspace-creation::US-001/AC-09
  test.each([
    { chosen: "/Users/owner/play/atlas", marked: ["atlasClaude Code~/play/atlas"] },
    { chosen: "/Volumes/Elsewhere/sketches", marked: [] },
  ])("marks the row of a folder chosen in the picker only when the list has it: $chosen", async ({ chosen, marked }) => {
    const { rust, screen } = await opened({ chosen, project: harbor });

    await picker(screen).click();

    expect(rust.calls("resolve_folder")).toEqual([{ path: chosen }]);
    await expect.element(screen.getByText(`文件夹：${chosen}`)).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveFocus();
    expect(rows(screen).filter((each) => each.element().getAttribute("aria-selected") === "true").map(text)).toEqual(marked);
    expect(rows(screen)).toHaveLength(4);
  });

  // session-workspace-creation::US-001/AC-12: which rows a text keeps is the rule of tests/known-projects.test.ts; this is its wiring.
  test("keeps the rows whose folder name or path holds what is typed in the search box", async () => {
    const { screen } = await opened();

    await userEvent.keyboard("  ATLAS ");

    await expect.poll(() => shownPaths(screen)).toEqual(["~/work/atlas", "~/play/atlas"]);
  });

  // session-workspace-creation::US-001/AC-12
  test("says that no project matches when none is left, and keeps the text and its rows after a choice", async () => {
    const { rust, screen } = await opened({ project: harbor });

    await expect.element(search(screen)).toHaveAttribute("aria-controls");

    await userEvent.keyboard("zzz");

    await expect.element(screen.getByText("没有匹配的项目。")).toBeVisible();
    expect(rows(screen)).toHaveLength(0);
    // It controls the list while there is one, not a list that is not there.
    expect(search(screen).element().hasAttribute("aria-controls")).toBe(false);

    await search(screen).fill("harbor");
    await expect.poll(() => shownPaths(screen)).toEqual(["~/work/harbor"]);
    await rows(screen)[0]!.click();

    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveFocus();
    await expect.element(search(screen)).toHaveValue("harbor");
    expect(shownPaths(screen)).toEqual(["~/work/harbor"]);
    expect(rust.calls("resolve_folder")).toEqual([{ path: "/Users/owner/work/harbor" }]);
  });

  // session-workspace-creation::US-001/AC-12
  test("highlights the first row, moves the highlight with the arrow keys round the list, and chooses the highlighted row with Return", async () => {
    const { rust, screen } = await opened({ project: harbor });
    const highlighted = () => search(screen).element().getAttribute("aria-activedescendant");
    const idOf = (index: number) => rows(screen)[index]!.element().id;
    await expect.poll(highlighted).toBe(idOf(0));

    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(highlighted).toBe(idOf(2));
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(highlighted).toBe(idOf(0));
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(highlighted).toBe(idOf(3));
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{Enter}");

    await expect.element(screen.getByText("文件夹：/Users/owner/work/harbor")).toBeVisible();
    expect(rust.calls("resolve_folder")).toEqual([{ path: "/Users/owner/work/harbor" }]);
  });

  // session-workspace-creation::US-001/AC-12
  test("highlights the first row again after the text changes", async () => {
    const { screen } = await opened();
    const highlighted = () => search(screen).element().getAttribute("aria-activedescendant");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(highlighted).toBe(rows(screen)[2]!.element().id);

    await userEvent.keyboard("a");

    await expect.poll(highlighted).toBe(rows(screen)[0]!.element().id);
  });

  // session-workspace-creation::US-001/AC-12
  test("keeps the highlighted row in view as the arrow keys move it, and scrolls to the first row when the text changes", async () => {
    const { screen } = await opened({ known: many });
    const box = scrollBox(screen);
    const inView = (row: Locator) => {
      const rowBox = row.element().getBoundingClientRect();
      const listBox = box.getBoundingClientRect();
      return rowBox.top >= listBox.top - 1 && rowBox.bottom <= listBox.bottom + 1;
    };

    // From the first row, ↑ goes to the last, which the list has to scroll to.
    await userEvent.keyboard("{ArrowUp}");

    await expect.poll(() => inView(rows(screen).at(-1)!)).toBe(true);
    expect(box.scrollTop).toBeGreaterThan(0);

    // The first row is highlighted again, and the owner has scrolled the list away from it.
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => box.scrollTop).toBe(0);
    box.scrollTop = 120;
    await userEvent.keyboard("p");

    await expect.poll(() => box.scrollTop).toBe(0);
  });

  // session-workspace-creation::US-001/AC-12
  test("shows the highlighted row only while the search box has the focus", async () => {
    const { screen } = await opened();
    const background = (index: number) => getComputedStyle(rows(screen)[index]!.element()).backgroundColor;

    // The first row is highlighted and the second is not.
    expect(background(0)).not.toBe(background(1));

    (search(screen).element() as HTMLInputElement).blur();

    expect(background(0)).toBe(background(1));
  });

  // session-workspace-creation::US-001/AC-12: Chromium marks the Return that commits an input method's text as composing;
  // WebKit without the fix for its bug 165004 sends it after the composition ends, with key code 229.
  test.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves a Return that commits an input method's text in the search box to the input method: %o",
    async (composing) => {
      const { rust, screen } = await opened({ project: harbor });
      const returnKey = (init: KeyboardEventInit) =>
        search(screen).element().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }));

      returnKey(composing);
      expect(rust.calls("resolve_folder")).toEqual([]);

      // The same Return outside a composition chooses the highlighted row, so the one above did reach the box.
      returnKey({});
      await expect.poll(() => rust.calls("resolve_folder")).toEqual([{ path: "/Users/owner/work/atlas" }]);
    },
  );

  // session-workspace-creation::US-001/AC-10
  test("reads the projects again each time the card opens, with the search box empty and the cursor in it", async () => {
    const rust = backend({ sessions: workspace, known });
    const screen = await showApp();
    const plus = screen.getByRole("button", { name: "新建会话池" });
    await plus.click();
    await expect.element(search(screen)).toBeVisible();
    await userEvent.keyboard("harbor");
    await expect.poll(() => shownPaths(screen)).toEqual(["~/work/harbor"]);
    rust.listKnown([{ name: "sketches", path: "/Users/owner/sketches", display: "~/sketches", sources: ["codex"] }]);

    await screen.getByRole("button", { name: "取消", exact: true }).click();
    expect(search(screen).query()).toBeNull();
    await plus.click();

    await expect.element(search(screen)).toHaveValue("");
    await expect.element(search(screen)).toHaveFocus();
    await expect.poll(() => shownPaths(screen)).toEqual(["~/sketches"]);
    expect(rust.calls("known_projects")).toHaveLength(2);
  });

  // session-workspace-creation::US-001/AC-09
  test.each([
    { width: 480, shown: false },
    { width: 481, shown: true },
  ])("shows the tools that list a project at $width px: $shown", async ({ width, shown }) => {
    const { screen } = await opened();

    await page.viewport(width, 780);

    await expectShown(screen.getByText("Claude Code", { exact: true }).first(), shown);
    await expect.element(screen.getByText("~/work/atlas")).toBeVisible();
  });
});

describe("a dispatcher created beside others", () => {
  const atlasJoined: Project = { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null };
  const atlasNumbered: Project = { name: "atlas-2", key: "/play/atlas", kind: "git", joins: false, renamedFrom: "atlas" };
  const card = (screen: Awaited<ReturnType<typeof showApp>>) => screen.getByRole("region", { name: "新建会话池" });
  const plus = (screen: Awaited<ReturnType<typeof showApp>>) => screen.getByRole("button", { name: "新建会话池" });

  // session-workspace-creation::US-001/AC-05, session-workspace::REQ-004
  test("opens from the sidebar's button with no row selected, and Cancel returns to the selected session", async () => {
    const rust = backend({ sessions: workspace });
    const screen = await showApp();
    await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();
    await expect.element(plus(screen)).toHaveAttribute("aria-expanded", "false");

    await plus(screen).click();

    await expect.element(card(screen)).toBeVisible();
    await expect.element(plus(screen)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
    expect(screen.getByRole("region", { name: "终端" }).query()).toBeNull();
    const rows = screen.getByRole("button", { name: /^(atlas|harbor) \/ dispatcher/ }).all();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      await expect.element(row).toHaveAttribute("aria-pressed", "false");
    }

    await screen.getByRole("button", { name: "取消" }).click();

    expect(card(screen).query()).toBeNull();
    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("harbor /");
    await expect.element(screen.getByRole("button", { name: /^harbor \/ dispatcher · / })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$2");
  });

  // session-workspace-creation::US-001/AC-05
  test("gives way to the session of a row chosen while it is open", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / }).click();

    expect(card(screen).query()).toBeNull();
    await expect.element(screen.getByRole("heading", { name: "dispatcher-qa", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / })).toHaveAttribute("aria-pressed", "true");
  });

  // session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-06
  test.each([
    { kind: "git", shown: "项目：atlas · 加入已有项目（同一 Git 仓库）" },
    { kind: "plain", shown: "项目：atlas · 加入已有项目" },
  ] as const)("joins the $kind project of the chosen folder and offers the next free name, which it starts", async ({
    kind,
    shown,
  }) => {
    const rust = backend({ sessions: workspace, chosen: "/wt/atlas/release", project: { ...atlasJoined, kind } });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: "选择…" }).click();

    await expect.element(screen.getByText(shown, { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher-2");

    await screen.getByRole("button", { name: "启动" }).click();

    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher-2 · / })).toHaveAttribute("aria-pressed", "true");
    expect(rust.calls("start_dispatcher")).toMatchObject([{ path: "/wt/atlas/release", name: "dispatcher-2" }]);
  });

  // session-workspace-creation::US-001/AC-03
  test("refuses a name another dispatcher of the project has before anything starts", async () => {
    const rust = backend({ sessions: workspace, chosen: "/wt/atlas/release", project: atlasJoined });
    const screen = await showApp();
    await plus(screen).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    const name = screen.getByRole("textbox", { name: "名称" });

    await name.fill("dispatcher-qa");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByText("atlas 已有名为 dispatcher-qa 的主会话。")).toBeVisible();
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(rust.calls("start_dispatcher")).toEqual([]);
  });

  // session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-03
  test("takes only the names of the project's dispatchers as taken, not the slot names of their workers", async () => {
    // A slot may be named anything the dispatcher's pool opened it under.
    const slot = workerOf(atlasDispatcher, { id: "$8", name: "dispatcher-2", state: "idle", task: "复查" });
    const rust = backend({ sessions: [...workspaceWithWorkers, slot], chosen: "/wt/atlas/release", project: atlasJoined });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: "选择…" }).click();

    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher-2");
    await screen.getByRole("button", { name: "启动" }).click();
    await expect.poll(() => rust.calls("start_dispatcher")).toMatchObject([{ path: "/wt/atlas/release", name: "dispatcher-2" }]);
  });

  // session-workspace-creation::US-001/AC-06, session-workspace::REQ-001/AC-03
  test("shows a project numbered for another of the same name, offering the first name of its own", async () => {
    backend({ sessions: workspace, chosen: "/play/atlas", project: atlasNumbered });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: "选择…" }).click();

    await expect.element(screen.getByText("项目：atlas-2 · 已有另一个 atlas，自动编号")).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher");
  });

  // session-workspace-creation::US-001/AC-06, session-workspace::REQ-001/AC-03
  test("shows the project the chosen folder belongs to once the sidebar's projects change", async () => {
    const rust = backend({ sessions: workspace, chosen: "/play/atlas", project: atlasNumbered });
    const screen = await showApp();
    await plus(screen).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(screen.getByText("项目：atlas-2 · 已有另一个 atlas，自动编号")).toBeVisible();

    // The other atlas leaves the sidebar, so the folder's project would now take its own name.
    rust.end(atlasDispatcher.id);
    rust.end(atlasQa.id);
    rust.resolveTo({ ...atlasNumbered, name: "atlas", renamedFrom: null });

    await expect.element(screen.getByText("项目：atlas · Git 仓库", { exact: true }), { timeout: 5000 }).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher");
  });

  // session-workspace-creation::US-001/AC-06
  test("keeps the project it shows when resolving the folder again fails", async () => {
    const rust = backend({ sessions: workspace, chosen: "/play/atlas", project: atlasNumbered });
    const screen = await showApp();
    await plus(screen).click();
    await screen.getByRole("button", { name: "选择…" }).click();

    rust.end(harborDispatcher.id);
    rust.resolveTo(new Error("tmux is gone"));

    await expect.poll(() => rust.calls("resolve_folder").length, { timeout: 5000 }).toBe(2);
    await expect.element(screen.getByText("项目：atlas-2 · 已有另一个 atlas，自动编号")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
  });
});

/** The button on the strip of the project named `name`, which collapses and expands the project. */
function projectStrip(screen: Awaited<ReturnType<typeof showApp>>, name: string) {
  return screen.getByRole("navigation", { name: "会话" }).getByRole("button", { name: new RegExp(`^${name}( · |$)`) });
}

/** The name of `project` on its strip, by which the button that collapses it is pressed at every width. */
const nameOf = (screen: Awaited<ReturnType<typeof showApp>>, project: string) => projectStrip(screen, project).getByText(project, { exact: true });

/** The task-board button on the row of the dispatcher at `path`, whose name ends with its board's completion. */
function boardButton(screen: Awaited<ReturnType<typeof showApp>>, path: string) {
  return screen.getByRole("button", { name: new RegExp(`^任务板 · ${path}( · |$)`) });
}

/** The topology button on the strip of `project`, and the drawer while it shows that project's topology. */
const topologyButton = (screen: Awaited<ReturnType<typeof showApp>>, project = "atlas") => screen.getByRole("button", { name: `拓扑 · ${project}`, exact: true });
const topologyOf = (screen: Awaited<ReturnType<typeof showApp>>, project = "atlas") => screen.getByRole("dialog", { name: `${project} · 拓扑`, exact: true });

/** The command-line button on the strip of `project`, and the drawer while it shows that project's command lines. */
const commandLineButton = (screen: Awaited<ReturnType<typeof showApp>>, project = "atlas") => screen.getByRole("button", { name: `命令行 · ${project}`, exact: true });
const commandLinesOf = (screen: Awaited<ReturnType<typeof showApp>>, project = "atlas") => screen.getByRole("dialog", { name: `${project} · 命令行`, exact: true });

/** The text of `element` as it is shown, with a space between what stands apart. */
const shownText = (element: Element) => (element as HTMLElement).innerText.replace(/\s*\n\s*/g, " ");

const settingsButton = (screen: Awaited<ReturnType<typeof showApp>>) => screen.getByRole("button", { name: "设置", exact: true });

const boxOf = (of: Locator | Element) => (of instanceof Element ? of : of.element()).getBoundingClientRect();

/** Whether what the pointer meets at the middle of `locator` is `locator`. */
function takesPointer(locator: Locator) {
  const { left, top, width, height } = boxOf(locator);
  return locator.element().contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

describe("the sidebar", () => {
  // session-workspace::US-002/AC-06
  test("the header's button collapses every project, and expands them all once none is open", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    const rows = () => screen.getByRole("navigation", { name: "会话" }).getByRole("button", { name: /^(atlas|harbor) \/ / }).all();
    expect(rows()).toHaveLength(3);

    await screen.getByRole("button", { name: "折叠所有项目" }).click();

    expect(rows()).toHaveLength(0);
    // The selected session stays in the detail area.
    await expect.element(screen.getByRole("heading", { name: "dispatcher", exact: true })).toBeVisible();

    await screen.getByRole("button", { name: "展开所有项目" }).click();

    expect(rows()).toHaveLength(3);

    // Collapsed one by one, the projects leave the button to expand them all.
    await projectStrip(screen, "atlas").click();
    await expect.element(screen.getByRole("button", { name: "折叠所有项目" })).toBeVisible();
    await projectStrip(screen, "harbor").click();
    await expect.element(screen.getByRole("button", { name: "展开所有项目" })).toBeVisible();
  });

  // session-workspace::US-002/AC-06
  test("a workspace without projects has no button to collapse them", async () => {
    backend({ sessions: [] });
    const screen = await showApp();

    await expect.element(screen.getByText("还没有项目")).toBeVisible();
    expect(screen.getByRole("button", { name: /所有项目$/ }).query()).toBeNull();
  });

  // session-workspace::US-002/AC-01
  test("lists dispatchers under their projects with the workspace's count, and collapsing keeps the selection", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    await screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / }).click();

    await expect.element(screen.getByText(/^3 在线$/)).toBeVisible();
    // The strip of an open project has its name alone.
    expect(projectStrip(screen, "atlas").element().textContent).toBe("atlas");
    await expect.element(projectStrip(screen, "atlas")).toHaveAttribute("aria-expanded", "true");

    await projectStrip(screen, "atlas").click();

    await expect.element(projectStrip(screen, "atlas")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /^atlas \/ dispatcher/, includeHidden: true }).query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: /^harbor \/ dispatcher · / })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "dispatcher-qa", exact: true })).toBeVisible();
  });

  // session-workspace::US-002/AC-01, session-workspace-creation::US-001/AC-05: the order is the rule of
  // tests/sidebar.test.ts; this is its wiring to the snapshot's projects, for the cards and for the session shown first.
  test("lists the projects in the order the snapshot names them and shows the first one's dispatcher", async () => {
    backend({ sessions: [atlasDispatcher, harborDispatcher], projectOrder: ["/work/harbor", "/work/atlas"] });
    const screen = await showApp();

    await expect.element(screen.getByRole("button", { name: /^harbor \/ dispatcher · / })).toHaveAttribute("aria-pressed", "true");
    expect([...screen.container.querySelectorAll(".swdesk-projecttoggle")].map((strip) => strip.textContent)).toEqual(["harbor", "atlas"]);
  });

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02, session-workspace::US-002/AC-04,
  // session-workspace::US-002/AC-18
  test("lists each dispatcher's workers under it, each with its state and, while it works or waits, its task name, and counts them", async () => {
    backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    const row = (name: RegExp) => screen.getByRole("button", { name });

    await expect.element(row(/^atlas \/ dispatcher \/ worker-01 · 修复登录 · 工作中$/)).toBeVisible();
    await expect.element(row(/^atlas \/ dispatcher \/ worker-02 · 整理发布说明 · 等你处理$/).getByText("等你处理")).toBeVisible();
    await expect.element(row(/^atlas \/ dispatcher-qa \/ worker-01 · 空闲$/)).toBeVisible();
    await expect.element(screen.getByText(/^6 在线$/)).toBeVisible();
  });

  // session-workspace::US-002/AC-01, worker-settings::US-004/AC-01
  test("has its header, 等你处理, the projects and its foot from top to bottom, and nothing stands beside it", async () => {
    backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    await expect.element(screen.getByRole("region", { name: "等你处理" })).toBeVisible();

    const parts = [".swdesk-top", ".swdesk-asks", ".swdesk-projects", ".swdesk-foot"].map((part) => screen.container.querySelector(part)!);
    for (const [at, part] of parts.entries()) {
      expect(boxOf(part).height).toBeGreaterThan(0);
      if (at > 0) expect(boxOf(part).top).toBeGreaterThanOrEqual(boxOf(parts[at - 1]!).bottom);
    }
    const drawn = (part: Element) => [...part.querySelectorAll(".swdesk-mark, h1, button, .swdesk-online")].map((each) => each.getAttribute("title") ?? each.textContent);
    expect(drawn(parts[0]!)).toEqual(["Session Dispatcher", "会话工作区", "折叠所有项目", "新建会话池"]);
    expect(drawn(parts[3]!)).toEqual(["设置", "6 在线"]);
    expect(screen.getByRole("navigation").elements()).toHaveLength(1);
    expect(boxOf(screen.getByRole("navigation")).left).toBe(0);
    expect(boxOf(screen.getByRole("main")).left).toBe(boxOf(screen.getByRole("navigation")).right);
  });

  // session-workspace::US-002/AC-01
  test("the strip of the project whose rows pass stays at the list's top, over what is in them, also when the project is collapsed there", async () => {
    await page.viewport(1200, 420);
    const workers = (owner: Session, first: number) => [0, 1, 2, 3, 4, 5].map((n) => workerOf(owner, { id: `$${first + n}`, name: `worker-0${n + 1}`, state: "busy", task: null }));
    backend({ sessions: [atlasDispatcher, ...workers(atlasDispatcher, 30), harborDispatcher, ...workers(harborDispatcher, 40)] });
    const screen = await showApp();
    await expect.element(projectStrip(screen, "atlas")).toBeVisible();
    const list = screen.container.querySelector<HTMLElement>(".swdesk-projects")!;
    const strip = (name: string) => boxOf(projectStrip(screen, name).element().parentElement!);
    const top = boxOf(list).top;
    expect(strip("atlas").top).toBe(top);

    // The row's task-board button is under the strip now.
    list.scrollTop = 45;
    expect(strip("atlas").top).toBe(top);
    expect(boxOf(boardButton(screen, "atlas / dispatcher")).top).toBeLessThan(strip("atlas").bottom);
    expect(takesPointer(projectStrip(screen, "atlas"))).toBe(true);
    expect(takesPointer(boardButton(screen, "atlas / dispatcher"))).toBe(false);

    await projectStrip(screen, "atlas").click();

    expect(strip("atlas").top).toBe(top);
    expect(strip("harbor").top).toBe(strip("atlas").bottom + 8);

    // The second project's own strip takes the place once its rows pass.
    list.scrollTop = 100;
    expect(strip("harbor").top).toBe(top);
    await projectStrip(screen, "harbor").click();
    expect(strip("harbor").top).toBeGreaterThanOrEqual(top);
    await expect.element(projectStrip(screen, "harbor")).toBeVisible();
  });

  // session-workspace::US-002/AC-11: a task, an assigned name, a prompt alone and none of them; and offline ones. The free
  // worker between them stands under them all.
  test("a worker that has something to do has two lines, in the roster's order, with its dot under the dispatcher's icon", async () => {
    const offline = { state: null, created: 0, offline: { code: "restorable" } } as const;
    const worker = (n: number, fields: Partial<Session>) => workerOf(atlasDispatcher, { id: `$2${n}`, name: `worker-0${n}`, state: "busy", task: null, ...fields });
    const board: Board = {
      tasks: [task(1, "修复登录", { status: "dispatched" }), task(6, "补充截图", { status: "awaiting_acceptance" }), task(7, "核对清单", { status: "dispatched" })],
      slots: [holding("worker-01", 1), holding("worker-06", 6, true), holding("worker-07", 7)],
    };
    backend({
      sessions: [
        atlasDispatcher,
        worker(1, { state: "idle", task: "#1 旧的任务名" }),
        worker(2, { state: "idle" }),
        worker(3, { task: "整理发布说明", title: "照清单整理" }),
        worker(4, { title: "看看昨天的日志" }),
        worker(5, { state: "waiting" }),
        worker(6, { ...offline, hibernated: { afterHours: 2 } }),
        worker(7, offline),
      ],
      boards: { "atlas.dispatcher": board },
    });
    const screen = await showApp();
    await expect.element(screen.getByText("修复登录", { exact: true })).toBeVisible();

    const rows = [...screen.container.querySelectorAll(".swdesk-worker")];
    expect(rows.map((row) => [".swdesk-workertitle", ".swdesk-workerwho", ".swdesk-pill"].map((part) => row.querySelector(part)?.textContent))).toEqual([
      ["修复登录", "worker-01 · #1", "已停下"],
      ["整理发布说明", "worker-03", "工作中"],
      ["看看昨天的日志", "worker-04", "工作中"],
      ["worker-05", "", "等你处理"],
      ["补充截图", "worker-06 · #6 · 已休眠", "待验收"],
      ["核对清单", "worker-07 · #7", "已离线"],
    ]);
    const free = screen.container.querySelector(".swdesk-free")!;
    expect(free.textContent).toBe("空闲worker-02");
    expect(boxOf(free).top).toBeGreaterThanOrEqual(boxOf(rows.at(-1)!).bottom);
    const middle = (of: Element) => boxOf(of).left + boxOf(of).width / 2;
    const icon = screen.container.querySelector(".swdesk-rowicon")!;
    for (const row of [...rows, free]) {
      expect(middle(row.querySelector(".swdesk-dot")!)).toBeCloseTo(middle(icon), 0);
    }
    for (const row of rows) {
      const [dot, title, line, label] = [".swdesk-dot", ".swdesk-workertitle", ".swdesk-workerline", ".swdesk-pill"].map((part) => boxOf(row.querySelector(part)!)) as [DOMRect, DOMRect, DOMRect, DOMRect];
      expect(dot.right).toBeLessThanOrEqual(title.left);
      expect(dot.top).toBeGreaterThanOrEqual(title.top);
      expect(dot.bottom).toBeLessThanOrEqual(title.bottom);
      expect(line.top).toBeGreaterThanOrEqual(title.bottom);
      expect(Math.round(label.right)).toBe(Math.round(line.right));
    }
    // An offline session's title is grey (session-workspace::US-002/AC-15).
    const colour = (at: number) => getComputedStyle(rows[at]!.querySelector(".swdesk-workertitle")!).color;
    expect([colour(0), colour(4), colour(5)]).toEqual(["rgb(27, 23, 38)", "rgb(94, 91, 105)", "rgb(94, 91, 105)"]);
  });

  // docs/specs/session-workspace.md, the failure-mode row "A gate's question, a task's title, a task name or a prompt … holds line
  // breaks, markup or a link"
  test("a worker's task title, task name and prompt are plain text on one line, whatever is in them", async () => {
    const [title, name, prompt] = ["核对清单\n逐条核对", "<b>整理</b>发布说明 <img src=x onerror=alert(1)>", "看看 https://example.com/log 里的记录"] as const;
    const worker = (n: number, fields: Partial<Session>) => workerOf(atlasDispatcher, { id: `$2${n}`, name: `worker-0${n}`, state: "busy", task: null, ...fields });
    backend({
      sessions: [atlasDispatcher, worker(1, {}), worker(2, { task: name }), worker(3, { title: prompt })],
      boards: { "atlas.dispatcher": { tasks: [task(1, title, { status: "dispatched" })], slots: [holding("worker-01", 1)] } },
    });
    const screen = await showApp();
    await expect.element(screen.getByText("worker-01 · #1", { exact: true })).toBeVisible();

    const shown = [...screen.container.querySelectorAll<HTMLElement>(".swdesk-workertitle")];
    expect(shown.map((each) => each.textContent)).toEqual([title, name, prompt]);
    expect(shown.map((each) => [each.childElementCount, each.offsetHeight])).toEqual([[0, 18], [0, 18], [0, 18]]);
  });

  // session-workspace::US-002/AC-12; which word stands before a name, their order and whose dot the line has are the rule of
  // tests/free-workers.test.ts.
  test("the free workers of a pool share a line, whose names wrap, are cut with … when long, and select their worker", async () => {
    await page.viewport(700, 780);
    const offline = { state: null, created: 0, offline: { code: "restorable" } } as const;
    const long = "a-worker-with-a-name-longer-than-the-line-has-room-for";
    const worker = (n: number, name: string, fields: Partial<Session> = {}) => workerOf(atlasDispatcher, { id: `$2${n}`, name, state: "idle", task: null, ...fields });
    backend({
      sessions: [
        atlasDispatcher,
        worker(1, "worker-01", { ...offline, hibernated: { afterHours: 2 } }),
        worker(2, "worker-02", { state: null, created: Math.floor(Date.now() / 1000) }),
        worker(3, "worker-03"),
        worker(4, "worker-04", offline),
        worker(5, long),
        worker(6, "worker-06"),
      ],
    });
    const screen = await showApp();
    const name = (of: string) => screen.getByRole("button", { name: new RegExp(`^atlas / dispatcher / ${of}( ·|$)`) });
    await expect.element(name("worker-02")).toBeVisible();

    const line = screen.container.querySelector(".swdesk-free")!;
    expect([...line.querySelectorAll(".swdesk-freegroup")].map((group) => [...group.children].map((each) => each.textContent))).toEqual([
      ["空闲", "worker-03", long, "worker-06"],
      ["已休眠", "worker-01"],
      ["启动中", "worker-02"],
      ["已离线", "worker-04"],
    ]);
    expect(line.querySelectorAll(".swdesk-dot, .swdesk-starting")).toHaveLength(1);
    expect(new Set([...line.querySelectorAll("button")].map((each) => boxOf(each).top)).size).toBeGreaterThan(1);
    for (const each of line.querySelectorAll("button")) expect(boxOf(each).right).toBeLessThanOrEqual(boxOf(line).right);
    const cut = name(long).element();
    expect(cut.scrollWidth).toBeGreaterThan(cut.clientWidth);
    expect(getComputedStyle(cut).textOverflow).toBe("ellipsis");
    expect(cut.getAttribute("title")).toBe(long);

    await name("worker-06").click();

    await expect.element(name("worker-06")).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByRole("heading", { name: "worker-06", exact: true })).toBeVisible();
  });

  // session-workspace::US-002/AC-15
  test("the selected row, or name, keeps its ground and its edge under the pointer, and another has a lighter ground and no edge", async () => {
    backend({ sessions: [...workspaceWithWorkers, { ...atlasDispatcher, id: "$20", kind: "standalone", name: "session", created: 800 }] });
    const screen = await showApp();
    const row = (path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
    await expect.element(row("atlas / session")).toBeVisible();
    const look = (of: Locator) => {
      const { backgroundColor, borderTopColor } = getComputedStyle(of.element());
      return [backgroundColor, borderTopColor];
    };
    const clear = "rgba(0, 0, 0, 0)";
    const away = () => screen.getByRole("main").hover();

    // A dispatcher's row, a standalone session's, a worker's two lines and a free worker's name.
    for (const path of ["atlas / dispatcher", "atlas / session", "atlas / dispatcher / worker-01", "atlas / dispatcher-qa / worker-01"]) {
      const other = row("harbor / dispatcher");
      await other.click();
      await away();
      expect(look(row(path))).toEqual([clear, clear]);
      await row(path).hover();
      const [ground, edge] = look(row(path));
      expect(edge).toBe(clear);
      expect(ground).not.toBe(clear);

      await row(path).click();
      const selected = look(row(path));
      expect(selected[1]).not.toBe(clear);
      expect([clear, ground]).not.toContain(selected[0]);
      await away();
      expect(look(row(path))).toEqual(selected);
    }
  });

  describe("in a window too low for its list", () => {
    const busy = (owner: Session, first: number) => [0, 1, 2, 3, 4, 5].map((n) => workerOf(owner, { id: `$${first + n}`, name: `worker-0${n + 1}`, state: "busy", task: null }));
    const long = [atlasDispatcher, ...busy(atlasDispatcher, 30), harborDispatcher, ...busy(harborDispatcher, 40)];
    const list = (screen: Awaited<ReturnType<typeof showApp>>) => screen.container.querySelector<HTMLElement>(".swdesk-projects")!;
    /**
     * The room around `element` in the list: above it, below the strip that stays at the list's top, and below it, above the
     * list's last 18 px, where the cards fade out. Below 0 where it does not stand clear.
     */
    const room = (screen: Awaited<ReturnType<typeof showApp>>, element: Element) => {
      const view = boxOf(list(screen));
      const strip = element.closest(".swdesk-projectbody")?.parentElement?.querySelector(".swdesk-strip");
      return [boxOf(element).top - Math.max(view.top, strip ? boxOf(strip).bottom : 0), view.bottom - 18 - boxOf(element).bottom];
    };

    beforeEach(async () => {
      await page.viewport(1200, 420);
    });

    // session-workspace::US-002/AC-16
    test("what the keyboard reaches stands clear of the strip and of the list's end, in both directions", async () => {
      backend({ sessions: long });
      const screen = await showApp();
      await expect.element(projectStrip(screen, "atlas")).toBeVisible();
      screen.getByRole("button", { name: "新建会话池" }).element().focus();
      const reached: string[] = [];
      const go = async (key: string) => {
        for (let presses = 0; presses < 40; presses++) {
          await userEvent.keyboard(key);
          const at = document.activeElement!;
          if (!list(screen).contains(at)) return;
          reached.push(at.getAttribute("aria-label")!);
          for (const space of room(screen, at)) expect(space, at.getAttribute("aria-label")!).toBeGreaterThanOrEqual(0);
        }
      };

      await go("{Tab}");
      const forth = reached.splice(0);
      await expect.element(settingsButton(screen)).toHaveFocus();
      expect(forth.length).toBeGreaterThan(14);
      expect(list(screen).scrollTop).toBeGreaterThan(0);
      await go("{Shift>}{Tab}{/Shift}");
      expect(reached.reverse()).toEqual(forth);
    });

    // session-workspace::US-002/AC-16
    test("a session started in a collapsed project expands it and has its row in view; coming back to the same session moves nothing", async () => {
      backend({ sessions: long, project: { name: "harbor", key: "/work/harbor", kind: "git", joins: true, renamedFrom: null } });
      const screen = await showApp();
      await projectStrip(screen, "harbor").click();
      await screen.getByRole("button", { name: "在 harbor 新建会话", exact: true }).click();
      await screen.getByRole("menuitem", { name: "普通会话" }).click();
      await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("session");
      list(screen).scrollTop = 0;

      await screen.getByRole("button", { name: "启动" }).click();

      const row = screen.getByRole("button", { name: /^harbor \/ session · / });
      await expect.element(row).toHaveAttribute("aria-pressed", "true");
      await expect.element(projectStrip(screen, "harbor")).toHaveAttribute("aria-expanded", "true");
      for (const space of room(screen, row.element())) expect(space).toBeGreaterThanOrEqual(0);

      list(screen).scrollTop = 0;
      await settingsButton(screen).click();
      await screen.getByRole("button", { name: "取消" }).click();
      await expect.element(row).toHaveAttribute("aria-pressed", "true");
      expect(list(screen).scrollTop).toBe(0);
    });
  });

  // session-workspace::US-002/AC-17, session-workspace-command-line::US-002/AC-06
  test.each([
    { width: 1200, sidebar: 324, completion: true, wide: true },
    { width: 760, sidebar: 260, completion: false, wide: true },
    { width: 481, sidebar: 260, completion: false, wide: true },
    { width: 480, sidebar: 166, completion: false, wide: false },
    { width: 400, sidebar: 166, completion: false, wide: false },
  ])("at $width px the sidebar is $sidebar px wide, leaves out what the width has no room for, and every button takes the pointer", async ({ width, sidebar, completion, wide }) => {
    await page.viewport(width, 780);
    const ended: Session = { ...harborDispatcher, id: "offline\u001f/work/harbor\u001fdispatcher", created: 0, state: null, offline: { code: "restorable" } };
    const board: Board = { tasks: [task(1, "修复登录", { status: "dispatched" }), task(2, "下载依赖", { status: "completed" })], slots: [holding("worker-01", 1)] };
    backend({ sessions: [atlasDispatcher, ...atlasWorkers.slice(0, 2), ended], boards: { "atlas.dispatcher": board } });
    const screen = await showApp();
    const row = (path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
    await expect.element(row("harbor / dispatcher")).toBeVisible();

    expect(boxOf(screen.getByRole("navigation")).width).toBe(sidebar);
    await expectShown(boardButton(screen, "atlas / dispatcher").getByText("1/2", { exact: true }), completion);
    for (const name of [
      "折叠所有项目",
      "新建会话池",
      "在 atlas 新建会话",
      "恢复项目 · harbor",
      "在 harbor 新建会话",
      "恢复会话池 · harbor / dispatcher",
      "任务板 · harbor / dispatcher",
      "命令行 · atlas",
      "命令行 · harbor",
      "设置",
    ]) {
      expect(takesPointer(screen.getByRole("button", { name, exact: true })), name).toBe(true);
    }
    // The button that collapses a project lies behind the strip's others, and is pressed by the project's name.
    for (const button of [boardButton(screen, "atlas / dispatcher"), row("atlas / dispatcher / worker-01"), nameOf(screen, "harbor")]) expect(takesPointer(button)).toBe(true);
    // Every name keeps some room.
    for (const name of screen.container.querySelectorAll(".swdesk-projectname, .swdesk-rowname, .swdesk-workertitle, .swdesk-workerwho")) expect(name.clientWidth).toBeGreaterThan(20);

    // The label of a dispatcher's row, what follows a worker's name, the app's mark, a strip's folder icon and chevron and
    // the foot's count go in the narrowest windows; a worker's label stays. 等你处理 there is the test of its heading.
    const seen = (part: string, within: Element = screen.container) => [...within.querySelectorAll(part)].map((each) => each.checkVisibility());
    expect(seen(".swdesk-rowline .swdesk-pill")).toEqual([wide, wide]);
    for (const part of [".swdesk-workermore", ".swdesk-mark", ".swdesk-projecttitle > svg", ".swdesk-chevron", ".swdesk-online"]) expect(new Set(seen(part)), part).toEqual(new Set([wide]));
    expect(seen(".swdesk-worker .swdesk-pill")).toEqual([true, true]);
    await expect.element(row("atlas / dispatcher / worker-01").getByText("worker-01", { exact: true })).toBeVisible();
    // The header keeps the selected session's label at every width.
    await expect.element(screen.getByRole("main").getByText("空闲")).toBeVisible();

    await nameOf(screen, "atlas").click();
    expect(seen(".swdesk-projectcounts")).toEqual([wide]);
  });

  describe("its right edge", () => {
    type Screen = Awaited<ReturnType<typeof showApp>>;
    const edge = (screen: Screen) => screen.getByRole("separator", { name: "侧边栏宽度" });
    const widthOf = (screen: Screen) => boxOf(screen.getByRole("navigation")).width;
    /** Drags the edge, held at its middle, so far that the sidebar would be `width` px wide. */
    const dragTo = (screen: Screen, width: number) =>
      edge(screen).dropTo(page.elementLocator(document.body), { sourcePosition: { x: 4, y: 400 }, targetPosition: { x: width + 4, y: 420 }, force: true });
    const board: Board = { tasks: [task(1, "修复登录", { status: "completed" }), task(2, "下载依赖")], slots: [] };
    const shown = () => backend({ sessions: workspaceWithWorkers, boards: { "atlas.dispatcher": board } });

    // session-workspace::US-002/AC-19, session-workspace::US-002/AC-17
    test("is dragged to make the sidebar narrower or wider within its limits, which the app keeps, and double-clicked for the sidebar's own width", async () => {
      shown();
      const screen = await showApp();
      const completion = boardButton(screen, "atlas / dispatcher").getByText("1/2", { exact: true });
      await expect.element(completion).toBeVisible();
      await projectStrip(screen, "atlas").click();
      await projectStrip(screen, "atlas").click();

      await dragTo(screen, 250);
      expect(widthOf(screen)).toBe(250);
      expect(boxOf(screen.getByRole("main")).left).toBe(250);
      await expectShown(completion, false);
      // The focus is where it was, not on the edge.
      await expect.element(projectStrip(screen, "atlas")).toHaveFocus();

      await dragTo(screen, 90);
      expect(widthOf(screen)).toBe(220);
      for (const name of screen.container.querySelectorAll(".swdesk-projectname, .swdesk-rowname, .swdesk-workertitle, .swdesk-workerwho")) expect(name.clientWidth).toBeGreaterThan(20);
      await dragTo(screen, 700);
      expect(widthOf(screen)).toBe(480);
      await expectShown(completion, true);
      await dragTo(screen, 400);

      await cleanup();
      const again = await showApp();
      await expect.element(edge(again)).toHaveAttribute("aria-valuenow", "400");
      expect(widthOf(again)).toBe(400);

      await edge(again).dblClick();
      expect(widthOf(again)).toBe(324);
    });

    // session-workspace-command-line::US-002/AC-06
    test.each([
      { counts: 2, more: [], title: "1 件等你批准或回答，1 个工作中", widths: [[324, true], [260, true], [250, false], [220, false]] },
      {
        counts: 3,
        more: [{ ...harborDispatcher, id: "$10", name: "dispatcher-4", state: "idle", unseen: "error" }],
        title: "1 件等你批准或回答，1 个出错停下，1 个工作中",
        widths: [[324, true], [320, true], [310, false], [260, false]],
      },
    ] as const)("leaves a project its name beside its restore button and $counts counts of one digit, without the folder icon where the sidebar has no room for both", async ({ more, title, widths }) => {
      const waiting: Session = { ...harborDispatcher, id: "$9", name: "dispatcher-2", state: "waiting" };
      const ended: Session = { ...harborDispatcher, id: "offline\u001f/work/harbor\u001fdispatcher-3", name: "dispatcher-3", created: 0, state: null, offline: { code: "restorable" } };
      backend({ sessions: [atlasDispatcher, harborDispatcher, waiting, ...more, ended] });
      const screen = await showApp();
      await nameOf(screen, "harbor").click();
      const strip = projectStrip(screen, "harbor");
      await expect.element(strip).toHaveAccessibleName(`harbor · ${title}`);
      await expect.element(screen.getByRole("button", { name: "恢复项目 · harbor" })).toBeVisible();
      const folder = strip.element().querySelector(".swdesk-projecttitle > svg")!;
      const room = (width: number) => [width, folder.checkVisibility(), nameOf(screen, "harbor").element().clientWidth > 15];

      for (const [width, icon] of widths) {
        await dragTo(screen, width);
        expect(widthOf(screen)).toBe(width);
        expect(room(width)).toEqual([width, icon, true]);
      }
    });

    // session-workspace::US-002/AC-19
    test("is moved by the arrow keys and dragged over an open drawer", async () => {
      shown();
      const screen = await showApp();
      await boardButton(screen, "atlas / dispatcher").click();
      await dragTo(screen, 300);
      expect(widthOf(screen)).toBe(300);

      (edge(screen).element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowRight}");
      expect(widthOf(screen)).toBe(280);
    });

    // session-workspace::US-002/AC-17, session-workspace::US-002/AC-19
    test("gives a narrow window no wider a sidebar than it has room for, and is not there in the narrowest", async () => {
      shown();
      const screen = await showApp();
      await dragTo(screen, 480);
      for (const [width, sidebar] of [[900, 450], [760, 260], [480, 166], [1200, 480]] as const) {
        await page.viewport(width, 780);
        expect(widthOf(screen), `${width}`).toBe(sidebar);
        expect((edge(screen).query() as HTMLElement | null) !== null, `${width}`).toBe(width > 480);
      }

      // What a drag gives there is what it shows.
      await page.viewport(760, 780);
      await dragTo(screen, 240);
      expect(widthOf(screen)).toBe(240);
      await dragTo(screen, 400);
      expect(widthOf(screen)).toBe(260);
      await page.viewport(1200, 780);
      expect(widthOf(screen)).toBe(260);

      // Its own width is not cut to what the narrow window shows of it.
      await page.viewport(760, 780);
      await edge(screen).dblClick();
      await page.viewport(1200, 780);
      expect(widthOf(screen)).toBe(324);
    });

    // session-workspace::US-002/AC-19
    test.each(["", "wide", "90", "9000"])("leaves the sidebar its own width when the one kept is %j", async (kept) => {
      localStorage.setItem("sidebar-width", kept);
      shown();
      const screen = await showApp();
      expect(widthOf(screen)).toBe(324);
    });
  });

  // session-workspace-creation::US-001/AC-08
  test("while Claude Code is missing no session that runs shows a state", async () => {
    const stateless = (session: Session): Session => ({ ...session, state: null });
    const board: Board = { tasks: [task(1, "修复登录", { status: "dispatched" })], slots: [holding("worker-01", 1)] };
    const standalone: Session = { ...atlasDispatcher, id: "$20", kind: "standalone", name: "session", created: 800, state: null };
    const ended: Session = { ...atlasWorkers[2]!, id: "offline\u001f/work/atlas\u001fdispatcher-qa\u001fworker-02", name: "worker-02", created: 0, state: null, offline: { code: "restorable" } };
    backend({ sessions: [...[atlasDispatcher, ...atlasWorkers.slice(0, 2), atlasQa, atlasWorkers[2]!].map(stateless), ended, standalone], boards: { "atlas.dispatcher": board }, missing: [["claude"]] });
    const screen = await showApp();
    await expect.element(screen.getByText("修复登录", { exact: true })).toBeVisible();

    // The offline worker's label and dot alone, as the first of its line has none.
    const sidebar = screen.getByRole("navigation", { name: "会话" }).element();
    expect([...sidebar.querySelectorAll(".swdesk-dot, .swdesk-starting, .swdesk-pill")]).toEqual([]);
    expect([...sidebar.querySelectorAll(".swdesk-free")].map((line) => [...line.querySelectorAll(".swdesk-freegroup")].map((group) => group.textContent))).toEqual([["worker-02"], ["worker-01", "已离线worker-02"]]);
    for (const icon of sidebar.querySelectorAll(".swdesk-rowicon")) {
      expect(getComputedStyle(icon).color).toBe("rgb(94, 91, 105)");
      expect(icon.querySelector("svg")!.getAnimations()).toEqual([]);
    }
  });

  // session-workspace::US-002/AC-03, session-workspace::REQ-002/AC-03
  test("selecting one of two same-named workers shows its dispatcher above it and its own terminal", async () => {
    const rust = backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$1");

    await screen.getByRole("button", { name: /^atlas \/ dispatcher \/ worker-01 · / }).click();

    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("atlas / dispatcher /");
    await expect.element(screen.getByRole("heading", { name: "worker-01", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("main").getByText("修复登录")).toBeVisible();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$5");

    await screen.getByRole("button", { name: /^atlas \/ dispatcher-qa \/ worker-01 · / }).click();

    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("atlas / dispatcher-qa /");
    // Idle and without a task, it has no subtitle.
    await expect.element(screen.getByRole("main").getByText("空闲")).toBeVisible();
    expect(screen.getByText("键盘验收").query()).toBeNull();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$7");
  });

  // session-workspace::US-002/AC-03
  test("selecting a dispatcher shows its project, name and title and its terminal", async () => {
    const rust = backend({ sessions: workspace });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$1");

    await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();

    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("harbor /");
    await expect.element(screen.getByRole("heading", { name: "dispatcher", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("main").getByText("发布调度")).toBeVisible();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$2");
  });
});

describe("the tasks that workers hold", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const worker = (number: number, fields: Partial<Session> = {}) => workerOf(atlasDispatcher, { id: `$2${number}`, name: `worker-0${number}`, state: "idle", task: `#${number} 旧的任务名`, ...fields });
  const asleep: Partial<Session> = { state: null, created: 0, offline: { code: "restorable" }, hibernated: { afterHours: 2 } };
  // A worker of atlas's dispatcher for each thing that can become of its task: the board is what counts, not the task
  // name the roster has.
  const pool = [
    atlasDispatcher,
    worker(1),
    worker(2),
    worker(3),
    worker(4),
    worker(5),
    // Its task was accepted.
    worker(6),
    worker(7, asleep),
    worker(8, asleep),
    worker(9, { state: "busy" }),
  ];
  const atlasBoard: Board = {
    tasks: [
      task(1, "修复登录", { status: "dispatched", slot: "worker-01" }),
      task(2, "整理发布说明", { status: "awaiting_acceptance", report: { slot: "worker-02", summary: "写好了", conversation: null } }),
      task(3, "下载依赖", { status: "failed", report: { slot: "worker-03", summary: "超时", conversation: null } }),
      task(4, "选择发布方式", { status: "gated", gate: { question: "怎样发布？", options: [] } }),
      task(5, "补充截图"),
      task(6, "核对清单", { status: "completed" }),
      task(7, "键盘验收", { status: "dispatched", slot: "worker-07" }),
      task(8, "复查文档", { status: "awaiting_acceptance", report: { slot: "worker-08", summary: "复查过", conversation: null } }),
      task(9, "搜索回归", { status: "dispatched", slot: "worker-09" }),
    ],
    slots: [
      holding("worker-01", 1),
      ...[2, 3, 4, 5].map((number) => holding(`worker-0${number}`, number, true)),
      { slot: "worker-06", dispatched: [6], holds: null },
      holding("worker-07", 7),
      holding("worker-08", 8, true),
      holding("worker-09", 9),
    ],
  };
  const boards = { "atlas.dispatcher": atlasBoard };
  const row = (screen: Screen, name: string) => screen.getByRole("button", { name: new RegExp(`^atlas / ${name === "dispatcher" ? name : `dispatcher / ${name}`}( ·|$)`) });
  const drawer = (screen: Screen) => screen.getByRole("dialog", { name: "atlas / dispatcher · 任务板", exact: true });
  const header = (screen: Screen) => screen.getByRole("main").getByLabelText("当前会话位置").element().closest("header")!;
  /** The dot in `element`: how it is drawn, and in which colour. */
  const dot = (element: Element) => {
    const style = getComputedStyle(element.querySelector(".swdesk-dot")!);
    const filled = style.backgroundColor !== "rgba(0, 0, 0, 0)";
    return `${filled ? "filled" : style.borderTopStyle === "dotted" ? "dotted" : "hollow"} ${style.borderTopColor}`;
  };
  const green = "rgb(30, 142, 85)";
  const amber = "rgb(217, 120, 15)";
  const purple = "rgb(138, 99, 184)";
  const red = "rgb(217, 69, 61)";
  const grey = "rgb(165, 161, 176)";
  const clear = "rgba(0, 0, 0, 0)";

  // session-workspace::US-002/AC-09, session-workspace::US-002/AC-13, session-workspace::US-002/AC-15,
  // session-workspace::US-002/AC-18, session-workspace-idle-stop::US-002/AC-01; which session shows what is the rule of
  // tests/shown.test.ts.
  test("each row shows its session's label, dot and tooltip in the colours of what became of the task", async () => {
    backend({ sessions: pool, boards });
    const screen = await showApp();
    await expect.element(row(screen, "worker-01").getByText("已停下")).toBeVisible();

    // worker-06 is free: its label stands before its name on the line of the pool's free workers.
    const free = screen.container.querySelector(".swdesk-free")!;
    const rows = ["dispatcher", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => `worker-0${number}`)].map((name) => {
      const element = row(screen, name).element();
      const label = name === "worker-06" ? free.querySelector(".swdesk-freeword")! : element.querySelector(".swdesk-pill")!;
      const { color, backgroundColor } = getComputedStyle(label);
      return [element.getAttribute("aria-label")!.replace("atlas / dispatcher / ", ""), element.getAttribute("title")!.split(" · ").slice(2).join(" · "), color, backgroundColor];
    });
    expect(rows).toEqual([
      ["atlas / dispatcher · 调度与派工 · 闸门 1", "任务板上有 1 个闸门等你决定", "rgb(143, 63, 6)", "rgb(248, 234, 223)"],
      ["worker-01 · #1 修复登录 · 已停下", "没有在运行，任务还没有交报告", "rgb(94, 91, 105)", clear],
      ["worker-02 · #2 整理发布说明 · 待验收", "已交报告，等验收", "rgb(104, 72, 145)", clear],
      ["worker-03 · #3 下载依赖 · 失败", "报告没能做完，等处理", "rgb(153, 27, 27)", clear],
      ["worker-04 · #4 选择发布方式 · 闸门", "任务有一个闸门没有答复", "rgb(143, 63, 6)", "rgb(248, 234, 223)"],
      ["worker-05 · #5 补充截图 · 待派工", "闸门已答复，等任务派回来", "rgb(94, 91, 105)", clear],
      ["worker-06 · 空闲", "", "rgb(94, 91, 105)", clear],
      ["worker-07 · #7 键盘验收 · 已休眠", "已休眠，任务还没有交报告", "rgb(94, 91, 105)", clear],
      ["worker-08 · #8 复查文档 · 待验收", "已交报告，等验收，会话已休眠", "rgb(104, 72, 145)", clear],
      ["worker-09 · #9 搜索回归 · 工作中", "", "rgb(19, 99, 57)", clear],
    ]);
    expect(free.textContent).toBe("空闲worker-06");
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => dot(number === 6 ? free : row(screen, `worker-0${number}`).element()))).toEqual([
      `hollow ${green}`,
      `filled ${purple}`,
      `filled ${red}`,
      `filled ${amber}`,
      `hollow ${grey}`,
      `hollow ${grey}`,
      `dotted ${green}`,
      `dotted ${purple}`,
      `filled ${green}`,
    ]);
  });

  // session-workspace::US-002/AC-02, session-workspace::US-002/AC-04, session-workspace::US-002/AC-09,
  // session-workspace-task-board::US-005/AC-02, session-workspace-task-board::US-005/AC-04
  test("the detail header, the board's header and the cards show what the rows do, and an offline selection how its session ended", async () => {
    backend({ sessions: pool, boards });
    const screen = await showApp();

    await row(screen, "worker-02").click();
    await expect.element(screen.getByRole("heading", { name: "worker-02", exact: true })).toBeVisible();
    expect(header(screen).textContent).toBe("atlas / dispatcher /worker-02#2 整理发布说明待验收");
    expect(dot(header(screen))).toBe(`filled ${purple}`);
    expect(getComputedStyle(header(screen).querySelector(".swdesk-pill")!).backgroundColor).toBe("rgb(236, 229, 244)");

    await row(screen, "worker-08").click();
    const ended = screen.getByRole("region", { name: "离线会话" });
    await expect.element(ended.getByText("已休眠", { exact: true })).toBeVisible();
    await expect.element(ended.getByText("空闲超过 2 小时，已自动休眠。主会话给它派活时会自动接回。")).toBeVisible();
    expect(header(screen).textContent).toBe("atlas / dispatcher /worker-08#8 复查文档待验收");

    await boardButton(screen, "atlas / dispatcher").click();
    const boardHeader = () => drawer(screen).getByRole("heading", { name: "任务板" }).element().closest("header")!;
    await expect.element(drawer(screen).getByText("闸门 1", { exact: true })).toBeVisible();
    expect(dot(boardHeader())).toBe(`filled ${amber}`);
    const card = (number: number) => drawer(screen).getByRole("article").filter({ hasText: `#${number}` }).getByText(/^工位/).element();
    expect([1, 7, 9].map((number) => [card(number).textContent, dot(card(number))])).toEqual([
      ["工位 worker-01已停下", `hollow ${green}`],
      ["工位 worker-07已休眠", `dotted ${green}`],
      ["工位 worker-09工作中", `filled ${green}`],
    ]);
  });

  // session-workspace-topology::US-001/AC-06, session-workspace-topology::US-001/AC-10, session-workspace-topology::US-001/AC-11 and
  // docs/specs/session-workspace-topology.md, "A task's node"
  test("in the topology a worker shows what its row does, in 工位 and on the task it holds, whose status is said beside a label that is another", async () => {
    // worker-10 works again after its report.
    const board = {
      tasks: [...atlasBoard.tasks, task(10, "归档记录", { status: "awaiting_acceptance", report: { slot: "worker-10", summary: "归档了", conversation: null } })],
      slots: [...atlasBoard.slots, holding("worker-10", 10, true)],
    };
    backend({ sessions: [...pool, { ...worker(10, { state: "busy" }), name: "worker-10" }], boards: { "atlas.dispatcher": board } });
    const screen = await showApp();
    await expect.element(row(screen, "worker-01").getByText("已停下")).toBeVisible();
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();
    const within = (selector: string) => [...topologyOf(screen).element().querySelectorAll(selector)];

    const tasks = within("[data-task]").sort((one, other) => Number(one.getAttribute("data-task")) - Number(other.getAttribute("data-task")));
    expect(tasks.map(shownText)).toEqual([
      "#1 修复登录 worker-01 已停下",
      "#2 整理发布说明 worker-02 待验收",
      "#3 下载依赖 worker-03 失败",
      "#4 选择发布方式 worker-04 闸门",
      "#5 补充截图 可开工 worker-05 待派工",
      "#6 核对清单",
      "#7 键盘验收 worker-07 已休眠",
      "#8 复查文档 worker-08 待验收",
      "#9 搜索回归 worker-09 工作中",
      "#10 归档记录 待验收 worker-10 工作中",
    ]);
    const pooled = within(".swtopo-sessions > .swtopo-session");
    expect(pooled.map(shownText)).toEqual([
      "worker-01 已停下 #1",
      "worker-02 待验收 #2",
      "worker-03 失败 #3",
      "worker-04 闸门 #4",
      "worker-05 待派工 #5",
      "worker-06 空闲",
      "worker-07 已休眠 #7",
      "worker-08 待验收 #8",
      "worker-09 工作中 #9",
      "worker-10 工作中 #10",
    ]);

    // Each node has its row's dot, its label's colours and its tooltip, which in 工位 says that the worker's task is found from there.
    const look = (element: Element) => {
      const { color, backgroundColor } = getComputedStyle(element.querySelector(".swdesk-pill")!);
      return [dot(element), color, backgroundColor];
    };
    for (const node of [...pooled, ...tasks.flatMap((each) => [...each.querySelectorAll(".swtopo-session")])]) {
      const name = node.querySelector(".swtopo-name")!.textContent;
      if (name === "worker-06") continue;
      const inRow = row(screen, name).element();
      const tooltip = inRow.getAttribute("title")!;
      expect(look(node)).toEqual(look(inRow));
      expect(node.getAttribute("title")).toBe(pooled.includes(node) ? tooltip.replace(" · #", " · 定位到 #") : tooltip);
    }
    expect(pooled[0]!.getAttribute("title")).toBe("worker-01 · 定位到 #1 修复登录 · 没有在运行，任务还没有交报告");
    expect([dot(pooled[5]!), pooled[5]!.getAttribute("title")]).toEqual([`hollow ${grey}`, "worker-06"]);
    const dispatcher = within("header > .swtopo-session")[0]!;
    expect([shownText(dispatcher), dispatcher.getAttribute("title")]).toEqual(["dispatcher 闸门 1", row(screen, "dispatcher").element().getAttribute("title")]);
    expect(getComputedStyle(dispatcher.querySelector(".swdesk-rowicon")!).color).toBe(amber);

    // The mark of each task names its status, and has the status's colour.
    const marks = tasks.map((each) => each.querySelector<HTMLElement>("[role=img]")!);
    const names = ["进行中", "待验收", "失败", "闸门", "可开工", "已完成", "进行中", "待验收", "进行中", "待验收"];
    expect(marks.map((mark) => [mark.title, mark.getAttribute("aria-label")])).toEqual(names.map((name) => [name, name]));
    expect(marks.slice(0, 5).map((mark) => getComputedStyle(mark).borderTopColor)).toEqual([green, purple, red, amber, grey]);
    expect([getComputedStyle(marks[5]!).color, marks[5]!.querySelector("path")!.getAttribute("d")]).toEqual([green, "m9 12 2 2 4-4"]);
    expect([3, 2].map((at) => getComputedStyle(tasks[at]!).borderTopColor)).toEqual([amber, red]);
  });

  // session-workspace::US-002/AC-13
  test.each([
    { state: "idle", icon: amber, label: "闸门 1", dotIs: amber },
    { state: "busy", icon: green, label: "闸门 1", dotIs: amber },
    { state: "waiting", icon: amber, label: "等你处理", dotIs: amber },
  ] as const)("a dispatcher that is $state with a gate on its board has $label, its dot amber", async ({ state, icon, label, dotIs }) => {
    backend({ sessions: [{ ...atlasDispatcher, state }], boards });
    const screen = await showApp();
    await expect.element(row(screen, "dispatcher").getByText(label, { exact: true })).toBeVisible();

    expect(getComputedStyle(row(screen, "dispatcher").element().querySelector(".swdesk-rowicon")!).color).toBe(icon);
    expect(header(screen).textContent).toBe(`atlas /dispatcher调度与派工${label}`);
    expect(dot(header(screen))).toBe(`filled ${dotIs}`);
  });

  // session-workspace-task-board::US-005/AC-07, session-workspace-task-board::US-005/AC-01, task-board::REQ-007/AC-02
  test("a change of the board reaches the sidebar with the drawer closed, and both by one read while it is open", async () => {
    const rust = backend({ sessions: [...pool.slice(0, 3), harborDispatcher], boards });
    const screen = await showApp();
    const reads = () => rust.calls("read_task_board").map(({ dispatcher }) => dispatcher);
    await expect.element(row(screen, "worker-02").getByText("待验收")).toBeVisible();
    expect(reads()).toEqual(["atlas.dispatcher", "harbor.dispatcher"]);
    // The board's completion is on its button; harbor's board has no task, and so none.
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveTextContent("1/9");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("title", "任务板 · 1/9 已完成");
    await expect.element(boardButton(screen, "harbor / dispatcher")).toHaveAttribute("title", "任务板");
    expect(boardButton(screen, "harbor / dispatcher").element().textContent).toBe("");

    const accepted = { ...atlasBoard, tasks: atlasBoard.tasks.map((each) => (each.number === 2 ? { ...each, status: "completed" as const } : each)), slots: atlasBoard.slots.map((each) => (each.slot === "worker-02" ? { ...each, holds: null } : each)) };
    rust.changeBoard("atlas.dispatcher", accepted);
    await act(() => emit("board-message", "a board of no dispatcher here"));
    await act(() => emit("board-message", "atlas.dispatcher"));

    await expect.element(row(screen, "worker-02")).toHaveAttribute("aria-label", "atlas / dispatcher / worker-02 · 空闲");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveTextContent("2/9");
    expect(reads()).toEqual(["atlas.dispatcher", "harbor.dispatcher", "atlas.dispatcher"]);

    await boardButton(screen, "atlas / dispatcher").click();
    await expect.element(drawer(screen).getByRole("article").filter({ hasText: "#1" }).getByText(/^工位/)).toBeVisible();
    rust.changeBoard("atlas.dispatcher", { ...accepted, tasks: accepted.tasks.map((each) => (each.number === 1 ? { ...each, title: "修好登录" } : each)) });
    await act(() => emit("board-message", "atlas.dispatcher"));

    await expect.element(drawer(screen).getByRole("article").filter({ hasText: "修好登录" })).toBeVisible();
    expect(row(screen, "worker-01").element().getAttribute("aria-label")).toBe("atlas / dispatcher / worker-01 · #1 修好登录 · 已停下");
    expect(reads().slice(3)).toEqual(["atlas.dispatcher", "atlas.dispatcher"]);
  });

  // session-workspace::US-002/AC-14 and docs/specs/session-workspace.md, the failure-mode row "A dispatcher's board cannot be read"
  test("while a board cannot be read its idle workers have no label and its dispatcher no gates, until a read finds it again", async () => {
    const rust = backend({ sessions: pool.slice(0, 3), boards: { "atlas.dispatcher": "invalid task board records" } });
    const screen = await showApp();
    const without = row(screen, "worker-01");
    await expect.element(without).toHaveAttribute("title", "worker-01 · 任务板读不出来，不知道它手上有没有任务");
    await expect.element(without).toHaveAttribute("aria-label", "atlas / dispatcher / worker-01");
    await expect.element(row(screen, "dispatcher")).toHaveAttribute("aria-label", "atlas / dispatcher · 调度与派工 · 空闲");
    expect(screen.container.querySelector(".swdesk-free")!.textContent).toBe("任务板读不出来worker-01worker-02");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("title", "任务板");

    await without.click();
    await expect.element(screen.getByRole("heading", { name: "worker-01", exact: true })).toBeVisible();
    expect(header(screen).textContent).toBe("atlas / dispatcher /worker-01");
    expect(header(screen).querySelector(".swdesk-dot")).toBeNull();

    rust.changeBoard("atlas.dispatcher", atlasBoard);
    await act(() => emit("board-message", "atlas.dispatcher"));
    await expect.element(without.getByText("已停下")).toBeVisible();
    await expect.element(row(screen, "dispatcher").getByText("闸门 1")).toBeVisible();
  });

  // session-workspace::US-002/AC-10, session-workspace-task-board::US-005/AC-04
  test("a worker just dispatched turns a loader in its row and on its card, and has stopped at the first refresh after 15 seconds", async () => {
    // Only the clock is faked: the window's refresh keeps its real timer.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const dispatchedAt = Date.parse("2026-12-30T09:00:00.000Z");
      vi.setSystemTime(new Date(dispatchedAt + 10_000));
      const board = { tasks: atlasBoard.tasks.slice(0, 1), slots: [holding("worker-01", 1, false, new Date(dispatchedAt).toISOString())] };
      backend({ sessions: pool.slice(0, 2), boards: { "atlas.dispatcher": board } });
      const screen = await showApp();
      await expect.element(row(screen, "worker-01")).toHaveAttribute("aria-label", "atlas / dispatcher / worker-01 · #1 修复登录");
      await boardButton(screen, "atlas / dispatcher").click();
      const slot = drawer(screen).getByRole("article").getByText(/^工位/);
      await expect.element(slot).toBeVisible();
      expect([icon(row(screen, "worker-01")), icon(slot), slot.element().textContent]).toEqual([[loaderCircle, true], [loaderCircle, true], "工位 worker-01"]);

      vi.setSystemTime(new Date(dispatchedAt + 15_000));

      await expect.element(row(screen, "worker-01").getByText("已停下")).toBeVisible();
      expect(slot.element().textContent).toBe("工位 worker-01已停下");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what waits for the owner", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const gate = (number: number, question: string): BoardTask => task(number, `任务 ${number}`, { status: "gated", gate: { question, options: [] } });
  const board = (...tasks: BoardTask[]): Board => ({ tasks, slots: [] });
  const gates = (count: number) => board(...Array.from({ length: count }, (_, at) => gate(at + 1, `问题 ${at + 1}？`)));
  const notes = { project: "notes", projectKey: "/work/notes", folder: "/work/notes" };
  const notesOffline: Session = { ...atlasDispatcher, ...notes, id: "offline\u001f/work/notes\u001flead", name: "lead", created: 0, state: null, board: "notes.lead", offline: { code: "restorable" } };
  const notesChat: Session = { ...atlasDispatcher, ...notes, id: "$20", kind: "standalone", name: "chat", board: null, state: "waiting", waitingFor: "input needed", title: "记要点" };
  // In the sidebar's order: a gate of atlas's first dispatcher, a prompt of its second worker, one of atlas's second
  // dispatcher, which Claude Code does not list, a gate of harbor's dispatcher and a prompt of a standalone session. The
  // gate of the offline dispatcher of notes is none of them.
  const sessions = [
    atlasDispatcher,
    atlasWorkers[0]!,
    { ...atlasWorkers[1]!, waitingFor: "permission prompt" },
    atlasQa,
    atlasWorkers[2]!,
    harborDispatcher,
    notesOffline,
    notesChat,
  ];
  const boards = { "atlas.dispatcher": board(gate(2, "用哪个数据库？")), "harbor.dispatcher": board(gate(1, "今晚发布吗？")), "notes.lead": board(gate(4, "还做吗？")) };
  const all = [
    ["用哪个数据库？", "atlas · dispatcher闸门 #2"],
    ["要你批准一个操作", "atlas · worker-02 · 整理发布说明终端"],
    ["终端里有提示等你", "atlas · dispatcher-qa终端"],
    ["今晚发布吗？", "harbor · dispatcher闸门 #1"],
    ["有一个问题要你回答", "notes · chat终端"],
  ];

  const block = (screen: Screen) => screen.getByRole("region", { name: "等你处理", exact: true });
  const heading = (screen: Screen) => block(screen).getByTitle("跳到下一件", { exact: true });
  const item = (screen: Screen, question: string) => block(screen).getByRole("button", { name: new RegExp(`^${question}`) });
  /** Each item's question and the line under it. */
  const items = (screen: Screen) => [...screen.container.querySelectorAll(".swdesk-ask")].map((each) => [...each.children].map((line) => line.textContent));
  const list = (screen: Screen) => screen.container.querySelector<HTMLElement>(".swdesk-projects")!;
  const rowOf = (screen: Screen, path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
  /** The path of the session whose row is selected. */
  const chosen = (screen: Screen) => screen.container.querySelector('.swdesk-row[aria-pressed="true"]')?.getAttribute("aria-label")?.split(" · ")[0];
  async function change(rust: ReturnType<typeof backend>, name: string, changed: Board) {
    rust.changeBoard(name, changed);
    await act(() => emit("board-message", name));
  }

  // session-workspace-waiting::US-007/AC-01, session-workspace-waiting::US-007/AC-02; the order within a project and the words are the rule
  // of tests/asks.test.ts.
  test("is listed above the projects in their order, a collapsed one's too and an offline dispatcher's gate not, until nothing waits", async () => {
    const rust = backend({ sessions, boards });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理5");
    expect(block(screen).element().getBoundingClientRect().bottom).toBeLessThanOrEqual(list(screen).getBoundingClientRect().top);

    await projectStrip(screen, "harbor").click();
    await expect.element(rowOf(screen, "harbor / dispatcher")).not.toBeInTheDocument();
    await block(screen).getByRole("button", { name: "还有 2 件", exact: true }).click();

    expect(items(screen)).toEqual(all);
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理5");
    // The dispatcher's row counts the same gate.
    await expect.element(rowOf(screen, "atlas / dispatcher").getByText("闸门 1", { exact: true })).toBeVisible();

    rust.list([atlasDispatcher, atlasWorkers[0]!]);
    await expect.element(item(screen, "有一个问题要你回答")).not.toBeInTheDocument();
    expect(items(screen)).toEqual(all.slice(0, 1));
    await change(rust, "atlas.dispatcher", board());
    await expect.poll(() => block(screen).query()).toBeNull();
  });

  // session-workspace-waiting::US-007/AC-07, session-workspace::US-002/AC-01
  test("is counted on the strip of a collapsed project beside its busy sessions, each number only when it is not 0", async () => {
    const quiet: Session = { ...atlasDispatcher, id: "$40", project: "quiet", projectKey: "/work/quiet", board: "quiet.dispatcher" };
    backend({ sessions: [...sessions, quiet], boards });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理5");
    const counts = () => ["atlas", "harbor", "notes", "quiet"].map((name) => [projectStrip(screen, name).element().textContent, projectStrip(screen, name).element().querySelector(".swdesk-projectcounts")?.getAttribute("title")]);
    expect(counts()).toEqual(["atlas", "harbor", "notes", "quiet"].map((name) => [name, undefined]));

    await screen.getByRole("button", { name: "折叠所有项目" }).click();

    expect(counts()).toEqual([
      ["atlas31", "3 件等你批准或回答，1 个工作中"],
      ["harbor11", "1 件等你批准或回答，1 个工作中"],
      ["notes1", "1 件等你批准或回答"],
      ["quiet", undefined],
    ]);
    const strip = projectStrip(screen, "atlas");
    await expect.element(strip).toHaveAttribute("aria-label", "atlas · 3 件等你批准或回答，1 个工作中");
    // Each number after its dot, and both before the strip's buttons.
    const marks = [...strip.element().querySelectorAll(".swdesk-projectcounts .swdesk-dot")];
    expect(marks.map((dot) => getComputedStyle(dot).backgroundColor)).toEqual(["rgb(217, 120, 15)", "rgb(30, 142, 85)"]);
    expect(marks.flatMap((dot) => dot.getAnimations())).toEqual([]);
    expect(boxOf(strip.getByTitle("3 件等你批准或回答，1 个工作中")).right).toBeLessThanOrEqual(boxOf(screen.getByRole("button", { name: "在 atlas 新建会话" })).left);

    // The numbers are a part of the strip that expands the project.
    await strip.getByTitle("3 件等你批准或回答，1 个工作中").click();
    await expect.element(strip).toHaveAttribute("aria-expanded", "true");
  });

  // session-workspace-waiting::US-007/AC-02 and docs/specs/session-workspace.md, the failure-mode row "A gate's question … holds line
  // breaks, markup or a link"
  test("has a question cut with … on one line and whole in its tooltip, line breaks, markup and links being plain text", async () => {
    const questions = [
      `登录服务的会话存在哪里？\n沿用现在的 Redis，\n还是搬到 Postgres？${"搬的话要停机。".repeat(20)}`,
      "<b>加粗</b> <img src=x onerror=alert(1)>",
      "照 https://example.com/plan 做吗？",
    ];
    backend({ sessions: [atlasDispatcher], boards: { "atlas.dispatcher": board(...questions.map((question, at) => gate(at + 1, question))) } });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理3");

    const shown = [...screen.container.querySelectorAll<HTMLElement>(".swdesk-asktext")];
    expect(shown.map((each) => each.textContent)).toEqual(questions);
    expect(shown.every((each) => each.childElementCount === 0)).toBe(true);
    expect(shown.map((each) => each.offsetHeight)).toEqual([18, 18, 18]);
    expect(shown[0]!.scrollWidth).toBeGreaterThan(shown[0]!.clientWidth);
    expect(getComputedStyle(shown[0]!).textOverflow).toBe("ellipsis");
    expect(shown.map((each) => each.closest("button")!.title)).toEqual(questions.map((question, at) => `${question} · atlas / dispatcher · #${at + 1} 任务 ${at + 1}`));
  });

  // session-workspace-waiting::US-007/AC-03
  test("shows three items of more, all of them on 还有 n 件 in two fifths of the window's height, and three again on 收起 and after there were three", async () => {
    const rust = backend({ sessions: [atlasDispatcher], boards: { "atlas.dispatcher": gates(3) } });
    const screen = await showApp();
    const more = (name: string) => block(screen).getByRole("button", { name, exact: true });
    await expect.poll(() => items(screen).length).toBe(3);
    expect(block(screen).getByRole("button", { name: /^(还有|收起)/ }).query()).toBeNull();

    await change(rust, "atlas.dispatcher", gates(4));
    await more("还有 1 件").click();
    expect(items(screen)).toHaveLength(4);
    await expect.element(more("收起")).toHaveFocus();

    await more("收起").click();
    expect(items(screen).map(([question]) => question)).toEqual(["问题 1？", "问题 2？", "问题 3？"]);
    await expect.element(more("还有 1 件")).toHaveFocus();

    // All of them are shown, then there are three, then more again.
    await more("还有 1 件").click();
    await change(rust, "atlas.dispatcher", gates(3));
    await expect.poll(() => items(screen).length).toBe(3);
    await change(rust, "atlas.dispatcher", gates(20));
    await expect.element(more("还有 17 件")).toBeVisible();
    expect(items(screen)).toHaveLength(3);

    await more("还有 17 件").click();
    expect(items(screen)).toHaveLength(20);
    const shown = screen.container.querySelector(".swdesk-asklist")!;
    expect(shown.clientHeight).toBe(780 * 0.4);
    expect(shown.scrollHeight).toBeGreaterThan(shown.clientHeight);
  });

  // session-workspace-waiting::US-007/AC-04
  test.each([
    { over: "the settings", open: /^设置$/, part: "region", named: "设置" },
    { over: "the creation card", open: /^新建会话池$/, part: "region", named: "新建会话池" },
    { over: "a task board", open: /^任务板 · atlas \/ dispatcher · /, part: "dialog", named: "atlas / dispatcher · 任务板" },
  ] as const)("choosing an item over $over shows its session in its terminal and keeps the focus", async ({ open, part, named }) => {
    const rust = backend({ sessions, boards });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$1");
    await screen.getByRole("button", { name: open }).click();
    await expect.element(screen.getByRole(part, { name: named, exact: true })).toBeVisible();

    await item(screen, "要你批准一个操作").click();

    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$6");
    await expect.element(screen.getByRole(part, { name: named, exact: true })).not.toBeInTheDocument();
    expect(chosen(screen)).toBe("atlas / dispatcher / worker-02");
    await expect.element(item(screen, "要你批准一个操作")).toHaveFocus();
  });

  // session-workspace-waiting::US-007/AC-04, session-workspace::US-002/AC-16
  test("choosing a gate expands its dispatcher's project and brings the dispatcher's row into view, clear of the strip and of the list's end, also when it is selected already", async () => {
    // Too low for the list, whose last project is out of view.
    await page.viewport(1200, 520);
    const harborWorkers = [1, 2, 3, 4, 5, 6].map((n) => workerOf(harborDispatcher, { id: `$3${n}`, name: `worker-0${n}`, state: "busy", task: null }));
    const rust = backend({ sessions: [...sessions.slice(0, 6), ...harborWorkers], boards });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理4");
    await block(screen).getByRole("button", { name: "还有 1 件", exact: true }).click();
    await projectStrip(screen, "harbor").click();
    const row = rowOf(screen, "harbor / dispatcher");
    await expect.element(row).not.toBeInTheDocument();
    /**
     * The room between the strip and the row, and between the row and the list's last 18 px, where the cards fade out: below
     * 0 where the row does not stand clear.
     */
    const room = () => {
      const [at, strip, view] = [boxOf(row), boxOf(projectStrip(screen, "harbor").element().parentElement!), boxOf(list(screen))];
      return Math.min(at.top - Math.max(view.top, strip.bottom), view.bottom - 18 - at.bottom);
    };

    await item(screen, "今晚发布吗？").click();

    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$2");
    expect(chosen(screen)).toBe("harbor / dispatcher");
    expect(room()).toBeGreaterThanOrEqual(0);

    // The owner scrolls past it, then back to the top, and chooses it again each time.
    for (const scrollTop of [10_000, 0]) {
      list(screen).scrollTop = scrollTop;
      await expect.poll(room).toBeLessThan(0);
      await item(screen, "今晚发布吗？").click();
      expect(room()).toBeGreaterThanOrEqual(0);
    }
    await expect.element(item(screen, "今晚发布吗？")).toHaveFocus();
  });

  // session-workspace-waiting::US-007/AC-05, session-workspace::US-002/AC-17
  test.each([{ width: 1200 }, { width: 410 }])("the heading goes round through the items' sessions and keeps the focus, at $width px", async ({ width }) => {
    await page.viewport(width, 780);
    backend({ sessions: [...sessions.slice(0, 2), harborDispatcher, atlasWorkers[1]!, notesChat], boards: { ...boards, "atlas.dispatcher": gates(2) } });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理5");
    // A narrow sidebar has the heading alone.
    await expectShown(block(screen).getByText("问题 1？", { exact: true }), width > 480);
    expect(chosen(screen)).toBe("atlas / dispatcher");

    // From atlas's dispatcher, which is shown and has two items.
    const seen = [];
    for (let step = 0; step < 4; step++) {
      await heading(screen).click();
      seen.push(chosen(screen));
      await expect.element(heading(screen)).toHaveFocus();
    }
    expect(seen).toEqual(["atlas / dispatcher / worker-02", "harbor / dispatcher", "notes / chat", "atlas / dispatcher"]);

    // While the settings are shown, and after a session without an item: the first.
    await heading(screen).click();
    await settingsButton(screen).click();
    await expect.poll(() => chosen(screen)).toBeUndefined();
    await heading(screen).click();
    expect(chosen(screen)).toBe("atlas / dispatcher");
    await rowOf(screen, "atlas / dispatcher / worker-01").click();
    await heading(screen).click();
    expect(chosen(screen)).toBe("atlas / dispatcher");
  });

  describe("above a list of projects that is too long for the window", () => {
    // notes with six workers is the last project; the list shows some of them only once it is scrolled.
    const notesLead: Session = { ...notesOffline, id: "$30", created: 700, state: "idle", offline: null };
    const notesWorkers = [1, 2, 3, 4, 5, 6].map((n) => workerOf(notesLead, { id: `$3${n}`, name: `worker-0${n}`, state: "busy", task: null }));
    const long = [atlasDispatcher, atlasWorkers[0]!, { ...atlasQa, state: "idle" as const }, harborDispatcher, notesLead, ...notesWorkers];
    const top = (screen: Screen, path: string) => rowOf(screen, path).element().getBoundingClientRect().top;
    /** Scrolls the list to `scrollTop`, or as far as it goes, and returns once the window has been told of it. */
    const scroll = (view: HTMLElement, scrollTop: number) =>
      new Promise((resolve) => {
        view.addEventListener("scroll", resolve, { once: true });
        view.scrollTop = scrollTop;
      });

    beforeEach(async () => {
      await page.viewport(1200, 420);
    });

    // session-workspace-waiting::US-007/AC-06
    test("comes, grows and goes without moving the rows of a list that is scrolled, also at its end", async () => {
      const rust = backend({ sessions: long });
      const screen = await showApp();
      await expect.element(rowOf(screen, "notes / lead / worker-06")).toBeInTheDocument();
      const view = list(screen);
      const row = "notes / lead / worker-05";

      // To its end, then a little back.
      for (const to of [1000, 60]) {
        await scroll(view, to);
        expect(view.scrollTop).toBeGreaterThan(50);
        const was = top(screen, row);
        for (const [count, shown] of [[1, 1], [2, 2], [5, 3], [0, 0]] as const) {
          await change(rust, "atlas.dispatcher", gates(count));
          await expect.poll(() => items(screen).length).toBe(shown);
          expect(top(screen, row)).toBeCloseTo(was, 0);
        }
      }
    });

    // session-workspace-waiting::US-007/AC-06: the rows above change with the block, as they do when a worker comes or goes.
    test("comes and goes without moving the rows of a list whose earlier rows change at the same time", async () => {
      const rust = backend({ sessions: long });
      const screen = await showApp();
      await expect.element(rowOf(screen, "notes / lead / worker-06")).toBeInTheDocument();
      await scroll(list(screen), 1000);
      const row = "notes / lead / worker-05";
      const was = top(screen, row);

      rust.list([long[0]!, long[1]!, atlasWorkers[1]!, ...long.slice(2)]);
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-02")).toBeInTheDocument();
      expect(items(screen)).toHaveLength(1);
      expect(top(screen, row)).toBeCloseTo(was, 0);

      rust.list(long);
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-02")).not.toBeInTheDocument();
      expect(items(screen)).toHaveLength(0);
      expect(top(screen, row)).toBeCloseTo(was, 0);

      // Between a row that has passed under its project's strip and the first one below the strip.
      expect(top(screen, "notes / lead")).toBeLessThan(boxOf(projectStrip(screen, "notes").element().parentElement!).bottom);
      rust.list([...long.slice(0, 5), workerOf(notesLead, { id: "$39", name: "worker-09", state: "waiting", task: null }), ...notesWorkers]);
      await expect.element(rowOf(screen, "notes / lead / worker-09")).toBeInTheDocument();
      expect(items(screen)).toHaveLength(1);
      expect(top(screen, row)).toBeCloseTo(was, 0);
    });

    // session-workspace-waiting::US-007/AC-06
    test("leaves a list at its top there", async () => {
      const rust = backend({ sessions: long });
      const screen = await showApp();
      await expect.element(rowOf(screen, "atlas / dispatcher")).toBeVisible();

      await change(rust, "atlas.dispatcher", gates(3));

      await expect.poll(() => items(screen).length).toBe(3);
      expect(list(screen).scrollTop).toBe(0);
      await expect.element(projectStrip(screen, "atlas")).toBeVisible();
    });

    // session-workspace-waiting::US-007/AC-06: all of the items take two fifths of the window's height, so the block changes with it.
    test("changes its height with the window's without moving the rows", async () => {
      backend({ sessions: long, boards: { "atlas.dispatcher": gates(20) } });
      const screen = await showApp();
      await block(screen).getByRole("button", { name: "还有 17 件", exact: true }).click();
      await scroll(list(screen), 150);
      const was = top(screen, "notes / lead");
      const height = block(screen).element().clientHeight;

      await page.viewport(1200, 470);

      await expect.poll(() => [block(screen).element().clientHeight, top(screen, "notes / lead")]).toEqual([height + 20, was]);
    });

    // session-workspace-creation::US-006/AC-02
    test.each([{ at: "at its top" }, { at: "scrolled" }])("comes and goes while a project's create menu stays under its button, the list $at", async ({ at }) => {
      const rust = backend({ sessions: long });
      const screen = await showApp();
      const project = at === "scrolled" ? "notes" : "atlas";
      const create = screen.getByRole("button", { name: `在 ${project} 新建会话`, exact: true });
      await expect.element(create).toBeInTheDocument();
      if (at === "scrolled") await scroll(list(screen), 1000);
      await create.click();
      const menu = screen.getByRole("menu");
      await expect.element(menu).toBeVisible();
      const gap = () => menu.element().getBoundingClientRect().top - create.element().getBoundingClientRect().bottom;
      expect(gap()).toBe(4);

      for (const count of [3, 0]) {
        await change(rust, "atlas.dispatcher", gates(count));
        await expect.poll(() => items(screen).length).toBe(count);
        // The scroll this makes is told to the menu before the next frame.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await expect.element(menu).toBeVisible();
        expect(gap()).toBe(4);
      }
    });
  });

  // session-workspace-creation::US-001/AC-08
  test("is the gates alone while Claude Code is missing, and nothing while tmux is", async () => {
    // Without Claude Code the Rust side lists every session without a state.
    const stateless = sessions.map((each) => ({ ...each, state: null, waitingFor: null }));
    backend({ sessions: stateless, boards, missing: [["claude"], ["tmux"]] });
    const screen = await showApp();
    await expect.poll(() => heading(screen).query()?.textContent).toBe("等你处理2");
    expect(items(screen)).toEqual([all[0], all[3]]);

    await screen.getByRole("button", { name: "新建会话池", exact: true }).click();
    await screen.getByRole("button", { name: "重新检测" }).click();

    await expect.element(screen.getByText("找不到 tmux", { exact: true })).toBeVisible();
    expect(block(screen).query()).toBeNull();
    expect(screen.container.querySelector(".swdesk-foot")!.textContent).toBe("设置");
  });
});

describe("the terminal", () => {
  /** Prints `text` for the terminal of the window that `rust` was last asked to show a session in, or for `terminal`. */
  const print = (rust: ReturnType<typeof backend>, text: string, terminal = rust.calls("select_session").at(-1)!.terminal) =>
    emit("terminal-output", { terminal, bytes: [...new TextEncoder().encode(text)] });
  /** The terminals the window has: the region that shows each, and the call after which it is there. */
  const terminals = [
    { of: "a session", region: "终端", call: "select_session" },
    { of: "a command line", region: "命令行", call: "show_command_line" },
  ] as const;
  /** The app showing one of `terminals`, with what prints for it. */
  async function showTerminal({ region, call }: (typeof terminals)[number]) {
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    if (call === "show_command_line") await commandLineButton(screen).click();
    await expect.poll(() => rust.calls(call).length).toBeGreaterThan(0);
    return { rust, terminal: screen.getByRole("region", { name: region, exact: true }), print: (text: string) => print(rust, text, rust.calls(call).at(-1)!.terminal) };
  }

  // session-workspace::REQ-003/AC-01, session-workspace-command-line::REQ-001/AC-01
  test.each(terminals)("opens a web link on ⌘-click and leaves a plain click to $of", async (shown) => {
    const { rust, terminal, print } = await showTerminal(shown);
    // The app's tmux server asks its terminal for mouse reports, as here.
    const output = "\x1b[?1000h\x1b[?1002h\x1b[?1006hhttps://example.com/pr/12\r\n";
    await print(output);
    await expect.element(terminal.getByText("https://example.com/pr/12")).toBeVisible();
    // The text takes no pointer events: the mouse acts on the terminal at the link's place, the start of the row
    // xterm draws it in.
    const rows = terminal.element().querySelector(".xterm-rows")?.children ?? [];
    const row = [...rows].find((line) => line.textContent?.includes("https://example.com/pr/12"));
    const frame = terminal.element().getBoundingClientRect();
    const line = row?.getBoundingClientRect();
    if (!line) throw new Error("the terminal drew no row with the link");
    const onLink = { x: line.left - frame.left + 12, y: line.top - frame.top + line.height / 2 };

    await terminal.click({ position: onLink });
    await expect.poll(() => rust.calls("terminal_input").map((call) => call.data).join("")).toContain("\x1b[<0;");
    expect(rust.calls("open_link")).toEqual([]);

    await terminal.hover({ position: onLink });
    // xterm finds the link under the mouse after the move, and shows it with a pointer.
    await expect.poll(() => terminal.element().querySelector(".xterm-cursor-pointer")).not.toBeNull();
    await terminal.click({ position: onLink, modifiers: ["Meta"] });
    await expect.poll(() => rust.calls("open_link")).toEqual([{ url: "https://example.com/pr/12" }]);
  });

  // session-workspace::US-002/AC-03: a terminal larger than its frame would hide its last rows and columns.
  test.each(
    terminals.flatMap((shown) => [
      { ...shown, width: 1200, height: 780 },
      { ...shown, width: 720, height: 600 },
    ]),
  )("fits its rows and columns inside its frame at $width×$height, as that of $of, and follows the window", async ({ width, height, ...shown }) => {
    await page.viewport(width, height);
    const { rust, terminal: frame } = await showTerminal(shown);

    const outer = frame.element().getBoundingClientRect();
    // xterm draws its character grid in this element, sized to the rows and columns it was given.
    const grid = frame.element().querySelector(".xterm-screen")?.getBoundingClientRect();

    expect(grid?.height).toBeGreaterThan(0);
    expect(grid?.bottom).toBeLessThanOrEqual(outer.bottom);
    expect(grid?.right).toBeLessThanOrEqual(outer.right);
    const { terminal, rows, cols } = rust.calls(shown.call).at(-1)! as { terminal: number; rows: number; cols: number };
    await page.viewport(width, height - 100);
    await expect.poll(() => rust.calls("terminal_resize").find((call) => call.terminal === terminal)).toEqual({ terminal, rows: expect.any(Number) as number, cols });
    expect(rust.calls("terminal_resize").find((call) => call.terminal === terminal)!.rows).toBeLessThan(rows);
  });

  // session-workspace::US-002/AC-07: a subtitle on lines of its own would push the terminal down.
  test.each([{ width: 1200 }, { width: 720 }])(
    "keeps a long subtitle on one line, cut with …, and the terminal where a short one leaves it at $width px",
    async ({ width }) => {
      await page.viewport(width, 780);
      const long =
        "The cc-session-pool plugin sent a message: Report of the pool monitor, written by the cc-session-pool plugin. It is not a message from the user. What it found: - w3: idle for 5 minutes since its last report";
      backend({ sessions: [atlasDispatcher, { ...harborDispatcher, title: long }] });
      const screen = await showApp();
      const main = screen.getByRole("main");
      const terminal = screen.getByRole("region", { name: "终端" });
      const measure = async (row: RegExp, title: string) => {
        await screen.getByRole("button", { name: row }).click();
        await expect.element(main.getByText(title, { exact: true })).toBeVisible();
        const subtitle = main.getByText(title, { exact: true }).element() as HTMLElement;
        return { subtitle, height: subtitle.getBoundingClientRect().height, top: terminal.element().getBoundingClientRect().top };
      };

      const short = await measure(/^atlas \/ dispatcher · /, "调度与派工");
      const cut = await measure(/^harbor \/ dispatcher · /, long);

      expect(cut.top).toBe(short.top);
      expect(cut.height).toBe(short.height);
      expect(cut.subtitle.scrollWidth).toBeGreaterThan(cut.subtitle.clientWidth);
      expect(getComputedStyle(cut.subtitle).textOverflow).toBe("ellipsis");
      // Only the header's spacing parts the cut subtitle from the session's state.
      const state = main.getByText("工作中", { exact: true }).element().closest(".swdesk-pill")!.getBoundingClientRect();
      const room = state.left - cut.subtitle.getBoundingClientRect().right;
      expect(room).toBeGreaterThanOrEqual(0);
      expect(room).toBeLessThan(20);
    },
  );

  // session-workspace::REQ-003/AC-03: tmux tells a terminal what to report only as its client attaches, so the Rust side
  // attaches one for each terminal, which it knows by its number.
  test("is another one for the Rust side once another view stood in its place, and shows nothing printed for the one before", async () => {
    const rust = backend({ sessions: [atlasDispatcher, harborDispatcher] });
    const screen = await showApp();
    const terminal = screen.getByRole("region", { name: "终端" });
    const shown = () => rust.calls("select_session").map(({ id }) => id);
    const numbers = () => rust.calls("select_session").map((call) => call.terminal);
    await expect.poll(shown).toEqual([atlasDispatcher.id]);
    await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();
    await expect.poll(shown).toEqual([atlasDispatcher.id, harborDispatcher.id]);
    expect(numbers()[1]).toBe(numbers()[0]);

    await screen.getByRole("button", { name: "设置", exact: true }).click();
    await expect.element(terminal).not.toBeInTheDocument();
    await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();
    await expect.poll(shown).toEqual([atlasDispatcher.id, harborDispatcher.id, harborDispatcher.id]);

    const [before, , now] = numbers();
    expect(now).not.toBe(before);
    await print(rust, "for the terminal before\r\n", before);
    await print(rust, "for this one\r\n");
    await expect.element(terminal.getByText("for this one")).toBeVisible();
    expect(terminal.element().textContent).not.toContain("for the terminal before");
    await terminal.click();
    await userEvent.keyboard("ls");
    await expect.poll(() => rust.calls("terminal_input").map((call) => [call.terminal, call.data])).toEqual([[now, "l"], [now, "s"]]);
  });

  // session-workspace::US-002/AC-03: the Rust side runs each call on a thread of its own, where two at once can change places.
  test("hands over what is typed only once the session is shown, and one key after the other", async () => {
    const rust = backend({ sessions: [atlasDispatcher] });
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string, ...rest: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const { invoke } = internals;
    const unanswered: (() => void)[] = [];
    internals.invoke = async (command, ...rest) => {
      const answer = await invoke(command, ...rest);
      if (command === "select_session" || command === "terminal_input") await new Promise<void>((resolve) => unanswered.push(resolve));
      return answer;
    };
    const answerOne = async () => {
      await expect.poll(() => unanswered).toHaveLength(1);
      unanswered.pop()!();
    };
    const typed = () => rust.calls("terminal_input").map((call) => call.data);
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session")).toHaveLength(1);

    await screen.getByRole("region", { name: "终端" }).click();
    await userEvent.keyboard("ls");

    expect(typed()).toEqual([]);
    await answerOne();
    await expect.poll(typed).toEqual(["l"]);
    await answerOne();
    await expect.poll(typed).toEqual(["l", "s"]);
    await answerOne();
  });

  // session-workspace::US-002/AC-03
  test("shows what the session prints and sends what is typed", async () => {
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    const terminal = screen.getByRole("region", { name: "终端" });
    await expect.poll(() => rust.calls("select_session").length).toBeGreaterThan(0);

    await print(rust, "hello from 调度\r\n");
    await expect.element(terminal.getByText("hello from 调度")).toBeVisible();

    await terminal.click();
    await userEvent.keyboard("ls");
    await expect.poll(() => rust.calls("terminal_input").map((call) => call.data).join("")).toBe("ls");
  });

  // session-workspace::REQ-003/AC-05
  test("keeps Ctrl+Z from the session and sends the other control keys", async () => {
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session").length).toBeGreaterThan(0);

    await screen.getByRole("region", { name: "终端" }).click();
    await userEvent.keyboard("a{Control>}z{/Control}{Control>}b{/Control}c");

    await expect.poll(() => rust.calls("terminal_input").map((call) => call.data).slice(-1)).toEqual(["c"]);
    expect(rust.calls("terminal_input").map((call) => call.data)).toEqual(["a", "\x02", "c"]);
  });

  // session-workspace::REQ-003/AC-04, session-workspace-command-line::REQ-001/AC-01: what the app's WebKit dispatches for
  // one key event whose text is a word, as remote-control programs send it: a `keypress` with the code of the first
  // character, or none where that is an emoji, and then the text. Chromium, which runs this, dispatches other events for
  // such a key, so these are dispatched here.
  const keyTexts: { text: string; keyCode: number; keypress: boolean; sent?: string }[] = [
    { text: "你好", keyCode: 65, keypress: true },
    { text: "ls -la", keyCode: 76, keypress: true },
    { text: "Enter", keyCode: 69, keypress: true },
    { text: "👍", keyCode: 65, keypress: false },
    { text: "👍好", keyCode: 65, keypress: false },
    // Lines arrive as a paste, which submits nothing.
    { text: "一\n二", keyCode: 65, keypress: true, sent: "\x1b[200~一\r二\x1b[201~" },
  ];
  test.each(terminals.flatMap((shown) => keyTexts.map((each) => ({ ...shown, ...each }))))("sends $text whole and once to $of when it comes as the text of one key", async ({ text, keyCode, keypress, sent = text, ...shown }) => {
    const { rust, terminal, print } = await showTerminal(shown);
    // The program asks for its pastes to be marked, as Claude Code and zsh do.
    await print("\x1b[?2004hready\r\n");
    await expect.element(terminal.getByText("ready")).toBeVisible();
    await terminal.click();
    const field = document.activeElement as HTMLTextAreaElement;
    const press = () => {
      const key = { key: text, bubbles: true, cancelable: true, composed: true };
      expect(field.dispatchEvent(new KeyboardEvent("keydown", { ...key, keyCode }))).toBe(true);
      const code = text.charCodeAt(0);
      if (keypress) field.dispatchEvent(new KeyboardEvent("keypress", { ...key, keyCode: code, charCode: code }));
      for (const [index, line] of text.split("\n").entries()) {
        if (index > 0) field.dispatchEvent(new InputEvent("input", { inputType: "insertParagraph", bubbles: true, composed: true }));
        field.dispatchEvent(new InputEvent("input", { data: line, inputType: "insertText", bubbles: true, composed: true }));
      }
      field.dispatchEvent(new KeyboardEvent("keyup", { ...key, keyCode }));
    };

    press();
    await userEvent.keyboard("a");
    press();
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => rust.calls("terminal_input").map((call) => call.data)).toEqual([sent, "a", sent, "\r"]);
  });
});

describe("a workspace with offline sessions", () => {
  /** An offline session, as the snapshot lists one that no tmux session of the app's server runs. */
  function offline(session: Session, id: string, reason: NonNullable<Session["offline"]>): Session {
    return { ...session, id, created: 0, state: null, offline: reason };
  }
  // atlas's dispatcher has ended with its workers, as after a restart; harbor's runs, with one worker ended.
  const atlasOffline = offline(atlasDispatcher, "offline\u001f/work/atlas\u001fdispatcher", { code: "restorable" });
  const atlasWorker = (name: string, task: string | null, reason: NonNullable<Session["offline"]>) =>
    offline(workerOf(atlasOffline, { id: "", name, state: null, task }), `${atlasOffline.id}\u001f${name}`, reason);
  const atlasEnded = [
    atlasOffline,
    atlasWorker("worker-01", "修复登录", { code: "restorable" }),
    atlasWorker("worker-02", null, { code: "emptySlot" }),
    atlasWorker("worker-03", "整理发布说明", { code: "noTranscript" }),
  ];
  // An offline worker's id names its project, dispatcher and slot, whether or not its dispatcher runs.
  const harborWorker = offline(workerOf(harborDispatcher, { id: "", name: "worker-01", state: null, task: "发版检查" }), "offline\u001f/work/harbor\u001fdispatcher\u001fworker-01", {
    code: "restorable",
  });
  const restarted = [...atlasEnded, harborDispatcher, harborWorker];
  type Screen = Awaited<ReturnType<typeof showApp>>;
  /** The restore button named `name` of the project or session at `path`, in the sidebar. */
  const restoreButton = (screen: Screen, name: string, path: string) =>
    screen.getByRole("navigation", { name: "会话" }).getByRole("button", { name: `${name} · ${path}`, exact: true });
  const restoreButtons = (screen: Screen) =>
    screen
      .getByRole("navigation", { name: "会话" })
      .getByRole("button", { name: /^(恢复项目|恢复会话池|恢复会话|取消等待|正在恢复) · / })
      .elements()
      .map((each) => each.getAttribute("aria-label"));
  const rowOf = (screen: Screen, path: string, label: string) =>
    screen.getByRole("button", { name: new RegExp(`^${path} · (.* · )?${label}$`) });
  const atlasPool = { kind: "pool", key: "/work/atlas", name: "dispatcher" };
  const harborPool = { kind: "pool", key: "/work/harbor", name: "dispatcher" };

  // session-workspace::US-003/AC-03, session-workspace::US-003/AC-10, session-workspace::REQ-004
  test("offers each project's restore on its strip and each pool's on its dispatcher's row, also a running one's, and none on a worker's row; nothing restores every project, and no notice is shown", async () => {
    backend({ sessions: restarted });
    const screen = await showApp();
    await expect.element(restoreButton(screen, "恢复项目", "atlas")).toBeVisible();

    expect(restoreButtons(screen)).toEqual([
      "恢复项目 · atlas",
      "恢复会话池 · atlas / dispatcher",
      "恢复项目 · harbor",
      "恢复会话池 · harbor / dispatcher",
    ]);
    expect(screen.getByRole("button", { name: "恢复所有项目" }).query()).toBeNull();
    expect(screen.getByRole("status").query()).toBeNull();
  });

  // session-workspace::US-003/AC-10, session-workspace::US-003/AC-09
  test("offers no restore while no offline session is one a restore would bring back", async () => {
    backend({
      sessions: [
        { ...atlasOffline, offline: { code: "noConversation" } },
        atlasWorker("worker-02", null, { code: "emptySlot" }),
        atlasWorker("worker-03", "整理发布说明", { code: "noTranscript" }),
      ],
    });
    const screen = await showApp();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher \/ worker-02 · / })).toBeVisible();

    expect(restoreButtons(screen)).toEqual([]);
    expect(screen.getByRole("region", { name: "离线会话" }).getByRole("button").elements().map((each) => each.textContent)).toEqual(["移除"]);
  });

  // session-workspace-creation::US-001/AC-08, session-workspace::US-003/AC-09, session-workspace::US-003/AC-10
  test.each([
    { missing: ["claude"] as Tool[], reason: "找不到 Claude Code，暂时无法恢复。" },
    { missing: ["node"] as Tool[], reason: "找不到 Node，暂时无法恢复。" },
  ])("lists offline sessions with the missing tool as their reason and offers no restore of a pool: $missing", async ({ missing, reason }) => {
    backend({ sessions: restarted, missing: [missing] });
    const screen = await showApp();

    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher · .* · 已离线$/ })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "离线会话" }).getByText(reason, { exact: true })).toBeVisible();
    expect(restoreButtons(screen)).toEqual([]);
    expect(screen.getByRole("region", { name: "离线会话" }).getByRole("button").elements().map((each) => each.textContent)).toEqual(["移除"]);
  });

  // session-workspace::US-003/AC-10
  test("shows and hides the restore buttons as the sessions they cover end and run again", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();
    await expect.element(restoreButton(screen, "恢复会话池", "harbor / dispatcher")).toBeVisible();

    // harbor's worker is running again: harbor has nothing left to bring back.
    rust.list([...atlasEnded, harborDispatcher, { ...harborWorker, id: "$4", state: "idle", offline: null }]);

    await expect.element(restoreButton(screen, "恢复会话池", "harbor / dispatcher")).not.toBeInTheDocument();
    expect(restoreButtons(screen)).toEqual(["恢复项目 · atlas", "恢复会话池 · atlas / dispatcher"]);

    rust.list(restarted);

    await expect.element(restoreButton(screen, "恢复项目", "harbor")).toBeVisible();
    await expect.element(restoreButton(screen, "恢复会话池", "harbor / dispatcher")).toBeVisible();
  });

  // session-workspace::US-003/AC-07, session-workspace::US-003/AC-11
  test("runs a pool's restore: its button turns, the sessions it brings back are labelled 恢复中 until it has finished with them, and those it left offline are labelled until a later restore covers them", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();

    await restoreButton(screen, "恢复会话池", "atlas / dispatcher").click();

    expect(rust.calls("restore")).toEqual([{ scope: atlasPool }]);
    await expect.element(restoreButton(screen, "正在恢复", "atlas / dispatcher")).toBeDisabled();
    await expect.element(rowOf(screen, "atlas / dispatcher", "恢复中")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "恢复中")).toBeVisible();
    // Neither one it would not bring back, nor one it does not cover.
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已离线")).toBeVisible();
    await expect.element(rowOf(screen, "harbor / dispatcher / worker-01", "已离线")).toBeVisible();

    // The dispatcher is back, and the restore says it has finished with it.
    const underRestored = (session: Session) => ({ ...session, dispatcherId: "$8" });
    const atlasBack = { ...atlasDispatcher, id: "$8" };
    rust.list([
      atlasBack,
      underRestored(atlasWorker("worker-01", "修复登录", { code: "restorable" })),
      underRestored(atlasWorker("worker-02", null, { code: "emptySlot" })),
      underRestored(atlasWorker("worker-03", "整理发布说明", { code: "noTranscript" })),
      harborDispatcher,
      harborWorker,
    ]);
    await act(() => emit("restore-progress", { pending: [`${atlasOffline.id}\u001fworker-01`] }));

    await expect.element(rowOf(screen, "atlas / dispatcher", "空闲")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "恢复中")).toBeVisible();
    await expect.element(restoreButton(screen, "正在恢复", "atlas / dispatcher")).toBeDisabled();

    // worker-01 was not ready in time.
    act(() =>
      rust.answerRestore({
        left: [
          { id: `${atlasOffline.id}\u001fworker-01`, label: "failed", failure: { code: "notReady" } },
          { id: `${atlasOffline.id}\u001fworker-02`, label: "skipped", failure: null },
          { id: `${atlasOffline.id}\u001fworker-03`, label: "failed", failure: null },
        ],
      }),
    );

    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "恢复失败")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已跳过")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-03", "恢复失败")).toBeVisible();
    await expect.element(rowOf(screen, "harbor / dispatcher / worker-01", "已离线")).toBeVisible();
    await expect.element(restoreButton(screen, "恢复会话池", "atlas / dispatcher")).toBeVisible();
    await rowOf(screen, "atlas / dispatcher / worker-01", "恢复失败").click();
    await expect.element(screen.getByRole("region", { name: "离线会话" }).getByText("恢复失败：60 秒内没有就绪。")).toBeVisible();

    // A later restore of the project covers them: the labels go, and the one it brings back is 恢复中.
    await restoreButton(screen, "恢复项目", "atlas").click();

    expect(rust.calls("restore").at(-1)).toEqual({ scope: { kind: "project", key: "/work/atlas" } });
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "恢复中")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已离线")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-03", "已离线")).toBeVisible();
  });

  // session-workspace::US-003/AC-11, session-workspace::US-003/AC-07, session-workspace::US-003/AC-10
  test("a restore chosen while another runs waits, its button takes it off the queue, and the waiting ones start one at a time in the order chosen", async () => {
    const scratch = offline({ ...atlasDispatcher, kind: "standalone", name: "scratch" }, "offline\u001f/work/atlas\u001fscratch", { code: "restorable" });
    const rust = backend({ sessions: [...restarted, scratch] });
    const screen = await showApp();
    await restoreButton(screen, "恢复会话池", "harbor / dispatcher").click();
    await expect.element(restoreButton(screen, "正在恢复", "harbor / dispatcher")).toBeDisabled();

    await restoreButton(screen, "恢复会话池", "atlas / dispatcher").click();
    await restoreButton(screen, "恢复会话", "atlas / scratch").click();

    expect(rust.calls("restore")).toEqual([{ scope: harborPool }]);
    await expect.element(restoreButton(screen, "取消等待", "atlas / dispatcher")).toBeEnabled();
    await expect.element(restoreButton(screen, "取消等待", "atlas / scratch")).toBeEnabled();
    await expect.element(rowOf(screen, "atlas / dispatcher", "等待恢复")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "等待恢复")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / scratch", "等待恢复")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已离线")).toBeVisible();
    // Every session of either project that a restore would bring back is covered by one that runs or waits.
    expect(restoreButtons(screen)).toEqual(["取消等待 · atlas / dispatcher", "取消等待 · atlas / scratch", "正在恢复 · harbor / dispatcher"]);

    await restoreButton(screen, "取消等待", "atlas / dispatcher").click();

    await expect.element(rowOf(screen, "atlas / dispatcher", "已离线")).toBeVisible();
    await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "已离线")).toBeVisible();
    expect(restoreButtons(screen)).toEqual([
      "恢复项目 · atlas",
      "恢复会话池 · atlas / dispatcher",
      "取消等待 · atlas / scratch",
      "正在恢复 · harbor / dispatcher",
    ]);

    // Chosen again, it waits after the standalone session's.
    await restoreButton(screen, "恢复会话池", "atlas / dispatcher").click();
    rust.list([...atlasEnded, harborDispatcher, { ...harborWorker, id: "$4", state: "idle", offline: null }, scratch]);
    act(() => rust.answerRestore({ left: [] }));

    await expect.poll(() => rust.calls("restore")).toEqual([{ scope: harborPool }, { scope: { kind: "standalone", key: "/work/atlas", name: "scratch" } }]);
    await expect.element(restoreButton(screen, "正在恢复", "atlas / scratch")).toBeDisabled();
    await expect.element(restoreButton(screen, "取消等待", "atlas / dispatcher")).toBeEnabled();

    act(() => rust.answerRestore({ left: [] }));

    await expect.poll(() => rust.calls("restore").length).toBe(3);
    expect(rust.calls("restore")[2]).toEqual({ scope: atlasPool });
    await expect.element(restoreButton(screen, "正在恢复", "atlas / dispatcher")).toBeDisabled();
  });

  // session-workspace::US-003/AC-10, session-workspace::US-003/AC-11
  test("a restore's button shows rotate-ccw, x while it waits and a loader-circle while it runs, on a strip and on a row; the loader turns unless the system asks for reduced motion", async () => {
    // The first path of each Lucide icon.
    const rotateCcw = "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8";
    const x = "M18 6 6 18";
    const scratch = offline({ ...atlasDispatcher, kind: "standalone", name: "scratch" }, "offline\u001f/work/atlas\u001fscratch", { code: "restorable" });
    const rust = backend({ sessions: [...restarted, scratch] });
    const screen = await showApp();
    await expect.element(restoreButton(screen, "恢复会话", "atlas / scratch")).toBeVisible();

    expect(icon(restoreButton(screen, "恢复项目", "atlas"))).toEqual([rotateCcw, false]);
    expect(icon(restoreButton(screen, "恢复会话池", "atlas / dispatcher"))).toEqual([rotateCcw, false]);
    expect(icon(restoreButton(screen, "恢复会话", "atlas / scratch"))).toEqual([rotateCcw, false]);

    await restoreButton(screen, "恢复项目", "atlas").click();
    await restoreButton(screen, "恢复会话池", "harbor / dispatcher").click();

    expect(icon(restoreButton(screen, "正在恢复", "atlas"))).toEqual([loaderCircle, true]);
    expect(icon(restoreButton(screen, "取消等待", "harbor / dispatcher"))).toEqual([x, false]);
    await underReducedMotion(() => expect(icon(restoreButton(screen, "正在恢复", "atlas"))).toEqual([loaderCircle, false]));

    act(() => rust.answerRestore({ left: [] }));

    await expect.element(restoreButton(screen, "正在恢复", "harbor / dispatcher")).toBeDisabled();
    expect(icon(restoreButton(screen, "正在恢复", "harbor / dispatcher"))).toEqual([loaderCircle, true]);
    await underReducedMotion(() =>
      expect(icon(restoreButton(screen, "正在恢复", "harbor / dispatcher"))).toEqual([loaderCircle, false]),
    );
  });

  // session-workspace::US-003/AC-10, session-workspace::US-003/AC-11
  test("an offline worker's view restores its pool, and shows whether that restore waits or runs", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();
    const shown = screen.getByRole("region", { name: "离线会话" });
    await screen.getByRole("button", { name: /^atlas \/ dispatcher \/ worker-01 · / }).click();

    await shown.getByRole("button", { name: "恢复会话池", exact: true }).click();

    expect(rust.calls("restore")).toEqual([{ scope: atlasPool }]);
    await expect.element(shown.getByText("恢复中", { exact: true })).toBeVisible();
    await expect.element(shown.getByRole("button", { name: "正在恢复…", exact: true })).toBeDisabled();

    await screen.getByRole("button", { name: /^harbor \/ dispatcher \/ worker-01 · / }).click();
    await shown.getByRole("button", { name: "恢复会话池", exact: true }).click();

    await expect.element(shown.getByText("等待恢复", { exact: true })).toBeVisible();
    await expect.element(restoreButton(screen, "取消等待", "harbor / dispatcher")).toBeVisible();

    await shown.getByRole("button", { name: "取消等待", exact: true }).click();

    await expect.element(shown.getByText("已离线", { exact: true })).toBeVisible();
    await expect.element(shown.getByRole("button", { name: "恢复会话池", exact: true })).toBeEnabled();
    expect(rust.calls("restore")).toEqual([{ scope: atlasPool }]);
  });

  // session-workspace::US-003/AC-10, session-workspace::US-002/AC-08, session-workspace::US-006/AC-06
  test.each([1200, 720, 400])(
    "at %i px the parts of a row and of a strip stand on one line in their order, and each button takes the pointer, a strip's own up to the strip's edge",
    async (width) => {
      await page.viewport(width, 780);
      const scratch = offline({ ...atlasDispatcher, kind: "standalone", name: "scratch" }, "offline\u001f/work/atlas\u001fscratch", { code: "restorable" });
      backend({ sessions: [...restarted, scratch] });
      const screen = await showApp();
      const pool = restoreButton(screen, "恢复会话池", "atlas / dispatcher");
      const own = restoreButton(screen, "恢复会话", "atlas / scratch");
      const project = restoreButton(screen, "恢复项目", "atlas");
      const board = boardButton(screen, "atlas / dispatcher");
      const create = screen.getByRole("button", { name: "在 atlas 新建会话", exact: true });
      const [topology, commandLine] = [topologyButton(screen), commandLineButton(screen)];
      await expect.element(own).toBeVisible();
      /** The parts of the row at `path` that are drawn, its buttons between them. */
      const line = (path: string, ...buttons: Locator[]) => {
        const row = rowOf(screen, path, "已离线").element();
        // The narrowest sidebar leaves the label to the icon's colour (session-workspace::US-002/AC-17).
        const label = width > 480 ? [row.querySelector(".swdesk-pill")!] : [];
        return { whole: row, parts: [row.querySelector(".swdesk-rowicon")!, row.querySelector(".swdesk-rowname")!, ...buttons, ...label] };
      };
      const strip = projectStrip(screen, "atlas").element();
      // Nor has it room for the strip's folder icon (session-workspace-command-line::US-002/AC-06).
      const folder = width > 480 ? [strip.querySelector("svg")!] : [];
      for (const { whole, parts } of [
        line("atlas / dispatcher", pool, board),
        line("atlas / scratch", own),
        { whole: strip.parentElement!, parts: [...folder, strip.querySelector(".swdesk-projectname")!, project, topology, commandLine, create] },
      ]) {
        const boxes = parts.map(boxOf);
        for (const [at, box] of boxes.entries()) {
          expect(box.width).toBeGreaterThan(0);
          expect(box.left).toBeGreaterThanOrEqual(at === 0 ? boxOf(whole).left : boxes[at - 1]!.right);
          expect(box.right).toBeLessThanOrEqual(boxOf(whole).right);
          expect(Math.abs(box.top + box.height / 2 - boxOf(whole).top - boxOf(whole).height / 2)).toBeLessThanOrEqual(1);
        }
      }
      for (const button of [pool, own, project, commandLine]) expect([boxOf(button).width, boxOf(button).height]).toEqual([22, 22]);
      for (const button of [pool, own, project, board, topology, commandLine, create]) expect(takesPointer(button)).toBe(true);
      // Outside its buttons the strip collapses the project, up to its edge (session-workspace::US-002/AC-01).
      const { left, right, top, bottom } = boxOf(strip.parentElement!);
      for (const [x, y] of [[left + 0.5, top + 17], [right - 0.5, top + 17], [left + 60, top + 0.5], [left + 60, bottom - 0.5]] as const) {
        expect(strip.contains(document.elementFromPoint(x, y)), `${x} ${y}`).toBe(true);
      }
    },
  );

  // session-workspace::US-003/AC-11: a restore that runs cannot be chosen, and what is under its button is not chosen instead.
  test("a press on the button of a restore that runs neither collapses the project nor selects the row", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();
    const press = async (button: Locator) => {
      const { left, top, width, height } = boxOf(button);
      await userEvent.click(document.body, { position: { x: left + width / 2, y: top + height / 2 } });
    };
    await restoreButton(screen, "恢复项目", "harbor").click();
    const project = restoreButton(screen, "正在恢复", "harbor");
    await expect.element(project).toHaveAttribute("title", "正在恢复");
    expect(takesPointer(project)).toBe(true);
    await press(project);
    await expect.element(projectStrip(screen, "harbor")).toHaveAttribute("aria-expanded", "true");

    act(() => rust.answerRestore({ left: [] }));
    await restoreButton(screen, "恢复会话池", "harbor / dispatcher").click();
    const pool = restoreButton(screen, "正在恢复", "harbor / dispatcher");
    await expect.element(pool).toBeDisabled();
    expect(takesPointer(pool)).toBe(true);
    await press(pool);
    await expect.element(screen.getByRole("button", { name: /^harbor \/ dispatcher · / })).toHaveAttribute("aria-pressed", "false");
  });

  // session-workspace::US-002/AC-02, session-workspace::US-002/AC-01, session-workspace::US-002/AC-18
  test("shows an offline row with a dotted dot and 已离线, a dispatcher's with its title, and counts only online sessions", async () => {
    backend({ sessions: restarted });
    const screen = await showApp();
    // The roster still has the task name 修复登录; the board says that the worker holds no task.
    const worker = screen.getByRole("button", { name: "atlas / dispatcher / worker-01 · 已离线", exact: true });
    const dispatcher = screen.getByRole("button", { name: "atlas / dispatcher · 调度与派工 · 已离线", exact: true });

    await expect.element(dispatcher.getByText("已离线")).toBeVisible();
    const line = worker.element().closest(".swdesk-free")!;
    expect(line.textContent).toBe("已离线worker-01worker-02worker-03");
    const dot = line.querySelector(".swdesk-dot");
    expect(dot && getComputedStyle(dot).borderTopStyle).toBe("dotted");
    // An offline session's name is grey (session-workspace::US-002/AC-15).
    for (const name of [worker.element(), dispatcher.element().querySelector(".swdesk-rowname")!]) expect(getComputedStyle(name).color).toBe("rgb(94, 91, 105)");
    await expect.element(screen.getByText(/^1 在线$/)).toBeVisible();
    expect(screen.getByRole("region", { name: "等你处理" }).query()).toBeNull();
  });

  // session-workspace::US-002/AC-04, session-workspace::US-003/AC-09
  test("shows an offline selection's label and reason in place of the terminal, which it attaches nothing to", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();
    const shown = screen.getByRole("region", { name: "离线会话" });
    await expect.element(shown.getByText("进程已结束，可恢复上次对话。")).toBeVisible();

    await screen.getByRole("button", { name: /^atlas \/ dispatcher \/ worker-03 · / }).click();

    await expect.element(screen.getByRole("heading", { name: "worker-03", exact: true })).toBeVisible();
    await expect.element(shown.getByText("已离线", { exact: true })).toBeVisible();
    await expect.element(shown.getByText("找不到原对话记录，无法恢复。", { exact: true })).toBeVisible();
    expect(screen.getByRole("region", { name: "终端" }).query()).toBeNull();
    await userEvent.keyboard("ls");
    expect(rust.calls("select_session")).toEqual([]);
    expect(rust.calls("terminal_input")).toEqual([]);
  });

  // session-workspace::US-002/AC-05
  test("keeps a selected session selected while its id changes: brought back by a restore, and ended again", async () => {
    const rust = backend({ sessions: restarted });
    const screen = await showApp();
    const place = screen.getByLabelText("当前会话位置");
    const heading = screen.getByRole("heading", { name: "worker-01", exact: true });
    // Not the first dispatcher's, and a worker-01 of atlas's dispatcher comes back with it.
    await screen.getByRole("button", { name: /^harbor \/ dispatcher \/ worker-01 · / }).click();
    await expect.element(place).toHaveTextContent("harbor / dispatcher /");

    const atlasBack = [{ ...atlasDispatcher, id: "$8" }, { ...atlasWorkers[0]!, id: "$9", dispatcherId: "$8", state: "idle" as const }];
    rust.list([...atlasBack, harborDispatcher, { ...harborWorker, id: "$10", state: "idle", offline: null }]);

    await expect.element(screen.getByRole("region", { name: "终端" })).toBeVisible();
    await expect.element(place).toHaveTextContent("harbor / dispatcher /");
    await expect.element(heading).toBeVisible();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$10");

    rust.list([...atlasBack, harborDispatcher, harborWorker]);

    await expect.element(screen.getByRole("region", { name: "离线会话" }).getByText("已离线", { exact: true })).toBeVisible();
    await expect.element(place).toHaveTextContent("harbor / dispatcher /");
    await expect.element(heading).toBeVisible();
  });

  // session-workspace-creation::US-001/AC-01, session-workspace-creation::US-001/AC-03
  test("takes the name of an offline dispatcher as taken when a dispatcher is created in its project", async () => {
    const rust = backend({
      sessions: restarted,
      chosen: "/wt/atlas/release",
      project: { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null },
    });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    const name = screen.getByRole("textbox", { name: "名称" });
    await expect.element(name).toHaveValue("dispatcher-2");

    await name.fill("dispatcher");

    await expect.element(screen.getByText("atlas 已有名为 dispatcher 的主会话。")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(rust.calls("start_dispatcher")).toEqual([]);
  });

  describe("hibernated", () => {
    const asleep = (session: Session, afterHours: number): Session => ({ ...session, hibernated: { afterHours } });
    // atlas's dispatcher and its worker-01 were hibernated, its worker-02 ended otherwise; harbor's dispatcher runs and its
    // worker was hibernated; atlas's standalone session scratch was hibernated.
    const atlasAsleep = asleep(atlasOffline, 2);
    const scratchAsleep = asleep(
      offline({ ...atlasDispatcher, kind: "standalone", name: "scratch", title: "记要点" }, "offline\u001f/work/atlas\u001fscratch", { code: "restorable" }),
      8,
    );
    const hibernated = [
      atlasAsleep,
      asleep(atlasWorker("worker-01", "修复登录", { code: "restorable" }), 2),
      atlasWorker("worker-02", "整理文档", { code: "restorable" }),
      harborDispatcher,
      asleep(harborWorker, 4),
      scratchAsleep,
    ];
    const atlasStart = { kind: "start", key: "/work/atlas", name: "dispatcher" };
    const scratchStart = { kind: "start", key: "/work/atlas", name: "scratch" };
    /** What the offline view of the session at `path` shows: its label, its reason and its buttons. */
    const viewOf = async (screen: Screen, path: string) => {
      await screen.getByRole("button", { name: new RegExp(`^${path} · `) }).click();
      const shown = screen.getByRole("region", { name: "离线会话" });
      await expect.element(shown.getByText(/^(已休眠|恢复中|等待恢复|恢复失败|已离线)$/)).toBeVisible();
      return [
        shown.element().querySelector("strong")!.textContent,
        shown.element().querySelector("span")!.textContent,
        ...shown.getByRole("button").elements().map((each) => each.textContent),
      ];
    };

    // session-workspace-idle-stop::US-002/AC-01, session-workspace-idle-stop::US-002/AC-02,
    // session-workspace-idle-stop::US-005/AC-01, session-workspace-idle-stop::US-005/AC-02,
    // session-workspace-idle-stop::REQ-002/AC-01, session-workspace-removal::US-001/AC-01
    test("lists hibernated sessions as 已休眠 with their reasons, offers 启动 and 移除 in a dispatcher's or standalone session's view and neither in a worker's, starts nothing when one is selected, and restores only what ended otherwise", async () => {
      const rust = backend({ sessions: hibernated });
      const screen = await showApp();

      await expect.element(rowOf(screen, "atlas / dispatcher", "已休眠")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "已休眠")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已离线")).toBeVisible();
      await expect.element(rowOf(screen, "harbor / dispatcher / worker-01", "已休眠")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / scratch", "已休眠")).toBeVisible();
      // atlas's pool has worker-02 to bring back; harbor's has nothing.
      expect(restoreButtons(screen)).toEqual(["恢复项目 · atlas", "恢复会话池 · atlas / dispatcher"]);

      expect(await viewOf(screen, "atlas / dispatcher")).toEqual(["已休眠", "空闲超过 2 小时，已自动休眠，对话已保留。", "启动", "移除"]);
      expect(await viewOf(screen, "atlas / dispatcher / worker-01")).toEqual(["已休眠", "空闲超过 2 小时，已自动休眠。主会话给它派活时会自动接回。"]);
      expect(await viewOf(screen, "harbor / dispatcher / worker-01")).toEqual(["已休眠", "空闲超过 4 小时，已自动休眠。主会话给它派活时会自动接回。"]);
      expect(await viewOf(screen, "atlas / scratch")).toEqual(["已休眠", "空闲超过 8 小时，已自动休眠，对话已保留。", "启动", "移除"]);
      expect(await viewOf(screen, "atlas / dispatcher / worker-02")).toEqual(["已离线", "进程已结束，可恢复上次对话。", "恢复会话池"]);
      expect([rust.calls("restore"), rust.calls("start_dispatcher"), rust.calls("start_standalone")]).toEqual([[], [], []]);
    });

    // session-workspace-idle-stop::US-002/AC-02, session-workspace-idle-stop::US-005/AC-01, session-workspace::US-003/AC-09
    test("gives a hibernated dispatcher or standalone session the missing tool's reason and no 启动, and a hibernated worker its own reason, while a tool starting it is missing", async () => {
      backend({ sessions: hibernated, missing: [["node"]] });
      const screen = await showApp();

      // Node is needed for a dispatcher, not for a standalone session.
      expect(await viewOf(screen, "atlas / dispatcher")).toEqual(["已休眠", "找不到 Node，暂时无法恢复。", "移除"]);
      expect(await viewOf(screen, "atlas / scratch")).toEqual(["已休眠", "空闲超过 8 小时，已自动休眠，对话已保留。", "启动", "移除"]);
      expect(await viewOf(screen, "atlas / dispatcher / worker-01")).toEqual(["已休眠", "空闲超过 2 小时，已自动休眠。主会话给它派活时会自动接回。"]);
      expect(await viewOf(screen, "atlas / dispatcher / worker-02")).toEqual(["已离线", "找不到 Node，暂时无法恢复。"]);
    });

    // session-workspace-idle-stop::US-005/AC-01, session-workspace::US-003/AC-07, session-workspace::US-003/AC-11
    test("启动 restores the session alone, showing on its row and in its view that it runs or waits, and the result it leaves", async () => {
      const rust = backend({ sessions: hibernated });
      const screen = await showApp();
      const shown = screen.getByRole("region", { name: "离线会话" });

      await screen.getByRole("button", { name: /^atlas \/ dispatcher · / }).click();
      await shown.getByRole("button", { name: "启动", exact: true }).click();

      expect(rust.calls("restore")).toEqual([{ scope: atlasStart }]);
      await expect.element(shown.getByRole("button", { name: "正在恢复…", exact: true })).toBeDisabled();
      await expect.element(rowOf(screen, "atlas / dispatcher", "恢复中")).toBeVisible();
      // Its workers are not brought back.
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "已休眠")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "已离线")).toBeVisible();

      // 启动 of scratch waits for it, and shows so.
      await screen.getByRole("button", { name: /^atlas \/ scratch · / }).click();
      await shown.getByRole("button", { name: "启动", exact: true }).click();
      await expect.element(shown.getByRole("button", { name: "取消等待", exact: true })).toBeEnabled();
      await expect.element(rowOf(screen, "atlas / scratch", "等待恢复")).toBeVisible();

      // The dispatcher was refused, and stays hibernated; then scratch's 启动 runs and brings it back.
      act(() =>
        rust.answerRestore({
          left: [{ id: atlasAsleep.id, label: "failed", failure: { code: "refused", reason: { code: "nameTaken", sessionName: "atlas.dispatcher" } } }],
        }),
      );
      await expect.poll(() => rust.calls("restore")).toEqual([{ scope: atlasStart }, { scope: scratchStart }]);
      await expect.element(rowOf(screen, "atlas / dispatcher", "恢复失败")).toBeVisible();
      expect(await viewOf(screen, "atlas / dispatcher")).toEqual(["恢复失败", "恢复失败：已有会话使用名称 atlas.dispatcher。", "启动", "移除"]);
      rust.list(hibernated.map((each) => (each.id === scratchAsleep.id ? { ...each, id: "$9", state: "idle", offline: null, hibernated: null } : each)));
      act(() => rust.answerRestore({ left: [] }));
      await expect.element(rowOf(screen, "atlas / scratch", "空闲")).toBeVisible();

      // A later restore of the project covers the dispatcher, whose 启动's label and result go: it brings it back before
      // worker-02, which ended otherwise, and leaves worker-01 hibernated (session-workspace-idle-stop::REQ-002/AC-02);
      // until it is back the dispatcher shows 已休眠, which only its own 启动 replaces (session-workspace-idle-stop::US-002/AC-01).
      await restoreButton(screen, "恢复项目", "atlas").click();
      expect(rust.calls("restore").at(-1)).toEqual({ scope: { kind: "project", key: "/work/atlas" } });
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-02", "恢复中")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / dispatcher", "已休眠")).toBeVisible();
      await expect.element(rowOf(screen, "atlas / dispatcher / worker-01", "已休眠")).toBeVisible();
      expect(await viewOf(screen, "atlas / dispatcher")).toEqual(["已休眠", "空闲超过 2 小时，已自动休眠，对话已保留。", "启动", "移除"]);
    });
  });

  describe("removing a session", () => {
    const standalone = (project: string, name: string) =>
      offline(
        { ...atlasDispatcher, kind: "standalone", project, projectKey: `/work/${project}`, name, board: null },
        `offline\u001f/work/${project}\u001f${name}`,
        { code: "restorable" },
      );
    const scratch = standalone("atlas", "scratch");
    const notes = standalone("notes", "session");
    const ofDispatcher = "连同它的 worker 从列表里移除，对话都保留，用 /resume 可以找回；worker 名单和任务板另存，不删除。";
    const ofStandalone = "从列表里移除，对话保留，用 /resume 可以找回。";
    const view = (screen: Screen) => screen.getByRole("region", { name: "离线会话" });
    const button = (screen: Screen, name: "移除" | "确认移除") => view(screen).getByRole("button", { name, exact: true });
    const row = (screen: Screen, path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
    /** What stands below the button. */
    const said = (screen: Screen) => view(screen).element().querySelector("p")!;
    const sidebarRows = (screen: Screen) =>
      [...screen.getByRole("navigation", { name: "会话" }).element().querySelectorAll(".swdesk-projectname, .swdesk-rowname, .swdesk-freeworker, .swdesk-workername")].map(
        (each) => each.textContent,
      );
    /** `sessions` with the first worker of atlas's dispatcher running. */
    const withWorkerRunning = (sessions: Session[]) =>
      sessions.map((each) => (each === atlasEnded[1] ? { ...each, id: "$5", state: "idle" as const, offline: null } : each));
    /** Takes both steps for the session shown. */
    const remove = async (screen: Screen) => {
      await button(screen, "移除").click();
      await button(screen, "确认移除").click();
    };

    // session-workspace-removal::US-001/AC-02, session-workspace-removal::US-001/AC-03
    test("移除 only asks, says what 确认移除 does, and is there again on Escape, on Tab, on a press elsewhere and once another session is shown; a double-click and a key held down take one step", async () => {
      const rust = backend({ sessions: [...restarted, scratch] });
      const screen = await showApp();
      const ask = async (effect: string) => {
        await expect.element(button(screen, "移除")).toBeVisible();
        expect(said(screen).textContent).toBe("");
        await button(screen, "移除").click();
        await expect.element(button(screen, "确认移除")).toBeVisible();
        expect(said(screen).textContent).toBe(effect);
      };

      // atlas's dispatcher, the sidebar's first, is shown.
      for (const leave of [() => userEvent.keyboard("{Escape}"), () => userEvent.keyboard("{Tab}"), () => view(screen).getByText("已离线", { exact: true }).click()]) {
        await ask(ofDispatcher);
        await leave();
      }
      await ask(ofDispatcher);
      await row(screen, "atlas / scratch").click();
      await ask(ofStandalone);
      await row(screen, "atlas / dispatcher").click();
      await expect.element(button(screen, "移除")).toBeVisible();

      await button(screen, "移除").dblClick();
      await expect.element(button(screen, "确认移除")).toBeEnabled();
      await userEvent.keyboard("{Escape}");
      await expect.element(button(screen, "移除")).toBeVisible();
      (button(screen, "移除").element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter>3/}");
      await expect.element(button(screen, "确认移除")).toBeEnabled();
      expect(rust.calls("remove_session")).toEqual([]);

      await button(screen, "确认移除").click();
      await expect.element(row(screen, "atlas / scratch")).toHaveAttribute("aria-pressed", "true");
      // The second click of a double-click on 确认移除 falls on the button of the session that is shown next.
      button(screen, "移除").element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
      await button(screen, "移除").click();
      await expect.element(button(screen, "确认移除")).toBeEnabled();
      expect(rust.calls("remove_session")).toEqual([{ key: "/work/atlas", name: "dispatcher" }]);
    });

    // session-workspace-removal::US-001/AC-01, session-workspace-removal::US-001/AC-02
    test.each([
      { width: 1200, height: 780 },
      // The window at its smallest, its title bar taken off.
      { width: 400, height: 392 },
    ])("at $width x $height px the buttons stay in their places, and what stands below them, a long failure too, can be read in the view", async ({ width, height }) => {
      await page.viewport(width, height);
      const rust = backend({ sessions: restarted });
      const screen = await showApp();
      await expect.element(button(screen, "移除")).toBeVisible();
      const places = () =>
        [/^恢复会话池$/, /移除$/].map((name) => {
          const { left, right, top, bottom } = boxOf(view(screen).getByRole("button", { name }));
          // The engine rounds the widths it centres to parts of a pixel.
          return [left, right, top, bottom].map((edge) => Math.round(edge * 10) / 10);
        });
      const before = places();
      const [other, own] = [/^恢复会话池$/, /移除$/].map((name) => boxOf(view(screen).getByRole("button", { name }))) as [DOMRect, DOMRect];
      expect([own.top, own.left > other.right]).toEqual([other.top, true]);
      const canBeRead = () => {
        const shown = boxOf(view(screen));
        const text = document.createRange();
        text.selectNodeContents(said(screen));
        const lines = [...text.getClientRects()];
        expect(lines[0]!.top).toBeGreaterThanOrEqual(own.bottom);
        expect(Math.min(...lines.map((line) => line.left))).toBeGreaterThanOrEqual(shown.left);
        expect(Math.max(...lines.map((line) => line.right))).toBeLessThanOrEqual(shown.right);
        // The view scrolls, and the page with it where the window is lower than the workspace.
        const scrolled = [said(screen).closest(".swdesk-offline")!, document.scrollingElement!];
        for (const each of scrolled) each.scrollTop = each.scrollHeight;
        expect([...text.getClientRects()].at(-1)!.bottom).toBeLessThanOrEqual(Math.min(boxOf(view(screen)).bottom, innerHeight));
        for (const each of scrolled) each.scrollTop = 0;
      };

      await button(screen, "移除").click();
      await expect.element(button(screen, "确认移除")).toBeVisible();
      expect(places()).toEqual(before);
      canBeRead();

      rust.failRemovals("无法移动 /Users/owner/.claude-session-pool/group-boards/635dabe03ec53bff.sqlite-wal：Permission denied (os error 13)");
      await button(screen, "确认移除").click();
      await expect.poll(() => said(screen).textContent).toMatch(/^移除失败：/);
      expect(places()).toEqual(before);
      canBeRead();
    });

    // session-workspace-removal::US-001/AC-04
    test("移除 cannot be chosen, and says why, while a worker of the dispatcher runs and while a restore that covers the session runs", async () => {
      const ended = [...atlasEnded, harborDispatcher, scratch, notes];
      const workerRuns = withWorkerRunning(ended);
      const rust = backend({ sessions: workerRuns });
      const screen = await showApp();
      await expect.element(button(screen, "移除")).toBeDisabled();
      expect(said(screen).textContent).toBe("还有 worker 在运行，都停了才能移除。");

      rust.list(ended);
      await expect.element(button(screen, "移除")).toBeEnabled();
      expect(said(screen).textContent).toBe("");

      // A worker that runs again takes the question back.
      await button(screen, "移除").click();
      rust.list(workerRuns);
      await expect.element(button(screen, "移除")).toBeDisabled();
      rust.list(ended);
      await expect.element(button(screen, "移除")).toBeEnabled();

      await restoreButton(screen, "恢复项目", "atlas").click();
      for (const path of ["atlas / dispatcher", "atlas / scratch"]) {
        await row(screen, path).click();
        await expect.element(button(screen, "移除")).toBeDisabled();
        expect(said(screen).textContent).toBe("正在恢复，结束后才能移除。");
      }
      // A restore that waits does not keep what it covers.
      await restoreButton(screen, "恢复会话", "notes / session").click();
      await row(screen, "notes / session").click();
      await expect.element(view(screen).getByRole("button", { name: "取消等待", exact: true })).toBeVisible();
      await expect.element(button(screen, "移除")).toBeEnabled();
      expect(said(screen).textContent).toBe("");
      await view(screen).getByRole("button", { name: "取消等待", exact: true }).click();

      await row(screen, "atlas / scratch").click();
      act(() => rust.answerRestore({ left: [] }));
      await expect.element(button(screen, "移除")).toBeEnabled();
    });

    // session-workspace-removal::US-001/AC-05
    test("a listing asked for before the removal and answered after it does not bring the session back", async () => {
      const rust = backend({ sessions: [...restarted, scratch], projectOrder: ["/work/atlas", "/work/harbor"] });
      const screen = await showApp();
      await expect.element(button(screen, "移除")).toBeVisible();
      const answer = rust.holdNextSnapshot();
      const asked = rust.calls("workspace_snapshot").length;
      await expect.poll(() => rust.calls("workspace_snapshot").length, { timeout: 5_000 }).toBeGreaterThan(asked);

      await remove(screen);
      await expect.element(row(screen, "atlas / scratch")).toHaveFocus();
      // eslint-disable-next-line @typescript-eslint/require-await
      await act(async () => answer());
      expect(sidebarRows(screen)).toEqual(["atlas", "scratch", "harbor", "dispatcher", "worker-01"]);
    });

    // session-workspace-creation::US-001/AC-06
    test("a session just started is shown although another is removed while its first listing is on its way", async () => {
      const rust = backend({
        sessions: [...restarted, scratch],
        projectOrder: ["/work/atlas", "/work/harbor"],
        chosen: "/work/atlas",
        project: { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null },
      });
      const screen = await showApp();
      await screen.getByRole("button", { name: "新建会话池" }).click();
      await screen.getByRole("button", { name: "选择…" }).click();
      await screen.getByRole("textbox", { name: "名称" }).fill("fresh");
      const answerCard = rust.holdNextSnapshot();
      const asked = rust.calls("workspace_snapshot").length;
      await screen.getByRole("button", { name: "启动", exact: true }).click();
      await expect.poll(() => rust.calls("workspace_snapshot").length).toBeGreaterThan(asked);

      await row(screen, "atlas / dispatcher").click();
      await button(screen, "移除").click();
      const answerRemoval = rust.holdNextSnapshot();
      await button(screen, "确认移除").click();
      await expect.element(row(screen, "atlas / dispatcher")).not.toBeInTheDocument();
      for (const answer of [answerCard, answerRemoval]) {
        // eslint-disable-next-line @typescript-eslint/require-await
        await act(async () => answer());
      }
      await expect.element(row(screen, "atlas / fresh")).toHaveAttribute("aria-pressed", "true");
    });

    // session-workspace-removal::US-001/AC-05, session-workspace-removal::US-001/AC-07
    test("a removed session leaves the sidebar, a dispatcher with its workers, the last of a project with the project, and the next row, or after the last one the one before, is shown and has the focus", async () => {
      const rust = backend({ sessions: [...restarted, scratch, notes], projectOrder: ["/work/atlas", "/work/harbor", "/work/notes"] });
      const screen = await showApp();
      await expect.element(button(screen, "移除")).toBeVisible();
      expect(sidebarRows(screen)).toEqual(["atlas", "dispatcher", "worker-01", "worker-02", "worker-03", "scratch", "harbor", "dispatcher", "worker-01", "notes", "session"]);

      await remove(screen);
      await expect.element(row(screen, "atlas / scratch")).toHaveAttribute("aria-pressed", "true");
      await expect.element(row(screen, "atlas / scratch")).toHaveFocus();
      expect(sidebarRows(screen)).toEqual(["atlas", "scratch", "harbor", "dispatcher", "worker-01", "notes", "session"]);

      await remove(screen);
      await expect.element(row(screen, "harbor / dispatcher")).toHaveFocus();
      await expect.element(screen.getByRole("region", { name: "终端" })).toBeVisible();
      expect(sidebarRows(screen)).toEqual(["harbor", "dispatcher", "worker-01", "notes", "session"]);

      await row(screen, "notes / session").click();
      await remove(screen);
      await expect.element(row(screen, "harbor / dispatcher")).toHaveFocus();
      expect(sidebarRows(screen)).toEqual(["harbor", "dispatcher", "worker-01"]);
      expect(rust.calls("remove_session").map((each) => each.name)).toEqual(["dispatcher", "scratch", "session"]);
    });

    // session-workspace-removal::US-001/AC-07
    test("passes over the rows of collapsed projects while the sidebar shows another, and leaves an empty workspace after the last session", async () => {
      backend({ sessions: [atlasOffline, scratch, notes] });
      const screen = await showApp();
      await projectStrip(screen, "notes").click();
      await row(screen, "atlas / scratch").click();

      await remove(screen);
      await expect.element(row(screen, "atlas / dispatcher")).toHaveFocus();
      // None but the collapsed project's is left.
      await remove(screen);
      await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("notes /");
      await expect.element(projectStrip(screen, "notes")).toHaveAttribute("aria-expanded", "false");

      await remove(screen);
      await expect.element(screen.getByText("还没有项目")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "启动" })).toBeVisible();
      expect(screen.getByRole("button", { name: "取消" }).query()).toBeNull();
    });

    // session-workspace-removal::US-001/AC-08
    test("says why a session was not removed, which stays listed, until 移除 is chosen again, a reason that it cannot be applies or another session is shown", async () => {
      const ended = [...atlasEnded, scratch];
      const rust = backend({ sessions: ended });
      const screen = await showApp();
      rust.failRemovals("dispatcher 又在运行了。");
      const fail = async () => {
        await remove(screen);
        await expect.poll(() => said(screen).textContent).toBe("移除失败：dispatcher 又在运行了。");
        await expect.element(button(screen, "移除")).toBeEnabled();
      };

      await fail();
      await expect.element(row(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "true");
      await expect.element(row(screen, "atlas / dispatcher / worker-01")).toBeVisible();
      await button(screen, "移除").click();
      expect(said(screen).textContent).toBe(ofDispatcher);
      await userEvent.keyboard("{Escape}");

      await fail();
      rust.list(withWorkerRunning(ended));
      await expect.element(button(screen, "移除")).toBeDisabled();
      rust.list(ended);
      await expect.element(button(screen, "移除")).toBeEnabled();
      expect(said(screen).textContent).toBe("");

      await fail();
      await row(screen, "atlas / scratch").click();
      await row(screen, "atlas / dispatcher").click();
      await expect.poll(() => said(screen).textContent).toBe("");
    });

    // session-workspace::US-003/AC-07: the label stays with the session a restore left offline.
    test("a new session of a removed one's name has not the label a restore gave the removed one", async () => {
      const rust = backend({ sessions: [harborDispatcher, scratch] });
      const screen = await showApp();
      await restoreButton(screen, "恢复会话", "atlas / scratch").click();
      act(() => rust.answerRestore({ left: [{ id: scratch.id, label: "failed", failure: { code: "notReady" } }] }));
      await expect.element(rowOf(screen, "atlas / scratch", "恢复失败")).toBeVisible();
      await row(screen, "atlas / scratch").click();
      await remove(screen);
      await expect.element(row(screen, "atlas / scratch")).not.toBeInTheDocument();

      rust.list([harborDispatcher, scratch]);
      await expect.element(rowOf(screen, "atlas / scratch", "已离线")).toBeVisible();
    });
  });
});

describe("standalone sessions", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const atlasJoined: Project = { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null };
  // A standalone session of atlas, which the snapshot lists after every dispatcher and its workers.
  const atlasSession: Session = { ...atlasDispatcher, id: "$20", kind: "standalone", name: "session", created: 800, state: "busy", title: "atlas" };
  const withStandalone = [...workspaceWithWorkers, atlasSession];
  const row = (screen: Screen, name: RegExp) => screen.getByRole("button", { name });
  const createIn = (screen: Screen, project: string) => screen.getByRole("button", { name: `在 ${project} 新建会话`, exact: true });
  const menu = (screen: Screen) => screen.getByRole("menu");
  const kind = (screen: Screen, label: "会话池" | "普通会话") => screen.getByRole("radio", { name: label, exact: true });
  const nameField = (screen: Screen) => screen.getByRole("textbox", { name: "名称" });
  const box = (locator: Locator) => locator.element().getBoundingClientRect();

  // session-workspace::US-006/AC-06
  test("a standalone session's row is listed after its project's dispatchers and workers, at a dispatcher's level, with its icon and state and without a task-board button", async () => {
    const rust = backend({ sessions: withStandalone });
    const screen = await showApp();
    const sidebar = screen.getByRole("navigation", { name: "会话" });
    await expect.element(row(screen, /^atlas \/ session · /)).toBeVisible();

    expect(sidebar.getByRole("button", { name: /^(atlas|harbor) \/ / }).elements().map((each) => each.getAttribute("aria-label"))).toEqual([
      "atlas / dispatcher · 调度与派工 · 空闲",
      "atlas / dispatcher / worker-01 · 修复登录 · 工作中",
      "atlas / dispatcher / worker-02 · 整理发布说明 · 等你处理",
      "atlas / dispatcher-qa · search-fix · 等你处理",
      "atlas / dispatcher-qa / worker-01 · 空闲",
      "atlas / session · atlas · 工作中",
      "harbor / dispatcher · 发布调度 · 工作中",
    ]);
    expect(sidebar.getByRole("button", { name: /^任务板 · / }).elements().map((each) => each.getAttribute("aria-label"))).toEqual([
      "任务板 · atlas / dispatcher",
      "任务板 · atlas / dispatcher-qa",
      "任务板 · harbor / dispatcher",
    ]);
    const standalone = row(screen, /^atlas \/ session · /);
    const dispatcher = row(screen, /^harbor \/ dispatcher · /);
    const icon = (of: Locator) => of.element().querySelector(".swdesk-rowicon")!;
    const nameOf = (of: Locator) => of.element().querySelector(".swdesk-rowname")!;
    // Its icon and its name stand where a dispatcher's do, the icon in the colour of a busy dispatcher's.
    expect(icon(standalone).querySelector("svg")).not.toBeNull();
    expect(icon(standalone).getBoundingClientRect().left).toBe(icon(dispatcher).getBoundingClientRect().left);
    expect(nameOf(standalone).getBoundingClientRect().left).toBe(nameOf(dispatcher).getBoundingClientRect().left);
    expect(getComputedStyle(nameOf(standalone)).fontWeight).toBe(getComputedStyle(nameOf(dispatcher)).fontWeight);
    expect(getComputedStyle(icon(standalone)).color).toBe(getComputedStyle(icon(dispatcher)).color);
    expect(getComputedStyle(icon(standalone)).color).not.toBe(getComputedStyle(icon(row(screen, /^atlas \/ dispatcher · /))).color);
    await expect.element(standalone.getByText("工作中")).toBeVisible();

    await standalone.click();

    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("atlas /");
    await expect.element(screen.getByRole("heading", { name: "session", exact: true })).toBeVisible();
    await expect.element(standalone).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByRole("region", { name: "终端" })).toBeVisible();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$20");
  });

  // session-workspace-creation::US-006/AC-02, session-workspace-creation::US-006/AC-03
  test("a project's create button opens a menu under it without collapsing the project, and each item opens the card of its kind for the project's folder", async () => {
    const rust = backend({ sessions: withStandalone, project: atlasJoined });
    const screen = await showApp();
    const create = createIn(screen, "atlas");
    await expect.element(create).toHaveAttribute("aria-expanded", "false");

    await create.click();

    await expect.element(menu(screen)).toBeVisible();
    await expect.element(create).toHaveAttribute("aria-expanded", "true");
    expect(menu(screen).getByRole("menuitem").elements().map((item) => item.textContent)).toEqual(["会话池", "普通会话"]);
    for (const item of menu(screen).getByRole("menuitem").elements()) expect(item.querySelector("svg")).not.toBeNull();
    await expect.element(menu(screen).getByRole("menuitem", { name: "会话池" })).toHaveFocus();
    // The project stays open.
    await expect.element(row(screen, /^atlas \/ dispatcher · /)).toBeVisible();
    // The menu is under its button and is what the pointer meets there.
    const shown = box(menu(screen));
    expect(shown.top).toBeGreaterThanOrEqual(box(create).bottom);
    expect(shown.top - box(create).bottom).toBeLessThanOrEqual(8);
    expect(Math.abs(shown.left - box(create).left)).toBeLessThanOrEqual(1);
    const met = document.elementFromPoint(shown.left + shown.width / 2, shown.top + shown.height / 2);
    expect(menu(screen).element().contains(met)).toBe(true);

    await menu(screen).getByRole("menuitem", { name: "普通会话" }).click();

    expect(menu(screen).query()).toBeNull();
    await expect.element(create).toHaveAttribute("aria-expanded", "false");
    const card = screen.getByRole("region", { name: "新建普通会话" });
    await expect.element(card.getByRole("heading", { name: "新建普通会话" })).toBeVisible();
    await expect.element(card.getByText("在所选文件夹启动一个 Claude Code 会话，没有 worker，也不加载 App 的插件。")).toBeVisible();
    await expect.element(kind(screen, "普通会话")).toBeChecked();
    await expect.element(card.getByText("/work/atlas", { exact: true })).toBeVisible();
    expect(rust.calls("resolve_folder")).toEqual([{ path: "/work/atlas" }]);
    // atlas has a standalone session named session.
    await expect.element(nameField(screen)).toHaveValue("session-2");
    await expect.element(nameField(screen)).toHaveFocus();
    const typed = nameField(screen).element() as HTMLInputElement;
    expect([typed.selectionStart, typed.selectionEnd]).toEqual([0, "session-2".length]);

    await create.click();
    await menu(screen).getByRole("menuitem", { name: "会话池" }).click();

    const pool = screen.getByRole("region", { name: "新建会话池" });
    await expect.element(pool.getByRole("heading", { name: "新建会话池" })).toBeVisible();
    await expect.element(pool.getByText("在所选文件夹启动一个会话池：一个主会话，它会为任务开启自己的 worker。")).toBeVisible();
    await expect.element(kind(screen, "会话池")).toBeChecked();
    // atlas has the dispatchers dispatcher and dispatcher-qa.
    await expect.element(nameField(screen)).toHaveValue("dispatcher-2");
  });

  // session-workspace-creation::US-006/AC-02
  test("the create menu closes on Escape, with the focus back on its button, and on a press elsewhere; the header's button opens the card for a session pool", async () => {
    backend({ sessions: withStandalone, project: atlasJoined });
    const screen = await showApp();
    await createIn(screen, "atlas").click();
    await expect.element(menu(screen)).toBeVisible();

    await expect.element(createIn(screen, "atlas")).toHaveAttribute("title", "新建会话");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(menu(screen).getByRole("menuitem", { name: "普通会话" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(menu(screen).getByRole("menuitem", { name: "会话池" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(menu(screen).getByRole("menuitem", { name: "普通会话" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await expect.poll(() => menu(screen).query()).toBeNull();
    await expect.element(createIn(screen, "atlas")).toHaveFocus();
    // No item was chosen: the session is still shown.
    await expect.element(screen.getByLabelText("当前会话位置")).toBeVisible();

    await createIn(screen, "harbor").click();
    await expect.element(menu(screen)).toHaveAttribute("aria-label", "在 harbor 新建会话");
    await screen.getByRole("heading", { name: "会话工作区" }).click();
    await expect.poll(() => menu(screen).query()).toBeNull();

    await createIn(screen, "harbor").click();
    await expect.element(menu(screen).getByRole("menuitem", { name: "会话池" })).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => menu(screen).query()).toBeNull();

    // The header's button after a standalone card was opened: it opens the card with 会话池 chosen.
    await createIn(screen, "atlas").click();
    await menu(screen).getByRole("menuitem", { name: "普通会话" }).click();
    await expect.element(screen.getByRole("region", { name: "新建普通会话" })).toBeVisible();
    await screen.getByRole("button", { name: "新建会话池", exact: true }).click();
    await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
    await expect.element(kind(screen, "会话池")).toBeChecked();
  });

  // session-workspace-creation::US-006/AC-02: the menu is placed by its button's measured box.
  test("the create menu follows its button when the window is resized, and closes when the sidebar scrolls", async () => {
    // Workers enough for the list to be taller than a low window's sidebar.
    const harborWorkers = [1, 2, 3, 4, 5, 6].map((n) => workerOf(harborDispatcher, { id: `$3${n}`, name: `worker-0${n}`, state: "idle", task: "发版检查" }));
    backend({ sessions: [...workspaceWithWorkers, ...harborWorkers, atlasSession], project: atlasJoined });
    const screen = await showApp();
    await createIn(screen, "harbor").click();
    await expect.element(menu(screen)).toBeVisible();

    // Narrower and too low for the list: the sidebar is narrower, and its list scrolls.
    await page.viewport(700, 420);

    await expect.poll(() => Math.abs(box(menu(screen)).left - box(createIn(screen, "harbor")).left)).toBeLessThanOrEqual(1);
    expect(box(menu(screen)).top - box(createIn(screen, "harbor")).bottom).toBe(4);
    await expect.element(menu(screen)).toBeVisible();

    // After the time in which a scroll is taken as the resize's own (`RESIZE_SCROLL_MS` in src/App.tsx).
    await new Promise((resolve) => setTimeout(resolve, 300));
    const list = screen.container.querySelector(".swdesk-projects")!;
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    list.scrollTop = 40;

    await expect.poll(() => menu(screen).query()).toBeNull();
  });

  // session-workspace-creation::US-006/AC-02
  test("the create menu stays open and follows its button when resizing the window scrolls the sidebar", async () => {
    const harborWorkers = [1, 2, 3, 4, 5, 6].map((n) => workerOf(harborDispatcher, { id: `$3${n}`, name: `worker-0${n}`, state: "idle", task: "发版检查" }));
    backend({ sessions: [...workspaceWithWorkers, ...harborWorkers, atlasSession], project: atlasJoined });
    const screen = await showApp();
    // Too low for the list, which is scrolled to its end before the menu is opened.
    await page.viewport(700, 420);
    const list = screen.container.querySelector(".swdesk-projects")!;
    await expect.poll(() => list.scrollHeight - list.clientHeight).toBeGreaterThan(0);
    list.scrollTop = list.scrollHeight;
    const scrolled = list.scrollTop;
    expect(scrolled).toBeGreaterThan(0);
    await createIn(screen, "harbor").click();
    await expect.element(menu(screen)).toBeVisible();

    // Higher: the list has less to scroll, so the resize itself scrolls it.
    await page.viewport(700, 520);

    await expect.poll(() => list.scrollTop).toBeLessThan(scrolled);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await expect.element(menu(screen)).toBeVisible();
    await expect.poll(() => box(menu(screen)).top - box(createIn(screen, "harbor")).bottom).toBe(4);
  });

  // session-workspace-creation::US-006/AC-03, session-workspace-creation::US-006/AC-01
  test("the kind control changes the card's title, hint and prefilled name, keeps a typed name, and Start starts a session of the chosen kind and selects it", async () => {
    const rust = backend({ sessions: withStandalone, chosen: "/wt/atlas/release", project: atlasJoined });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池", exact: true }).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(nameField(screen)).toHaveValue("dispatcher-2");

    await kind(screen, "普通会话").click();

    await expect.element(screen.getByRole("heading", { name: "新建普通会话" })).toBeVisible();
    await expect.element(screen.getByText("在所选文件夹启动一个 Claude Code 会话，没有 worker，也不加载 App 的插件。")).toBeVisible();
    await expect.element(nameField(screen)).toHaveValue("session-2");

    await nameField(screen).fill("notes");
    await kind(screen, "会话池").click();

    await expect.element(screen.getByRole("heading", { name: "新建会话池" })).toBeVisible();
    await expect.element(nameField(screen)).toHaveValue("notes");

    await kind(screen, "普通会话").click();
    await screen.getByRole("button", { name: "启动" }).click();

    await expect.element(screen.getByRole("heading", { name: "notes", exact: true })).toBeVisible();
    await expect.element(row(screen, /^atlas \/ notes · /)).toHaveAttribute("aria-pressed", "true");
    expect(rust.calls("start_standalone")).toMatchObject([{ path: "/wt/atlas/release", name: "notes" }]);
    expect(rust.calls("start_dispatcher")).toEqual([]);
    // A standalone session has no task-board button.
    expect(screen.getByRole("button", { name: "任务板 · atlas / notes", exact: true }).query()).toBeNull();
  });

  // session-workspace-creation::US-006/AC-04
  test("a name is refused for either kind while a session of the other kind of the project has it, naming that session's kind", async () => {
    const rust = backend({ sessions: withStandalone, chosen: "/wt/atlas/release", project: atlasJoined });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池", exact: true }).click();
    await screen.getByRole("button", { name: "选择…" }).click();

    await nameField(screen).fill("session");

    await expect.element(screen.getByText("atlas 已有名为 session 的普通会话。")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();

    await kind(screen, "普通会话").click();
    await nameField(screen).fill("dispatcher-qa");

    await expect.element(screen.getByText("atlas 已有名为 dispatcher-qa 的主会话。")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    // A worker's slot name is no session name of the project.
    await nameField(screen).fill("worker-01");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
    expect(rust.calls("start_standalone")).toEqual([]);
  });

  // session-workspace-creation::US-006/AC-05, session-workspace-creation::US-006/AC-03
  test.each([
    {
      missing: ["node"],
      pool: ["tmux已安装", "Claude Code已安装", "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。", "Git已安装"],
      standalone: null,
    },
    {
      missing: ["tmux", "node"],
      pool: ["tmux未找到brew install tmux复制", "Claude Code已安装", "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。", "Git已安装"],
      standalone: ["tmux未找到brew install tmux复制", "Claude Code已安装", "Git已安装"],
    },
  ] satisfies { missing: Tool[]; pool: string[]; standalone: string[] | null }[])(
    "with $missing missing, the card lists the tools the chosen kind needs, and offers the folder and Start once none of them is missing",
    async ({ missing, pool, standalone }) => {
      backend({ missing: [missing] });
      const screen = await showApp();
      const tools = () => screen.getByRole("list", { name: "所需工具" }).getByRole("listitem").elements().map((each) => each.textContent);
      await expect.element(screen.getByRole("region", { name: "新建会话池" }).getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
      expect(tools()).toEqual(pool);

      await kind(screen, "普通会话").click();

      if (standalone) {
        await expect.element(screen.getByText("新建普通会话需要本机装有下列工具。App 不会替你安装。")).toBeVisible();
        expect(tools()).toEqual(standalone);
        expect(screen.getByRole("button", { name: "启动" }).query()).toBeNull();
      } else {
        await expect.element(screen.getByRole("heading", { name: "新建普通会话" })).toBeVisible();
        await expect.element(screen.getByRole("button", { name: "选择…" })).toBeVisible();
        await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
        expect(screen.getByRole("list", { name: "所需工具" }).query()).toBeNull();

        await kind(screen, "会话池").click();
        expect(tools()).toEqual(pool);
      }
    },
  );

  // session-workspace-creation::US-006/AC-03
  test("without Node the card keeps the chosen folder and the typed name while the kind is changed to 会话池 and back", async () => {
    backend({ sessions: withStandalone, missing: [["node"]], chosen: "/wt/atlas/release", project: atlasJoined });
    const screen = await showApp();
    await createIn(screen, "harbor").click();
    await menu(screen).getByRole("menuitem", { name: "普通会话" }).click();
    await screen.getByRole("button", { name: "更换…" }).click();
    await expect.element(nameField(screen)).toHaveValue("session-2");
    await nameField(screen).fill("notes");

    await kind(screen, "会话池").click();

    await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
    expect(nameField(screen).query()).toBeNull();

    await kind(screen, "普通会话").click();

    await expect.element(screen.getByRole("heading", { name: "新建普通会话" })).toBeVisible();
    await expect.element(nameField(screen)).toHaveValue("notes");
    await expect.element(screen.getByText("/wt/atlas/release", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
  });

  // session-workspace-creation::US-001/AC-05
  test("without Node the card keeps the search text while the kind is changed to 会话池 and back", async () => {
    const known: KnownProject[] = [
      { name: "atlas", path: "/Users/owner/work/atlas", display: "~/work/atlas", sources: ["claude"] },
      { name: "harbor", path: "/Users/owner/work/harbor", display: "~/work/harbor", sources: ["claude"] },
    ];
    backend({ sessions: withStandalone, missing: [["node"]], known, project: atlasJoined });
    const screen = await showApp();
    const search = () => screen.getByRole("searchbox", { name: "项目" });
    await createIn(screen, "atlas").click();
    await menu(screen).getByRole("menuitem", { name: "普通会话" }).click();
    await search().fill("harbor");
    await expect.poll(() => screen.getByRole("option").all().length).toBe(1);

    await kind(screen, "会话池").click();
    await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
    await kind(screen, "普通会话").click();

    await expect.element(search()).toHaveValue("harbor");
    expect(screen.getByRole("option").all().length).toBe(1);
  });

  // session-workspace-creation::US-001/AC-05, session-workspace-creation::US-006/AC-04
  test("without Node a start that is pending leaves no second Start after the kind is changed to 会话池 and back", async () => {
    const starts: unknown[] = [];
    mockIPC(
      (command, payload) => {
        if (command === "check_tools") return toolsWithout(["node"]);
        if (command === "workspace_snapshot") return { sessions: [], projects: [] };
        if (command === "known_projects") return [];
        if (command === "plugin:dialog|open") return "/notes";
        if (command === "resolve_folder") return { name: "notes", key: "/notes", kind: "plain", joins: false, renamedFrom: null } satisfies Project;
        if (command === "start_standalone") {
          starts.push(payload);
          // The session is still starting.
          return new Promise(() => undefined);
        }
        return null;
      },
      { shouldMockEvents: true },
    );
    const screen = await showApp();
    await kind(screen, "普通会话").click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(nameField(screen)).toHaveValue("session");
    await screen.getByRole("button", { name: "启动" }).click();
    await expect.poll(() => starts.length).toBe(1);

    await kind(screen, "会话池").click();
    await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
    await kind(screen, "普通会话").click();

    await expect.element(nameField(screen)).toHaveValue("session");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(starts).toMatchObject([{ path: "/notes", name: "session" }]);
  });

  // session-workspace-creation::US-006/AC-05, session-workspace::US-006/AC-07, session-workspace::US-003/AC-10
  test("without Node an offline standalone session has its own reason and its restore, and an offline dispatcher neither", async () => {
    const ended = (session: Session): Session => ({ ...session, id: `offline\u001f${session.projectKey}\u001f${session.name}`, created: 0, state: null, offline: { code: "restorable" } });
    const rust = backend({ sessions: [ended(atlasDispatcher), ended(atlasSession)], missing: [["node"]] });
    const screen = await showApp();
    const sidebar = screen.getByRole("navigation", { name: "会话" });
    const shown = screen.getByRole("region", { name: "离线会话" });

    await expect.element(shown.getByText("找不到 Node，暂时无法恢复。")).toBeVisible();
    expect(shown.getByRole("button", { name: /^恢复/ }).query()).toBeNull();
    expect(
      sidebar
        .getByRole("button", { name: /^恢复/ })
        .elements()
        .map((each) => each.getAttribute("aria-label")),
    ).toEqual(["恢复项目 · atlas", "恢复会话 · atlas / session"]);

    await row(screen, /^atlas \/ session · .* · 已离线$/).click();

    await expect.element(shown.getByText("进程已结束，可恢复上次对话。")).toBeVisible();
    await shown.getByRole("button", { name: "恢复会话", exact: true }).click();
    expect(rust.calls("restore")).toEqual([{ scope: { kind: "standalone", key: "/work/atlas", name: "session" } }]);
    await expect.element(sidebar.getByRole("button", { name: "正在恢复 · atlas / session", exact: true })).toBeDisabled();
  });
});

describe("creation drafts while visiting settings", () => {
  test("does not open a draft before the workspace has been listed", async () => {
    let release!: () => void;
    const waitForSnapshot = new Promise<void>(resolve => { release = resolve; });
    const rust = backend({ sessions: workspace, waitForSnapshot });
    const screen = await showApp();
    await expect.poll(() => rust.calls("workspace_snapshot").length).toBeGreaterThan(0);
    await settingsButton(screen).click();
    release();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher-qa ·/ })).toBeVisible();
    await settingsButton(screen).click();
    await expect.element(screen.getByLabelText("当前会话位置")).toBeVisible();
  });

  test("keeps an implicit creation draft when the first dispatcher appears while away", async () => {
    const rust = backend({ chosen: "/work/atlas", project: { name: "atlas", key: "/work/atlas", kind: "git", joins: false, renamedFrom: null } });
    const screen = await showApp();
    await screen.getByRole("button", { name: "选择…" }).click();
    await screen.getByRole("textbox", { name: "名称" }).fill("unfinished");
    await settingsButton(screen).click();
    rust.list(workspace);
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher-qa ·/ })).toBeVisible();
    await settingsButton(screen).click();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("unfinished");
    await screen.getByRole("button", { name: "取消", exact: true }).click();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher ·/ })).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("atlas /");
  });
});

describe("the task-board drawer", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const drawer = (screen: Screen) => screen.getByRole("dialog", { name: / · 任务板$/ });
  const drawerOf = (screen: Screen, path: string) => screen.getByRole("dialog", { name: `${path} · 任务板`, exact: true });
  const row = (screen: Screen, name: RegExp) => screen.getByRole("button", { name });
  /** Whether the element is in an inert part of the window, which takes neither the pointer nor the keyboard. */
  const inert = (locator: Locator) => locator.element().closest("[inert]") !== null;
  /** The boards read: each dispatcher's folder and its name in its project, as the board's reader takes them. */
  const boardsRead = (rust: ReturnType<typeof backend>) => rust.calls("read_task_board").map(({ folder, dispatcher }) => `${String(folder)} ${String(dispatcher)}`);

  /** The app with `atlas / dispatcher-qa` selected and the drawer opened on the board of `atlas / dispatcher`. */
  async function opened(options: Parameters<typeof backend>[0] = { sessions: workspaceWithWorkers }) {
    const rust = backend(options);
    const screen = await showApp();
    await row(screen, /^atlas \/ dispatcher-qa · /).click();
    await boardButton(screen, "atlas / dispatcher").click();
    await expect.element(drawerOf(screen, "atlas / dispatcher")).toBeVisible();
    return { rust, screen };
  }

  // session-workspace::US-002/AC-02, session-workspace-task-board::US-005/AC-02, session-workspace-task-board::US-005/AC-04
  test("a session created just now that Claude Code does not list shows a turning purple loader-circle and no state, in its row, the detail header, the drawer's header and a card", async () => {
    // tmux's creation time, in seconds: now, so that the sessions are well within their 15 starting seconds.
    const now = Math.floor(Date.now() / 1000);
    const dispatcher: Session = { ...atlasDispatcher, created: now, state: null };
    const worker = workerOf(dispatcher, { id: "$5", name: "worker-01", state: null, task: "#4 修复登录", created: now });
    // Listed already, with its dot, as it has stopped on its task.
    const listed = workerOf(dispatcher, { id: "$6", name: "worker-02", state: "idle", task: null, created: now });
    const standalone: Session = { ...atlasDispatcher, id: "$9", kind: "standalone", name: "scratch", title: "scratch", created: now, state: null };
    const board = {
      tasks: [task(4, "修复登录", { status: "dispatched", slot: "worker-01" }), task(5, "核对清单", { status: "dispatched", slot: "worker-02" })],
      slots: [holding("worker-01", 4), holding("worker-02", 5)],
    };
    backend({ sessions: [dispatcher, worker, listed, standalone], boards: { "atlas.dispatcher": board } });
    const screen = await showApp();
    const dispatcherRow = row(screen, /^atlas \/ dispatcher · /);
    const workerRow = row(screen, /^atlas \/ dispatcher \/ worker-01 · /);
    const standaloneRow = row(screen, /^atlas \/ scratch · /);
    await expect.element(standaloneRow).toBeVisible();
    // The kit's deeper purple, `--primary-strong`.
    const purple = "rgb(104, 72, 145)";
    const colour = (element: Locator) => getComputedStyle(element.element().querySelector("svg")!).color;

    // No state's label in any of the rows.
    await expect.element(dispatcherRow).toHaveAttribute("aria-label", "atlas / dispatcher · 调度与派工");
    await expect.element(workerRow).toHaveAttribute("aria-label", "atlas / dispatcher / worker-01 · #4 修复登录");
    await expect.element(standaloneRow).toHaveAttribute("aria-label", "atlas / scratch · scratch");
    for (const each of [dispatcherRow, workerRow, standaloneRow]) {
      expect(icon(each)).toEqual([loaderCircle, true]);
      expect(colour(each)).toBe(purple);
    }
    expect(dispatcherRow.element().textContent).toBe("dispatcher");
    expect(workerRow.element().textContent).toBe("修复登录worker-01 · #4");
    expect(standaloneRow.element().textContent).toBe("scratch");
    // The loader takes the dot's place: its middle is the dot's within the row, and the lines beside it start where they do.
    const places = (inRow: Element) => {
      const [whole, mark, title] = [inRow, inRow.querySelector("svg, .swdesk-dot")!, inRow.querySelector(".swdesk-workertitle")!].map(boxOf) as [DOMRect, DOMRect, DOMRect];
      return [mark.left + mark.width / 2, mark.top + mark.height / 2 - whole.top, title.left];
    };
    expect(places(workerRow.element())).toEqual(places(row(screen, /\/ worker-02 · /).element()));
    // The dispatcher is selected, and its header shows no state.
    const header = screen.getByRole("main").getByRole("heading", { name: "dispatcher" }).element().closest("header")!;
    expect(header.textContent).toBe("atlas /dispatcher调度与派工");
    expect(header.querySelector("svg")).toBeNull();

    await boardButton(screen, "atlas / dispatcher").click();
    const card = drawerOf(screen, "atlas / dispatcher").getByRole("article").filter({ hasText: "#4" });
    await expect.element(card).toBeVisible();
    const boardHeader = drawerOf(screen, "atlas / dispatcher").getByRole("heading", { name: "任务板" }).element().closest("header")!;
    expect(boardHeader.textContent).toBe("atlas / dispatcher任务板0/2 已完成，当前进度 0%");
    expect(boardHeader.querySelector("svg")).toBeNull();
    const slot = card.getByText(/^工位/);
    expect(slot.element().textContent).toBe("工位 worker-01");
    expect(icon(slot)).toEqual([loaderCircle, true]);
    expect(colour(slot)).toBe(purple);

    await underReducedMotion(() => {
      for (const each of [dispatcherRow, workerRow, standaloneRow, slot]) expect(icon(each)).toEqual([loaderCircle, false]);
    });
  });

  // session-workspace::US-002/AC-02, session-workspace-waiting::US-007/AC-01
  test("a starting session is shown as waiting for the owner, and is an item of 等你处理, from the first refresh after its 15 seconds", async () => {
    // Only the clock is faked: the window's refresh keeps its real timer.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const created = 2_000_000_000;
      vi.setSystemTime(new Date((created + 10) * 1000));
      backend({ sessions: [{ ...atlasDispatcher, created, state: null }] });
      const screen = await showApp();
      const dispatcherRow = row(screen, /^atlas \/ dispatcher · /);
      await expect.element(dispatcherRow).toHaveAttribute("aria-label", "atlas / dispatcher · 调度与派工");
      const block = screen.getByRole("region", { name: "等你处理" });
      expect(block.query()).toBeNull();

      vi.setSystemTime(new Date((created + 15) * 1000));

      await expect.element(dispatcherRow).toHaveAttribute("aria-label", "atlas / dispatcher · 调度与派工 · 等你处理");
      await expect.element(block.getByText("终端里有提示等你", { exact: true })).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  // session-workspace-task-board::US-005/AC-01
  test("every dispatcher's row has the task-board button, also an offline one's; a worker's row has none", async () => {
    const harborOffline: Session = { ...harborDispatcher, id: "offline\u001f/work/harbor\u001fdispatcher", created: 0, state: null, offline: { code: "restorable" } };
    backend({ sessions: [atlasDispatcher, ...atlasWorkers.slice(0, 2), atlasQa, atlasWorkers[2]!, harborOffline] });
    const screen = await showApp();
    const sidebar = screen.getByRole("navigation", { name: "会话" });
    await expect.element(row(screen, /^harbor \/ dispatcher · .* · 已离线$/)).toBeVisible();

    const buttons = sidebar.getByRole("button", { name: /^任务板 · / }).all();
    expect(buttons.map((button) => button.element().getAttribute("aria-label"))).toEqual([
      "任务板 · atlas / dispatcher",
      "任务板 · atlas / dispatcher-qa",
      "任务板 · harbor / dispatcher",
    ]);
    for (const button of buttons) {
      await expect.element(button).toBeVisible();
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
    }
    expect(drawer(screen).query()).toBeNull();
  });

  // session-workspace-task-board::US-005/AC-01
  test("the button opens the drawer over the terminal area with that dispatcher's board, is marked as pressed, and leaves the selection and the session under the drawer, which takes no input", async () => {
    const { rust, screen } = await opened();

    await expect.element(drawer(screen).getByRole("heading", { name: "任务板" })).toBeVisible();
    await expect.element(drawer(screen).getByText("atlas / dispatcher", { exact: true })).toBeVisible();
    // Every listed dispatcher's board was read as it was listed, and this one again as the drawer opened.
    expect(boardsRead(rust)).toEqual(["/work/atlas atlas.dispatcher", "/wt/atlas/search-fix atlas.dispatcher-qa", "/work/harbor harbor.dispatcher", "/work/atlas atlas.dispatcher"]);
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "true");
    await expect.element(boardButton(screen, "atlas / dispatcher-qa")).toHaveAttribute("aria-pressed", "false");
    // The selection is the session under the drawer, not the board's dispatcher.
    await expect.element(row(screen, /^atlas \/ dispatcher-qa · /)).toHaveAttribute("aria-pressed", "true");
    await expect.element(row(screen, /^atlas \/ dispatcher · /)).toHaveAttribute("aria-pressed", "false");
    expect(rust.calls("select_session").at(-1)?.id).toBe("$3");
    // The drawer covers the terminal area and nothing else.
    const main = screen.getByRole("main").element().getBoundingClientRect();
    const box = drawer(screen).element().getBoundingClientRect();
    expect([box.left, box.top, box.right, box.bottom]).toEqual([main.left, main.top, main.right, main.bottom]);
    expect(getComputedStyle(drawer(screen).element()).transitionDuration).toBe("0s");
    expect(getComputedStyle(drawer(screen).element()).animationName).toBe("none");
    // The session stays under it, and takes neither the pointer nor the keyboard.
    const under = screen.getByRole("region", { name: "终端", includeHidden: true });
    expect(under.elements()).toHaveLength(1);
    expect(inert(under)).toBe(true);
    const middle = document.elementFromPoint(main.left + main.width / 2, main.top + main.height / 2);
    expect(middle && drawer(screen).element().contains(middle)).toBe(true);
    expect(inert(screen.getByRole("navigation", { name: "会话" }))).toBe(false);
  });

  // session-workspace-task-board::US-005/AC-01
  test("another dispatcher's button changes the drawer to that dispatcher's board", async () => {
    const { rust, screen } = await opened();

    await boardButton(screen, "harbor / dispatcher").click();

    await expect.element(drawerOf(screen, "harbor / dispatcher")).toBeVisible();
    expect(drawer(screen).elements()).toHaveLength(1);
    await expect.element(drawer(screen).getByText("harbor / dispatcher", { exact: true })).toBeVisible();
    await expect.poll(() => boardsRead(rust).at(-1)).toBe("/work/harbor harbor.dispatcher");
    await expect.element(boardButton(screen, "harbor / dispatcher")).toHaveAttribute("aria-pressed", "true");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "false");
    await expect.element(row(screen, /^atlas \/ dispatcher-qa · /)).toHaveAttribute("aria-pressed", "true");
  });

  // session-workspace-task-board::US-005/AC-01
  test.each([
    { way: "the pressed button", close: (screen: Screen) => boardButton(screen, "atlas / dispatcher").click() },
    { way: "the drawer's close button", close: (screen: Screen) => screen.getByRole("button", { name: "关闭任务板" }).click() },
    { way: "Escape", close: () => userEvent.keyboard("{Escape}") },
  ])("$way closes the drawer and shows the session under it again, which takes input", async ({ close }) => {
    const { rust, screen } = await opened();

    await close(screen);

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "false");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveFocus();
    await expect.element(screen.getByRole("heading", { name: "dispatcher-qa", exact: true })).toBeVisible();
    await expect.element(row(screen, /^atlas \/ dispatcher-qa · /)).toHaveAttribute("aria-pressed", "true");
    const terminal = screen.getByRole("region", { name: "终端" });
    expect(inert(terminal)).toBe(false);
    // The session was not left: it is selected once, before the drawer opened.
    expect(rust.calls("select_session").map(({ id }) => id).filter((id) => id === "$3")).toHaveLength(1);
  });

  // session-workspace-task-board::US-005/AC-01
  test("the close button stands at the top right of the board's header", async () => {
    const { screen } = await opened();

    const close = screen.getByRole("button", { name: "关闭任务板" }).element().getBoundingClientRect();
    const kicker = drawer(screen).getByText("atlas / dispatcher", { exact: true }).element().getBoundingClientRect();
    // The header's first line runs the width of the board.
    expect(Math.round(close.right)).toBe(Math.round(kicker.right));
    expect(Math.round(close.top)).toBe(Math.round(kicker.top));
    expect([close.width, close.height]).toEqual([22, 22]);
    // The header's own text keeps clear of it.
    const text = document.createRange();
    text.selectNodeContents(drawer(screen).getByText("atlas / dispatcher", { exact: true }).element());
    expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(close.left);
  });

  // session-workspace-task-board::US-005/AC-01
  test("choosing a row closes the drawer and shows that row's session", async () => {
    const { rust, screen } = await opened();

    await row(screen, /^atlas \/ dispatcher \/ worker-02 · /).click();

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(screen.getByRole("heading", { name: "worker-02", exact: true })).toBeVisible();
    await expect.element(row(screen, /^atlas \/ dispatcher \/ worker-02 · /)).toHaveAttribute("aria-pressed", "true");
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$6");
  });

  // session-workspace-task-board::US-005/AC-01, worker-settings::US-004/AC-01
  test.each([
    { button: "设置", under: "the session" },
    { button: "设置", under: "its card" },
    { button: "新建会话池", under: "the session" },
    { button: "新建会话池", under: "its card" },
  ])("$button closes the drawer over $under and shows its card", async ({ button, under }) => {
    backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    const chosen = screen.getByRole("button", { name: button, exact: true });
    const card = screen.getByRole("region", { name: button, exact: true });
    if (under === "its card") await chosen.click();
    await boardButton(screen, "atlas / dispatcher").click();
    await expect.element(drawerOf(screen, "atlas / dispatcher")).toBeVisible();

    await chosen.click();

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "false");
    await expect.element(card).toBeVisible();
    expect(inert(card)).toBe(false);
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
  });

  // session-workspace-task-board::US-005/AC-01, session-workspace-creation::US-006/AC-02
  test("a project's create menu closes on Escape and leaves the drawer, and choosing one of its items closes the drawer for the creation card", async () => {
    const { screen } = await opened({ sessions: workspaceWithWorkers, project: { name: "harbor", key: "/work/harbor", kind: "git", joins: true, renamedFrom: null } });
    const create = screen.getByRole("button", { name: "在 harbor 新建会话", exact: true });
    await create.click();
    await expect.element(screen.getByRole("menu")).toBeVisible();

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => screen.getByRole("menu").query()).toBeNull();
    await expect.element(drawerOf(screen, "atlas / dispatcher")).toBeVisible();

    await create.click();
    await screen.getByRole("menuitem", { name: "普通会话" }).click();

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(boardButton(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "false");
    const card = screen.getByRole("region", { name: "新建普通会话" });
    await expect.element(card).toBeVisible();
    expect(inert(card)).toBe(false);
  });

  // session-workspace-task-board::US-005/AC-01, session-workspace-creation::US-001/AC-05
  test("opened over the creation card, it keeps the card's folder and name, which are shown again when it closes", async () => {
    const rust = backend({ sessions: workspaceWithWorkers, chosen: "/wt/atlas/release", project: { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null } });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await screen.getByRole("textbox", { name: "名称" }).fill("unfinished");

    await boardButton(screen, "harbor / dispatcher").click();

    await expect.element(drawerOf(screen, "harbor / dispatcher")).toBeVisible();
    const name = screen.getByRole("textbox", { name: "名称", includeHidden: true });
    expect(name.elements()).toHaveLength(1);
    expect(inert(name)).toBe(true);
    const rows = row(screen, / \/ dispatcher(-qa)? · /).all();
    expect(rows).toHaveLength(3);
    for (const each of rows) {
      await expect.element(each).toHaveAttribute("aria-pressed", "false");
    }

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("unfinished");
    await expect.element(screen.getByText("/wt/atlas/release", { exact: true })).toBeVisible();
    expect(inert(screen.getByRole("textbox", { name: "名称" }))).toBe(false);
    expect(rust.calls("start_dispatcher")).toEqual([]);
  });

  // session-workspace-task-board::US-005/AC-01, worker-settings::US-004/AC-01
  test("opened over the settings card, it keeps a change not saved, which is shown again when it closes", async () => {
    const rust = backend({ sessions: workspaceWithWorkers, settingsFile: { state: "usable", values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" } } });
    const screen = await showApp();
    await settingsButton(screen).click();
    const model = () => screen.getByRole("combobox", { name: "模型", includeHidden: true });
    await expect.element(model()).toHaveTextContent("Sonnetsonnet");
    await model().click();
    await screen.getByRole("option", { name: /^Haiku/ }).click();

    await boardButton(screen, "atlas / dispatcher").click();

    await expect.element(drawerOf(screen, "atlas / dispatcher")).toBeVisible();
    expect(model().elements()).toHaveLength(1);
    expect(inert(model())).toBe(true);
    await expect.element(settingsButton(screen)).toHaveAttribute("aria-current", "page");

    await screen.getByRole("button", { name: "关闭任务板" }).click();

    await expect.poll(() => drawer(screen).query()).toBeNull();
    await expect.element(model()).toHaveTextContent("Haikuhaiku");
    await expect.element(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(rust.calls("worker_settings")).toHaveLength(1);
    expect(rust.calls("save_settings")).toEqual([]);
  });
});

describe("a project's topology", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const row = (screen: Screen, path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
  const lane = (screen: Screen, name: string) => screen.getByRole("dialog").getByRole("region", { name, exact: true });
  const lanes = (screen: Screen) => [...screen.getByRole("dialog").element().querySelectorAll("section")].map((each) => each.getAttribute("aria-label"));
  /** The nodes of sessions under `selector` in the drawer, each by its text. */
  const nodes = (screen: Screen, selector: string) => [...screen.getByRole("dialog").element().querySelectorAll(`${selector} > .swtopo-session`)].map(shownText);
  const taskNode = (screen: Screen, number: number) => screen.getByRole("dialog").element().querySelector<HTMLElement>(`[data-task="${number}"]`)!;
  const pressed = (screen: Screen) => [...screen.container.querySelectorAll('.swdesk-nav [aria-pressed="true"]:not(.swdesk-row)')].map((each) => each.getAttribute("aria-label"));
  const inert = (locator: Locator) => locator.element().closest("[inert]") !== null;
  const reads = (rust: ReturnType<typeof backend>) => rust.calls("read_task_board").map(({ dispatcher }) => dispatcher);

  const offline: Partial<Session> = { state: null, created: 0, offline: { code: "restorable" } };
  const notes: Session = { ...atlasDispatcher, id: "$20", kind: "standalone", name: "notes", board: null, title: "记要点" };
  const scratch: Session = { ...notes, id: "$21", name: "scratch", state: "waiting", waitingFor: "input needed", title: "试一下" };
  // The task that worker-01 is on, between one that is completed and one that waits for it.
  const chain: Board = {
    tasks: [
      task(1, "修复登录", { status: "completed", report: { slot: "worker-01", summary: "修好了", conversation: "0b6f3c1e-5d4a-4e8b-9f2a-7c1d2e3f4a5b" } }),
      task(2, "补充截图", { status: "dispatched", dependencies: [1], slot: "worker-01" }),
      task(3, "核对清单", { status: "pending", dependencies: [1, 2] }),
    ],
    slots: [holding("worker-01", 2)],
  };

  /** The app with the topology of atlas in the drawer. */
  async function opened(options: Parameters<typeof backend>[0] = { sessions: workspaceWithWorkers }) {
    const rust = backend(options);
    const screen = await showApp();
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen)).toBeVisible();
    return { rust, screen };
  }

  // session-workspace-topology::US-001/AC-01, session-workspace::US-002/AC-17
  test.each([{ width: 1200 }, { width: 720 }, { width: 400 }])("its button stands between the restore and the create button of an open and of a collapsed project, at $width px", async ({ width }) => {
    await page.viewport(width, 780);
    backend({ sessions: [atlasDispatcher, { ...atlasQa, ...offline }, { ...harborDispatcher, ...offline }] });
    const screen = await showApp();
    await nameOf(screen, "harbor").click();
    await expect.element(projectStrip(screen, "harbor")).toHaveAttribute("aria-expanded", "false");

    for (const project of ["atlas", "harbor"]) {
      const button = topologyButton(screen, project);
      const inLine = [screen.getByRole("button", { name: `恢复项目 · ${project}` }), button, screen.getByRole("button", { name: `在 ${project} 新建会话` })];
      const [restore, topology, create] = inLine.map((each) => boxOf(each)) as [DOMRect, DOMRect, DOMRect];
      expect(restore.right).toBeLessThanOrEqual(topology.left);
      expect(topology.right).toBeLessThanOrEqual(create.left);
      expect([restore.top, create.top]).toEqual([topology.top, topology.top]);
      expect(inLine.every(takesPointer)).toBe(true);
      await expect.element(button).toHaveAttribute("title", "拓扑");
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
      expect(button.element().querySelector("path")!.getAttribute("d")).toBe("m10.2 6.3-3.9 3.9");
    }
  });

  // session-workspace-topology::US-001/AC-01
  test.each([
    { way: "its button", close: (screen: Screen) => topologyButton(screen).click() },
    { way: "the drawer's close button", close: (screen: Screen) => screen.getByRole("button", { name: "关闭拓扑" }).click() },
    { way: "Escape", close: () => userEvent.keyboard("{Escape}") },
  ])("opens over the session, which stays selected and takes no input, and $way closes it", async ({ close }) => {
    const { rust, screen } = await opened();
    const main = boxOf(screen.getByRole("main"));
    const box = boxOf(topologyOf(screen));
    expect([box.left, box.top, box.right, box.bottom]).toEqual([main.left, main.top, main.right, main.bottom]);
    expect(pressed(screen)).toEqual(["拓扑 · atlas"]);
    await expect.element(row(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "true");
    expect(inert(screen.getByRole("region", { name: "终端", includeHidden: true }))).toBe(true);

    await close(screen);

    await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
    expect(pressed(screen)).toEqual([]);
    await expect.element(topologyButton(screen)).toHaveFocus();
    expect(inert(screen.getByRole("region", { name: "终端" }))).toBe(false);
    // The session was not left meanwhile.
    expect(rust.calls("select_session").map(({ id }) => id)).toEqual(["$1"]);
  });

  // session-workspace-topology::US-001/AC-01
  test("gives way to the session of a row, to the settings and to the creation card, and stays when a create menu closes on Escape", async () => {
    const { rust, screen } = await opened({ sessions: workspaceWithWorkers, project: { name: "harbor", key: "/work/harbor", kind: "git", joins: true, renamedFrom: null } });
    const create = screen.getByRole("button", { name: "在 harbor 新建会话" });
    await create.click();
    await expect.element(screen.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => screen.getByRole("menu").query()).toBeNull();
    await expect.element(topologyOf(screen)).toBeVisible();

    await row(screen, "atlas / dispatcher / worker-02").click();
    await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$6");

    const givesWayTo = async (card: string, choose: () => Promise<void>) => {
      await topologyButton(screen).click();
      await expect.element(topologyOf(screen)).toBeVisible();
      await choose();
      await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
      expect(inert(screen.getByRole("region", { name: card, exact: true }))).toBe(false);
    };
    // The second time each card itself lies under the topology.
    for (const card of ["设置", "设置", "新建会话池", "新建会话池"]) {
      await givesWayTo(card, () => screen.getByRole("button", { name: card, exact: true }).click());
    }
    await givesWayTo("新建普通会话", async () => {
      await create.click();
      await screen.getByRole("menuitem", { name: "普通会话" }).click();
    });
  });

  // session-workspace-topology::US-001/AC-01
  test("over the creation card or the settings it leaves what the owner typed and chose there", async () => {
    const saved: SettingsFile = { state: "usable", values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" } };
    backend({ sessions: workspaceWithWorkers, settingsFile: saved, chosen: "/wt/atlas/release", project: { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null } });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await screen.getByRole("textbox", { name: "名称" }).fill("unfinished");
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("unfinished");

    await settingsButton(screen).click();
    await screen.getByRole("combobox", { name: "模型" }).click();
    await screen.getByRole("option", { name: /^Haiku/ }).click();
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("combobox", { name: "模型" })).toHaveTextContent("Haikuhaiku");
  });

  // session-workspace-topology::US-001/AC-02
  test("the drawer changes between two projects' topologies and between a topology and a task board", async () => {
    const { screen } = await opened();

    await topologyButton(screen, "harbor").click();
    await expect.element(topologyOf(screen, "harbor")).toBeVisible();
    expect([screen.getByRole("dialog").elements().length, pressed(screen)]).toEqual([1, ["拓扑 · harbor"]]);

    await boardButton(screen, "atlas / dispatcher").click();
    await expect.element(screen.getByRole("dialog", { name: "atlas / dispatcher · 任务板", exact: true })).toBeVisible();
    expect([screen.getByRole("dialog").elements().length, pressed(screen)]).toEqual([1, ["任务板 · atlas / dispatcher"]]);

    await topologyButton(screen).click();
    await expect.element(topologyOf(screen)).toBeVisible();
    expect([screen.getByRole("dialog").elements().length, pressed(screen)]).toEqual([1, ["拓扑 · atlas"]]);
  });

  // session-workspace-topology::US-001/AC-03, and the failure-mode row "The app cannot listen on the board socket" of
  // docs/specs/session-workspace-topology.md and docs/specs/session-workspace-task-board.md
  test("reads the project's boards each time it opens, and shows what each later read and refresh found", async () => {
    const rust = backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    await expect.poll(() => reads(rust)).toEqual(["atlas.dispatcher", "atlas.dispatcher-qa", "harbor.dispatcher"]);

    // A change that no board message told of, which the sidebar shows from then on as well.
    rust.changeBoard("atlas.dispatcher", chain);
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen).getByText("补充截图")).toBeVisible();
    await expect.element(row(screen, "atlas / dispatcher / worker-01").getByText("补充截图", { exact: true })).toBeVisible();
    expect(reads(rust).slice(3)).toEqual(["atlas.dispatcher", "atlas.dispatcher-qa"]);
    await topologyButton(screen, "harbor").click();
    await topologyButton(screen).click();
    await expect.poll(() => reads(rust).slice(5)).toEqual(["harbor.dispatcher", "atlas.dispatcher", "atlas.dispatcher-qa"]);

    rust.changeBoard("atlas.dispatcher", { ...chain, tasks: chain.tasks.map((each) => (each.number === 2 ? { ...each, title: "补上截图" } : each)) });
    await act(() => emit("board-message", "atlas.dispatcher"));
    await expect.element(topologyOf(screen).getByText("补上截图")).toBeVisible();

    rust.list([atlasDispatcher, { ...atlasWorkers[0]!, state: "idle" }, notes]);
    await expect.element(topologyOf(screen).getByRole("region", { name: "普通会话" })).toBeVisible();
    expect(lanes(screen)).toEqual(["dispatcher", "普通会话"]);
    expect(shownText(taskNode(screen, 2))).toBe("#2 补上截图 worker-01 已停下");
    // Once none of the project's sessions is listed there is nothing to show.
    rust.list([harborDispatcher]);
    await expect.element(topologyOf(screen)).not.toBeInTheDocument();
  });

  // session-workspace-topology::US-001/AC-04
  test("its header counts the project's online sessions, what waits for the owner in it and its completed tasks", async () => {
    const gate = task(4, "选择发布方式", { status: "gated", gate: { question: "怎样发布？", options: [] } });
    const rust = backend({
      sessions: [atlasDispatcher, atlasWorkers[0]!, { ...atlasWorkers[1]!, ...offline }, { ...atlasQa, state: "idle" }, harborDispatcher, notes, scratch],
      boards: { "atlas.dispatcher": { ...chain, tasks: [...chain.tasks, gate] }, "atlas.dispatcher-qa": "invalid task board records" },
    });
    const screen = await showApp();
    await topologyButton(screen).click();
    const header = () => shownText(topologyOf(screen).getByRole("heading", { name: "拓扑" }).element().closest("header")!);
    const waiting = (count: number) => topologyOf(screen).getByText(`${count} 等你处理`, { exact: true });

    await expect.element(waiting(2)).toBeVisible();
    expect([header(), getComputedStyle(waiting(2).element()).color]).toEqual(["atlas 拓扑 5 在线 2 等你处理 1/4 任务已完成", "rgb(143, 63, 6)"]);

    rust.list([atlasDispatcher, harborDispatcher]);
    rust.changeBoard("atlas.dispatcher", { tasks: [], slots: [] });
    await act(() => emit("board-message", "atlas.dispatcher"));
    await expect.element(waiting(0)).toBeVisible();
    expect([header(), getComputedStyle(waiting(0).element()).color]).toEqual(["atlas 拓扑 1 在线 0 等你处理", "rgb(94, 91, 105)"]);
  });

  // session-workspace-topology::US-001/AC-05
  test("has a lane for each dispatcher in the sidebar's order, with its completion, its tasks and its workers, and one for the standalone sessions", async () => {
    const stray = workerOf(atlasDispatcher, { id: "$9", name: "worker-00", state: "idle", task: null });
    const { screen } = await opened({
      // worker-00 comes last, as the roster does not have its slot.
      sessions: [atlasDispatcher, ...atlasWorkers.slice(0, 2), stray, { ...atlasQa, state: "busy" }, harborDispatcher, notes, scratch],
      boards: { "atlas.dispatcher": chain },
    });

    expect(lanes(screen)).toEqual(["dispatcher", "dispatcher-qa", "普通会话"]);
    const first = lane(screen, "dispatcher").element();
    expect([...first.children].map((part) => part.className || part.tagName)).toEqual(["HEADER", "swtopo-graph", "swtopo-sessions"]);
    expect(shownText(first.querySelector("header")!)).toBe("dispatcher 空闲 1/3 已完成");
    const bar = first.querySelector<HTMLElement>("[role=progressbar]")!;
    expect([bar.offsetWidth, bar.getAttribute("aria-valuenow"), boxOf(bar.firstElementChild!).width]).toEqual([72, "33", 24]);
    expect(shownText(first.querySelector(".swtopo-sessions")!)).toBe("工位 worker-01 工作中 #2 worker-02 等你处理 worker-00 空闲");
    // Without a worker there is no 工位, and without a task no completion.
    expect(shownText(lane(screen, "dispatcher-qa").element())).toBe("dispatcher-qa 工作中 还没有任务");
    expect(shownText(lane(screen, "普通会话").element())).toBe("普通会话 notes 空闲 scratch 等你处理");

    await topologyButton(screen, "harbor").click();
    await expect.element(topologyOf(screen, "harbor")).toBeVisible();
    expect(lanes(screen)).toEqual(["dispatcher"]);
  });

  // session-workspace-topology::US-001/AC-06
  test("gives the nodes of the selected session the ground and the edge of its row, also under the pointer, and another a lighter ground there", async () => {
    const { screen } = await opened({ sessions: [atlasDispatcher, ...atlasWorkers.slice(0, 2), harborDispatcher], boards: { "atlas.dispatcher": chain } });
    await row(screen, "atlas / dispatcher / worker-01").click();
    await topologyButton(screen).click();
    const all = () => [...topologyOf(screen).element().querySelectorAll<HTMLElement>(".swtopo-session")];
    await expect.poll(() => all().map(shownText)).toEqual(["dispatcher 空闲", "worker-01 工作中", "worker-01 工作中 #2", "worker-02 等你处理"]);
    const look = (node: Element) => {
      const { backgroundColor, borderTopColor, borderTopWidth } = getComputedStyle(node);
      return [backgroundColor, borderTopColor, borderTopWidth];
    };
    const looks = () => all().map(look);
    const plain = ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "1px"];
    const chosen = look(row(screen, "atlas / dispatcher / worker-01").element());
    expect(all().map((node) => node.getAttribute("aria-current"))).toEqual([null, "true", "true", null]);
    expect(looks()).toEqual([plain, chosen, chosen, plain]);

    // Under the pointer: the selected one, the dispatcher's, and the worker that cannot be chosen.
    await userEvent.hover(all()[1]!);
    expect(looks()).toEqual([plain, chosen, chosen, plain]);
    await userEvent.hover(all()[0]!);
    const [ground, ...edge] = looks()[0]!;
    expect([plain[0], chosen[0]]).not.toContain(ground);
    expect(edge).toEqual(plain.slice(1));
    await userEvent.hover(all()[3]!);
    expect(looks()).toEqual([plain, chosen, chosen, plain]);

    // While the terminal area shows the creation card, no session's row is selected.
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen)).toBeVisible();
    expect(all().map((node) => node.getAttribute("aria-current"))).toEqual([null, null, null, null]);
  });

  // session-workspace-topology::US-001/AC-06, session-workspace::US-002/AC-02
  test("shows a starting session with a turning loader and without a label, and an offline one with its name in grey", async () => {
    const now = Math.floor(Date.now() / 1000);
    const starting = { state: null, created: now };
    const { screen } = await opened({
      sessions: [{ ...atlasDispatcher, ...starting }, { ...atlasWorkers[0]!, ...starting }, { ...atlasWorkers[1]!, ...offline }, { ...notes, ...starting }, { ...scratch, ...offline }],
    });
    const [dispatcher, worker, away, standalone, gone] = [...topologyOf(screen).element().querySelectorAll(".swtopo-session")] as [Element, Element, Element, Element, Element];

    for (const [node, name] of [[dispatcher, "dispatcher"], [worker, "worker-01"], [standalone, "notes"]] as const) {
      expect(shownText(node)).toBe(name);
      expect(icon({ element: () => node } as Locator)).toEqual([loaderCircle, true]);
    }
    for (const [node, text] of [[away, "worker-02 已离线"], [gone, "scratch 已离线"]] as const) {
      expect(shownText(node)).toBe(text);
      expect(getComputedStyle(node.querySelector(".swtopo-name")!).color).toBe("rgb(94, 91, 105)");
    }
  });

  // session-workspace-topology::US-001/AC-07, session-workspace-topology::US-001/AC-08, session-workspace-topology::US-001/AC-09 and
  // docs/specs/session-workspace-topology.md, "Sizes"; where each task stands is the rule of tests/topology-layout.test.ts.
  test("draws the tasks in two parts with the columns side by side, and each line from one node's right edge to the other's left edge without crossing a node", async () => {
    const board: Board = {
      tasks: [
        task(1, "修复登录", { status: "completed" }),
        task(2, "补充截图", { status: "completed", dependencies: [1] }),
        task(3, "核对清单", { dependencies: [1] }),
        task(4, "键盘验收", { status: "pending", dependencies: [3] }),
        task(5, "整理发布说明，把每一处改动都写清楚，再附上相应的截图和链接", { status: "pending", dependencies: [2, 3, 4] }),
        task(6, "复查文档", { status: "completed", dependencies: [4] }),
        task(7, "搜索回归"),
      ],
      slots: [],
    };
    const { screen } = await opened({ sessions: [atlasDispatcher], boards: { "atlas.dispatcher": board } });
    await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();
    const graph = topologyOf(screen).element().querySelector(".swtopo-graph")!;
    const parts = [...graph.querySelectorAll(".swtopo-part")];
    expect(parts.map((part) => [part.querySelector("h3")!.textContent, ...[...part.querySelectorAll(".swtopo-column")].map((column) => [...column.children].map((place) => place.getAttribute("data-place")).join(" "))])).toEqual([
      ["已完成", "#1 #2"],
      ["未完成", "#3 2>5@1 #7", "3>5@2 2>5@2 #4", "#5 #6"],
    ]);
    const columns = [...graph.querySelectorAll(".swtopo-column")].map(boxOf);
    expect(columns.map(({ width }) => width)).toEqual([160, 170, 170, 170]);
    expect(columns.slice(1).map(({ left }, at) => left - columns[at]!.right)).toEqual([36, 36, 36]);
    expect(getComputedStyle(parts[1]!).borderLeftStyle).toBe("dashed");

    const lines = [...graph.querySelectorAll<SVGPathElement>("[data-line]")];
    const look = lines.map((line) => {
      const { stroke, strokeDasharray } = getComputedStyle(line);
      return [line.dataset.line, stroke, strokeDasharray];
    });
    const [done, waiting] = [["rgb(30, 142, 85)", "none"], ["rgb(217, 120, 15)", "5px, 4px"]] as const;
    expect(look).toEqual([
      ["1>3", ...done],
      ["3>4", ...waiting],
      ["2>5", ...done],
      ["3>5", ...waiting],
      ["4>5", ...waiting],
      ["4>6", ...waiting],
    ]);
    for (const line of lines) {
      const [from, to] = line.dataset.line!.split(">").map((number) => boxOf(taskNode(screen, Number(number)))) as [DOMRect, DOMRect];
      const toWindow = line.getScreenCTM()!;
      const at = (length: number) => line.getPointAtLength(length).matrixTransform(toWindow);
      const [start, end] = [at(0), at(line.getTotalLength())];
      expect([start.x, start.y]).toEqual([from.right, from.top + from.height / 2]);
      expect([end.x, end.y]).toEqual([to.left, to.top + to.height / 2]);
      const others = [...graph.querySelectorAll("[data-task]")].map(boxOf);
      for (let length = 1; length < line.getTotalLength() - 1; length += 4) {
        const { x, y } = at(length);
        expect(others.some((box) => x > box.left && x < box.right && y > box.top && y < box.bottom)).toBe(false);
      }
    }
  });

  // session-workspace-topology::US-001/AC-07
  test("a board whose tasks are all settled has 已完成 alone, and one with none settled has its columns without a heading", async () => {
    const done = { status: "completed" } as const;
    const { screen } = await opened({
      sessions: [atlasDispatcher, atlasQa],
      boards: { "atlas.dispatcher": { tasks: [task(1, "修复登录", done), task(2, "补充截图", done)], slots: [] }, "atlas.dispatcher-qa": { tasks: [task(1, "验收"), task(2, "汇总", { status: "pending", dependencies: [1] })], slots: [] } },
    });
    await expect.element(lane(screen, "dispatcher").getByRole("article").first()).toBeVisible();

    const shape = (name: string) => [...lane(screen, name).element().querySelectorAll(".swtopo-part")].map((part) => [part.querySelector("h3")?.textContent, part.querySelectorAll(".swtopo-column").length]);
    expect(shape("dispatcher")).toEqual([["已完成", 1]]);
    expect(shape("dispatcher-qa")).toEqual([[undefined, 2]]);
  });

  // session-workspace-topology::US-001/AC-10, session-workspace-topology::US-001/AC-12 and docs/specs/session-workspace-topology.md, "A task's
  // node" and the failure-mode row "A dispatched task is in a slot that the sidebar does not list"
  test("a task that no listed worker holds shows its status, what it waits for, its slot or its reporter, and its conversation once completed", async () => {
    const long = "把会话工作区离线原因的全部文案迁到共享的模块，补齐电脑重启后恢复失败时每一种原因的文案，并为每一种各写一条用例";
    const report = (conversation: string | null) => ({ slot: "worker-09", summary: "说明", conversation });
    const board: Board = {
      tasks: [
        task(1, long, { status: "completed", report: report("78744021-cd3b-490e-b601-5575fbb91cd6") }),
        task(2, "没有记录会话", { status: "completed", report: report(null) }),
        task(3, "没有交过报告", { status: "completed" }),
        task(4, long),
        task(5, "归档记录", { status: "dispatched", slot: "worker-09" }),
        task(6, "等待别的", { status: "pending", dependencies: [1, 4, 5] }),
        task(7, "交了报告", { status: "awaiting_acceptance", report: report(null) }),
        task(8, "没能做完", { status: "failed", report: report(null) }),
        task(9, "报告后提问", { status: "gated", report: report(null), gate: { question: "怎样发布？", options: [] } }),
        task(10, "开工前提问", { status: "gated", gate: { question: "做不做？", options: [] } }),
        task(11, "手动改成失败", { status: "failed" }),
      ],
      // The dispatcher's roster cannot be read, so the sidebar does not list the slots that hold them.
      slots: [{ ...holding("worker-09", 5), dispatched: [1, 2, 5, 7, 8, 9] }],
    };
    const { screen } = await opened({ sessions: [atlasDispatcher], boards: { "atlas.dispatcher": board } });
    await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();

    const under = (number: number) => shownText(taskNode(screen, number)).slice(`#${number} ${board.tasks[number - 1]!.title}`.length).trim();
    expect(board.tasks.map(({ number }) => under(number))).toEqual([
      "会话 78744021",
      "",
      "",
      "可开工",
      "进行中 worker-09",
      "等待 #4 #5",
      "待验收 报告来自 worker-09",
      "失败 报告来自 worker-09",
      "闸门 报告来自 worker-09",
      "闸门",
      "失败",
    ]);
    const chips = [...taskNode(screen, 6).querySelectorAll(".swboard-dep")];
    expect(chips.map((chip) => chip.getAttribute("title"))).toEqual([`#4 ${long} · 可开工`, "#5 归档记录 · 进行中"]);
    // A title has two lines, or one once its task is completed, and is whole in its tooltip.
    for (const [number, lines] of [[4, 2], [1, 1]] as const) {
      const title = taskNode(screen, number).querySelector<HTMLElement>(".swtopo-title")!;
      expect([title.offsetHeight, title.title]).toEqual([18 * lines, long]);
      expect(title.scrollHeight).toBeGreaterThan(title.clientHeight);
    }

    // The task board, whose read gives all the dependencies as well, names those not yet completed (session-workspace-task-board::US-005/AC-04).
    await boardButton(screen, "atlas / dispatcher").click();
    await expect.element(screen.getByRole("dialog", { name: /任务板$/ }).getByText("等待 #4#5", { exact: true })).toBeVisible();
  });

  // session-workspace-topology::US-001/AC-13, session-workspace::US-002/AC-14
  test("a lane says that its board has no task, or why the board cannot be read, and its workers then have no label", async () => {
    const { screen } = await opened({
      sessions: [atlasDispatcher, { ...atlasWorkers[0]!, state: "idle" }, { ...atlasQa, state: "idle" }],
      boards: { "atlas.dispatcher": "invalid task board records" },
    });

    await expect.element(lane(screen, "dispatcher").getByText("无法读取任务板（invalid task board records）。")).toBeVisible();
    expect(nodes(screen, "header")).toEqual(["dispatcher 空闲", "dispatcher-qa 空闲"]);
    expect(nodes(screen, ".swtopo-sessions")).toEqual(["worker-01"]);
    await expect.element(lane(screen, "dispatcher").getByTitle("worker-01 · 任务板读不出来，不知道它手上有没有任务")).toBeVisible();
    await expect.element(lane(screen, "dispatcher-qa").getByText("还没有任务", { exact: true })).toBeVisible();
  });

  // session-workspace-topology::US-002/AC-01, session-workspace::US-002/AC-16
  test.each([
    { node: "the dispatcher's", name: "dispatcher · 空闲", path: "atlas / dispatcher", id: "$1" },
    { node: "a worker's on its task", name: "worker-01 · 工作中", path: "atlas / dispatcher / worker-01", id: "$5" },
    { node: "a standalone session's", name: "scratch · 等你处理", path: "atlas / scratch", id: "$21" },
  ])("choosing $node node shows the session, in a project it expands, and gives its row the focus, clear of the strip and of the list's end", async ({ name, path, id }) => {
    // Too low for the list, which harbor's workers make long.
    await page.viewport(1200, 420);
    const harborWorkers = [1, 2, 3, 4, 5, 6].map((n) => workerOf(harborDispatcher, { id: `$3${n}`, name: `worker-0${n}`, state: "busy", task: null }));
    const rust = backend({ sessions: [harborDispatcher, ...harborWorkers, atlasDispatcher, atlasWorkers[0]!, notes, scratch], boards: { "atlas.dispatcher": chain } });
    const screen = await showApp();
    await projectStrip(screen, "atlas").click();
    await expect.element(row(screen, path)).not.toBeInTheDocument();
    await topologyButton(screen).click();
    await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();

    await topologyOf(screen).getByRole("button", { name, exact: true }).click();

    await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe(id);
    await expect.element(row(screen, path)).toHaveAttribute("aria-pressed", "true");
    await expect.element(row(screen, path)).toHaveFocus();
    const list = boxOf(screen.container.querySelector(".swdesk-projects")!);
    expect(boxOf(row(screen, path)).top).toBeGreaterThanOrEqual(Math.max(list.top, boxOf(projectStrip(screen, "atlas").element().parentElement!).bottom));
    expect(boxOf(row(screen, path)).bottom).toBeLessThanOrEqual(list.bottom - 18);
  });

  // session-workspace-topology::US-002/AC-02
  test("choosing a worker in 工位 brings the node of its task into view, scrolling no further than that takes, with a ring round it that fades", async () => {
    await page.viewport(1000, 500);
    // The last step stands out of view at the right, and the second lane is higher than the drawer.
    const steps = [1, 2, 3, 4, 5, 6].map((number) => task(number, `第 ${number} 步`, { status: number === 6 ? "dispatched" : "completed", dependencies: [number === 1 ? 7 : number - 1] }));
    const cases = Array.from({ length: 12 }, (_, at) => task(at + 1, `用例 ${at + 1}`, { status: at === 0 ? "dispatched" : "ready" }));
    const { screen } = await opened({
      sessions: [atlasDispatcher, ...atlasWorkers.slice(0, 2), atlasQa, atlasWorkers[2]!],
      boards: {
        "atlas.dispatcher": { tasks: [...steps, task(7, "重新打开的", { status: "dispatched" })], slots: [holding("worker-01", 6), holding("worker-02", 7)] },
        "atlas.dispatcher-qa": { tasks: cases, slots: [holding("worker-01", 1)] },
      },
    });
    const inPool = (name: string, number: number) => lane(screen, name).getByRole("button", { name: new RegExp(` · 定位到 #${number}$`) });
    await expect.element(inPool("dispatcher", 6)).toBeVisible();
    const view = topologyOf(screen).element().querySelector(".swtopo-lanes")!;
    const graph = lane(screen, "dispatcher").element().querySelector(".swtopo-graph")!;
    const node = (name: string, number: number) => lane(screen, name).element().querySelector(`[data-task="${number}"]`)!;
    const ring = (of: Element) => {
      const { opacity, boxShadow } = getComputedStyle(of, "::after");
      return [opacity, boxShadow.startsWith("rgb(124, 86, 190) 0px 0px 0px 2px")];
    };
    const fading = (of: Element) => of.getAnimations({ subtree: true }).filter(({ effect }) => (effect as KeyframeEffect).pseudoElement === "::after");

    // Its node is in view.
    await inPool("dispatcher", 7).click();
    expect(ring(node("dispatcher", 7))).toEqual(["1", true]);
    const [fade] = fading(node("dispatcher", 7));
    expect(fade!.effect!.getComputedTiming()).toMatchObject({ duration: 1600, iterations: 1 });
    fade!.finish();
    expect(ring(node("dispatcher", 7))).toEqual(["0", true]);
    expect([view.scrollTop, graph.scrollLeft]).toEqual([0, 0]);

    // Out of view at the right: the scrolling ends where the graph does, before the ring's room of 24 px is there.
    expect(boxOf(node("dispatcher", 6)).left).toBeGreaterThan(boxOf(graph).right);
    await inPool("dispatcher", 6).click();
    expect(ring(node("dispatcher", 6))).toEqual(["1", true]);
    await expect.poll(() => Math.round(boxOf(graph).right - boxOf(node("dispatcher", 6)).right)).toBe(12);
    expect(view.scrollTop).toBe(0);

    // Out of view above.
    const above = () => Math.round(boxOf(node("dispatcher-qa", 1)).top - boxOf(view).top);
    await inPool("dispatcher-qa", 1).click();
    await expect.poll(above).toBe(24);
    await expect.element(topologyOf(screen)).toBeVisible();

    // Under reduced motion it is there at once.
    await underReducedMotion(() => {
      view.scrollTop = 10_000;
      (inPool("dispatcher-qa", 1).element() as HTMLElement).click();
      expect(above()).toBe(24);
    });
    view.scrollTop = 10_000;
    (inPool("dispatcher-qa", 1).element() as HTMLElement).click();
    expect(above()).toBeLessThan(0);
  });

  // session-workspace-topology::US-002/AC-03
  test("neither a worker in 工位 that holds no task, whatever its state, nor a task's node can be chosen", async () => {
    const states: [string, Partial<Session>][] = [
      ["idle", { state: "idle" }],
      ["busy", { state: "busy" }],
      ["waiting", { state: "waiting" }],
      ["starting", { state: null, created: Math.floor(Date.now() / 1000) }],
      ["away", offline],
      ["asleep", { ...offline, hibernated: { afterHours: 2 } }],
    ];
    const { screen } = await opened({
      sessions: [atlasDispatcher, atlasWorkers[0]!, ...states.map(([name, fields], at) => workerOf(atlasDispatcher, { id: `$4${at}`, name, state: null, task: null, ...fields }))],
      boards: { "atlas.dispatcher": chain },
    });
    await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();

    expect(nodes(screen, ".swtopo-sessions")).toEqual(["worker-01 工作中 #2", "idle 空闲", "busy 工作中", "waiting 等你处理", "starting", "away 已离线", "asleep 已休眠"]);
    const buttons = [...topologyOf(screen).element().querySelectorAll("button, a, [tabindex]")].map((each) => each.getAttribute("aria-label"));
    expect(buttons).toEqual(["关闭拓扑", "dispatcher · 空闲", "会话 0b6f3c1e-5d4a-4e8b-9f2a-7c1d2e3f4a5b · 复制", "worker-01 · 工作中", "worker-01 · 工作中 · 定位到 #2"]);
  });

  // session-workspace-topology::US-002/AC-04, session-workspace-creation::US-001/AC-02. The clipboard and the clock are faked as for the
  // creation card's copy buttons.
  test.each([
    { refused: false, shown: "已复制" },
    { refused: true, shown: "复制失败" },
  ])("choosing a completed task's conversation copies its whole ID and says $shown in its place for 1.5 s", async ({ refused, shown }) => {
    const written: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
      written.push(text);
      return refused ? Promise.reject(new DOMException("refused", "NotAllowedError")) : Promise.resolve();
    });
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    try {
      const { screen } = await opened({ sessions: [atlasDispatcher], boards: { "atlas.dispatcher": chain } });
      const id = "0b6f3c1e-5d4a-4e8b-9f2a-7c1d2e3f4a5b";
      const line = topologyOf(screen).getByTitle(`会话 ${id} · 点击复制`);
      await expect.element(line).toHaveAttribute("aria-label", `会话 ${id} · 复制`);
      const button = line.element() as HTMLElement;
      const width = button.offsetWidth;
      const choose = () =>
        acted(async () => {
          button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          await frame();
        });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      await choose();
      expect([button.textContent, button.getAttribute("aria-label"), button.offsetWidth]).toEqual([shown, null, width]);
      expect(written).toEqual([id]);

      // Chosen again meanwhile it copies again, and the text comes back no later.
      await acted(() => vi.advanceTimersByTime(1000));
      await choose();
      expect(written).toEqual([id, id]);
      await acted(() => vi.advanceTimersByTime(499));
      expect(button.textContent).toBe(shown);
      await acted(() => vi.advanceTimersByTime(1));
      expect(button.textContent).toBe("会话 0b6f3c1e");
      expect(topologyOf(screen).query()).not.toBeNull();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  // docs/specs/session-workspace-topology.md, the failure-mode row "A task's title, or a session's or a project's name, holds line breaks,
  // markup or a link"
  test("shows titles and names as plain text, a line break as a space", async () => {
    const [title, markup, link] = ["核对清单\n逐条核对", "<b>整理</b> <img src=x onerror=alert(1)>", "照 https://example.com/plan 做"];
    const [dispatcher, worker, session] = [atlasDispatcher, workerOf(atlasDispatcher, { id: "$5", name: "worker-01", state: "idle", task: null }), notes].map((each) => ({ ...each, project: "a<i>b", projectKey: "/work/a<i>b" })) as [Session, Session, Session];
    backend({
      sessions: [dispatcher, worker, { ...session, name: "<u>notes" }],
      boards: { "a<i>b.dispatcher": { tasks: [task(1, title, { status: "dispatched" }), task(2, markup), task(3, link), task(4, "汇总", { status: "pending", dependencies: [1] })], slots: [holding("worker-01", 1)] } },
    });
    const screen = await showApp();
    await topologyButton(screen, "a<i>b").click();
    const drawer = topologyOf(screen, "a<i>b");
    await expect.element(drawer.getByRole("article").first()).toBeVisible();

    const titles = [1, 2, 3].map((number) => taskNode(screen, number).querySelector<HTMLElement>(".swtopo-title")!);
    expect(titles.map((each) => each.innerText)).toEqual(["核对清单 逐条核对", markup, link]);
    expect(titles.map((each) => each.title)).toEqual(["核对清单 逐条核对", markup, link]);
    expect(drawer.element().querySelectorAll("b, i, u, img, a")).toHaveLength(0);
    await expect.element(drawer.getByText("a<i>b", { exact: true })).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "<u>notes · 空闲" })).toBeVisible();
    // The tooltips that name the task: of what waits for it, and of its worker on it and in 工位.
    await expect.element(drawer.getByTitle("#1 核对清单 逐条核对 · 进行中")).toBeVisible();
    await expect.element(drawer.getByTitle(/^worker-01 · #1 核对清单 逐条核对 · /)).toBeVisible();
    await expect.element(drawer.getByTitle(/^worker-01 · 定位到 #1 核对清单 逐条核对 · /)).toBeVisible();
  });

  // session-workspace-topology::US-003. Each test has the frames in its hand: what moves goes on only while `pass` lets their time go by.
  // A movement counts its time from its first frame, 16 ms after it starts.
  describe("as its workers move", () => {
    const FLIGHT_MS = 416;
    const worker = (number: number, fields: Partial<Session> = {}) => workerOf(atlasDispatcher, { id: `$1${number}`, name: `worker-0${number}`, state: "busy", task: null, ...fields });
    const report = { slot: "worker-01", summary: "都补上了", conversation: null };
    const on = (slot: string): Partial<BoardTask> => ({ status: "dispatched", slot });
    /** A board on which 1 is completed, 2 and 3 can be worked on and 4 waits for both, but for `fields`, by the number of the task. */
    const boardWith = (fields: Record<number, Partial<BoardTask>>, ...slots: BoardSlot[]): Board => ({
      tasks: [
        task(1, "修复登录", { status: "completed" }),
        task(2, "补充截图", { dependencies: [1] }),
        task(3, "核对清单", { dependencies: [1] }),
        task(4, "写发布说明", { status: "pending", dependencies: [2, 3] }),
      ].map((each) => ({ ...each, ...fields[each.number] })),
      slots,
    });

    const drawer = (screen: Screen) => screen.getByRole("dialog").element();
    const inPool = (screen: Screen, name: string) => drawer(screen).querySelector<HTMLElement>(`.swtopo-sessions > [data-worker$="/${name}"]`)!;
    const onTask = (screen: Screen, number: number) => taskNode(screen, number).querySelector<HTMLElement>(".swtopo-session")!;
    const copies = (screen: Screen) => [...drawer(screen).querySelectorAll<HTMLElement>(".swtopo-flights > *")];
    /** Where a node is seen: the left end and the middle of its box, to the pixel. */
    const placeOf = (node: HTMLElement) => {
      const { left, top, bottom } = boxOf(node);
      return [Math.round(left), Math.round((top + bottom) / 2)] as const;
    };
    const seenPlaces = (screen: Screen) => copies(screen).map((copy) => [copy.querySelector(".swtopo-name")!.textContent, ...placeOf(copy)]);
    /** What moves in the drawer, and what is hidden until it lands. */
    const movements = (screen: Screen) =>
      [...drawer(screen).querySelectorAll<HTMLElement>(".swtopo-task, .swtopo-session")].flatMap((element) => {
        const { translate, scale, opacity, visibility } = element.style;
        const number = element.closest<HTMLElement>(".swtopo-task")?.dataset.task;
        if (element.dataset.task) return scale ? [`#${number} lifts`] : [];
        const name = element.querySelector(".swtopo-name")!.textContent;
        if (element.closest(".swtopo-flights")) return [`${name} ${opacity ? "fades out" : "flies"}`];
        const what = [translate && "slides", opacity ? "pops up" : scale && "swells", visibility && "is hidden"].filter(Boolean);
        return what.map((each) => `${name} ${each} ${number ? `on #${number}` : "in 工位"}`);
      });
    /** The same without the slides, which any change of a lane's height brings. */
    const flights = (screen: Screen) => movements(screen).filter((each) => !each.includes(" slides "));

    const holdFrames = () => vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    afterEach(() => void vi.useRealTimers());

    /** The topology of atlas with one dispatcher, whose board is `board` and whose workers are `workers`, until `read` or `refresh` finds others. */
    async function drawn(board: Board, ...workers: Session[]) {
      const { rust, screen } = await opened({ sessions: [atlasDispatcher, ...workers], boards: { "atlas.dispatcher": board } });
      await expect.element(topologyOf(screen).getByRole("article").first()).toBeVisible();
      holdFrames();
      const read = (found: Board | string) => {
        rust.changeBoard("atlas.dispatcher", found);
        return acted(() => emit("board-message", "atlas.dispatcher"));
      };
      const refresh = (...listed: Session[]) => {
        rust.list([atlasDispatcher, ...listed]);
        // A restore's progress makes the window ask for the sessions at once.
        return acted(() => emit("restore-progress", { pending: [] }));
      };
      return { screen, read, refresh };
    }

    // session-workspace-topology::US-003/AC-01
    test("nothing moves when the drawer opens, gets its boards' first reads or changes to another project, and a change scrolls nothing", async () => {
      await page.viewport(1000, 320);
      let answer = () => {};
      const waitForBoards = new Promise<void>((resolve) => (answer = resolve));
      const steps = (...more: BoardTask[]) => [...[1, 2, 3, 4, 5].map((number) => task(number, `第 ${number} 步`, { status: "pending", dependencies: number === 1 ? [] : [number - 1] })), ...more];
      const rust = backend({
        sessions: [atlasDispatcher, worker(1), worker(2), { ...atlasQa, state: "idle" }, workerOf(atlasQa, { id: "$7", name: "worker-01", state: "busy", task: null }), harborDispatcher, workerOf(harborDispatcher, { id: "$8", name: "worker-01", state: "busy", task: null })],
        boards: {
          "atlas.dispatcher": { tasks: steps(), slots: [holding("worker-01", 1)] },
          "atlas.dispatcher-qa": { tasks: [1, 2, 3, 4, 5, 6].map((number) => task(number, `用例 ${number}`, number === 2 ? on("worker-01") : {})), slots: [holding("worker-01", 2)] },
          "harbor.dispatcher": boardWith({ 3: on("worker-01") }, holding("worker-01", 3)),
        },
        waitForBoards,
      });
      const screen = await showApp();
      await expect.element(topologyButton(screen)).toBeVisible();
      holdFrames();
      const show = (project: string) => acted(() => (topologyButton(screen, project).element() as HTMLElement).click());

      await show("atlas");
      expect([drawer(screen).querySelectorAll("article").length, movements(screen)]).toEqual([0, []]);
      await acted(answer);
      expect([drawer(screen).querySelectorAll("article .swtopo-session").length, movements(screen)]).toEqual([2, []]);
      await show("harbor");
      expect([shownText(onTask(screen, 3)), movements(screen)]).toEqual(["worker-01 工作中", []]);
      await show("atlas");
      expect(movements(screen)).toEqual([]);

      // The first lane, above what is in view, gets higher.
      const [view, graph] = [".swtopo-lanes", ".swtopo-graph"].map((each) => drawer(screen).querySelector(each)!) as [Element, Element];
      const height = view.scrollHeight;
      [view.scrollTop, graph.scrollLeft] = [200, 60];
      expect(boxOf(lane(screen, "dispatcher")).bottom).toBeLessThan(boxOf(view).top);
      rust.changeBoard("atlas.dispatcher", { tasks: steps(task(6, "校对"), task(7, "归档")), slots: [holding("worker-01", 1), holding("worker-02", 6)] });
      await acted(() => emit("board-message", "atlas.dispatcher"));
      expect(movements(screen)).toContain("worker-02 flies");
      expect(view.scrollHeight).toBeGreaterThan(height + 50);
      await pass(1000);
      expect([view.scrollTop, graph.scrollLeft, movements(screen)]).toEqual([200, 60, []]);
    });

    // session-workspace-topology::US-003/AC-02
    test("a worker that is given a task flies from 工位, where its node stays, onto the task's node, which lifts as it lands", async () => {
      const { screen, read } = await drawn(boardWith({}), worker(1));
      const from = placeOf(inPool(screen, "worker-01"));

      await read(boardWith({ 2: on("worker-01") }, holding("worker-01", 2)));

      expect(movements(screen)).toEqual(["worker-01 is hidden on #2", "worker-01 flies"]);
      expect(shownText(inPool(screen, "worker-01"))).toBe("worker-01 工作中 #2");
      const to = placeOf(onTask(screen, 2));
      const path: (readonly [number, number])[] = [];
      for (let ms = 0; ms < FLIGHT_MS; ms += 16) {
        path.push(placeOf(copies(screen)[0]!));
        await pass(16);
      }
      expect([path[0], path.at(-1)]).toEqual([from, to]);
      // It bows upwards from the straight way, and none of its steps goes back.
      const above = path.map(([x, y]) => from[1] + ((to[1] - from[1]) * (x - from[0])) / (to[0] - from[0]) - y);
      expect(Math.max(...above)).toBeGreaterThan(10);
      expect(Math.min(...above)).toBeGreaterThanOrEqual(-1);
      expect(path.map(([x]) => x)).toEqual(path.map(([x]) => x).toSorted((a, b) => a - b));

      expect([movements(screen), placeOf(onTask(screen, 2))]).toEqual([["#2 lifts"], to]);
      await pass(192);
      const node = taskNode(screen, 2);
      expect(Number(getComputedStyle(node).scale)).toBeCloseTo(1.035, 3);
      expect(Number(getComputedStyle(node, "::before").opacity)).toBeCloseTo(1, 2);
      await pass(300);
      expect(movements(screen)).toEqual([]);
      expect([getComputedStyle(node).scale, getComputedStyle(node, "::before").opacity]).toEqual(["none", "0"]);
    });

    // session-workspace-topology::US-003/AC-02
    test.each([
      { then: "still waits for acceptance", fields: { status: "awaiting_acceptance", report } },
      { then: "is accepted in the same read", fields: { status: "completed", report } },
    ] as const)("a worker that is given its next task flies there from the node of the one it reported, which $then", async ({ fields }) => {
      const { screen, read } = await drawn(boardWith({ 2: { status: "awaiting_acceptance", report } }, holding("worker-01", 2, true)), worker(1));
      const from = placeOf(onTask(screen, 2));

      await read(boardWith({ 2: fields, 3: on("worker-01") }, holding("worker-01", 3)));

      expect(flights(screen)).toEqual(["worker-01 is hidden on #3", "worker-01 flies"]);
      expect([seenPlaces(screen), onTask(screen, 2)]).toEqual([[["worker-01", ...from]], null]);
      await pass(FLIGHT_MS);
      expect(movements(screen)).toEqual(["#3 lifts"]);
    });

    // session-workspace-topology::US-003/AC-03
    test.each([
      { how: "is accepted", fields: { status: "completed", report }, slots: [], others: [] },
      { how: "is set by hand", fields: { status: "ready" }, slots: [], others: [] },
      { how: "is given to another worker", fields: on("worker-00"), slots: [holding("worker-00", 2)], others: ["worker-00 is hidden on #2", "worker-00 flies"] },
    ] as const)("a worker whose task $how flies from the task's node to its place in 工位, where its node swells as it lands", async ({ fields, slots, others }) => {
      const { screen, read } = await drawn(boardWith({ 2: { status: "awaiting_acceptance", report } }, holding("worker-01", 2, true)), worker(1), worker(0));
      const from = placeOf(onTask(screen, 2));

      await read(boardWith({ 2: fields }, ...slots));

      expect(flights(screen).toSorted()).toEqual([...others, "worker-01 flies"].toSorted());
      expect(seenPlaces(screen)).toContainEqual(["worker-01", ...from]);
      await pass(FLIGHT_MS - 16);
      const pooled = inPool(screen, "worker-01");
      expect(seenPlaces(screen)).toContainEqual(["worker-01", ...placeOf(pooled)]);
      await pass(16);
      expect(movements(screen)).toContain("worker-01 swells in 工位");
      await pass(112);
      expect(Number(getComputedStyle(pooled).scale)).toBeGreaterThan(1.07);
      await pass(1000);
      expect(movements(screen)).toEqual([]);
    });

    // session-workspace-topology::US-003/AC-04, session-workspace-topology::US-003/AC-06 and docs/specs/session-workspace-topology.md, the
    // failure-mode row "A board's records and the sessions tell of the same change one after the other"
    test("the nodes of a worker that is listed no more fade out where they stood, 工位 closes the gap, and a new worker pops up", async () => {
      const { screen, read, refresh } = await drawn(boardWith({ 2: on("worker-01") }, holding("worker-01", 2)), worker(1), worker(2));
      const stood = [inPool(screen, "worker-01"), onTask(screen, 2)].map((node) => ["worker-01", ...placeOf(node)]);
      const other = placeOf(inPool(screen, "worker-02"));

      // The sessions tell of it first, and then the board.
      await refresh(worker(2));
      expect(movements(screen)).toEqual(["worker-02 slides in 工位", "worker-01 fades out", "worker-01 fades out"]);
      expect([seenPlaces(screen), placeOf(inPool(screen, "worker-02"))]).toEqual([stood, other]);
      expect(shownText(taskNode(screen, 2))).toBe("#2 补充截图 进行中 worker-01");
      await pass(64);
      await read(boardWith({}));
      expect(flights(screen)).toEqual(["worker-01 fades out", "worker-01 fades out"]);
      const [left] = placeOf(inPool(screen, "worker-02"));
      expect(left).toBeLessThan(other[0]);
      expect(left).toBeGreaterThan(stood[0]![1] as number);
      await pass(160);
      expect(movements(screen)).toEqual(["worker-02 slides in 工位", "worker-01 fades out", "worker-01 fades out"]);
      await pass(16);
      expect([movements(screen), placeOf(inPool(screen, "worker-02"))[0]]).toEqual([[], stood[0]![1]]);

      await refresh(worker(2), worker(3));
      expect([movements(screen), getComputedStyle(inPool(screen, "worker-03")).opacity]).toEqual([["worker-03 pops up in 工位"], "0"]);
      await pass(400);
      expect(movements(screen)).toEqual([]);
      // Another one has its task already as the sessions first tell of it.
      await read(boardWith({ 3: on("worker-04") }, holding("worker-04", 3)));
      await pass(1000);
      await refresh(worker(2), worker(3), worker(4));
      expect(flights(screen)).toEqual(["worker-04 is hidden on #3", "worker-04 pops up in 工位", "worker-04 flies"]);
      await pass(1000);
      expect(movements(screen)).toEqual([]);

      // The board tells of it first: the worker is on its way back as the sessions do.
      await read(boardWith({ 2: on("worker-02") }, holding("worker-02", 2)));
      await pass(1000);
      await read(boardWith({}));
      expect(flights(screen)).toEqual(["worker-02 flies"]);
      await pass(160);
      const way = seenPlaces(screen)[0]!;
      await refresh(worker(3), worker(4));
      expect(flights(screen)).toEqual(["worker-02 fades out", "worker-02 fades out"]);
      expect(seenPlaces(screen)).toContainEqual(way);
      await pass(240);
      expect(movements(screen)).toEqual([]);
    });

    // session-workspace-topology::US-003/AC-06
    test("a worker's node on a task slides to where the task's node stands now", async () => {
      const { screen, read } = await drawn(boardWith({ 3: on("worker-01") }, holding("worker-01", 3)), worker(1));
      const from = placeOf(onTask(screen, 3));

      await read(boardWith({ 3: { ...on("worker-01"), dependencies: [1, 2] } }, holding("worker-01", 3)));

      expect(movements(screen)).toContain("worker-01 slides on #3");
      expect(placeOf(onTask(screen, 3))).toEqual(from);
      await pass(240);
      expect([movements(screen), placeOf(onTask(screen, 3))[0]]).toEqual([[], from[0] + 170 + 36]);
    });

    // session-workspace-topology::US-003/AC-05
    test("the nodes of a worker that was started again fade out and pop up, and no other change of its session moves it", async () => {
      const held = boardWith({ 2: on("worker-01") }, holding("worker-01", 2));
      const { screen, read, refresh } = await drawn(held, worker(1), worker(2));
      const stood = [inPool(screen, "worker-01"), onTask(screen, 2)].map((node) => ["worker-01", ...placeOf(node)]);

      await refresh(worker(1, { id: "$31" }), worker(2));
      expect(movements(screen)).toEqual(["worker-01 pops up on #2", "worker-01 pops up in 工位", "worker-01 fades out", "worker-01 fades out"]);
      expect(seenPlaces(screen)).toEqual(stood);
      await pass(240);
      expect(movements(screen)).toEqual(["worker-01 pops up on #2", "worker-01 pops up in 工位"]);
      await pass(160);
      expect(movements(screen)).toEqual([]);

      const moves = async (fields: Partial<Session>) => {
        await refresh(worker(1, fields), worker(2));
        const seen = flights(screen);
        await pass(1000);
        return [shownText(inPool(screen, "worker-01")), seen];
      };
      // Its session was replaced within the tmux session; it went offline, was hibernated, and ran again each time.
      expect(await moves({ id: "$31", created: 5000, state: "waiting" })).toEqual(["worker-01 等你处理 #2", []]);
      expect(await moves({ ...offline, id: "gone-1" })).toEqual(["worker-01 已离线 #2", []]);
      expect(await moves({ id: "$32" })).toEqual(["worker-01 工作中 #2", []]);
      expect(await moves({ ...offline, id: "gone-1", hibernated: { afterHours: 2 } })).toEqual(["worker-01 已休眠 #2", []]);
      expect(await moves({ id: "$33" })).toEqual(["worker-01 工作中 #2", []]);

      // Nor does a board that can be read no more, or can be read again (session-workspace-topology::US-003/AC-01).
      await read("invalid task board records");
      expect([flights(screen), shownText(inPool(screen, "worker-01"))]).toEqual([[], "worker-01 工作中"]);
      await pass(1000);
      await read(held);
      expect([flights(screen), shownText(onTask(screen, 2))]).toEqual([[], "worker-01 工作中"]);
    });

    // session-workspace-topology::US-003/AC-08
    test("a worker in flight goes on from where it is to its new place, and lands in time where its place stays", async () => {
      const { screen, read } = await drawn(boardWith({}), worker(1));
      const where = () => seenPlaces(screen)[0];

      await read(boardWith({ 2: on("worker-01") }, holding("worker-01", 2)));
      await pass(160);
      let seen = where();
      await read(boardWith({ 2: on("worker-01"), 4: { title: "写说明" } }, holding("worker-01", 2)));
      expect(where()).toEqual(seen);
      await pass(FLIGHT_MS - 160 - 16);
      expect(flights(screen)).toEqual(["worker-01 is hidden on #2", "worker-01 flies"]);
      await pass(16);
      expect(flights(screen)).toEqual(["#2 lifts"]);
      await pass(1000);

      await read(boardWith({ 3: on("worker-01") }, holding("worker-01", 3)));
      const changes: [string, Board, string[]][] = [
        ["its task's node is moved to the next column", boardWith({ 3: { ...on("worker-01"), dependencies: [1, 2] } }, holding("worker-01", 3)), ["worker-01 is hidden on #3", "worker-01 flies"]],
        ["its task is taken from it", boardWith({}), ["worker-01 flies"]],
        ["it is given another", boardWith({ 2: on("worker-01") }, holding("worker-01", 2)), ["worker-01 is hidden on #2", "worker-01 flies"]],
      ];
      for (const [change, board, then] of changes) {
        await pass(160);
        seen = where();
        await read(board);
        expect([change, where(), flights(screen)]).toEqual([change, seen, then]);
      }
      const to = placeOf(onTask(screen, 2));
      await pass(FLIGHT_MS - 16);
      expect(where()).toEqual(["worker-01", ...to]);
      await pass(16);
      expect(flights(screen)).toEqual(["#2 lifts"]);
    });

    // session-workspace-topology::US-003/AC-09
    test("under reduced motion every change shows at once, and what moves then is where it goes", async () => {
      const { screen, read, refresh } = await drawn(boardWith({}), worker(1), worker(2));
      await read(boardWith({ 2: on("worker-01") }, holding("worker-01", 2)));
      expect(flights(screen)).toEqual(["worker-01 is hidden on #2", "worker-01 flies"]);

      await underReducedMotion(async () => {
        const changes = [
          () => read(boardWith({ 2: { status: "awaiting_acceptance", report }, 3: on("worker-01") }, holding("worker-01", 3))),
          () => read(boardWith({})),
          () => read(boardWith({ 2: on("worker-02") }, holding("worker-02", 2))),
          () => refresh(worker(1, { id: "$31" }), worker(2, { id: "$32" })),
          () => refresh(worker(2, { id: "$32" })),
          () => refresh(worker(2, { id: "$32" }), worker(3)),
        ];
        for (const change of changes) {
          await change();
          expect(movements(screen)).toEqual([]);
        }
      });
      expect([shownText(inPool(screen, "worker-02")), shownText(onTask(screen, 2)), shownText(inPool(screen, "worker-03"))]).toEqual(["worker-02 工作中 #2", "worker-02 工作中", "worker-03 工作中"]);
    });
  });
});

describe("a project's command lines", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  type Rust = ReturnType<typeof backend>;
  const row = (screen: Screen, path: string) => screen.getByRole("button", { name: new RegExp(`^${path} · `) });
  const pressed = (screen: Screen) => [...screen.container.querySelectorAll('.swdesk-nav [aria-pressed="true"]:not(.swdesk-row)')].map((each) => each.getAttribute("aria-label"));
  const inert = (locator: Locator) => locator.element().closest("[inert]") !== null;
  const terminalOf = { session: "终端", commandLine: "命令行" };
  const region = (screen: Screen, of: keyof typeof terminalOf) => screen.getByRole("region", { name: terminalOf[of], exact: true, includeHidden: true });
  const hasFocus = (screen: Screen, of: keyof typeof terminalOf) => region(screen, of).query()?.contains(document.activeElement) ?? false;
  /** ⌃` as the keyboard types it. */
  const KEY = "{Control>}`{/Control}";
  const closeButton = (screen: Screen) => screen.getByRole("button", { name: "收起命令行（⌃`），里面的继续运行" });
  const expectClosed = (screen: Screen) => expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
  /** The number of the terminal that shows the session, and of the one that shows the command line now. */
  const numbers = (rust: Rust) => [rust.calls("select_session").at(-1)!.terminal, rust.calls("show_command_line").at(-1)?.terminal];
  /** What was typed into the session and into every command line. */
  const typed = (rust: Rust) => {
    const sessions = new Set(rust.calls("select_session").map(({ terminal }) => terminal));
    const into = (session: boolean) => rust.calls("terminal_input").filter(({ terminal }) => sessions.has(terminal) === session).map(({ data }) => data).join("");
    return { session: into(true), commandLine: into(false) };
  };
  /** A key event at what has the keyboard focus, as the browser dispatches it; `repeat` while the key is held down. */
  const key = (type: "keydown" | "keypress", init: KeyboardEventInit) => {
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }));
    });
  };
  const keydown = (init: KeyboardEventInit) => key("keydown", init);
  const ENTER = { key: "Enter", code: "Enter", keyCode: 13 };
  const BACKQUOTE = { key: "`", code: "Backquote", keyCode: 192, ctrlKey: true };
  /** Return repeated, as the keyboard does while it is held down. Only such an event, and none that a test dispatches itself, presses a button. */
  const repeatReturn = async (times: number) => {
    const event = { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r", autoRepeat: true } as const;
    for (let time = 0; time < times; time += 1) await cdp().send("Input.dispatchKeyEvent", event);
  };
  /** ⌘V, and the `text` that is pasted with it at what has the keyboard focus. */
  const pressCommandV = (text: string) => {
    keydown({ key: "Meta", code: "MetaLeft", keyCode: 91, metaKey: true });
    keydown({ key: "v", code: "KeyV", keyCode: 86, metaKey: true });
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: pasted(text) }));
  };

  const offline: Partial<Session> = { state: null, created: 0, offline: { code: "restorable" } };
  const atlas: Project = { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null };

  /** The app with the command lines of atlas in the drawer. */
  async function opened(options: Parameters<typeof backend>[0] = { sessions: workspaceWithWorkers }) {
    const rust = backend(options);
    const screen = await showApp();
    await commandLineButton(screen).click();
    await expect.element(commandLinesOf(screen)).toBeVisible();
    await expect.poll(() => rust.calls("show_command_line")).toHaveLength(1);
    return { rust, screen };
  }

  // session-workspace-command-line::US-001/AC-01
  test.each([{ width: 1200 }, { width: 720 }, { width: 400 }])("its button stands between the topology and the create button of an open and of a collapsed project, at $width px", async ({ width }) => {
    await page.viewport(width, 780);
    backend({ sessions: workspace });
    const screen = await showApp();
    await nameOf(screen, "harbor").click();
    await expect.element(projectStrip(screen, "harbor")).toHaveAttribute("aria-expanded", "false");

    for (const project of ["atlas", "harbor"]) {
      const button = commandLineButton(screen, project);
      const inLine = [topologyButton(screen, project), button, screen.getByRole("button", { name: `在 ${project} 新建会话` })];
      const [topology, commandLine, create] = inLine.map((each) => boxOf(each)) as [DOMRect, DOMRect, DOMRect];
      expect(topology.right).toBeLessThanOrEqual(commandLine.left);
      expect(commandLine.right).toBeLessThanOrEqual(create.left);
      expect([topology.top, create.top]).toEqual([commandLine.top, commandLine.top]);
      expect(inLine.every(takesPointer)).toBe(true);
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
      expect(button.element().querySelector("path")!.getAttribute("d")).toBe("m7 11 2-2-2-2");
    }
  });

  // session-workspace-command-line::US-001/AC-01
  test("the button of the project of the session shown names ⌃` in its tooltip, also while the creation card or the settings stand in the session's place", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    const tooltips = () => ["atlas", "harbor"].map((project) => commandLineButton(screen, project).element().getAttribute("title"));
    await expect.element(commandLineButton(screen)).toBeVisible();
    expect(tooltips()).toEqual(["命令行（⌃`）", "命令行"]);

    await row(screen, "harbor / dispatcher").click();
    await expect.poll(tooltips).toEqual(["命令行", "命令行（⌃`）"]);
    for (const card of ["设置", "新建会话池"]) {
      await screen.getByRole("button", { name: card, exact: true }).click();
      await expect.element(screen.getByRole("region", { name: card, exact: true })).toBeVisible();
      expect(tooltips()).toEqual(["命令行", "命令行（⌃`）"]);
    }
  });

  // session-workspace-command-line::US-001/AC-01
  test("its button opens the drawer over the session, which stays selected and takes no input, is marked as pressed, and closes the drawer", async () => {
    const { rust, screen } = await opened();
    const main = boxOf(screen.getByRole("main"));
    const box = boxOf(commandLinesOf(screen));
    expect([box.left, box.top, box.right, box.bottom]).toEqual([main.left, main.top, main.right, main.bottom]);
    expect(pressed(screen)).toEqual(["命令行 · atlas"]);
    await expect.element(row(screen, "atlas / dispatcher")).toHaveAttribute("aria-pressed", "true");
    expect(inert(region(screen, "session"))).toBe(true);

    await commandLineButton(screen).click();

    await expectClosed(screen);
    expect(pressed(screen)).toEqual([]);
    expect(inert(region(screen, "session"))).toBe(false);
    // The session was not left meanwhile.
    expect(rust.calls("select_session").map(({ id }) => id)).toEqual(["$1"]);
  });

  // session-workspace-command-line::US-001/AC-01, and session-workspace-task-board::US-005/AC-01, which holds for command lines too
  test("the drawer gives way to the session of a row, to the settings and to the creation card, and stays when a create menu closes on Escape", async () => {
    const { rust, screen } = await opened({ sessions: workspaceWithWorkers, project: { ...atlas, name: "harbor", key: "/work/harbor" } });
    const create = screen.getByRole("button", { name: "在 harbor 新建会话" });
    await create.click();
    await expect.element(screen.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => screen.getByRole("menu").query()).toBeNull();
    await expect.element(commandLinesOf(screen)).toBeVisible();

    await row(screen, "atlas / dispatcher / worker-02").click();
    await expectClosed(screen);
    await expect.poll(() => rust.calls("select_session").at(-1)?.id).toBe("$6");

    const givesWayTo = async (card: string, choose: () => Promise<void>) => {
      await commandLineButton(screen).click();
      await expect.element(commandLinesOf(screen)).toBeVisible();
      await choose();
      await expectClosed(screen);
      expect(inert(screen.getByRole("region", { name: card, exact: true }))).toBe(false);
    };
    // The second time each card itself lies under the command lines.
    for (const card of ["设置", "设置", "新建会话池", "新建会话池"]) {
      await givesWayTo(card, () => screen.getByRole("button", { name: card, exact: true }).click());
    }
    await givesWayTo("新建普通会话", async () => {
      await create.click();
      await screen.getByRole("menuitem", { name: "普通会话" }).click();
    });
  });

  // session-workspace-command-line::US-001/AC-02
  test("the drawer changes between command lines, a task board and a topology, and between two projects' command lines", async () => {
    const { rust, screen } = await opened();
    const shows = async (drawer: Locator, button: string) => {
      await expect.element(drawer).toBeVisible();
      expect([screen.getByRole("dialog").elements().length, pressed(screen)]).toEqual([1, [button]]);
    };

    await commandLineButton(screen, "harbor").click();
    await shows(commandLinesOf(screen, "harbor"), "命令行 · harbor");
    await boardButton(screen, "atlas / dispatcher").click();
    await shows(screen.getByRole("dialog", { name: "atlas / dispatcher · 任务板", exact: true }), "任务板 · atlas / dispatcher");
    await commandLineButton(screen).click();
    await shows(commandLinesOf(screen), "命令行 · atlas");
    await topologyButton(screen).click();
    await shows(topologyOf(screen), "拓扑 · atlas");
    await commandLineButton(screen).click();
    await shows(commandLinesOf(screen), "命令行 · atlas");

    // Each time it is the one of the folder that is asked for, in a terminal of its own.
    await expect.poll(() => rust.calls("show_command_line").map(({ key, id }) => [key, id])).toEqual([["/work/atlas", null], ["/work/harbor", null], ["/work/atlas", null], ["/work/atlas", null]]);
    expect(new Set(rust.calls("show_command_line").map(({ terminal }) => terminal)).size).toBe(4);
  });

  // session-workspace-command-line::US-001/AC-03
  test("⌃` opens the command lines of the project of the session shown and closes them, wherever the keyboard focus is, and nothing gets anything of it", async () => {
    const rust = backend({ sessions: workspace, chosen: "/work/atlas", project: atlas });
    const screen = await showApp();
    const name = screen.getByRole("textbox", { name: "名称", includeHidden: true });
    const focus: [string, () => Promise<unknown>][] = [
      ["the session's terminal", () => region(screen, "session").click()],
      ["a row", () => row(screen, "atlas / dispatcher").click()],
      ["a text field of the creation card", async () => {
        await screen.getByRole("button", { name: "新建会话池" }).click();
        await screen.getByRole("button", { name: "选择…" }).click();
        await expect.element(name).toHaveFocus();
      }],
    ];
    await expect.element(commandLineButton(screen)).toBeVisible();
    // What gets to an element of the window passes through its document first.
    const got: string[] = [];
    const note = (event: KeyboardEvent) => void (event.code === "Backquote" && got.push(event.type));
    for (const type of ["keydown", "keypress"] as const) document.addEventListener(type, note, true);
    onTestFinished(() => ["keydown" as const, "keypress" as const].forEach((type) => document.removeEventListener(type, note, true)));
    for (const [where, go] of focus) {
      await go();
      await userEvent.keyboard(KEY);
      await expect.element(commandLinesOf(screen), { message: where }).toBeVisible();
      expect(hasFocus(screen, "commandLine"), where).toBe(true);
      await userEvent.keyboard(KEY);
      await expectClosed(screen);
    }

    expect(got).toEqual([]);
    await expect.element(name).toHaveValue("dispatcher-2");
    expect(rust.calls("terminal_input")).toEqual([]);
  });

  // session-workspace-command-line::US-001/AC-03
  test("⌃` changes the drawer from a task board or a topology to command lines, closes another project's command lines, and closes an open create menu", async () => {
    backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    await expect.element(commandLineButton(screen)).toBeVisible();
    for (const button of [boardButton(screen, "harbor / dispatcher"), topologyButton(screen, "harbor")]) {
      await button.click();
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
      await userEvent.keyboard(KEY);
      await expect.element(commandLinesOf(screen)).toBeVisible();
      expect(pressed(screen)).toEqual(["命令行 · atlas"]);
    }

    await commandLineButton(screen, "harbor").click();
    await expect.element(commandLinesOf(screen, "harbor")).toBeVisible();
    await userEvent.keyboard(KEY);
    await expectClosed(screen);

    for (const open of [true, false]) {
      await screen.getByRole("button", { name: "在 harbor 新建会话" }).click();
      await expect.element(screen.getByRole("menuitem", { name: "会话池" })).toHaveFocus();
      await userEvent.keyboard(KEY);
      await expect.poll(() => screen.getByRole("menu").query()).toBeNull();
      expect(commandLinesOf(screen).query() !== null).toBe(open);
    }
  });

  // session-workspace-command-line::US-001/AC-03: a list stands over the whole window, so that one left open would cover the drawer.
  test.each([
    { when: "as soon as it is open", wait: (model: Locator) => expect.poll(() => model.element().getAttribute("aria-expanded"), { interval: 5 }).toBe("true") },
    { when: "once its list has the keyboard focus", wait: () => expect.poll(() => document.activeElement?.getAttribute("role")).toBe("option") },
  ])("⌃` closes an open drop-down of the settings and changes nothing in it, $when", async ({ wait }) => {
    const rust = backend({ sessions: workspace, settingsFile: { state: "usable", values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" } } });
    const screen = await showApp();
    await settingsButton(screen).click();
    const model = screen.getByRole("combobox", { name: "模型" });
    await model.click();
    await wait(model);

    await userEvent.keyboard(KEY);

    await expect.element(commandLinesOf(screen)).toBeVisible();
    // The kit keeps a closed list in the page, where it is not seen.
    await expect.poll(() => screen.getByRole("option").query()).toBeNull();
    await userEvent.keyboard("ls");
    await expect.poll(() => typed(rust).commandLine).toBe("ls");
    await userEvent.keyboard(KEY);
    await expect.element(model).toHaveTextContent("Sonnetsonnet");
  });

  // session-workspace-command-line::US-001/AC-03
  test.each([
    { of: "a layout that makes another character of the key", event: { ...BACKQUOTE, key: "§" }, opens: true },
    { of: "an input method that is writing", event: { ...BACKQUOTE, key: "·", keyCode: 229, isComposing: true }, opens: true },
    { of: "another key, of which a layout makes that character", event: { ...BACKQUOTE, code: "IntlBackslash" }, opens: false },
    { of: "the key with ⌘ as well", event: { ...BACKQUOTE, metaKey: true }, opens: false },
  ])("⌃` goes by the key's place in the keyboard: $of", async ({ event, opens }) => {
    const rust = backend({ sessions: workspace });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session")).toHaveLength(1);
    await region(screen, "session").click();

    keydown(event);

    expect(commandLinesOf(screen).query() !== null).toBe(opens);
  });

  // session-workspace-command-line::US-001/AC-03
  test("⌃` counts once however long it is held down, and opens nothing without a session", async () => {
    const rust = backend({ sessions: workspace });
    const screen = await showApp();
    await expect.poll(() => rust.calls("select_session")).toHaveLength(1);
    await region(screen, "session").click();
    for (const repeat of [false, true, true]) keydown({ ...BACKQUOTE, repeat });
    await expect.element(commandLinesOf(screen)).toBeVisible();
    for (const repeat of [false, true, true]) keydown({ ...BACKQUOTE, repeat });
    await expectClosed(screen);
    expect(rust.calls("terminal_input")).toEqual([]);

    await cleanup();
    backend({ sessions: [] });
    const empty = await showApp();
    await expect.element(empty.getByRole("region", { name: "新建会话池" })).toBeVisible();
    await userEvent.keyboard(KEY);
    expect(empty.getByRole("dialog").query()).toBeNull();
  });

  // session-workspace-command-line::US-001/AC-04
  test.each([
    { way: "the drawer's close button", close: (screen: Screen) => closeButton(screen).click(), toSession: false },
    { way: "the project's button", close: (screen: Screen) => commandLineButton(screen).click(), toSession: false },
    { way: "⌃`", close: () => userEvent.keyboard(KEY), toSession: true },
  ])("after $way has closed the drawer the keyboard focus is where the spec has it, whatever was under it", async ({ close, toSession }) => {
    backend({ sessions: [atlasDispatcher, { ...harborDispatcher, ...offline }] });
    const screen = await showApp();
    const under: [string, () => Promise<unknown>][] = [
      ["a running session", () => row(screen, "atlas / dispatcher").click()],
      ["an offline session", () => row(screen, "harbor / dispatcher").click()],
      ["the creation card", () => screen.getByRole("button", { name: "新建会话池" }).click()],
      ["the settings", () => settingsButton(screen).click()],
    ];
    for (const [what, show] of under) {
      await show();
      await commandLineButton(screen).click();
      await expect.element(commandLinesOf(screen)).toBeVisible();
      await close(screen);
      await expectClosed(screen);
      const inSession = toSession && what === "a running session";
      expect([hasFocus(screen, "session"), document.activeElement === commandLineButton(screen).element()], what).toEqual([inSession, !inSession]);
    }
  });

  // session-workspace-command-line::US-001/AC-04
  test("the close button stands at the top right of the header, and Escape leaves the drawer open wherever the keyboard focus is", async () => {
    const { rust, screen } = await opened();
    const close = boxOf(closeButton(screen));
    const project = commandLinesOf(screen).getByText("atlas", { exact: true }).element();
    await expect.element(closeButton(screen)).toHaveAttribute("title", "收起命令行（⌃`），里面的继续运行");
    expect([Math.round(close.right), Math.round(close.top), close.width, close.height]).toEqual([Math.round(boxOf(project).right), Math.round(boxOf(project).top), 22, 22]);
    const text = document.createRange();
    text.selectNodeContents(project);
    expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(close.left);

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => typed(rust)).toEqual({ session: "", commandLine: "\x1b" });
    (commandLineButton(screen).element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    expect(pressed(screen)).toEqual(["命令行 · atlas"]);
    await expect.element(commandLinesOf(screen)).toBeVisible();
  });

  // session-workspace-command-line::REQ-001/AC-02
  test("every key but ⌃` goes to the command line, Escape and Ctrl+Z too", async () => {
    const { rust, screen } = await opened();

    await userEvent.keyboard("a{Escape}{Tab}{Enter}{Backspace}{ArrowUp}{ArrowDown}{ArrowRight}{ArrowLeft}{Control>}z{/Control}{Control>}c{/Control}{Control>}d{/Control}");
    // ⌥P, of which the keyboard makes π, as the browser on a Mac dispatches it.
    const option = { key: "π", code: "KeyP", altKey: true };
    keydown({ ...option, keyCode: 80 });
    key("keypress", { ...option, keyCode: 960, charCode: 960 });

    const all = ["a", "\x1b", "\t", "\r", "\x7f", "\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\x1a", "\x03", "\x04", "π"];
    await expect.poll(() => rust.calls("terminal_input").map(({ data }) => data)).toEqual(all);
    expect(typed(rust).session).toBe("");
    await expect.element(commandLinesOf(screen)).toBeVisible();
  });

  // session-workspace-command-line::US-001/AC-05, and the ticket's prerequisite that what is typed into one terminal reaches no other
  test("what is typed goes to the terminal that has the keyboard focus alone, from the first key after the drawer opened, changed or closed", async () => {
    const lines = ["$11", "$12"].map((id) => ({ id, projectKey: "/work/atlas", folder: "/work/atlas" }));
    const rust = backend({ sessions: workspace, commandLines: lines });
    const screen = await showApp();
    await region(screen, "session").click();

    await userEvent.keyboard(`a${KEY}b${KEY}c${KEY}d`);

    await expect.poll(() => typed(rust)).toEqual({ session: "ac", commandLine: "bd" });
    expect(rust.calls("terminal_input").at(-1)).toMatchObject({ terminal: numbers(rust)[1], data: "d" });
    const before = numbers(rust)[1];
    await act(() => rust.endCommandLine({ next: "$12" }));
    await expect.poll(() => hasFocus(screen, "commandLine")).toBe(true);
    await userEvent.keyboard("e");
    await expect.poll(() => rust.calls("terminal_input").at(-1)).toMatchObject({ terminal: numbers(rust)[1], data: "e" });
    expect(numbers(rust)[1]).not.toBe(before);
    await commandLineButton(screen, "harbor").click();
    await userEvent.keyboard("f");
    await expect.poll(() => rust.calls("terminal_input").at(-1)).toMatchObject({ terminal: numbers(rust)[1], data: "f" });
    expect(typed(rust)).toEqual({ session: "ac", commandLine: "bdef" });
  });

  // session-workspace-command-line::US-001/AC-05: the Rust side is asked for one thing after the other for each of the two terminals.
  test("what is typed before the command line is there waits for it, and holds up nothing that is typed into the session", async () => {
    const rust = backend({ sessions: workspace });
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string, ...rest: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const { invoke } = internals;
    let answer = () => {};
    internals.invoke = async (command, ...rest) => {
      const answered = await invoke(command, ...rest);
      if (command === "show_command_line") await new Promise<void>((resolve) => (answer = resolve));
      return answered;
    };
    const screen = await showApp();
    await region(screen, "session").click();

    await userEvent.keyboard(`${KEY}ls${KEY}x`);

    await expect.poll(() => typed(rust)).toEqual({ session: "x", commandLine: "" });
    answer();
    await expect.poll(() => typed(rust)).toEqual({ session: "x", commandLine: "ls" });
    // What is said of a terminal that was left changes nothing.
    await act(() => rust.endCommandLine({ atStart: "zsh" }));
    expect(screen.getByRole("dialog").query()).toBeNull();
    expect(hasFocus(screen, "session")).toBe(true);
  });

  // session-workspace-command-line::REQ-001/AC-08: what was typed for a command line could answer a question of Claude Code's.
  test("a key pressed before the keyboard focus comes to a terminal types nothing there until it is pressed anew, whatever is pressed meanwhile", async () => {
    const rust = backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    const ways: [string, "session" | "commandLine", () => unknown][] = [
      ["to the session, in which it was typed before", "session", () => keydown(BACKQUOTE)],
      // As WebKit tells the page when another window gets the keyboard: the terminal has the focus still, and there is no `focusout`.
      ["back to the window", "session", () => document.activeElement!.dispatchEvent(new FocusEvent("blur"))],
      ["to the command line", "commandLine", () => keydown(BACKQUOTE)],
      ["to another command line", "commandLine", () => commandLineButton(screen, "harbor").click()],
    ];
    const held = (times: number) => {
      for (let time = 0; time < times; time += 1) keydown({ ...ENTER, repeat: true });
    };
    await region(screen, "session").click();
    keydown(ENTER);
    await commandLineButton(screen).click();
    await expect.poll(() => hasFocus(screen, "commandLine")).toBe(true);
    keydown(ENTER);
    held(1);
    const got = { session: "\r", commandLine: "\r\r" };
    for (const [way, to, go] of ways) {
      await go();
      expect(hasFocus(screen, to), way).toBe(true);
      held(2);
      keydown({ key: "Shift", code: "ShiftLeft", keyCode: 16, shiftKey: true });
      held(2);
      keydown({ key: "x", code: "KeyX", keyCode: 88 });
      held(2);
      keydown(ENTER);
      held(1);
      got[to] += "x\r\r";
      await expect.poll(() => typed(rust), { message: way }).toEqual(got);
    }
  });

  /** Holds the clock, which the returned function moves on; what waits for the page with a clock of its own, as `expect.poll`, would move it too. */
  const holdClock = () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    return (ms: number) => acted(() => vi.advanceTimersByTime(ms));
  };

  // session-workspace-command-line::REQ-001/AC-08, session-workspace-command-line::REQ-001/AC-09
  test.each<{ then: string; under?: "the settings"; next?: string }>([
    { then: "the session" },
    { then: "the next command line", next: "$12" },
    { then: "the button that opens another one", under: "the settings" },
  ])("what is typed on as a command line ends reaches nothing, and half a second after the last key $then gets the keyboard focus, but not a Return held down since", async ({ under, next = null }) => {
    const lines = ["$11", "$12"].map((id) => ({ id, projectKey: "/work/atlas", folder: "/work/atlas" }));
    const rust = backend({ sessions: workspace, commandLines: lines });
    const screen = await showApp();
    if (under) await settingsButton(screen).click();
    await commandLineButton(screen).click();
    await expect.poll(() => rust.calls("show_command_line")).toHaveLength(1);
    const pass = holdClock();
    const now = () => ({
      typed: typed(rust),
      drawer: screen.getByRole("dialog").query() !== null,
      shown: rust.calls("show_command_line").length,
      focus: document.activeElement === commandLineButton(screen).element() ? "button" : hasFocus(screen, "session") ? "session" : hasFocus(screen, "commandLine") ? "commandLine" : document.activeElement?.tagName,
    });

    await userEvent.keyboard("exit{Enter}");
    await acted(() => rust.endCommandLine({ next }));
    const ended = { typed: { session: "", commandLine: "exit\r" }, drawer: next !== null, shown: next ? 2 : 1, focus: "BODY" };
    expect(now()).toEqual(ended);
    // Return again, held down until it repeats; `exit` once more, as zsh wants it while a job runs; a folder that Tab
    // completes; and a command that is pasted and run.
    for (const typedOn of ["{Enter>3/}", "e", "x", "i", "t", "{Enter}", "c", "d", " ", "s", "{Tab}", "{Enter}"]) {
      await pass(120);
      await userEvent.keyboard(typedOn);
    }
    await pass(300);
    pressCommandV("git status");
    await pass(250);
    await userEvent.keyboard("{Enter>}");
    await pass(499);
    expect(now()).toEqual(ended);

    await pass(1);
    const then = under ? "button" : next ? "commandLine" : "session";
    expect(now()).toEqual({ ...ended, focus: then });
    await repeatReturn(3);
    expect(now()).toEqual({ ...ended, focus: then });
    await userEvent.keyboard("{/Enter}{Enter}");
    vi.useRealTimers();
    if (then === "button") await expect.poll(() => rust.calls("show_command_line")).toHaveLength(2);
    else await expect.poll(() => typed(rust)).toEqual({ ...ended.typed, [then]: `${ended.typed[then]}\r` });
  });

  // session-workspace-command-line::REQ-001/AC-09
  test("a command line that is opened and ends within that half second has the next one wait half a second of its own", async () => {
    const lines = ["$11", "$12"].map((id) => ({ id, projectKey: "/work/atlas", folder: "/work/atlas" }));
    const rust = backend({ sessions: workspace, commandLines: lines });
    const screen = await showApp();
    await settingsButton(screen).click();
    await commandLineButton(screen).click();
    await expect.poll(() => rust.calls("show_command_line")).toHaveLength(1);
    const pass = holdClock();
    await acted(() => rust.endCommandLine());
    await pass(200);
    await acted(() => keydown(BACKQUOTE));
    expect(hasFocus(screen, "commandLine")).toBe(true);

    await acted(() => rust.endCommandLine({ next: "$12" }));

    await pass(499);
    expect(document.activeElement).toBe(document.body);
    await pass(1);
    expect(hasFocus(screen, "commandLine")).toBe(true);
  });

  // session-workspace-command-line::REQ-001/AC-09
  test.each<{ way: string; go: (screen: Screen) => unknown; to: "session" | "commandLine" }>([
    { way: "a press in the session's terminal", go: (screen) => region(screen, "session").click(), to: "session" },
    { way: "⌃`, which opens the next one,", go: () => userEvent.keyboard(KEY), to: "commandLine" },
  ])("right after a command line has ended $way gives the keyboard focus at once", async ({ go, to }) => {
    const { rust, screen } = await opened({ sessions: workspace });
    await act(() => rust.endCommandLine());

    await go(screen);
    expect(hasFocus(screen, to)).toBe(true);
    await userEvent.keyboard("ls");

    await expect.poll(() => typed(rust)).toEqual({ session: "", commandLine: "", [to]: "ls" });
  });

  // session-workspace-command-line::REQ-001/AC-09
  test("right after a command line has ended the app's shortcuts with ⌘ work", async () => {
    const { rust } = await opened();
    await act(() => rust.endCommandLine());
    const passed = (init: KeyboardEventInit) => document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

    expect([passed({ key: "q", code: "KeyQ", metaKey: true }), passed({ key: "q", code: "KeyQ" })]).toEqual([true, false]);
  });

  // session-workspace-command-line::REQ-001/AC-09
  test.each([{ shows: "closes", next: null }, { shows: "shows the next one", next: "$12" }])(
    "where the keyboard focus is outside the drawer it stays as a command line ends and the drawer $shows",
    async ({ next }) => {
      const lines = ["$11", "$12"].map((id) => ({ id, projectKey: "/work/atlas", folder: "/work/atlas" }));
      const { rust, screen } = await opened({ sessions: workspace, commandLines: lines, project: { ...atlas, name: "harbor", key: "/work/harbor" } });
      await screen.getByRole("button", { name: "在 harbor 新建会话" }).click();
      const item = screen.getByRole("menuitem", { name: "会话池" });
      await expect.element(item).toHaveFocus();

      await act(() => rust.endCommandLine({ next }));
      await expect.poll(() => rust.calls("show_command_line").length).toBe(next ? 2 : 1);
      // Longer than the keyboard focus would wait.
      await new Promise((resolve) => setTimeout(resolve, 700));

      await expect.element(item).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
      await expectClosed(screen);
      expect(typed(rust)).toEqual({ session: "", commandLine: "" });
    },
  );

  // session-workspace-command-line::US-001/AC-06
  test.each([
    { folder: "/Users/me/work/atlas", written: "~/work/atlas" },
    { folder: "/Users/me", written: "~" },
    { folder: "/Users/mea/atlas", written: "/Users/mea/atlas" },
    { folder: "/Volumes/work/atlas", written: "/Volumes/work/atlas" },
  ])("the header has the project's name over the title and after it the folder: $folder", async ({ folder, written }) => {
    const { screen } = await opened({ sessions: [{ ...atlasDispatcher, folder }] });
    const drawer = commandLinesOf(screen);
    const [project, title, path] = [drawer.getByText("atlas", { exact: true }), drawer.getByRole("heading", { name: "命令行", exact: true }), drawer.getByTitle(folder, { exact: true })];

    await expect.element(path).toHaveTextContent(written);
    expect(boxOf(project).bottom).toBeLessThanOrEqual(boxOf(title).top);
    expect(boxOf(title).right).toBeLessThan(boxOf(path).left);
    expect(boxOf(path).top).toBeGreaterThanOrEqual(boxOf(title).top);
    expect(boxOf(path).bottom).toBeLessThanOrEqual(boxOf(title).bottom);
  });

  // session-workspace-command-line::US-001/AC-06
  test("the folder follows the shell, and one that is too long is cut with … and whole in its tooltip", async () => {
    const { rust, screen } = await opened({ sessions: [atlasDispatcher] });
    await expect.element(commandLinesOf(screen).getByTitle("/work/atlas", { exact: true })).toBeVisible();

    const long = `/work/atlas/${"deeper/".repeat(40)}still`;
    rust.moveShell("$100", long);

    const path = commandLinesOf(screen).getByTitle(long, { exact: true });
    await expect.element(path, { timeout: 5000 }).toBeVisible();
    const element = path.element();
    expect(element.textContent).toBe(long);
    expect(getComputedStyle(element).textOverflow).toBe("ellipsis");
    expect(element.scrollWidth).toBeGreaterThan(element.clientWidth);
    expect(boxOf(path).right).toBeLessThanOrEqual(boxOf(region(screen, "commandLine")).right);
  });

  // session-workspace-command-line::US-001/AC-07; what it shows for a folder is the Rust side's (src-tauri/tests/command_line.rs)
  test.each([
    { shown: "a dispatcher in a linked worktree", session: "atlas / dispatcher-qa", project: "atlas", folder: "/wt/atlas/search-fix" },
    { shown: "a worker of that dispatcher", session: "atlas / dispatcher-qa / worker-01", project: "atlas", folder: "/wt/atlas/search-fix" },
    { shown: "an offline session in a linked worktree", session: "atlas / release", project: "atlas", folder: "/wt/atlas/release" },
    { shown: "a session of another project", session: "atlas / dispatcher-qa", project: "harbor", folder: "/work/harbor" },
    { shown: "a session outside Git", session: "notes / session", project: "notes", folder: "/Users/me/notes" },
  ])("the drawer is opened for the folder of the session shown in its own project and for the project's in another: $shown", async ({ session, project, folder }) => {
    const release: Session = { ...atlasQa, ...offline, id: "offline\u001f/work/atlas\u001frelease", kind: "standalone", name: "release", folder: "/wt/atlas/release", board: null };
    const notes: Session = { ...atlasDispatcher, id: "$20", kind: "standalone", name: "session", project: "notes", projectKey: "/Users/me/notes", folder: "/Users/me/notes", board: null };
    const rust = backend({ sessions: [...workspaceWithWorkers, release, notes] });
    const screen = await showApp();
    await row(screen, session).click();
    const asked = () => rust.calls("show_command_line").map(({ key, project, folder, id }) => ({ key, project, folder, id }));
    const wanted = { key: project === "notes" ? folder : `/work/${project}`, project, folder, id: null };

    await commandLineButton(screen, project).click();
    await expect.poll(asked).toEqual([wanted]);
    // The session shown is the one selected also while the creation card is over it.
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await commandLineButton(screen, project).click();
    await expect.poll(asked).toEqual([wanted, wanted]);
  });

  // session-workspace-command-line::US-001/AC-09, session-workspace-command-line::US-001/AC-10
  test.each<{ why: NotOpened; says: string; ends?: boolean }>([
    { why: { kind: "folderGone" }, says: "文件夹已经不在了：~/wt/search-fix" },
    { why: { kind: "refused", text: "create session failed: too many ptys" }, says: "create session failed: too many ptys" },
    { why: { kind: "shellEnded", shell: "fish" }, says: "fish 一启动就退出了。" },
    { why: { kind: "shellEnded", shell: "zsh" }, says: "zsh 一启动就退出了。", ends: true },
  ])("where none can be opened the drawer says so in place of the terminal: $says", async ({ why, says, ends = false }) => {
    const folder = "/Users/me/wt/search-fix";
    const rust = backend({ sessions: [{ ...atlasDispatcher, folder }] });
    if (!ends) rust.openNoCommandLine(why);
    const screen = await showApp();
    await commandLineButton(screen).click();
    // The shell can also end after its terminal was there.
    if (ends && why.kind === "shellEnded") {
      await expect.poll(() => rust.calls("show_command_line")).toHaveLength(1);
      await act(() => rust.endCommandLine({ atStart: why.shell }));
    }

    const failure = commandLinesOf(screen).getByRole("alert");
    await expect.element(failure).toBeVisible();
    expect(shownText(failure.element())).toBe(`打不开命令行 ${says}`);
    expect(region(screen, "commandLine").element().contains(failure.element())).toBe(true);
    expect(region(screen, "commandLine").element().querySelector(".xterm")).toBeNull();
    expect(shownText(commandLinesOf(screen).element().querySelector("header")!)).toBe("atlas 命令行 ~/wt/search-fix");
    expect(rust.calls("show_command_line")).toHaveLength(1);

    await userEvent.keyboard(KEY);
    await expectClosed(screen);
    expect(hasFocus(screen, "session")).toBe(true);
  });

  // session-workspace-command-line::US-004/AC-05
  test("the one named next takes the place of a command line that has ended, and without another one the drawer closes", async () => {
    const lines = ["$11", "$12"].map((id) => ({ id, projectKey: "/work/atlas", folder: "/work/atlas" }));
    const { rust, screen } = await opened({ sessions: workspace, commandLines: lines });
    const first = numbers(rust)[1];

    await act(() => rust.endCommandLine({ next: "$12" }));

    await expect.poll(() => rust.calls("show_command_line").map(({ id }) => id)).toEqual([null, "$12"]);
    expect(rust.calls("leave_command_line")).toEqual([{ terminal: first }]);
    expect(region(screen, "commandLine").element().querySelectorAll(".xterm")).toHaveLength(1);
    await expect.poll(() => hasFocus(screen, "commandLine")).toBe(true);
    await act(() => rust.endCommandLine());
    await expectClosed(screen);
    await expect.poll(() => hasFocus(screen, "session")).toBe(true);

    // Without a terminal under it, the project's button has the focus.
    await settingsButton(screen).click();
    await commandLineButton(screen).click();
    await expect.poll(() => rust.calls("show_command_line")).toHaveLength(3);
    await act(() => rust.endCommandLine());
    await expectClosed(screen);
    await expect.element(commandLineButton(screen)).toHaveFocus();
  });

  // session-workspace-command-line::US-004/AC-05: the one that was to take its place has ended too, and was the last one.
  test("the drawer closes when there is none left to show", async () => {
    const { rust, screen } = await opened({ sessions: workspace, commandLines: [{ id: "$11", projectKey: "/work/atlas", folder: "/work/atlas" }] });

    await act(() => rust.endCommandLine({ next: "$12" }));

    await expectClosed(screen);
    await expect.poll(() => hasFocus(screen, "session")).toBe(true);
  });

  // session-workspace-command-line::US-002/AC-01; that the command line runs on is the Rust side's (src-tauri/tests/command_line.rs)
  test("closing the drawer, showing something else in it and selecting a session only leave the command line's terminal, and nothing is asked", async () => {
    const { rust, screen } = await opened();
    const ways = [
      () => closeButton(screen).click(),
      () => commandLineButton(screen, "harbor").click(),
      () => boardButton(screen, "atlas / dispatcher").click(),
      () => row(screen, "atlas / dispatcher / worker-02").click(),
      () => userEvent.keyboard(KEY),
    ];
    const left: unknown[] = [];
    for (const [at, leave] of ways.entries()) {
      left.push(numbers(rust)[1]);
      await leave();
      await expect.poll(() => rust.calls("leave_command_line").map(({ terminal }) => terminal)).toEqual(left);
      expect(screen.getByRole("alertdialog").query()).toBeNull();
      if (at === 1) left.push(numbers(rust)[1]);
      await commandLineButton(screen).click();
      await expect.poll(() => rust.calls("show_command_line").at(-1)?.key).toBe("/work/atlas");
      await expect.element(commandLinesOf(screen)).toBeVisible();
    }
    // None is asked for by its id, and none is ended: the window has no command that would.
    expect(new Set(rust.calls("show_command_line").map(({ id }) => id))).toEqual(new Set([null]));
  });

  // session-workspace-command-line::US-002/AC-03
  test("a command line has no row and is not counted", async () => {
    backend({ sessions: workspace, commandLines: [{ id: "$11", projectKey: "/work/atlas", folder: "/work/atlas" }] });
    const screen = await showApp();
    await expect.element(commandLineButton(screen)).toBeVisible();

    expect([...screen.container.querySelectorAll("[data-session]")].map((each) => each.getAttribute("data-session"))).toEqual(workspace.map(({ id }) => id));
    await expect.element(screen.getByText("3 在线", { exact: true })).toBeVisible();
  });

  // session-workspace-waiting::US-008/AC-04
  test("a session that has stopped is not seen while the drawer is over its terminal", async () => {
    // The window is not in front until the drawer is open.
    const inFront = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    onTestFinished(() => inFront.mockRestore());
    const { rust, screen } = await opened({ sessions: [{ ...atlasDispatcher, unseen: "done" }] });
    await userEvent.keyboard("ls");
    inFront.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));

    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(rust.calls("session_seen")).toEqual([]);

    await closeButton(screen).click();
    await expect.poll(() => rust.calls("session_seen"), { timeout: 5000 }).toEqual([{ folder: "/work/atlas", name: "atlas.dispatcher" }]);
  });

  // session-workspace-command-line::US-001/AC-10: whether a shell ended with nothing typed into it
  test.each([
    { how: "a key", type: () => userEvent.keyboard("l") },
    { how: "a paste", type: () => Promise.resolve(document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: pasted("l") }))) },
    { how: "an input method", type: () => Promise.resolve(document.activeElement!.dispatchEvent(new InputEvent("input", { data: "l", inputType: "insertText", bubbles: true, composed: true }))) },
  ])("the Rust side is told once that something was typed, before it gets it: $how", async ({ type }) => {
    const { rust } = await opened();
    const terminal = numbers(rust)[1];
    // tmux asks the terminal what it is as the client attaches, and the terminal answers.
    await act(() => emit("terminal-output", { terminal, bytes: [...new TextEncoder().encode("\x1b[c")] }));
    await expect.poll(() => rust.calls("terminal_input")).toHaveLength(1);
    expect(rust.calls("typed_in_command_line")).toEqual([]);
    // A modifier key alone types nothing.
    await userEvent.keyboard("{Shift}{Meta}");
    expect(rust.calls("typed_in_command_line")).toEqual([]);

    await type();
    await type();

    await expect.poll(() => rust.calls("terminal_input").slice(1).map(({ data }) => data)).toEqual(["l", "l"]);
    expect(rust.commandsOf(terminal).filter((command) => command !== "terminal_resize")).toEqual(["show_command_line", "terminal_input", "typed_in_command_line", "terminal_input", "terminal_input"]);
  });

  /** The clipboard with `text` on it. */
  function pasted(text: string) {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", text);
    return clipboard;
  }
});

describe("the worker settings", () => {
  type Screen = Awaited<ReturnType<typeof showApp>>;
  const card = (screen: Screen) => screen.getByRole("region", { name: "设置", exact: true });
  const model = (screen: Screen) => screen.getByRole("combobox", { name: "模型" });
  const effort = (screen: Screen, label: string) => screen.getByRole("radio", { name: label, exact: true });
  const mode = (screen: Screen) => screen.getByRole("combobox", { name: "权限模式" });
  const save = (screen: Screen) => screen.getByRole("button", { name: "保存" });
  const sonnetPlan: SettingsFile = { state: "usable", values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" } };

  /** The app with the settings card opened from the sidebar's foot, the file read. */
  async function opened(options: Parameters<typeof backend>[0]) {
    const rust = backend(options);
    const screen = await showApp();
    await settingsButton(screen).click();
    await expect.element(model(screen)).toBeVisible();
    return { rust, screen };
  }

  /** Chooses the model whose label starts with `label` in the model drop-down. */
  async function chooseModel(screen: Screen, label: string) {
    await model(screen).click();
    await screen.getByRole("option", { name: new RegExp(`^${label}`) }).click();
  }

  async function chooseMode(screen: Screen, label: string) {
    await mode(screen).click();
    await screen.getByRole("option", { name: label, exact: true }).click();
  }

  // worker-settings::US-004/AC-01, worker-settings::US-004/AC-02
  test("opens from 设置 in the sidebar's foot, marked as the current destination, with no row selected, the creation card hidden and the model drop-down focused", async () => {
    backend({ sessions: workspace, chosen: "/wt/atlas/release", project: { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null } });
    const screen = await showApp();
    await screen.getByRole("button", { name: "新建会话池" }).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(screen.getByText("/wt/atlas/release", { exact: true })).toBeVisible();

    await settingsButton(screen).click();

    await expect.element(card(screen)).toBeVisible();
    await expect.element(model(screen)).toHaveFocus();
    // Titled 设置, the group of the worker settings first, with its sentence and its three fields, then 会话休眠.
    expect(card(screen).getByRole("heading").elements().map((heading) => heading.textContent)).toEqual(["设置", "新 worker 的默认值", "会话休眠"]);
    const workerGroup = screen.getByRole("region", { name: "新 worker 的默认值" });
    await expect
      .element(
        workerGroup.getByText(
          "这里设置的是新 worker 的默认值。App 里和终端窗口里的主会话都适用；已在运行的 worker 不受影响。",
        ),
      )
      .toBeVisible();
    await expect.element(workerGroup.getByRole("combobox", { name: "模型" })).toBeVisible();
    await expect.element(workerGroup.getByRole("radiogroup", { name: "强度" })).toBeVisible();
    await expect.element(workerGroup.getByRole("combobox", { name: "权限模式" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "会话休眠" }).getByRole("combobox", { name: "空闲多久后休眠" })).toBeVisible();
    await expect.element(settingsButton(screen)).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "新建会话池" }).query()).toBeNull();
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: "新建会话池" })).toHaveAttribute("aria-expanded", "false");
    const rows = screen.getByRole("button", { name: /^(atlas|harbor) \/ dispatcher/ }).all();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      await expect.element(row).toHaveAttribute("aria-pressed", "false");
    }

    await screen.getByRole("button", { name: "新建会话池" }).click();
    await expect.element(screen.getByText("/wt/atlas/release", { exact: true })).toBeVisible();
  });

  // worker-settings::US-004/AC-01
  test.each([
    { way: "Cancel", sessions: workspace, leave: (screen: Screen) => screen.getByRole("button", { name: "取消" }).click(), shown: "harbor" },
    { way: "设置, chosen again,", sessions: workspace, leave: (screen: Screen) => settingsButton(screen).click(), shown: "harbor" },
    { way: "a row", sessions: workspace, leave: (screen: Screen) => screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / }).click(), shown: "dispatcher-qa" },
    { way: "the new-dispatcher button", sessions: workspace, leave: (screen: Screen) => screen.getByRole("button", { name: "新建会话池" }).click(), shown: "creation card" },
    { way: "Cancel in an empty workspace", sessions: [], leave: (screen: Screen) => screen.getByRole("button", { name: "取消" }).click(), shown: "creation card" },
    { way: "设置, chosen again in an empty workspace,", sessions: [], leave: (screen: Screen) => settingsButton(screen).click(), shown: "creation card" },
  ])("is left by $way for the $shown, dropping the changes not saved", async ({ sessions, leave, shown }) => {
    const rust = backend({ sessions, settingsFile: sonnetPlan });
    const screen = await showApp();
    if (sessions.length > 0) await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();
    await settingsButton(screen).click();
    await chooseModel(screen, "Haiku");

    await leave(screen);

    expect(card(screen).query()).toBeNull();
    await expect.element(settingsButton(screen)).not.toHaveAttribute("aria-current");
    if (shown === "creation card") {
      await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
    } else {
      await expect.element(screen.getByRole("heading", { name: shown === "harbor" ? "dispatcher" : shown, exact: true })).toBeVisible();
      if (shown === "harbor") await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("harbor /");
    }

    await settingsButton(screen).click();
    await expect.element(model(screen)).toHaveTextContent("Sonnetsonnet");
    expect(rust.calls("save_settings")).toEqual([]);
  });

  // worker-settings::US-004/AC-02, AC-04, AC-05
  test.each<{ file: SettingsFile; values: [string, string, string]; defaultsNamed: boolean; description: string }>([
    { file: { state: "missing" }, values: ["Opusopus", "自动", "自动"], defaultsNamed: true, description: "执行前由一个单独的模型检查，拦下它判为有风险的操作，其余不再询问。" },
    { file: sonnetPlan, values: ["Sonnetsonnet", "超高", "只做计划"], defaultsNamed: false, description: "只调研并写出计划，不改源码。" },
  ])("shows the values the file holds as it opens, or the defaults without it: $values", async ({ file, values, defaultsNamed, description }) => {
    const { screen } = await opened({ settingsFile: file });
    const [shownModel, shownEffort, shownMode] = values;

    await expect.element(model(screen)).toHaveTextContent(shownModel);
    await expect.element(effort(screen, shownEffort)).toBeChecked();
    await expect.element(mode(screen)).toHaveTextContent(shownMode);
    await expect.element(screen.getByText(description)).toBeVisible();
    expect(screen.getByText("别名（如 opus、sonnet）或完整的型号名。").query()).toBeNull();
    await expect.element(screen.getByText("自动：不指定强度，worker 用你在 Claude Code 里设定的。")).toBeVisible();
    const defaultsLine = screen.getByText("还没有保存过设置，下面是默认值。");
    if (defaultsNamed) await expect.element(defaultsLine).toBeVisible();
    else expect(defaultsLine.query()).toBeNull();
    await expect.element(save(screen)).toBeDisabled();
  });

  // worker-settings::US-004/AC-02
  test("reads the file again each time it opens", async () => {
    const { rust, screen } = await opened({ settingsFile: sonnetPlan });
    await expect.element(model(screen)).toHaveTextContent("Sonnetsonnet");
    await screen.getByRole("button", { name: "取消" }).click();
    rust.holdSettings({ state: "usable", values: { model: "haiku", effort: "low", permissionMode: "dontAsk" } });

    await settingsButton(screen).click();

    await expect.element(model(screen)).toHaveTextContent("Haikuhaiku");
    await expect.element(effort(screen, "低")).toBeChecked();
    await expect.element(mode(screen)).toHaveTextContent("仅限已允许");
  });

  const gatewayOn: ModelSettings = { ...noModelSource, gateway: true };
  const magpie: GatewayModel[] = [
    { id: "claude/claude-opus-4-5", displayName: "Claude Opus 4.5" },
    { id: "grok/grok-4" },
  ];
  const note = (screen: Screen, text: string) => screen.getByText(text, { exact: true });

  // worker-settings::US-004/AC-03, worker-settings::US-004/AC-09
  test("offers the model choices in groups under their headings, the model of the file in a group of its own when no other choice has it", async () => {
    const { screen } = await opened({
      settingsFile: { state: "usable", values: { model: "my-private-model", effort: "auto", permissionMode: "auto" } },
      modelSource: {
        ...noModelSource,
        families: { opus: "claude-opus-5-5[1m]" },
        customOption: { model: "custom-model", name: "Custom" },
        pickerRows: [{ model: "row-a", label: "Row A" }],
      },
    });
    await expect.element(model(screen)).toHaveTextContent("my-private-model");

    await model(screen).click();

    for (const heading of ["当前设置", "别名", "设置中的模型"]) {
      await expect.element(screen.getByRole("group", { name: heading })).toBeVisible();
    }
    await expect.element(screen.getByRole("option", { name: "my-private-model", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: "Opus claude-opus-5-5[1m]", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: "Custom custom-model", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: "Row A row-a", exact: true })).toBeVisible();
    expect(screen.getByRole("group", { name: "claude" }).query()).toBeNull();
    await screen.getByRole("option", { name: "Haiku haiku", exact: true }).click();
    await model(screen).click();
    await screen.getByRole("option", { name: "my-private-model", exact: true }).click();
    await expect.element(model(screen)).toHaveTextContent("my-private-model");
  });

  // worker-settings::US-004/AC-10
  test("says it is getting the gateway's models while the drop-down can be used, and adds them when they arrive, keeping the choice made meanwhile", async () => {
    const { rust, screen } = await opened({ modelSource: gatewayOn });
    rust.holdGateway();
    await settingsButton(screen).click();
    await settingsButton(screen).click();
    await expect.element(note(screen, "正在获取模型列表…")).toBeVisible();
    await chooseModel(screen, "Haiku");

    rust.answerGateway(magpie);

    await expect.poll(() => note(screen, "正在获取模型列表…").query()).toBeNull();
    await expect.element(model(screen)).toHaveTextContent("Haikuhaiku");
    await model(screen).click();
    await expect.element(screen.getByRole("group", { name: "claude" })).toBeVisible();
    await expect.element(screen.getByRole("group", { name: "grok" })).toBeVisible();
    await screen.getByRole("option", { name: "Claude Opus 4.5 claude/claude-opus-4-5", exact: true }).click();
    await save(screen).click();
    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([
      { values: { model: "claude/claude-opus-4-5", effort: "auto", permissionMode: "auto" }, hours: 1 },
    ]);
  });

  // worker-settings::US-004/AC-10: each rejection of the Rust side, worded as the spec words it
  test.each<{ answer: GatewayModel[] | GatewayFailure; said: string }>([
    { answer: { kind: "status", status: 401 }, said: "未能取得模型列表：模型网关返回 HTTP 401。" },
    { answer: { kind: "timeout" }, said: "未能取得模型列表：模型网关 3 秒内没有应答。" },
    { answer: { kind: "helper", text: "no token" }, said: "未能取得模型列表：apiKeyHelper 运行失败（no token）。" },
    { answer: "boom" as unknown as GatewayFailure, said: "未能取得模型列表：无法连接模型网关（boom）。" },
    { answer: [], said: "模型网关没有可用的模型。" },
  ])("says why the gateway's models could not be had, and that it has none to offer: $said", async ({ answer, said }) => {
    const { screen } = await opened({ modelSource: gatewayOn, gatewayAnswer: answer });

    await expect.element(note(screen, said)).toBeVisible();
    // What the card offers without the gateway's models is still offered.
    await model(screen).click();
    await expect.element(screen.getByRole("group", { name: "别名" })).toBeVisible();
  });

  // worker-settings::US-004/AC-10
  test("gives up on a slow gateway and ignores its late answer", async () => {
    const rust = backend({ modelSource: gatewayOn });
    rust.holdGateway();
    const screen = await showApp();
    await settingsButton(screen).click();
    const timeout = note(screen, "未能取得模型列表：模型网关 3 秒内没有应答。");
    await expect.element(timeout, { timeout: 4000 }).toBeVisible();
    rust.answerGateway(magpie);
    await model(screen).click();
    await expect.element(screen.getByRole("group", { name: "别名" })).toBeVisible();
    expect(screen.getByRole("group", { name: "claude" }).query()).toBeNull();
    expect(timeout.query()).not.toBeNull();
  });

  // worker-settings::US-004/AC-10, AC-09
  test.each<{ way: string; modelSource: ModelSettings }>([
    { way: "without a model gateway", modelSource: noModelSource },
    { way: "while replaceBuiltInOptions is set", modelSource: { ...gatewayOn, replaceBuiltInOptions: true, pickerRows: [{ model: "row-a" }] } },
  ])("requests nothing and says nothing below the drop-down $way", async ({ modelSource }) => {
    const { rust, screen } = await opened({ modelSource });

    await expect.element(model(screen)).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(rust.calls("gateway_models")).toEqual([]);
    expect(screen.getByText("正在获取模型列表…").query()).toBeNull();
    expect(screen.getByText(/模型网关没有可用的模型|未能取得模型列表/).query()).toBeNull();
  });

  // worker-settings::US-004/AC-10
  test("requests the gateway's models each time it opens, giving up 3 s after it opened", async () => {
    const { rust, screen } = await opened({ modelSource: gatewayOn, gatewayAnswer: magpie });
    await expect.poll(() => rust.calls("gateway_models")).toHaveLength(1);
    await screen.getByRole("button", { name: "取消" }).click();

    await settingsButton(screen).click();

    await expect.poll(() => rust.calls("gateway_models")).toHaveLength(2);
    for (const call of rust.calls("gateway_models")) {
      expect(Number.isInteger(call.budgetMs)).toBe(true);
      expect(call.budgetMs).toBeGreaterThan(2000);
      expect(call.budgetMs).toBeLessThanOrEqual(3000);
    }
  });

  // worker-settings.md, the failure-mode row for a model wider than the drop-down; worker-settings::US-004/AC-09
  test("keeps a model wider than the drop-down on one line, cut with …, and shows its full text on hover", async () => {
    const longId = `grok/${"a-very-long-model-name-".repeat(5)}end`;
    const { screen } = await opened({
      modelSource: gatewayOn,
      gatewayAnswer: [{ id: longId, displayName: "A display name that is long as well, so that the label itself is cut" }],
    });
    await model(screen).click();
    const option = screen.getByRole("option", { name: new RegExp(`${longId}$`) });
    await expect.element(option).toBeVisible();

    await userEvent.hover(option);

    const parts = [...option.element().querySelectorAll<HTMLElement>(".swdesk-choice > span")];
    expect(parts.map((part) => getComputedStyle(part).textOverflow)).toEqual(["ellipsis", "ellipsis"]);
    expect(parts.some((part) => part.scrollWidth > part.clientWidth)).toBe(true);
    await expect.poll(() => option.element().querySelector(".swdesk-choice")?.getAttribute("title")).toBe(
      `A display name that is long as well, so that the label itself is cut ${longId}`,
    );
    // A short one has no hover text of its own.
    const short = screen.getByRole("option", { name: "Haiku haiku", exact: true });
    await userEvent.hover(short);
    expect(short.element().querySelector(".swdesk-choice")?.hasAttribute("title")).toBe(false);
  });

  // worker-settings::US-004/AC-04, AC-05, AC-06
  test("saves the three values at once and then leaves the card as Cancel does", async () => {
    const { rust, screen } = await opened({});
    await chooseModel(screen, "Sonnet");
    await effort(screen, "最高").click();
    await chooseMode(screen, "免确认编辑");
    await expect.element(screen.getByText("读文件、改文件和常见的文件命令不再询问，其余照常询问。")).toBeVisible();

    await save(screen).click();

    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([{ values: { model: "sonnet", effort: "max", permissionMode: "acceptEdits" }, hours: 1 }]);
    await expect.element(settingsButton(screen)).not.toHaveAttribute("aria-current");
    await expect.element(screen.getByRole("region", { name: "新建会话池" })).toBeVisible();
  });

  // worker-settings::US-004/AC-01, AC-06
  test("leaves alone a card opened again while the save of a card already left was still running", async () => {
    const { rust, screen } = await opened({});
    rust.holdSaves();
    await chooseModel(screen, "Sonnet");
    await save(screen).click();
    await expect.poll(() => rust.calls("save_settings")).toHaveLength(1);
    await screen.getByRole("button", { name: "取消" }).click();
    await settingsButton(screen).click();
    await expect.element(model(screen)).toBeVisible();

    rust.answerSave();
    await new Promise((resolve) => setTimeout(resolve, 100));

    await expect.element(card(screen)).toBeVisible();
    await expect.element(settingsButton(screen)).toHaveAttribute("aria-current", "page");
  });

  // worker-settings::US-004/AC-07
  test("names a file that cannot be used, and saves the defaults over it", async () => {
    const { rust, screen } = await opened({ settingsFile: { state: "unusable", problem: { kind: "notAllowed", key: "effort", value: "huge" } } });
    const alert = screen.getByRole("log", { name: "工作者设置文件无法使用" });

    await expect
      .element(alert)
      .toHaveTextContent(
        "工作者设置文件 ~/.claude-session-pool/worker-settings.json 无法使用：effort 的值 huge 不是允许的取值。主会话新开 worker 会被拒绝，直到在这里保存。保存时原文件会改名留在原处。",
      );
    await expect.element(model(screen)).toHaveTextContent("Opusopus");
    await expect.element(effort(screen, "自动")).toBeChecked();
    await expect.element(mode(screen)).toHaveTextContent("自动");
    expect(screen.getByText("还没有保存过设置，下面是默认值。").query()).toBeNull();

    await save(screen).click();

    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([{ values: { model: "opus", effort: "auto", permissionMode: "auto" }, hours: 1 }]);
  });

  // worker-settings::US-004/AC-08
  test("keeps the owner's values after a save that fails, with its reason, and Save available until a value changes", async () => {
    const { rust, screen } = await opened({ settingsFile: sonnetPlan, saveFailure: { kind: "worker", text: "Permission denied (os error 13)" } });
    const failure = screen.getByText("保存失败：无法写入工作者设置文件（Permission denied (os error 13)）。设置没有改变。");
    await chooseModel(screen, "Haiku");

    await save(screen).click();

    await expect.element(failure).toBeVisible();
    await expect.element(model(screen)).toHaveTextContent("Haikuhaiku");
    await expect.element(save(screen)).toBeEnabled();
    await expect.element(card(screen)).toBeVisible();
    expect(rust.calls("save_settings")).toHaveLength(1);

    await effort(screen, "低").click();

    expect(failure.query()).toBeNull();
  });

  // worker-settings::US-004/AC-06, AC-08
  test("leaves the card when Save, pressed again after a failure, succeeds", async () => {
    const { rust, screen } = await opened({ settingsFile: sonnetPlan, saveFailure: { kind: "worker", text: "Permission denied (os error 13)" } });
    await chooseModel(screen, "Haiku");
    await save(screen).click();
    await expect.element(screen.getByText("保存失败：无法写入工作者设置文件（Permission denied (os error 13)）。设置没有改变。")).toBeVisible();
    rust.failSaves(undefined);

    await save(screen).click();

    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([
      { values: { model: "haiku", effort: "xhigh", permissionMode: "plan" }, hours: 1 },
      { values: { model: "haiku", effort: "xhigh", permissionMode: "plan" }, hours: 1 },
    ]);
  });

  const hoursField = (screen: Screen) => screen.getByRole("combobox", { name: "空闲多久后休眠" });

  // session-workspace-idle-stop::US-003/AC-01
  test.each<{ hibernation: HibernationFile; shown: string }>([
    { hibernation: { state: "missing" }, shown: "1 小时" },
    { hibernation: { state: "usable", hours: 4 }, shown: "4 小时" },
    { hibernation: { state: "usable", hours: null }, shown: "不自动停止" },
  ])("shows the hibernation timeout the file holds as it opens, or 1 小时 without it: $shown", async ({ hibernation, shown }) => {
    const { screen } = await opened({ settingsFile: sonnetPlan, hibernationFile: hibernation });

    await expect.element(hoursField(screen)).toHaveTextContent(shown);
    await expect
      .element(
        screen.getByText(
          "主会话、worker 和普通会话空闲超过这个时长后自动停止，对话保留，需要时再启动；主会话和普通会话做完后，从你看过算起；主会话还要等它的 worker 都停了才停。修改立即对正在运行的会话生效。",
        ),
      )
      .toBeVisible();
    await expect.element(save(screen)).toBeDisabled();
    await hoursField(screen).click();
    expect(screen.getByRole("option").elements().map((option) => option.textContent)).toEqual(["1 小时", "2 小时", "4 小时", "8 小时", "不自动停止"]);
  });

  // worker-settings::US-004/AC-06, session-workspace-idle-stop::US-003/AC-01
  test("offers Save once only the timeout differs, and saves it with the worker settings", async () => {
    const { rust, screen } = await opened({ settingsFile: sonnetPlan, hibernationFile: { state: "usable", hours: 2 } });
    await expect.element(save(screen)).toBeDisabled();

    await hoursField(screen).click();
    await screen.getByRole("option", { name: "不自动停止" }).click();
    await save(screen).click();

    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([{ values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" }, hours: null }]);
  });

  // session-workspace-idle-stop::US-003/AC-03
  test("names a hibernation file that cannot be used, shows 1 小时, and saves over it", async () => {
    const { rust, screen } = await opened({ settingsFile: sonnetPlan, hibernationFile: { state: "unusable", problem: { kind: "hours" } } });

    await expect
      .element(screen.getByRole("log", { name: "休眠设置文件无法使用" }))
      .toHaveTextContent(
        "休眠设置文件 ~/.claude-session-pool/session-settings.json 无法使用：hibernateAfterHours 缺失或不是允许的取值。会话按 1 小时休眠，直到在这里保存。保存时原文件会改名留在原处。",
      );
    await expect.element(hoursField(screen)).toHaveTextContent("1 小时");
    expect(screen.getByRole("log", { name: "工作者设置文件无法使用" }).query()).toBeNull();

    await save(screen).click();

    await expect.poll(() => card(screen).query()).toBeNull();
    expect(rust.calls("save_settings")).toEqual([{ values: { model: "sonnet", effort: "xhigh", permissionMode: "plan" }, hours: 1 }]);
  });

  // worker-settings::US-004/AC-08
  test.each<{ failure: SaveFailure; said: string }>([
    { failure: { kind: "hibernation", text: "Is a directory (os error 21)" }, said: "保存失败：无法写入休眠设置文件（Is a directory (os error 21)）。设置没有改变。" },
    { failure: { kind: "hibernationAfterWorker", text: "File exists (os error 17)" }, said: "休眠设置没有保存：无法写入休眠设置文件（File exists (os error 17)）。工作者设置已保存。" },
  ])("says which file a failed save could not write: $failure.kind", async ({ failure, said }) => {
    const { screen } = await opened({ settingsFile: sonnetPlan, saveFailure: failure });
    await hoursField(screen).click();
    await screen.getByRole("option", { name: "8 小时" }).click();

    await save(screen).click();

    await expect.element(screen.getByText(said)).toBeVisible();
    await expect.element(hoursField(screen)).toHaveTextContent("8 小时");
    await expect.element(save(screen)).toBeEnabled();

    await hoursField(screen).click();
    await screen.getByRole("option", { name: "4 小时" }).click();

    expect(screen.getByText(said).query()).toBeNull();
  });
});
