// The session workspace in the running app (docs/specs/session-workspace.md), driven over WebDriver with its window
// hidden: dispatchers the app started, the workers their pools opened, the terminal of the selected session, the
// sessions kept when the app closes and shown again when it opens, a start refused when Claude Code's sessions cannot be
// listed, the tools the app looks for on a Mac without tmux, and the sessions it lists and shows on a Mac without Claude
// Code. The screenshots are saved in e2e/output/.
//
// Gaps:
// - No case copies an install command, as that would replace what the owner copied on the Mac's clipboard; the case on
//   a Mac without tmux checks only that the window may write to the clipboard.
// - The app is closed by closing its window, after which it quits on its own; no case quits it with ⌘Q or its menu,
//   which would bring it to the front.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TmuxTerminal } from "../../src/adapters/tmux.ts";
import { runWith } from "../../src/adapters/exec.ts";
import { RosterStore } from "../../src/roster.ts";
import { OUTPUT } from "./support/paths.ts";
import { Run, type SessionScript } from "./support/run.ts";

const SESSIONS: Record<string, SessionScript> = {
  "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
  "atlas.dispatcher-qa": { status: "idle", screen: "atlas.dispatcher-qa is waiting for the next task" },
  "beacon.dispatcher": { status: "idle", screen: "beacon.dispatcher is waiting for the next task" },
  "atlas.dispatcher.worker-01": { status: "busy", screen: "worker-01 of dispatcher is running the search regression" },
  "atlas.dispatcher.worker-02": { status: "waiting", screen: "Do you want to make this edit to RELEASE.md?\n> 1. Yes\n  2. No" },
  "atlas.dispatcher-qa.worker-01": { status: "idle", screen: "worker-01 of dispatcher-qa finished the keyboard acceptance" },
};

const ROW_LABELS = "return [...document.querySelectorAll('button.swdesk-row')].map((row) => row.getAttribute('aria-label'))";
const COUNTS = "return [...document.querySelectorAll('.swdesk-summary b')].map((count) => count.textContent)";
const DETAIL =
  "return { kicker: document.querySelector('.swdesk-kicker')?.textContent ?? null, name: document.querySelector('.swdesk-head h2')?.textContent ?? null, terminal: document.querySelector('.xterm-rows')?.innerText ?? null }";
const SUMMARY = "return document.querySelector('.swdesk-summary')?.textContent ?? null";
const EMPTY_ROSTER = "return document.querySelector('.swdesk-emptyroster')?.textContent ?? null";
const TOOL_ROWS = "return [...document.querySelectorAll('.swdesk-tool')].map((row) => row.textContent)";

/** Starts a dispatcher through the app's own command, as its creation card does. */
async function startDispatcher(run: Run, folder: string, name: string): Promise<void> {
  await run.driver.execute(
    "return window.__TAURI_INTERNALS__.invoke('start_dispatcher', { path: arguments[0], name: arguments[1], cols: 100, rows: 30 })",
    folder,
    name,
  );
}

/**
 * Opens workers of `dispatcher` as its pool does: their tmux sessions, and its roster with their task names. Returns the
 * id of each worker's tmux session by its slot.
 */
async function openWorkers(run: Run, folder: string, dispatcher: string, slots: [string, string][]): Promise<Record<string, string>> {
  const terminal = new TmuxTerminal(runWith({ env: run.env }), { tmux: run.tmux, socket: run.socket, shell: run.shell }, dispatcher);
  const roster = [];
  const ids: Record<string, string> = {};
  for (const [slot, task] of slots) {
    const { windowId } = await terminal.open({ directory: folder, argv: [run.claude, "-n", `${dispatcher}.${slot}`], slot });
    ids[slot] = `$${windowId}`;
    const pid = Number(run.tmuxCommand("display-message", "-p", "-t", `$${windowId}`, "#{pane_pid}").trim());
    roster.push({ name: slot, origin: "opened" as const, pid, task });
  }
  new RosterStore(join(run.home, ".claude-session-pool"), folder, dispatcher).write(roster);
  return ids;
}

describe("the session workspace", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start(SESSIONS);
    const atlas = run.folder("atlas");
    const beacon = run.folder("beacon");
    await startDispatcher(run, atlas, "dispatcher");
    await startDispatcher(run, atlas, "dispatcher-qa");
    await startDispatcher(run, beacon, "dispatcher");
    await openWorkers(run, atlas, "atlas.dispatcher", [
      ["worker-01", "搜索回归"],
      ["worker-02", "发布说明"],
    ]);
    await openWorkers(run, atlas, "atlas.dispatcher-qa", [["worker-01", "键盘验收"]]);
  });

  afterAll(async () => {
    await run?.finish();
  });

  async function showAt(width: number): Promise<void> {
    await run.driver.resize(width, 780);
    const shown = await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === width);
    expect(shown).toBe(width);
  }

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02 and session-workspace::REQ-002/AC-02.
  it("lists each dispatcher the app started with the workers its pool opened, their task names and states", async () => {
    await showAt(1200);
    const expected = [
      "atlas / dispatcher · atlas · 空闲",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 发布说明 · 等你处理",
      "atlas / dispatcher-qa · atlas · 空闲",
      "atlas / dispatcher-qa / worker-01 · 键盘验收 · 空闲",
      "beacon / dispatcher · beacon · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    expect(await run.driver.execute<string[]>(COUNTS)).toEqual(["6", "1"]);
    // The app's own start shows the dispatcher it started in the terminal without the window selecting it: the
    // screenshots show a session selected in the window, with its own terminal.
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher-qa · "]');
    const selected = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => shown.name === "dispatcher-qa" && (shown.terminal ?? "").includes("atlas.dispatcher-qa is waiting for the next task"),
    );
    expect(selected).toMatchObject({ kicker: "atlas /", name: "dispatcher-qa" });
    expect(selected.terminal).toContain("atlas.dispatcher-qa is waiting for the next task");
    await run.driver.screenshot(join(OUTPUT, "us-002-roster-1200.png"));
    for (const width of [720, 410]) {
      await showAt(width);
      await run.driver.screenshot(join(OUTPUT, `us-002-roster-${width}.png`));
    }

    await showAt(1200);
    await run.driver.click('button.swdesk-row[aria-label^="beacon / dispatcher · "]');
    await run.driver.click("details.swdesk-project:last-of-type > summary");
    const collapsed = await run.driver.waitFor<{ open: boolean[]; selected: string | null; kicker: string | null }>(
      "return { open: [...document.querySelectorAll('details.swdesk-project')].map((project) => project.open), selected: document.querySelector('button.swdesk-row[aria-pressed=\"true\"]')?.getAttribute('aria-label') ?? null, kicker: document.querySelector('.swdesk-kicker')?.textContent ?? null }",
      (state) => state.open[1] === false,
    );
    expect(collapsed).toEqual({ open: [true, false], selected: "beacon / dispatcher · beacon · 空闲", kicker: "beacon /" });
    await run.driver.screenshot(join(OUTPUT, "us-002-roster-collapsed.png"));
  });

  // session-workspace::US-002/AC-03 and session-workspace::US-002/AC-04.
  it("shows the conversation of each selected worker, also of a same-named worker of another dispatcher", async () => {
    await showAt(1200);
    for (const [row, kicker, name, screen, shot] of [
      ["atlas / dispatcher / worker-01", "atlas / dispatcher /", "worker-01", "worker-01 of dispatcher is running the search regression", "dispatcher-worker-01"],
      ["atlas / dispatcher-qa / worker-01", "atlas / dispatcher-qa /", "worker-01", "worker-01 of dispatcher-qa finished the keyboard acceptance", "dispatcher-qa-worker-01"],
      ["atlas / dispatcher / worker-02", "atlas / dispatcher /", "worker-02", "Do you want to make this edit to RELEASE.md?", "dispatcher-worker-02-permission"],
    ] as const) {
      await run.driver.click(`button.swdesk-row[aria-label^="${row} · "]`);
      const detail = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
        DETAIL,
        (shown) => shown.kicker === kicker && shown.name === name && (shown.terminal ?? "").includes(screen),
      );
      expect(detail).toMatchObject({ kicker, name });
      expect(detail.terminal).toContain(screen);
      await run.driver.screenshot(join(OUTPUT, `us-002-${shot}.png`));
    }
  });
});

// session-workspace::US-003/AC-01, with every session still running and with a worker that ended while its dispatcher
// runs, a case of the failure-mode row "The UI returns, but only some original processes still run".
describe("the session workspace when the owner closes the app and opens it again", () => {
  let run: Run;
  let workers: Record<string, string>;

  beforeAll(async () => {
    run = await Run.start({
      "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
      "atlas.dispatcher.worker-01": { status: "busy", screen: "worker-01 of dispatcher is running the search regression" },
      "atlas.dispatcher.worker-02": { status: "idle", screen: "worker-02 of dispatcher finished the release notes" },
      "beacon.dispatcher": { status: "idle", screen: "beacon.dispatcher is waiting for the next task" },
    });
    const atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await startDispatcher(run, run.folder("beacon"), "dispatcher");
    workers = await openWorkers(run, atlas, "atlas.dispatcher", [
      ["worker-01", "搜索回归"],
      ["worker-02", "发布说明"],
    ]);
  });

  afterAll(async () => {
    await run?.finish();
  });

  /** Every pane of the run's tmux server: its session, the pane and the process running in it. */
  const panes = () => run.tmuxCommand("list-panes", "-a", "-F", "#{session_id} #{pane_id} #{pane_pid}").trim().split("\n").sort();

  it("keeps its sessions running when the app closes, and shows them again and starts none when it opens", async () => {
    // Once each session is listed with its state, Claude Code runs in each.
    await run.driver.resize(1200, 780);
    const listed = [
      "atlas / dispatcher · atlas · 空闲",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 发布说明 · 空闲",
      "beacon / dispatcher · beacon · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(listed))).toEqual(listed);
    const before = panes();
    const started = run.sessionsStarted();
    expect(before).toHaveLength(4);
    expect(started).toHaveLength(4);

    await run.closeApp();
    const closed = panes();
    expect(closed).toEqual(before);

    // A worker ends while the app is closed; its slot stays in its dispatcher's roster.
    run.tmuxCommand("kill-session", "-t", workers["worker-02"]!);
    const running = before.filter((pane) => !pane.startsWith(`${workers["worker-02"]} `));
    expect(running).toHaveLength(3);

    await run.openApp();
    await run.driver.resize(1200, 780);
    const expected = ["atlas / dispatcher · atlas · 空闲", "atlas / dispatcher / worker-01 · 搜索回归 · 工作中", "beacon / dispatcher · beacon · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    const first = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => (shown.terminal ?? "").includes("atlas.dispatcher is waiting for the next task"),
    );
    expect(first.terminal).toContain("atlas.dispatcher is waiting for the next task");
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]');
    const worker = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => shown.name === "worker-01" && (shown.terminal ?? "").includes("worker-01 of dispatcher is running the search regression"),
    );
    expect(worker).toMatchObject({ kicker: "atlas / dispatcher /", name: "worker-01" });
    expect(worker.terminal).toContain("worker-01 of dispatcher is running the search regression");
    await run.driver.screenshot(join(OUTPUT, "us-003-reopened.png"));

    const after = panes();
    writeFileSync(
      join(OUTPUT, "us-003-sessions.txt"),
      [
        "# tmux list-panes -a -F '#{session_id} #{pane_id} #{pane_pid}', sorted",
        "## before the app closed",
        ...before,
        "## after it closed",
        ...closed,
        `## after worker-02's session (${workers["worker-02"]}) ended and the app opened again`,
        ...after,
        "## Claude Code sessions the stand-in was started for, before the app closed",
        ...started,
        "## and after it opened again",
        ...run.sessionsStarted(),
        "",
      ].join("\n"),
    );
    expect(after).toEqual(running);
    expect(run.sessionsStarted()).toEqual(started);
  });
});

// The failure-mode row "Claude Code's sessions cannot be listed when the owner starts a dispatcher" of
// docs/specs/session-workspace.md, whose failed start is session-workspace::US-001/AC-07.
describe("the session workspace when Claude Code's sessions cannot be listed", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({}, { listingFails: "agents: no session list in this scenario" });
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("starts no dispatcher, and says that the sessions could not be listed and why", async () => {
    const outcome = await run.driver.execute<{ started?: string; refused?: string }>(
      "return window.__TAURI_INTERNALS__.invoke('start_dispatcher', { path: arguments[0], name: 'dispatcher', cols: 100, rows: 30 }).then((id) => ({ started: id }), (reason) => ({ refused: String(reason) }))",
      run.folder("atlas"),
    );
    expect(outcome).toEqual({ refused: "无法列出 Claude Code 的会话：agents: no session list in this scenario" });
    // The private server was never started: its socket does not exist.
    expect(() => run.tmuxCommand("list-sessions")).toThrow(/error connecting to .*\(No such file or directory\)/);
  });
});

// session-workspace::US-001/AC-02: the app looks for the tools it needs when it opens and when the owner chooses Recheck.
describe("the session workspace on a Mac without tmux", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({}, { tmuxHidden: true });
  });

  afterAll(async () => {
    await run?.finish();
  });

  const RECHECK = ".swdesk-card .swdesk-actions button";

  it("shows how to install tmux until a recheck finds it, then offers the folder and Start", async () => {
    await run.driver.resize(1200, 780);
    const rows = await run.driver.waitFor<string[]>(TOOL_ROWS, (shown) => shown.length === 4);
    expect(rows).toEqual(["tmux未找到brew install tmux复制", "Claude Code已安装", "Node已安装", "Git已安装"]);
    expect(await run.driver.execute<string | null>(EMPTY_ROSTER)).toBe("找不到 tmux无法列出会话。");
    expect(await run.driver.execute<string | null>(SUMMARY)).toBe("");
    // The copy buttons can write to the clipboard: the page is a secure context, which has the clipboard's API.
    expect(await run.driver.execute<unknown[]>("return [window.isSecureContext, typeof navigator.clipboard?.writeText]")).toEqual([
      true,
      "function",
    ]);
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-missing.png"));

    await run.driver.click(RECHECK);
    const note = await run.driver.waitFor<string | null>(
      "return document.querySelector('.swdesk-recheck:not([hidden])')?.textContent ?? null",
      (shown) => shown !== null,
    );
    expect(note).toBe("已重新检测：仍未找到 tmux。");
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-recheck-missing.png"));

    run.revealTmux();
    await run.driver.click(RECHECK);
    const card = await run.driver.waitFor<{ title: string | null; buttons: string[] }>(
      "return { title: document.querySelector('.swdesk-cardtitle')?.textContent ?? null, buttons: [...document.querySelectorAll('.swdesk-card button')].map((button) => button.textContent) }",
      (shown) => shown.title === "新建主会话",
    );
    expect(card).toEqual({ title: "新建主会话", buttons: ["选择…", "启动"] });
    expect(await run.driver.execute<string | null>(EMPTY_ROSTER)).toBe("还没有项目新建的主会话会按项目列在这里。");
    expect(await run.driver.execute<string | null>(SUMMARY)).toBe("0 在线0 等待处理");
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-rechecked.png"));
  });
});

// session-workspace::US-001/AC-02: a missing tool other than tmux stops only a new dispatcher; the sessions running are
// listed, without their states while Claude Code is missing, and shown.
describe("the session workspace on a Mac without Claude Code", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({
      "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
      "beacon.dispatcher": { status: "busy", screen: "beacon.dispatcher is running the release checks" },
    });
    await startDispatcher(run, run.folder("atlas"), "dispatcher");
    await startDispatcher(run, run.folder("beacon"), "dispatcher");
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("lists and shows the sessions running without their states, and asks for Claude Code before a new dispatcher", async () => {
    // As when the owner opens the app again on a Mac whose Claude Code has gone.
    run.hideClaude();
    await run.restartApp();
    await run.driver.resize(1200, 780);
    const rows = await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => shown.length === 2);
    expect(rows).toEqual(["atlas / dispatcher · atlas", "beacon / dispatcher · beacon"]);
    expect(await run.driver.execute<string | null>(SUMMARY)).toBe("2 在线");
    const first = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => (shown.terminal ?? "").includes("atlas.dispatcher is waiting for the next task"),
    );
    expect(first).toMatchObject({ kicker: "atlas /", name: "dispatcher" });
    await run.driver.screenshot(join(OUTPUT, "us-001-without-claude-roster.png"));

    await run.driver.click('button.swdesk-row[aria-label^="beacon / dispatcher · "]');
    const second = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => shown.kicker === "beacon /" && (shown.terminal ?? "").includes("beacon.dispatcher is running the release checks"),
    );
    expect(second.terminal).toContain("beacon.dispatcher is running the release checks");

    await run.driver.click(".swdesk-add");
    const tools = await run.driver.waitFor<string[]>(TOOL_ROWS, (shown) => shown.length === 4);
    expect(tools).toEqual([
      "tmux已安装",
      "Claude Code未找到按 Claude Code 官方安装说明安装，确认终端里能运行 claude。",
      "Node已安装",
      "Git已安装",
    ]);
    await run.driver.screenshot(join(OUTPUT, "us-001-without-claude-tools.png"));
  });
});
