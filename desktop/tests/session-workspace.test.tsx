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

import { ThemeProvider } from "@aloong-planet/ui";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { App } from "../src/App.tsx";
import type { Project, Session, Tool } from "../src/backend.ts";
import "../src/styles.css";

type Call = { command: string; args: Record<string, unknown> };

/** What `check_tools` answers when it finds every tool but `missing`. */
function toolsWithout(missing: Tool[]) {
  return (["tmux", "claude", "node", "git"] as const).map((tool) => ({ tool, found: !missing.includes(tool) }));
}

/**
 * A Rust side holding `sessions`, whose folder picker returns `chosen`, resolved to `project`, and whose checks of the
 * tools find all but `missing[0]`, then all but `missing[1]` and so on, the last one again once each was given. A test
 * can end a session and change what the folder resolves to, which a failure makes the resolution fail with.
 */
function backend({
  sessions = [],
  chosen = null,
  project,
  missing = [[]],
}: {
  sessions?: Session[];
  chosen?: string | null;
  project?: Project;
  missing?: Tool[][];
}) {
  const listed = [...sessions];
  let checks = 0;
  let resolved: Project | Error | undefined = project;
  const calls: Call[] = [];
  mockIPC(
    (command, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      calls.push({ command, args });
      switch (command) {
        case "check_tools":
          return toolsWithout(missing[Math.min(checks++, missing.length - 1)]!);
        case "workspace_snapshot":
          // A new list each time, as from the Rust side.
          return [...listed];
        case "plugin:dialog|open":
          return chosen;
        case "resolve_folder":
          if (resolved instanceof Error) throw resolved;
          return resolved;
        case "start_dispatcher": {
          const placed = resolved instanceof Error ? undefined : resolved;
          const id = `$${listed.length + 1}`;
          listed.push({
            id,
            kind: "dispatcher",
            dispatcherId: null,
            project: placed?.name ?? "",
            projectKey: placed?.key ?? "",
            name: args.name as string,
            folder: args.path as string,
            created: 1000,
            state: null,
            title: "search-fix",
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
    end: (id: string) => listed.splice(listed.findIndex((session) => session.id === id), 1),
    resolveTo: (outcome: Project | Error) => (resolved = outcome),
  };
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
  title: "调度与派工",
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
  title: "search-fix",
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
  title: "发布调度",
};
const workspace = [harborDispatcher, atlasQa, atlasDispatcher];

/** A worker of `owner`, as the snapshot lists it after its dispatcher. */
function workerOf(owner: Session, fields: Pick<Session, "id" | "name" | "state" | "title">): Session {
  return { ...owner, kind: "worker", dispatcherId: owner.id, created: 900, ...fields };
}
// Two dispatchers of one project, each with a worker-01; one worker waits on a permission prompt.
const atlasWorkers = [
  workerOf(atlasDispatcher, { id: "$5", name: "worker-01", state: "busy", title: "修复登录" }),
  workerOf(atlasDispatcher, { id: "$6", name: "worker-02", state: "waiting", title: "整理发布说明" }),
  workerOf(atlasQa, { id: "$7", name: "worker-01", state: "idle", title: "键盘验收" }),
];
const workspaceWithWorkers = [harborDispatcher, atlasDispatcher, ...atlasWorkers.slice(0, 2), atlasQa, atlasWorkers[2]!];

beforeEach(async () => {
  // The window's size when it opens; a test of narrow windows sets its own.
  await page.viewport(1200, 780);
});

afterEach(async () => {
  // The window stops listening to the terminal as it closes, which needs the stand-in still in place.
  await cleanup();
  clearMocks();
});

describe("an empty workspace", () => {
  // session-workspace::US-001/AC-05, session-workspace::US-002/AC-01
  test("says there are no projects yet and shows the creation card without Cancel", async () => {
    backend({});
    const screen = await showApp();

    await expect.element(screen.getByText("还没有项目")).toBeVisible();
    await expect.element(screen.getByText("新建的主会话会按项目列在这里。")).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "新建主会话" })).toBeVisible();
    await expect.element(screen.getByText("尚未选择文件夹")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" }).query()).toBeNull();
    expect(screen.getByRole("textbox", { name: "名称" }).query()).toBeNull();
    expect(screen.getByRole("region", { name: "终端" }).query()).toBeNull();
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
  });

  // session-workspace::US-001/AC-06, session-workspace::REQ-001/AC-01, session-workspace::REQ-001/AC-02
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

  // session-workspace::US-001/AC-01, session-workspace::US-001/AC-06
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
    expect(screen.getByRole("region", { name: "新建主会话" }).query()).toBeNull();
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

  // session-workspace::US-001/AC-02, session-workspace::REQ-004
  test.each([
    {
      missing: ["tmux", "node"],
      rows: ["tmux未找到brew install tmux复制", "Claude Code已安装", "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。", "Git已安装"],
      roster: ["找不到 tmux", "无法列出会话。"],
      summary: "",
    },
    {
      missing: ["claude", "git"],
      rows: ["tmux已安装", "Claude Code未找到按 Claude Code 官方安装说明安装，确认终端里能运行 claude。", "Node已安装", "Git未找到xcode-select --install复制"],
      roster: ["还没有项目", "新建的主会话会按项目列在这里。"],
      summary: "0 在线",
    },
  ] satisfies { missing: Tool[]; rows: string[]; roster: string[]; summary: string }[])(
    "with $missing missing, the card lists each tool's state and how to install the missing ones, and offers only Recheck",
    async ({ missing, rows, roster, summary }) => {
      backend({ missing: [missing] });
      const screen = await showApp();

      expect(await toolRows(screen)).toEqual(rows);
      await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "重新检测" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "启动" }).query()).toBeNull();
      expect(screen.getByRole("button", { name: "选择…" }).query()).toBeNull();
      expect(screen.getByText("已重新检测", { exact: false }).query()).toBeNull();
      for (const line of roster) await expect.element(screen.getByText(line, { exact: true })).toBeVisible();
      // Without tmux nothing is listed, so the roster header counts nothing either.
      expect(screen.container.querySelector(".swdesk-summary")?.textContent).toBe(summary);
    },
  );

  // session-workspace::US-001/AC-02, session-workspace::US-002/AC-02. With Claude Code missing, the Rust side lists
  // every session without a state, and titles a dispatcher by its folder.
  test.each([
    {
      missing: ["git"],
      sessions: [harborDispatcher, atlasQa],
      rows: ["harbor / dispatcher · 发布调度 · 工作中", "atlas / dispatcher-qa · search-fix · 等你处理"],
      summary: "2 在线1 等待处理",
      header: "harbor /dispatcher发布调度工作中",
    },
    {
      missing: ["claude"],
      sessions: [{ ...harborDispatcher, state: null, title: "harbor" }, atlasQa],
      rows: ["harbor / dispatcher · harbor", "atlas / dispatcher-qa · search-fix"],
      summary: "2 在线",
      header: "harbor /dispatcherharbor",
    },
  ] satisfies { missing: Tool[]; sessions: Session[]; rows: string[]; summary: string; header: string }[])(
    "with $missing missing, the roster lists the sessions running, and a new dispatcher waits for the tools until Cancel",
    async ({ missing, sessions, rows, summary, header }) => {
      backend({ sessions, missing: [missing] });
      const screen = await showApp();

      await expect.element(screen.getByLabelText("当前会话位置")).toBeVisible();
      const shown = screen.getByRole("navigation", { name: "会话" });
      expect(shown.getByRole("button", { name: / · / }).elements().map((row) => row.getAttribute("aria-label"))).toEqual(rows);
      expect(shown.element().querySelector(".swdesk-summary")?.textContent).toBe(summary);
      expect(screen.container.querySelector(".swdesk-head")?.textContent).toBe(header);

      await screen.getByRole("button", { name: "新建主会话" }).click();

      await expect.element(screen.getByRole("heading", { name: "启动前需要安装" })).toBeVisible();
      expect(screen.getByRole("button", { name: "启动" }).query()).toBeNull();

      await screen.getByRole("button", { name: "取消" }).click();

      expect(screen.getByRole("list", { name: "所需工具" }).query()).toBeNull();
      await expect.element(screen.getByLabelText("当前会话位置")).toHaveTextContent("harbor /");
    },
  );

  // session-workspace::US-001/AC-02
  test("a recheck that still finds a tool missing names the tools still missing", async () => {
    backend({ missing: [["tmux", "node"], ["node"]] });
    const screen = await showApp();
    await toolRows(screen);

    await screen.getByRole("button", { name: "重新检测" }).click();

    await expect.element(screen.getByText("已重新检测：仍未找到 Node。")).toBeVisible();
    expect(await toolRows(screen)).toEqual([
      "tmux已安装",
      "Claude Code已安装",
      "Node未找到按 Node 官方安装说明安装，确认终端里能运行 node。",
      "Git已安装",
    ]);
  });

  // session-workspace::US-001/AC-02, session-workspace::US-001/AC-05
  test("a recheck that finds every tool offers the folder and Start", async () => {
    backend({ missing: [["tmux"], []] });
    const screen = await showApp();
    await toolRows(screen);

    await screen.getByRole("button", { name: "重新检测" }).click();

    await expect.element(screen.getByRole("heading", { name: "新建主会话" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "选择…" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeDisabled();
    expect(screen.getByRole("list", { name: "所需工具" }).query()).toBeNull();
  });

  // session-workspace::US-001/AC-02. The clipboard is the Mac's own: a test that wrote to it would replace what the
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
  // session-workspace::US-001/AC-03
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

  // session-workspace::US-001/AC-01, session-workspace::US-001/AC-06
  test("starts the dispatcher under the typed name when Return is pressed", async () => {
    const { rust, screen, name } = await cardForAtlas();

    await name.fill("  lead ");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByRole("heading", { name: "lead", exact: true })).toBeVisible();
    expect(rust.calls("start_dispatcher")).toMatchObject([{ path: "/wt/atlas/search-fix", name: "lead" }]);
  });

  // session-workspace::US-001/AC-06
  test("starts one dispatcher however often Return is pressed while it starts", async () => {
    const starts: unknown[] = [];
    mockIPC(
      (command, payload) => {
        if (command === "check_tools") return toolsWithout([]);
        if (command === "workspace_snapshot") return [];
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

  // session-workspace::US-001/AC-06: Chromium marks the Return that commits an input method's text as composing;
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
  // session-workspace::US-001/AC-07
  test("keeps the card with the reason and lets the owner start again", async () => {
    mockIPC(
      (command) => {
        if (command === "check_tools") return toolsWithout([]);
        if (command === "workspace_snapshot") return [];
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
    await expect.element(screen.getByRole("region", { name: "新建主会话" })).toBeVisible();
    await expect.element(screen.getByText("/notes", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("lead");
    await expect.element(screen.getByRole("button", { name: "启动" })).toBeEnabled();
  });
});

describe("a dispatcher created beside others", () => {
  const atlasJoined: Project = { name: "atlas", key: "/work/atlas", kind: "git", joins: true, renamedFrom: null };
  const atlasNumbered: Project = { name: "atlas-2", key: "/play/atlas", kind: "git", joins: false, renamedFrom: "atlas" };
  const card = (screen: Awaited<ReturnType<typeof showApp>>) => screen.getByRole("region", { name: "新建主会话" });
  const plus = (screen: Awaited<ReturnType<typeof showApp>>) => screen.getByRole("button", { name: "新建主会话" });

  // session-workspace::US-001/AC-05, session-workspace::REQ-004
  test("opens from the roster's button with no row selected, and Cancel returns to the selected session", async () => {
    const rust = backend({ sessions: workspace });
    const screen = await showApp();
    await screen.getByRole("button", { name: /^harbor \/ dispatcher · / }).click();
    await expect.element(plus(screen)).toHaveAttribute("aria-expanded", "false");

    await plus(screen).click();

    await expect.element(card(screen)).toBeVisible();
    await expect.element(plus(screen)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("当前会话位置").query()).toBeNull();
    expect(screen.getByRole("region", { name: "终端" }).query()).toBeNull();
    const rows = screen.getByRole("button", { name: / \/ dispatcher/ }).all();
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

  // session-workspace::US-001/AC-05
  test("gives way to the session of a row chosen while it is open", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / }).click();

    expect(card(screen).query()).toBeNull();
    await expect.element(screen.getByRole("heading", { name: "dispatcher-qa", exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / })).toHaveAttribute("aria-pressed", "true");
  });

  // session-workspace::US-001/AC-01, session-workspace::US-001/AC-06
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
    await expect.element(screen.getByText("3 个主会话")).toBeVisible();
    expect(rust.calls("start_dispatcher")).toMatchObject([{ path: "/wt/atlas/release", name: "dispatcher-2" }]);
  });

  // session-workspace::US-001/AC-03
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

  // session-workspace::US-001/AC-06, session-workspace::REQ-001/AC-03
  test("shows a project numbered for another of the same name, offering the first name of its own", async () => {
    backend({ sessions: workspace, chosen: "/play/atlas", project: atlasNumbered });
    const screen = await showApp();
    await plus(screen).click();

    await screen.getByRole("button", { name: "选择…" }).click();

    await expect.element(screen.getByText("项目：atlas-2 · 已有另一个 atlas，自动编号")).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher");
  });

  // session-workspace::US-001/AC-06, session-workspace::REQ-001/AC-03
  test("shows the project the chosen folder belongs to once the roster's projects change", async () => {
    const rust = backend({ sessions: workspace, chosen: "/play/atlas", project: atlasNumbered });
    const screen = await showApp();
    await plus(screen).click();
    await screen.getByRole("button", { name: "选择…" }).click();
    await expect.element(screen.getByText("项目：atlas-2 · 已有另一个 atlas，自动编号")).toBeVisible();

    // The other atlas leaves the roster, so the folder's project would now take its own name.
    rust.end(atlasDispatcher.id);
    rust.end(atlasQa.id);
    rust.resolveTo({ ...atlasNumbered, name: "atlas", renamedFrom: null });

    await expect.element(screen.getByText("项目：atlas · Git 仓库", { exact: true }), { timeout: 5000 }).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "名称" })).toHaveValue("dispatcher");
  });

  // session-workspace::US-001/AC-06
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

describe("the roster", () => {
  // session-workspace::US-002/AC-01
  test("lists dispatchers under their projects with the workspace's counts, and collapsing keeps the selection", async () => {
    backend({ sessions: workspace });
    const screen = await showApp();
    await screen.getByRole("button", { name: /^atlas \/ dispatcher-qa · / }).click();

    await expect.element(screen.getByText(/^3 在线$/)).toBeVisible();
    await expect.element(screen.getByText(/^1 等待处理$/)).toBeVisible();
    await expect.element(screen.getByText("2 个主会话")).toBeVisible();
    await expect.element(screen.getByText("1 个主会话")).toBeVisible();

    await screen.getByText("2 个主会话").click();

    const hidden = (name: RegExp) => screen.getByRole("button", { name, includeHidden: true });
    await expect.element(hidden(/^atlas \/ dispatcher-qa · /)).not.toBeVisible();
    await expect.element(hidden(/^atlas \/ dispatcher · /)).not.toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^harbor \/ dispatcher · / })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "dispatcher-qa", exact: true })).toBeVisible();
  });

  // session-workspace::US-002/AC-02
  test.each([
    { width: 1200, busyText: true, labelsAndTitles: true },
    { width: 720, busyText: false, labelsAndTitles: true },
    { width: 410, busyText: false, labelsAndTitles: false },
  ])("at $width px shows each row's name, title and state as wide windows allow", async ({ width, busyText, labelsAndTitles }) => {
    await page.viewport(width, 780);
    backend({ sessions: workspace });
    const screen = await showApp();
    const row = (name: RegExp) => screen.getByRole("button", { name });
    const idle = row(/^atlas \/ dispatcher · /);
    const waiting = row(/^atlas \/ dispatcher-qa · /);
    const busy = row(/^harbor \/ dispatcher · /);

    await expect.element(idle.getByText("dispatcher", { exact: true })).toBeVisible();
    await expect.element(idle.getByText("空闲")).not.toBeVisible();
    await expectShown(busy.getByText("工作中"), busyText);
    await expectShown(waiting.getByText("等你处理"), labelsAndTitles);
    await expectShown(waiting.getByText("search-fix"), labelsAndTitles);
    // The header keeps the selected session's state at every width.
    await expect.element(screen.getByRole("main").getByText("空闲")).toBeVisible();
  });

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02, session-workspace::US-002/AC-04
  test("lists each dispatcher's workers under it, each with its task name and state, and counts them", async () => {
    backend({ sessions: workspaceWithWorkers });
    const screen = await showApp();
    const row = (name: RegExp) => screen.getByRole("button", { name });

    await expect.element(row(/^atlas \/ dispatcher \/ worker-01 · 修复登录 · 工作中$/)).toBeVisible();
    await expect.element(row(/^atlas \/ dispatcher \/ worker-02 · 整理发布说明 · 等你处理$/).getByText("等你处理")).toBeVisible();
    await expect.element(row(/^atlas \/ dispatcher-qa \/ worker-01 · 键盘验收 · 空闲$/)).toBeVisible();
    await expect.element(screen.getByText(/^6 在线$/)).toBeVisible();
    await expect.element(screen.getByText(/^2 等待处理$/)).toBeVisible();
    await expect.element(screen.getByText("2 个主会话")).toBeVisible();

    await screen.getByText("2 个主会话").click();

    await expect.element(screen.getByRole("button", { name: /^atlas \/ dispatcher \/ worker-01 · /, includeHidden: true })).not.toBeVisible();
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
    await expect.element(screen.getByRole("main").getByText("键盘验收")).toBeVisible();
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

describe("the terminal", () => {
  // session-workspace::REQ-003/AC-01
  test("opens a web link on ⌘-click and leaves a plain click to the session", async () => {
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    const terminal = screen.getByRole("region", { name: "终端" });
    await expect.poll(() => rust.calls("select_session").length).toBeGreaterThan(0);
    // The app's tmux server asks its terminal for mouse reports, as here.
    const output = "\x1b[?1000h\x1b[?1002h\x1b[?1006hhttps://example.com/pr/12\r\n";
    await emit("terminal-output", [...new TextEncoder().encode(output)]);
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
  test.each([
    { width: 1200, height: 780 },
    { width: 720, height: 600 },
  ])("fits its rows and columns inside its frame at $width×$height", async ({ width, height }) => {
    await page.viewport(width, height);
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    const frame = screen.getByRole("region", { name: "终端" });
    await expect.poll(() => rust.calls("select_session").length).toBeGreaterThan(0);

    const outer = frame.element().getBoundingClientRect();
    // xterm draws its character grid in this element, sized to the rows and columns it was given.
    const grid = frame.element().querySelector(".xterm-screen")?.getBoundingClientRect();

    expect(grid?.height).toBeGreaterThan(0);
    expect(grid?.bottom).toBeLessThanOrEqual(outer.bottom);
    expect(grid?.right).toBeLessThanOrEqual(outer.right);
  });

  // session-workspace::US-002/AC-03
  test("shows what the session prints and sends what is typed", async () => {
    const rust = backend({ sessions: [atlasDispatcher] });
    const screen = await showApp();
    const terminal = screen.getByRole("region", { name: "终端" });
    await expect.poll(() => rust.calls("select_session").length).toBeGreaterThan(0);

    await emit("terminal-output", [...new TextEncoder().encode("hello from 调度\r\n")]);
    await expect.element(terminal.getByText("hello from 调度")).toBeVisible();

    await terminal.click();
    await userEvent.keyboard("ls");
    await expect.poll(() => rust.calls("terminal_input").map((call) => call.data).join("")).toBe("ls");
  });
});
