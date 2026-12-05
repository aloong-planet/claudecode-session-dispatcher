// The session workspace in the running app (docs/specs/session-workspace.md), driven over WebDriver with its window
// hidden: dispatchers the app started, the workers their pools opened, the terminal of the selected session, and a start
// refused when Claude Code's sessions cannot be listed. The screenshots are saved in e2e/output/.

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

describe("the session workspace", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start(SESSIONS);
    const atlas = run.folder("atlas");
    const beacon = run.folder("beacon");
    await startDispatcher(atlas, "dispatcher");
    await startDispatcher(atlas, "dispatcher-qa");
    await startDispatcher(beacon, "dispatcher");
    await openWorkers(atlas, "atlas.dispatcher", [
      ["worker-01", "搜索回归"],
      ["worker-02", "发布说明"],
    ]);
    await openWorkers(atlas, "atlas.dispatcher-qa", [["worker-01", "键盘验收"]]);
  });

  afterAll(async () => {
    await run?.finish();
  });

  /** Starts a dispatcher through the app's own command, as its creation card does. */
  async function startDispatcher(folder: string, name: string): Promise<void> {
    await run.driver.execute(
      "return window.__TAURI_INTERNALS__.invoke('start_dispatcher', { path: arguments[0], name: arguments[1], cols: 100, rows: 30 })",
      folder,
      name,
    );
  }

  /** Opens workers of `dispatcher` as its pool does: their tmux sessions, and its roster with their task names. */
  async function openWorkers(folder: string, dispatcher: string, slots: [string, string][]): Promise<void> {
    const terminal = new TmuxTerminal(runWith({ env: run.env }), { tmux: run.tmux, socket: run.socket, shell: run.shell }, dispatcher);
    const roster = [];
    for (const [slot, task] of slots) {
      const { windowId } = await terminal.open({ directory: folder, argv: [run.claude, "-n", `${dispatcher}.${slot}`], slot });
      const pid = Number(run.tmuxCommand("display-message", "-p", "-t", `$${windowId}`, "#{pane_pid}").trim());
      roster.push({ name: slot, origin: "opened" as const, pid, task });
    }
    new RosterStore(join(run.home, ".claude-session-pool"), folder, dispatcher).write(roster);
  }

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
