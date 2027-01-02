// The session workspace in the running app (docs/specs/session-workspace.md), driven over WebDriver with its window
// hidden: dispatchers the app started, the workers their pools opened, the terminal of the selected session, the
// sessions kept when the app closes and shown again when it opens, the saved workspace after a host restart and the
// restore of a pool and of a standalone session, one waiting for the other, also with a restored dispatcher that is
// not ready in time, a standalone session started from a project's menu and restored, a start refused when Claude Code's sessions cannot be
// listed, the tools the app looks for on a Mac without tmux, the sessions it lists and shows on a Mac without Claude
// Code, the known projects it lists from Claude Code's and Codex's files, the worker settings it saves for the
// plugin's server, the sessions the keeper hibernated, with 启动 of one, the workers by the tasks they hold on a
// board the plugin's own code writes, what waits for the owner in all of them, and a project's topology drawn from such
// boards, with the way from it to a task and to a session. The screenshots are saved in e2e/output/.
//
// Gaps:
// - A host restart is stood in for by ending the run's tmux server while the app is closed; the plugin's mod and Claude
//   Code, which would have written the look records and transcripts meanwhile, are stood in for by files written in
//   their shape. That a restored worker's report reaches its dispatcher needs real Claude Code sessions.
// - No case copies an install command, or the ID of a conversation in the topology, as that would replace what the owner
//   copied on the Mac's clipboard; the case on a Mac without tmux checks only that the window may write to the clipboard.
// - The app is closed by closing its window, after which it quits on its own; no case quits it with ⌘Q or its menu,
//   which would bring it to the front.
// - A second start of the app brings the running app's window to the front only in the release build: the test build's
//   window stays hidden, and there the guard writes a line to the log instead, which the case checks.
// - A board socket that cannot be created is not driven: a run's own temporary folder always allows it. The case of a
//   socket another app answers on is.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { TaskBoard } from "../../src/board.ts";
import { groupKey, poolKey } from "../../plugin/hooks/pool-rule.ts";
import { hibernationSettingsPath, readHibernationSettings, writeHibernationMark } from "../../src/hibernation.ts";
import { LOOK_INTERVAL_MS } from "../../src/keeper.ts";
import { readWorkerSettings, workerSettingsPath } from "../../src/worker-settings.ts";
import { testIdentifier } from "./support/build.ts";
import { DESKTOP, KEEPER_IDENTITY, OUTPUT } from "./support/paths.ts";
import { converse, liveBoard, notedConversation, openWorkers, recordedConversation, temporaryBoard, transcriptPath, writeTranscript } from "./support/pool.ts";
import { Run, type SessionScript } from "./support/run.ts";
import { waitUntil } from "./support/wait.ts";
import { clickDropDown, clickText, ROW_LABELS, startDispatcher, typeInTerminal } from "./support/window.ts";

const SESSIONS: Record<string, SessionScript> = {
  "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
  "atlas.dispatcher-qa": { status: "idle", screen: "atlas.dispatcher-qa is waiting for the next task" },
  "beacon.dispatcher": { status: "idle", screen: "beacon.dispatcher is waiting for the next task" },
  "beacon.dispatcher-qa": { status: "idle", screen: "beacon.dispatcher-qa is waiting for the next task" },
  "atlas.dispatcher.worker-01": { status: "busy", screen: "worker-01 of dispatcher is running the search regression" },
  "atlas.dispatcher.worker-02": { status: "waiting", screen: "Do you want to make this edit to RELEASE.md?\n> 1. Yes\n  2. No" },
  "atlas.dispatcher-qa.worker-01": { status: "idle", screen: "worker-01 of dispatcher-qa finished the keyboard acceptance" },
};

/**
 * The tmux filter that leaves the keeper's session out of a listing of the run's server: the app keeps it running
 * beside the sessions it lists (session-workspace-idle-stop::REQ-004/AC-01).
 */
const NOT_KEEPER = ["-f", "#{==:#{@sw-keeper},}"] as const;
const DETAIL =
  "return { kicker: document.querySelector('.swdesk-kicker')?.textContent ?? null, name: document.querySelector('.swdesk-head h2')?.textContent ?? null, terminal: document.querySelector('.xterm-rows')?.innerText ?? null }";
/**
 * The text of the terminal's rows as far as it is seen: once the window has narrowed, a row keeps in the page, cut off at
 * its edge, what it held beyond that.
 */
const TERMINAL_LINES = `return [...document.querySelectorAll('.xterm-rows > div')].map((row) => {
  const edge = row.getBoundingClientRect().right + 1;
  const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const character = document.createRange();
  let seen = '';
  while (texts.nextNode()) {
    for (let at = 0; at < texts.currentNode.length; at++) {
      character.setStart(texts.currentNode, at);
      character.setEnd(texts.currentNode, at + 1);
      if (character.getBoundingClientRect().right > edge) return seen;
      seen += character;
    }
  }
  return seen;
})`;
/** The count of online sessions in the sidebar's foot; null while it is not shown. */
const ONLINE = "return document.querySelector('.swdesk-online')?.textContent ?? null";
const EMPTY_SIDEBAR = "return document.querySelector('.swdesk-emptysidebar')?.textContent ?? null";
const TOOL_ROWS = "return [...document.querySelectorAll('.swdesk-tool')].map((row) => row.textContent)";
const KNOWN_ROWS = "return [...document.querySelectorAll('[role=option]')].map((row) => row.textContent)";

/** The id of the tmux session of the dispatcher `<project>.<dispatcher>` that the app started. */
function dispatcherSession(run: Run, name: string): string {
  return run
    .tmuxCommand("list-sessions", "-F", "#{session_id} #{@sw-project}.#{@sw-dispatcher}")
    .trim()
    .split("\n")
    .find((line) => line.endsWith(` ${name}`))!
    .split(" ")[0]!;
}

/** The text of a screen's lines without the spaces that end them and the empty lines that end it. */
function screenText(lines: string[]): string {
  return lines
    .map((line) => line.replaceAll("\u00a0", " ").trimEnd())
    .join("\n")
    .trimEnd();
}

/**
 * What the app's terminal shows and what the tmux pane of session `id` holds, with the pane's width in columns, once the
 * two are the same on two reads in a row and the pane is `wider` or narrower than `line`; the last read after 20 s.
 */
async function terminalAndPane(run: Run, id: string, line: string, wider: boolean) {
  const deadline = Date.now() + 20_000;
  let held = 0;
  for (;;) {
    const terminal = screenText(await run.driver.execute<string[]>(TERMINAL_LINES));
    const pane = screenText(run.tmuxCommand("capture-pane", "-p", "-t", id).split("\n"));
    const width = Number(run.tmuxCommand("display-message", "-p", "-t", id, "#{pane_width}").trim());
    held = terminal === pane && width > line.length === wider ? held + 1 : 0;
    if (held === 2 || Date.now() > deadline) return { terminal, pane, width };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * Gives the sidebar its own width again, as a double click on its edge does, and then moves the edge by `keys`; returns
 * the sidebar's width. The width outlives a run, as the web view keeps it outside the run's folder.
 */
const SET_SIDEBAR =
  "const edge = document.querySelector('.swdesk-edge'); const [keys] = arguments; return (async () => { for (const event of [new MouseEvent('dblclick', { bubbles: true }), ...keys.map((key) => new KeyboardEvent('keydown', { key, bubbles: true }))]) { edge.dispatchEvent(event); await new Promise((drawn) => setTimeout(drawn)); } return document.querySelector('.swdesk-nav').getBoundingClientRect().width; })()";

/** The task-board button on the row of the dispatcher at `label`, named with its board's completion, if it has one (session-workspace-task-board::US-005/AC-01). */
const boardButton = (label: string) => `button.swdesk-boardbtn:is([aria-label="任务板 · ${label}"], [aria-label^="任务板 · ${label} · "])`;
/** The topology button on the strip of `project` (session-workspace-topology::US-001/AC-01). */
const topologyButton = (project: string) => `button.swdesk-projecttopology[aria-label="拓扑 · ${project}"]`;
/** The command-line button on the strip of `project` (session-workspace-command-line::US-001/AC-01). */
const commandLineButton = (project: string) => `button.swdesk-projectcli[aria-label="命令行 · ${project}"]`;
const DRAWER_CLOSE = "aside.swdesk-drawer button.swdesk-drawerclose";
/** 设置 in the sidebar's foot, which shows the settings and, chosen again, leaves them (worker-settings::US-004/AC-01). */
const SETTINGS_BUTTON = ".swdesk-foot button.swdesk-settingsbtn";
// The text of the drawer; the terminal area under it keeps the session's.
const DRAWER_TEXT = "return document.querySelector('aside.swdesk-drawer')?.innerText ?? ''";
const LONG_SUMMARY = "已逐项复核任务状态和依赖关系，全部记录与预期一致。".repeat(12) + "最后一项也已完成。";

/** The starts of the statements that put dispatches and reports of the past on a board. */
const DISPATCHES = "INSERT INTO dispatches (id, task, slot, dispatched_at, ended_at, ended_by) VALUES";
const REPORTS = "INSERT INTO reports (dispatch, outcome, summary, reported_at) VALUES";

function populateBoard(board: TaskBoard): void {
  board.create({ title: "已核对的清单" });
  board.setStatus({ task: 1, status: "completed" });
  board.create({ title: "整理验收步骤", tier: "light" });
  board.create({ title: "运行搜索回归", tier: "core" });
  board.create({ title: "依赖清单与搜索", dependsOn: [1, 3] });
  board.create({ title: "核对最后一次回报", tier: "standard" });
  board.create({ title: "选择发布方式" });
  board.create({ title: "下载依赖" });
  board.create({ title: "手动标记失败" });
  const db = new DatabaseSync(board.path);
  try {
    db.exec(`BEGIN;
      UPDATE tasks SET status='dispatched' WHERE number=3;
      UPDATE tasks SET status='awaiting_acceptance' WHERE number=5;
      UPDATE tasks SET status='gated' WHERE number=6;
      UPDATE tasks SET status='failed' WHERE number IN (7,8);
      ${DISPATCHES}
        ('000000000001',5,'worker-02','2026-12-01T10:00:00Z','2026-12-01T10:01:00Z','report'),
        ('000000000002',5,'worker-01','2026-12-01T09:00:00Z','2026-12-01T09:01:00Z','report'),
        ('000000000003',7,'worker-02','2026-12-01T11:00:00Z','2026-12-01T11:01:00Z','report'),
        ('000000000004',3,'worker-01','2026-12-01T12:00:00Z',NULL,NULL);
      ${REPORTS} ('000000000001','failed','旧回报','2026-12-01T10:01:00Z');
      INSERT INTO gates VALUES (1,6,'怎样发布？','["分批发布","一次发布"]','2026-12-01T11:00:00Z',NULL,NULL);`);
    db.prepare(`${REPORTS} ('000000000002','succeeded',?,'2026-12-01T09:01:00Z')`).run(LONG_SUMMARY);
    db.exec(`${REPORTS} ('000000000003','failed','依赖下载超时','2026-12-01T11:01:00Z'); COMMIT`);
  } finally {
    db.close();
  }
}

async function expectBoardText(run: Run, text: string): Promise<string> {
  const shown = await run.driver.waitFor<string>(DRAWER_TEXT, (value) => value.includes(text));
  expect(shown).toContain(text);
  return shown;
}

async function selectBoardRow(run: Run, label: string): Promise<void> {
  const selector = `button.swdesk-row[aria-label^="${label} · "]`;
  expect(await run.driver.waitFor<boolean>(`return !!document.querySelector('${selector}')`, Boolean)).toBe(true);
  await run.driver.click(selector);
}

/** Opens the drawer on the board of the dispatcher at `label`, from a closed drawer or from another dispatcher's board. */
async function openBoard(run: Run, label: string): Promise<void> {
  const button = boardButton(label);
  expect(await run.driver.waitFor<string | null>(`return document.querySelector('${button}')?.getAttribute('aria-pressed') ?? null`, (pressed) => pressed !== null)).toBe("false");
  await run.driver.click(button);
  expect(await run.driver.waitFor<string | null>(`return document.querySelector('${button}')?.getAttribute('aria-pressed') ?? null`, (pressed) => pressed === "true")).toBe("true");
}

// Each scenario owns a home and a dispatcher roster; none inherits a board or a selection from another.
function boardScenario(name: string, check: (run: Run) => Promise<void>): void {
  describe(name, () => {
    let run: Run;
    beforeAll(async () => { run = await Run.start(SESSIONS); });
    afterAll(async () => { await run?.finish(); });
    it(name, () => check(run));
  });
}

// session-workspace-task-board::US-005/AC-01 and session-workspace-task-board::US-005/AC-05.
boardScenario("distinguishes a missing board and an unreadable board", async (run) => {
  const atlas = run.folder("atlas");
  const board = temporaryBoard(run, atlas, "atlas.dispatcher");
  await startDispatcher(run, atlas, "dispatcher");
  await openBoard(run, "atlas / dispatcher");
  expect(await expectBoardText(run, "还没有任务")).toContain("主会话建立的任务会按状态列在这里。");
  expect(await run.driver.execute(DRAWER_TEXT)).not.toContain("当前进度");
  expect(await run.driver.execute("return [...document.querySelectorAll('.swboard-view article, .swboard-view [role=progressbar], .swboard-view button')].filter(el => el.checkVisibility()).length")).toBe(0);
  expect(existsSync(board.path)).toBe(false);
  await run.driver.click(DRAWER_CLOSE);
  board.create({ title: "临时板" });
  const malformed = new DatabaseSync(board.path);
  try {
    malformed.exec(`UPDATE tasks SET status='dispatched';
      ${DISPATCHES} ('running',1,'worker-01','2026-12-01T12:00:00Z',NULL,NULL)`);
  } finally {
    malformed.close();
  }
  await openBoard(run, "atlas / dispatcher");
  expect(await expectBoardText(run, "无法读取任务板")).toContain("invalid task board records");
  await run.driver.click(DRAWER_CLOSE);
  writeFileSync(board.path, "broken SQLite database");
  await openBoard(run, "atlas / dispatcher");
  const error = await expectBoardText(run, "无法读取任务板");
  expect(await run.driver.execute("return document.querySelector('.swboard-view [aria-label=无法读取任务板]')?.textContent")).toContain("file is not a database");
  expect(error).toMatch(/无法读取任务板（[^（）]*file is not a database[^（）]*）。/i);
  expect(error).not.toMatch(/当前进度|还没有任务|待开工/);
  expect(await run.driver.execute("return [...document.querySelectorAll('.swboard-view article, .swboard-view [role=progressbar], .swboard-view button')].filter(el => el.checkVisibility()).length")).toBe(0);
  expect(readFileSync(board.path, "utf8")).toBe("broken SQLite database");
});

// session-workspace-task-board::US-005/AC-01, session-workspace-task-board::US-005/AC-02, session-workspace-task-board::US-005/AC-03,
// session-workspace-task-board::US-005/AC-04 and session-workspace-task-board::US-005/AC-06.
boardScenario("shows each card of the selected pool and keeps report controls read-only", async (run) => {
  const atlas = run.folder("atlas");
  const board = temporaryBoard(run, atlas, "atlas.dispatcher");
  populateBoard(board);
  // Exercise the producer's own inspection before presenting this sample to the independent reader.
  const initialListing = board.list();
  expect(initialListing).toContain("#8 手动标记失败");
  const original = readFileSync(board.path);
  await startDispatcher(run, atlas, "dispatcher");
  await openWorkers(run, atlas, "atlas.dispatcher", [["worker-01", "搜索回归"]]);
  await run.driver.resize(1200, 780);
  const workerLabel = "atlas / dispatcher / worker-01 · #3 运行搜索回归 · 工作中";
  expect(await run.driver.waitFor<string[]>(ROW_LABELS, labels => labels.includes(workerLabel))).toContain(workerLabel);
  await openBoard(run, "atlas / dispatcher");
  const main = await expectBoardText(run, "1/8 已完成，当前进度 12%");
  expect(main).toMatch(/atlas\s*\/\s*dispatcher/);
  // The dispatcher is idle, and its board has a gate without an answer (session-workspace::US-002/AC-13).
  expect(main).toContain("闸门 1");
  expect(await run.driver.execute("return document.querySelector('.swboard-view h2')?.textContent")).toBe("任务板");
  // The drawer covers the terminal area alone, with the selected session under it.
  expect(await run.driver.execute(`const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
    const drawer = document.querySelector('aside.swdesk-drawer'), under = document.querySelector('main .swdesk-terminal');
    return { covers: box(drawer).join() === box(document.querySelector('main')).join(), kept: !!under, inert: !!under?.closest('[inert]'),
      top: drawer.contains(document.elementFromPoint(...((r) => [r.left + r.width / 2, r.top + r.height / 2])(under.getBoundingClientRect()))) }`)).toEqual({ covers: true, kept: true, inert: true, top: true });
  expect(await run.driver.execute("return document.querySelector('.swdesk-row[aria-pressed=true]')?.ariaLabel")).toMatch(/^atlas \/ dispatcher ·/);
  const columns = `const columns = [...document.querySelectorAll('.swboard-view section')].filter(s => s.querySelector('article')?.closest('section') === s);`;
  const layout = await run.driver.execute<{ titles: string[]; cards: string[][]; widths: number[] }>(columns + `
    const headings = s => [...s.querySelectorAll('h3,h4,h5,h6,[role=heading]')].map(h=>h.textContent.replace(/\\s+/g,''));
    return {titles: columns.flatMap(headings), widths: columns.map(s=>s.getBoundingClientRect().width),
      cards: columns.map(s=>[...s.querySelectorAll('article')].map(c=>c.innerText.replace(/\\s+/g,'')))};`);
  expect(layout.titles).toEqual(["待开工2", "可开工1", "等待依赖1", "进行中1", "待验收1", "闸门1", "失败2", "已完成1"]);
  expect(Math.min(...layout.widths)).toBeGreaterThanOrEqual(216);
  expect(layout.cards).toEqual([
    ["#2轻档整理验收步骤", expect.stringMatching(/^#4依赖清单与搜索.*#3$/)],
    [expect.stringMatching(/^#3核心档运行搜索回归.*worker-01.*工作中$/)],
    [expect.stringContaining("#5标准档核对最后一次回报报告来自worker-01")],
    [expect.stringMatching(/^#6选择发布方式.*怎样发布？.*分批发布.*一次发布/)],
    ["#7下载依赖报告来自worker-02依赖下载超时", "#8手动标记失败"], ["#1已核对的清单"],
  ]);
  expect(layout.cards[0]![1]).not.toContain("#1");
  expect(await run.driver.execute("return [...document.querySelectorAll('article [title]')].filter(e=>e.textContent.trim()==='#3').map(e=>e.title).join(' ')")).toMatch(/运行搜索回归.*进行中/);
  expect(main).not.toContain("旧回报");
  expect(await run.driver.execute("return [...document.querySelectorAll('article ol li')].map(item=>item.innerText)")).toEqual(["分批发布", "一次发布"]);
  const headerGeometry = `const bounds = node => node.getBoundingClientRect();
    const title = bounds(document.querySelector('.swboard-view h2'));
    const bar = document.querySelector('.swboard-view [role=progressbar]');
    const progress = bounds(bar), state = bounds(document.querySelector('.swboard-view .swdesk-pill'));
    return { sameRow: progress.top < title.bottom && progress.bottom > title.top,
      below: progress.top >= title.bottom, stateBesideTitle: state.left > title.right && state.top < title.bottom,
      ordered: title.right <= progress.left && progress.right <= state.left,
      fill: bounds(bar.firstElementChild).width / progress.width, value: bar.getAttribute('aria-valuenow') };`;
  const wide = await run.driver.execute<{ fill: number }>(headerGeometry);
  expect(wide).toMatchObject({ sameRow: true, stateBesideTitle: true, ordered: true, value: "12" });
  expect(wide.fill).toBeCloseTo(0.125, 2);
  await run.driver.screenshot(join(OUTPUT, "us-005-board-1200.png"));
  await run.driver.resize(410, 780);
  expect(await run.driver.waitFor<{ below: boolean }>(headerGeometry, geometry => geometry.below)).toMatchObject({ below: true, stateBesideTitle: true });
  await run.driver.resize(600, 780);
  expect(await run.driver.waitFor<number>("return innerWidth", w => w === 600)).toBe(600);
  expect(await run.driver.execute("return getComputedStyle(document.querySelector('.swboard-view h2')).fontSize")).toBe("17px");
  await run.driver.screenshot(join(OUTPUT, "us-005-board-600.png"));
  for (const [index, name] of ["todo", "running", "acceptance", "gate", "failed", "completed"].entries()) {
    const visible = await run.driver.execute<boolean>(columns + `
      const col = columns[arguments[0]];
      col.scrollIntoView({block:'nearest',inline:'center',behavior:'instant'});
      return [...col.querySelectorAll('article')].every(card=>{const r=card.getBoundingClientRect();
        return card.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});`, index);
    expect(visible, name).toBe(true);
    await run.driver.screenshot(join(OUTPUT, `us-005-card-${name}.png`));
  }
  const report = `const card=[...document.querySelectorAll('.swboard-view article')].find(c=>c.textContent.includes('核对最后一次回报'));
    const button=card.querySelector('button');`;
  const toggle = '.swboard-view article button';
  expect(await run.driver.execute("return [...document.querySelectorAll('.swboard-view button, .swboard-view input, .swboard-view select, .swboard-view textarea, .swboard-view a[href]')].filter(e=>e.checkVisibility()).map(e=>e.innerText)")).toEqual(["展开全文"]);
  expect(await run.driver.execute(report + `const text=document.getElementById(button.getAttribute('aria-controls'));
    return Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight));`)).toBe(4);
  const before = await run.driver.execute<number>(report + "return card.offsetHeight");
  expect(await run.driver.execute(report + "return button.innerText")).toBe("展开全文");
  await run.driver.click(toggle);
  expect(await run.driver.execute(report + "return button.innerText")).toBe("收起");
  expect(await run.driver.execute(report + "return card.innerText")).toContain(LONG_SUMMARY);
  expect(await run.driver.execute(report + `const text=document.getElementById(button.getAttribute('aria-controls'));
    return text.clientHeight >= text.scrollHeight;`)).toBe(true);
  expect(await run.driver.execute<number>(report + "return card.offsetHeight")).toBeGreaterThan(before);
  expect(readFileSync(board.path)).toEqual(original);
  expect(board.list()).toBe(initialListing);
  await run.driver.click(toggle);
  expect(await run.driver.execute(report + "return [button.innerText,card.offsetHeight]")).toEqual(["展开全文", before]);
  expect(readFileSync(board.path)).toEqual(original);
  expect(board.list()).toBe(initialListing);
});

// session-workspace-task-board::US-005/AC-01 and session-workspace-task-board::US-005/AC-03.
boardScenario("reads the board each time the drawer opens or changes, also an offline dispatcher's, and a chosen row closes it", async (run) => {
  const folder = run.folder("atlas");
  const first = temporaryBoard(run, folder, "atlas.dispatcher");
  const second = temporaryBoard(run, folder, "atlas.dispatcher-qa");
  first.create({ title: "初次打开" });
  for (let number = 2; number <= 41; number++) {
    first.create({ title: `清单项目 ${number}` });
    if (number % 2 === 0) first.setStatus({ task: number, status: "completed" });
  }
  second.create({ title: "另一个主会话的任务" });
  second.setStatus({ task: 1, status: "completed" });
  await startDispatcher(run, folder, "dispatcher");
  await startDispatcher(run, folder, "dispatcher-qa");
  await openWorkers(run, folder, "atlas.dispatcher-qa", [["worker-01", "键盘验收"]]);
  await openBoard(run, "atlas / dispatcher");
  await expectBoardText(run, "初次打开");
  expect(await run.driver.execute("return [...document.querySelectorAll('.swboard-view section h4')].map(h=>h.innerText.trim())")).toEqual(["可开工 21", "等待依赖 0"]);
  const scroll = await run.driver.execute<{ ready: number[]; done: number[]; independent: boolean }>(`
    const columns = [...document.querySelectorAll('.swboard-view section')].filter(s=>s.querySelector('h3'));
    const cards = s => [...s.querySelectorAll('article')];
    const numbers = s => cards(s).map(c=>Number(c.innerText.match(/#(\\d+)/)[1]));
    const viewportTop = s => cards(s)[0].getBoundingClientRect().top - s.getBoundingClientRect().top;
    const ready = columns[0], done = columns[5], readyBefore = viewportTop(ready), doneBefore = viewportTop(done);
    cards(ready).at(-1).scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    return {ready:numbers(ready), done:numbers(done), independent:viewportTop(ready)<readyBefore && viewportTop(done)===doneBefore};`);
  expect(scroll.ready).toEqual(Array.from({ length: 21 }, (_, i) => 2*i + 1));
  expect(scroll.done).toEqual(Array.from({ length: 20 }, (_, i) => 2*i + 2));
  expect(scroll.independent).toBe(true);
  first.update({ task: 1, title: "再次打开可见" });
  const updated = readFileSync(first.path);
  run.tmuxCommand("kill-session", "-t", dispatcherSession(run, "atlas.dispatcher"));
  const snapshot = await expectBoardText(run, "已离线");
  expect(snapshot).toContain("初次打开");
  expect(snapshot).not.toContain("再次打开可见");
  // Closed and opened again, an offline dispatcher's row still has its button.
  await run.driver.click(DRAWER_CLOSE);
  expect(await run.driver.waitFor<boolean>("return !document.querySelector('aside.swdesk-drawer')", Boolean)).toBe(true);
  await openBoard(run, "atlas / dispatcher");
  expect(await expectBoardText(run, "再次打开可见")).toContain("已离线");
  await run.driver.screenshot(join(OUTPUT, "us-005-offline.png"));
  // Another dispatcher's button changes the board in place.
  await openBoard(run, "atlas / dispatcher-qa");
  const other = await expectBoardText(run, "另一个主会话的任务");
  expect(other).toMatch(/atlas\s*\/\s*dispatcher-qa/);
  expect(other).not.toContain("再次打开可见");
  const empty = await run.driver.execute<string[]>("return [...document.querySelectorAll('.swboard-view section')].filter(s=>s.querySelector('h3') && !s.querySelector('article')).map(s=>s.innerText.replace(/\\s+/g,''))");
  expect(empty).toEqual(["待开工0无", "进行中0无", "待验收0无", "闸门0无", "失败0无"]);
  // Choosing a row closes the drawer and shows that row's session.
  await selectBoardRow(run, "atlas / dispatcher-qa / worker-01");
  expect(await run.driver.waitFor<boolean>("return !document.querySelector('aside.swdesk-drawer')", Boolean)).toBe(true);
  const terminal = await run.driver.waitFor<string>("return document.querySelector('.xterm-rows')?.innerText ?? ''", text => text.includes("finished the keyboard acceptance"));
  expect(terminal).toContain("worker-01 of dispatcher-qa finished the keyboard acceptance");
  expect(readFileSync(first.path)).toEqual(updated);
});

/** Runs the page's clock `slower` times slower, so that a move lasts long enough for a sequence of screenshots. */
async function slowPageClock(run: Run, slower: number): Promise<void> {
  await run.driver.execute(
    "const real = Performance.prototype.now.bind(performance), from = real(); Object.defineProperty(performance, 'now', { configurable: true, value: () => from + (real() - from) / arguments[0] });",
    slower,
  );
}

async function realPageClock(run: Run): Promise<void> {
  await run.driver.execute("delete performance.now;");
}

/**
 * Takes the page's animation frames into the case's hand: until `releaseFrames` each comes by `window.__frames.next()` alone, 16 ms after the
 * last. The timer of a hidden window soon gives no more than one a second.
 */
async function holdFrames(run: Run): Promise<void> {
  await run.driver.execute(`
    const { requestAnimationFrame, cancelAnimationFrame } = window, waiting = new Map();
    let last = 0, now = performance.now();
    window.requestAnimationFrame = (callback) => { waiting.set((last += 1), callback); return last; };
    window.cancelAnimationFrame = (id) => void waiting.delete(id);
    window.__frames = {
      async next() {
        now += 16;
        for (const id of [...waiting.keys()]) {
          const callback = waiting.get(id);
          waiting.delete(id);
          callback?.(now);
          await null;
        }
      },
      release() {
        Object.assign(window, { requestAnimationFrame, cancelAnimationFrame });
        for (const callback of waiting.values()) requestAnimationFrame(callback);
      },
    };`);
}

async function releaseFrames(run: Run): Promise<void> {
  await run.driver.execute("window.__frames.release(); delete window.__frames;");
}

/** Whether the page finds from now on that the system asks for reduced motion; the Mac's own setting is left as it is. */
async function setReducedMotion(run: Run, asked: boolean): Promise<void> {
  await run.driver.execute(
    `const asked = arguments[0], real = (window.realMatchMedia ??= window.matchMedia.bind(window));
    window.matchMedia = (query) => asked && query.includes('prefers-reduced-motion') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} } : real(query);`,
    asked,
  );
}

/** Screenshots `us-005-<name>-<n>.png` every `everyMs`, until `settled` holds in the page or after 30 frames. */
async function frames(run: Run, name: string, settled: string, everyMs: number): Promise<number> {
  for (const old of readdirSync(OUTPUT).filter((file) => file.startsWith(`us-005-${name}-`))) rmSync(join(OUTPUT, old));
  let taken = 0;
  while (taken < 30 && !(await run.driver.execute<boolean>(settled))) {
    taken += 1;
    const next = Date.now() + everyMs;
    await run.driver.screenshot(join(OUTPUT, `us-005-${name}-${String(taken).padStart(2, "0")}.png`));
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, next - Date.now())));
  }
  return taken;
}

const COLUMN_OF = (number: number) => `return document.querySelector('.swboard-columns [data-task="${number}"]')?.closest('section')?.getAttribute('aria-label') ?? null`;
const COLUMN_COUNTS = "return Object.fromEntries([...document.querySelectorAll('.swboard-column')].map((c) => [c.getAttribute('aria-label'), c.querySelector('.swboard-count').textContent]))";
const COMPLETION = "return document.querySelector('.swboard-progress-text')?.textContent ?? null";
const MOVING = "return !!document.querySelector('.swboard-flyer, .swboard-energy, .swboard-flash')";
const SETTLED = "return !document.querySelector('.swboard-flyer, .swboard-energy, .swboard-flash')";
const FILL_SHARE = "const bar = document.querySelector('.swboard-bar'); return Math.round(100 * bar.querySelector('.swboard-fill').getBoundingClientRect().width / bar.clientWidth)";
/**
 * Records in `window.__completions` each completion text the board shows from now on, with whether a card was in flight,
 * and the fill's share of the bar at that moment; `window.__dots` counts the dots sent, and
 * `window.__sheen` the brightest the fill's light was.
 */
const RECORD_COMPLETIONS = `
  // A later recording ends this one: its observers and its watch stop counting.
  const id = (window.__recording = (window.__recording ?? 0) + 1);
  window.__completions = []; window.__dots = 0; window.__sheen = 0;
  const text = document.querySelector('.swboard-progress-text');
  let last = text.textContent;
  new MutationObserver(() => {
    if (window.__recording !== id || text.textContent === last) return;
    last = text.textContent;
    const bar = document.querySelector('.swboard-bar');
    window.__completions.push({ text: last, flying: !!document.querySelector('.swboard-flyer'),
      share: Math.round(100 * bar.querySelector('.swboard-fill').getBoundingClientRect().width / bar.clientWidth) });
  }).observe(text, { childList: true, subtree: true, characterData: true });
  new MutationObserver((records) => { if (window.__recording === id) for (const record of records) for (const node of record.addedNodes)
    if (node.nodeType === 1 && node.matches('.swboard-energy')) window.__dots += 1; }).observe(document.body, { childList: true, subtree: true });
  const watch = () => { if (window.__recording !== id) return; window.__sheen = Math.max(window.__sheen, Number(getComputedStyle(document.querySelector('.swboard-sheen')).opacity)); requestAnimationFrame(watch); };
  requestAnimationFrame(watch);`;
const SCROLLS ="const board = document.querySelector('.swboard-columns'); return [board.scrollLeft, board.scrollTop, ...[...board.querySelectorAll('.swboard-cards')].map((list) => list.scrollTop)]";

describe("the task board while the owner watches it", () => {
  let run: Run;
  beforeAll(async () => {
    run = await Run.start(SESSIONS);
    await run.driver.resize(1200, 780);
  });
  afterAll(async () => { await run?.finish(); });

  // session-workspace-task-board::US-005/AC-07, task-board::REQ-006/AC-01; docs/specs/task-board.md, "Board messages"
  it("moves the card of a task the plugin changes while the board is shown, and counts it where it lands", async () => {
    const atlas = run.folder("atlas");
    const board = liveBoard(run, atlas, "atlas.dispatcher");
    board.create({ title: "整理验收步骤", tier: "light" });
    board.create({ title: "运行搜索回归" });
    board.create({ title: "下载依赖" });
    await startDispatcher(run, atlas, "dispatcher");
    const socket = join(run.temporary, "claude-session-pool-board.sock");
    expect(run.tmuxCommand("show-environment", "-t", dispatcherSession(run, "atlas.dispatcher"), "CLAUDE_SESSION_POOL_BOARD_SOCKET").trim()).toBe(`CLAUDE_SESSION_POOL_BOARD_SOCKET=${socket}`);
    await openBoard(run, "atlas / dispatcher");
    await expectBoardText(run, "运行搜索回归");
    const scrolls = await run.driver.execute<number[]>(SCROLLS);
    await slowPageClock(run, 10);

    board.setStatus({ task: 2, status: "failed" });

    expect(await run.driver.waitFor<boolean>(MOVING, Boolean)).toBe(true);
    expect((await run.driver.execute<Record<string, string>>(COLUMN_COUNTS))).toMatchObject({ 待开工: "3", 失败: "0" });
    expect(await frames(run, "ac-07-move", SETTLED, 500)).toBeGreaterThan(2);
    await realPageClock(run);
    expect(await run.driver.waitFor<string | null>(COLUMN_OF(2), (column) => column === "失败")).toBe("失败");
    expect(await run.driver.waitFor<Record<string, string>>(COLUMN_COUNTS, (counts) => counts["失败"] === "1")).toMatchObject({ 待开工: "2", 失败: "1" });
    expect(await run.driver.execute<number[]>(SCROLLS)).toEqual(scrolls);
  });

  // session-workspace-task-board::US-005/AC-08
  it("sends the energy of a task accepted into 已完成 to the completion, which then grows, and drops it on a read", async () => {
    const beacon = run.folder("beacon");
    const board = liveBoard(run, beacon, "beacon.dispatcher");
    for (const title of ["已核对的清单", "核对最后一次回报", "选择发布方式", "下载依赖"]) board.create({ title });
    board.setStatus({ task: 1, status: "completed" });
    const db = new DatabaseSync(board.path);
    try {
      db.exec(`BEGIN;
        UPDATE tasks SET status='awaiting_acceptance' WHERE number IN (2, 3);
        ${DISPATCHES} ('000000000001',2,'worker-01','2026-12-01T09:00:00Z','2026-12-01T09:01:00Z','report'),
          ('000000000002',3,'worker-02','2026-12-01T09:00:00Z','2026-12-01T09:01:00Z','report');
        ${REPORTS} ('000000000001','succeeded','验收步骤已核对','2026-12-01T09:01:00Z'),
          ('000000000002','succeeded','发布方式已列出','2026-12-01T09:01:00Z');
        COMMIT`);
    } finally {
      db.close();
    }
    await startDispatcher(run, beacon, "dispatcher");
    await openBoard(run, "beacon / dispatcher");
    expect(await run.driver.waitFor<string | null>(COMPLETION, (text) => text === "1/4 已完成，当前进度 25%")).toBe("1/4 已完成，当前进度 25%");
    await slowPageClock(run, 10);

    board.setStatus({ task: 2, status: "completed" });

    expect(await run.driver.waitFor<boolean>("return !!document.querySelector('.swboard-energy')", Boolean)).toBe(true);
    expect(await run.driver.execute<string | null>(COMPLETION)).toBe("1/4 已完成，当前进度 25%");
    const share = FILL_SHARE;
    // Until the dot has been taken in and the fill has grown to its new length.
    expect(await frames(run, "ac-08-energy", `${SETTLED.replace("return ", "return (")}) && (() => { ${share} })() === 50`, 600)).toBeGreaterThan(2);
    expect(await run.driver.waitFor<string | null>(COMPLETION, (text) => text === "2/4 已完成，当前进度 50%")).toBe("2/4 已完成，当前进度 50%");
    expect(await run.driver.waitFor<number>(share, (value) => value === 50)).toBe(50);

    board.setStatus({ task: 3, status: "completed" });
    expect(await run.driver.waitFor<boolean>("return !!document.querySelector('.swboard-energy')", Boolean)).toBe(true);
    board.update({ task: 4, title: "下载全部依赖" });
    await expectBoardText(run, "下载全部依赖");
    expect(await run.driver.execute<boolean>(MOVING)).toBe(false);
    expect(await run.driver.execute<string | null>(COMPLETION)).toBe("3/4 已完成，当前进度 75%");
    await realPageClock(run);
  });

  // session-workspace-task-board::US-005/AC-08: several cards in one read, one of them leaving 已完成.
  it("sends a dot for each card a read lands in 已完成, and shrinks the fill when a card leaving it lands, with no dot", async () => {
    const beacon = run.folder("beacon");
    const board = liveBoard(run, beacon, "beacon.dispatcher-qa");
    for (const title of ["已核对的清单", "核对最后一次回报", "选择发布方式", "下载依赖", "整理截图"]) board.create({ title });
    board.setStatus({ task: 1, status: "completed" });
    const db = new DatabaseSync(board.path);
    try {
      db.exec(`BEGIN;
        UPDATE tasks SET status='awaiting_acceptance' WHERE number IN (2, 3);
        ${DISPATCHES} ('000000000003',2,'worker-01','2026-12-01T09:00:00Z','2026-12-01T09:01:00Z','report'),
          ('000000000004',3,'worker-02','2026-12-01T09:00:00Z','2026-12-01T09:01:00Z','report');
        ${REPORTS} ('000000000003','succeeded','清单已核对','2026-12-01T09:01:00Z'),
          ('000000000004','succeeded','发布方式已列出','2026-12-01T09:01:00Z');
        COMMIT`);
    } finally {
      db.close();
    }
    await startDispatcher(run, beacon, "dispatcher-qa");
    await openBoard(run, "beacon / dispatcher-qa");
    expect(await run.driver.waitFor<string | null>(COMPLETION, (text) => text === "1/5 已完成，当前进度 20%")).toBe("1/5 已完成，当前进度 20%");
    await run.driver.execute(RECORD_COMPLETIONS);
    await slowPageClock(run, 10);

    // While task 4's card flies, the board reads no more: the three changes after it come in one read once it lands.
    board.setStatus({ task: 4, status: "failed" });
    expect(await run.driver.waitFor<boolean>("return !!document.querySelector('.swboard-flyer')", Boolean)).toBe(true);
    board.setStatus({ task: 1, status: "failed" });
    board.setStatus({ task: 2, status: "completed" });
    board.setStatus({ task: 3, status: "completed" });
    await realPageClock(run);

    expect(await run.driver.waitFor<number>(FILL_SHARE, (value) => value === 40)).toBe(40);
    expect(await run.driver.waitFor<boolean>(SETTLED, Boolean)).toBe(true);
    const completions = await run.driver.execute<{ text: string; flying: boolean }[]>("return window.__completions");
    // Nothing changed while the cards flew; the fill shrank as they landed, then grew by each dot that arrived (the
    // two dots leave together, so they may arrive in one frame).
    expect(completions.every(({ flying }) => !flying)).toBe(true);
    expect(completions[0]?.text).toBe("0/5 已完成，当前进度 0%");
    expect(completions.at(-1)?.text).toBe("2/5 已完成，当前进度 40%");
    expect(await run.driver.execute<number>("return window.__dots")).toBe(2);
    expect([await run.driver.execute<string | null>(COLUMN_OF(1)), await run.driver.execute<string | null>(COLUMN_OF(2)), await run.driver.execute<string | null>(COLUMN_OF(3))]).toEqual(["失败", "已完成", "已完成"]);
  });

  // session-workspace-task-board::US-005/AC-09
  it("under reduced motion puts every card in its new place at once, with the counts and the completion, and no dot", async () => {
    const atlas = run.folder("atlas");
    const board = liveBoard(run, atlas, "atlas.dispatcher-qa");
    for (const title of ["键盘验收", "收尾检查", "补充截图"]) board.create({ title });
    await startDispatcher(run, atlas, "dispatcher-qa");
    await openBoard(run, "atlas / dispatcher-qa");
    expect(await run.driver.waitFor<string | null>(COMPLETION, (text) => text === "0/3 已完成，当前进度 0%")).toBe("0/3 已完成，当前进度 0%");
    // A completion with motion first, so that what follows starts from a fill that last grew with its light.
    board.setStatus({ task: 3, status: "completed" });
    expect(await run.driver.waitFor<number>(FILL_SHARE, (value) => value === 33)).toBe(33);
    expect(await run.driver.waitFor<boolean>(SETTLED, Boolean)).toBe(true);
    // The fill's length rounds to its new share before the light has quite faded: the recording starts once it has.
    const sheen = "return getComputedStyle(document.querySelector('.swboard-sheen')).opacity";
    expect(await run.driver.waitFor<string>(sheen, (opacity) => opacity === "0")).toBe("0");
    await run.driver.execute(RECORD_COMPLETIONS);
    await setReducedMotion(run, true);
    await run.driver.execute(`
      window.__motionSeen = [];
      new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes)
        if (node.nodeType === 1 && node.matches('.swboard-flyer, .swboard-energy, .swboard-flash, .swboard-closing, .swboard-opening')) window.__motionSeen.push(node.className); })
        .observe(document.body, { childList: true, subtree: true });`);

    board.setStatus({ task: 1, status: "completed" });
    board.setStatus({ task: 2, status: "failed" });

    expect(await run.driver.waitFor<string | null>(COMPLETION, (text) => text === "2/3 已完成，当前进度 66%")).toBe("2/3 已完成，当前进度 66%");
    expect(await run.driver.waitFor<Record<string, string>>(COLUMN_COUNTS, (counts) => counts["失败"] === "1")).toMatchObject({ 待开工: "0", 失败: "1", 已完成: "2" });
    expect([await run.driver.execute<string | null>(COLUMN_OF(1)), await run.driver.execute<string | null>(COLUMN_OF(2))]).toEqual(["已完成", "失败"]);
    await run.driver.screenshot(join(OUTPUT, "us-005-ac-09-reduced-motion.png"));
    expect(await run.driver.execute<string[]>("return window.__motionSeen")).toEqual([]);
    // The fill had its new length as the completion changed, and its light never showed.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await run.driver.execute<{ text: string; share: number }[]>("return window.__completions")).toEqual([{ text: "2/3 已完成，当前进度 66%", flying: false, share: 67 }]);
    expect(await run.driver.execute<number>("return window.__sheen")).toBe(0);
  });
});

/** Each file under `folder`, by its path within it, with its content. */
function filesUnder(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((path) => statSync(join(folder, path)).isFile())
      .sort()
      .map((path) => [path, readFileSync(join(folder, path)).toString("base64")]),
  );
}

describe("the app started a second time while it runs", () => {
  let run: Run;
  beforeAll(async () => {
    run = await Run.start(SESSIONS);
    await run.driver.resize(1200, 780);
  });
  afterAll(async () => { await run?.finish(); });

  // docs/specs/session-workspace.md, the failure-mode row "The owner starts the app while it is running". The run's
  // checks at its end include the second start: it must never have come to the front.
  it("ends the second start, which changes nothing, and the running app goes on hearing its boards", async () => {
    const atlas = run.folder("atlas");
    const board = liveBoard(run, atlas, "atlas.dispatcher");
    board.create({ title: "整理验收步骤" });
    board.create({ title: "运行搜索回归" });
    await startDispatcher(run, atlas, "dispatcher");
    await openBoard(run, "atlas / dispatcher");
    await expectBoardText(run, "运行搜索回归");
    const state = join(run.home, ".claude-session-pool");
    const socket = join(run.temporary, "claude-session-pool-board.sock");
    const files = filesUnder(state);
    const { ino, ctimeMs } = statSync(socket);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["workspace.json", expect.stringMatching(/^group-boards\//)]));

    expect(await run.startAgain()).toEqual({ code: 0, signal: null });

    expect(await run.driver.execute<boolean>("return document.querySelector('.swdesk-app') !== null")).toBe(true);
    expect(run.appLog()).toContain("A second start of the app ended; this one goes on.");
    expect(filesUnder(state)).toEqual(files);
    expect(statSync(socket)).toMatchObject({ ino, ctimeMs });
    board.setStatus({ task: 1, status: "failed" });
    expect(await run.driver.waitFor<string | null>(COLUMN_OF(1), (column) => column === "失败")).toBe("失败");
  });
});

describe("the app when another app answers on its board socket", () => {
  let run: Run;
  beforeAll(async () => {
    run = await Run.start(SESSIONS, { boardSocketAnswered: true });
    await run.driver.resize(1200, 780);
  });
  afterAll(async () => { await run?.finish(); });

  // docs/specs/session-workspace-task-board.md, "The board socket" and the failure-mode row "The app cannot listen on the board socket"
  it("leaves the other app's socket as it is, runs without board messages, and reads a board when it starts to show it", async () => {
    const socket = join(run.temporary, "claude-session-pool-board.sock");
    const { ino } = statSync(socket);
    const atlas = run.folder("atlas");
    const board = liveBoard(run, atlas, "atlas.dispatcher");
    board.create({ title: "整理验收步骤" });
    await startDispatcher(run, atlas, "dispatcher");
    board.setStatus({ task: 1, status: "failed" });

    await openBoard(run, "atlas / dispatcher");

    expect(await run.driver.waitFor<string | null>(COLUMN_OF(1), (column) => column === "失败")).toBe("失败");
    // The sidebar and the open drawer go on showing what that read found, over the window's next refreshes too, until
    // the drawer starts to show the board again.
    const dispatcherRow = "return document.querySelector('button.swdesk-row').getAttribute('aria-label')";
    expect(await run.driver.execute<string>(dispatcherRow)).toBe("atlas / dispatcher · atlas · 空闲");
    board.putGate({ task: 1, question: "重跑还是放弃？" });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect([await run.driver.execute<string>(dispatcherRow), await run.driver.execute<string | null>(COLUMN_OF(1))]).toEqual(["atlas / dispatcher · atlas · 空闲", "失败"]);
    await run.driver.click(DRAWER_CLOSE);
    await openBoard(run, "atlas / dispatcher");
    expect(await run.driver.waitFor<string>(dispatcherRow, (label) => label.endsWith("闸门 1"))).toBe("atlas / dispatcher · atlas · 闸门 1");
    expect(await run.driver.waitFor<string | null>(COLUMN_OF(1), (column) => column === "闸门")).toBe("闸门");
    expect(run.appLog()).toContain(`The board socket ${socket} was not opened: another app answers on it`);
    expect(statSync(socket).ino).toBe(ino);
    // The app's own look, then the messages of the two changes, all reached the other app's socket.
    expect(run.answered.connections).toBeGreaterThanOrEqual(3);
    expect(await run.driver.execute<string>("return document.body.innerText")).not.toMatch(/socket|套接字|实时/i);
  });
});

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

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02, session-workspace::US-002/AC-18 and
  // session-workspace::REQ-002/AC-02.
  it("lists each dispatcher the app started with the workers its pool opened, their states and, while they work or wait, their task names", async () => {
    await showAt(1200);
    const expected = [
      "atlas / dispatcher · atlas · 空闲",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 发布说明 · 等你处理",
      "atlas / dispatcher-qa · atlas · 空闲",
      "atlas / dispatcher-qa / worker-01 · 空闲",
      "beacon / dispatcher · beacon · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    expect(await run.driver.execute<string | null>(ONLINE)).toBe("6 在线");
    // The app's own start shows the dispatcher it started in the terminal without the window selecting it: the
    // screenshots show a session selected in the window, with its own terminal.
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher-qa · "]');
    const selected = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => shown.name === "dispatcher-qa" && (shown.terminal ?? "").includes("atlas.dispatcher-qa is waiting for the next task"),
    );
    expect(selected).toMatchObject({ kicker: "atlas /", name: "dispatcher-qa" });
    expect(selected.terminal).toContain("atlas.dispatcher-qa is waiting for the next task");
    await run.driver.screenshot(join(OUTPUT, "us-002-sidebar-1200.png"));
    // session-workspace::US-002/AC-17
    const layout =
      "const box = (of) => document.querySelector(of).getBoundingClientRect(); return { sidebar: box('.swdesk-nav').width, area: box('main').left, meets: [...document.querySelectorAll('.swdesk-top button, .swdesk-strip button, .swdesk-boardbtn, .swdesk-foot button')].filter((button) => { const { left, top, width, height } = button.getBoundingClientRect(); return !button.contains(document.elementFromPoint(left + width / 2, top + height / 2)); }).map((button) => button.getAttribute('aria-label') ?? button.textContent) }";
    expect(await run.driver.execute(SET_SIDEBAR, [])).toBe(324);
    expect(await run.driver.execute(layout)).toEqual({ sidebar: 324, area: 324, meets: [] });
    for (const [width, sidebar] of [[760, 260], [400, 166]] as const) {
      await showAt(width);
      expect(await run.driver.execute(layout)).toEqual({ sidebar, area: sidebar, meets: [] });
      await run.driver.screenshot(join(OUTPUT, `us-002-sidebar-${width}.png`));
    }

    await showAt(1200);
    await run.driver.click('button.swdesk-row[aria-label^="beacon / dispatcher · "]');
    await run.driver.click(".swdesk-project:last-of-type .swdesk-projecttoggle");
    // The terminal takes a moment to follow the window and the selection: the screenshot waits for beacon's own screen.
    const collapsed = await run.driver.waitFor<{ open: boolean[]; selected: string | null; kicker: string | null; terminal: string | null }>(
      "return { open: [...document.querySelectorAll('.swdesk-project')].map((project) => project.dataset.open === 'true'), selected: document.querySelector('.swdesk-head h2')?.textContent ?? null, kicker: document.querySelector('.swdesk-kicker')?.textContent ?? null, terminal: document.querySelector('.xterm-rows')?.innerText ?? null }",
      (state) => state.open[1] === false && (state.terminal ?? "").includes("beacon.dispatcher is waiting for the next task"),
    );
    expect(collapsed).toMatchObject({ open: [true, false], selected: "dispatcher", kicker: "beacon /" });
    expect(collapsed.terminal).toContain("beacon.dispatcher is waiting for the next task");
    await run.driver.screenshot(join(OUTPUT, "us-002-sidebar-collapsed.png"));
    // Expanded again, as the cases below select the session in it.
    await run.driver.click(".swdesk-project:last-of-type .swdesk-projecttoggle");
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === expected.length)).toEqual(expected);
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

  // session-workspace::US-002/AC-03: the terminal after the window narrows to 410 px and widens to 1200 px again, with
  // atlas's dispatcher-qa selected first and then the same session throughout, beacon's dispatcher selected while the
  // window is narrow, or beacon's dispatcher selected once it is wide again. Each screen's line is longer than the
  // terminal is wide at 410 px and shorter than at 1200 px.
  it.each([
    { order: "same", narrow: "atlas.dispatcher-qa", wide: "atlas.dispatcher-qa" },
    { order: "selected-narrow", narrow: "beacon.dispatcher", wide: "beacon.dispatcher" },
    { order: "selected-wide", narrow: "atlas.dispatcher-qa", wide: "beacon.dispatcher" },
  ])("shows the selected session's screen as its tmux pane holds it after the window narrows and widens ($order)", async ({ order, narrow, wide }) => {
    const select = async (session: string) => {
      const label = `${session.replace(".", " / ")} · `;
      await run.driver.waitFor<(string | null)[]>(ROW_LABELS, (labels) => labels.some((shown) => shown?.startsWith(label)));
      await run.driver.click(`button.swdesk-row[aria-label^="${label}"]`);
    };
    await showAt(1200);
    await select("atlas.dispatcher-qa");
    await showAt(410);
    if (narrow !== "atlas.dispatcher-qa") await select(narrow);
    const atNarrow = await terminalAndPane(run, dispatcherSession(run, narrow), SESSIONS[narrow]!.screen, false);
    expect(atNarrow.terminal).toBe(atNarrow.pane);
    expect(atNarrow.width).toBeLessThan(SESSIONS[narrow]!.screen.length);
    await run.driver.screenshot(join(OUTPUT, `us-002-resize-${order}-410.png`));

    await showAt(1200);
    if (wide !== narrow) await select(wide);
    const atWide = await terminalAndPane(run, dispatcherSession(run, wide), SESSIONS[wide]!.screen, true);
    expect(atWide.terminal).toBe(atWide.pane);
    expect(atWide.width).toBeGreaterThan(SESSIONS[wide]!.screen.length);
    await run.driver.screenshot(join(OUTPUT, `us-002-resize-${order}-1200.png`));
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
  const panes = () => run.tmuxCommand("list-panes", "-a", ...NOT_KEEPER, "-F", "#{session_id} #{pane_id} #{pane_pid}").trim().split("\n").sort();

  it("keeps its sessions running when the app closes, and shows them again and starts none when it opens", async () => {
    // Once each session is listed with its state, Claude Code runs in each.
    await run.driver.resize(1200, 780);
    const listed = [
      "atlas / dispatcher · atlas · 空闲",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 空闲",
      "beacon / dispatcher · beacon · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(listed))).toEqual(listed);
    const before = panes();
    const started = run.sessionsStarted();
    expect(before).toHaveLength(4);
    expect(started).toHaveLength(4);
    // session-workspace::US-002/AC-19
    expect(await run.driver.execute(SET_SIDEBAR, ["ArrowLeft", "ArrowLeft"])).toBe(304);

    await run.closeApp();
    const closed = panes();
    expect(closed).toEqual(before);

    // A worker ends while the app is closed; its slot stays in its dispatcher's roster.
    run.tmuxCommand("kill-session", "-t", workers["worker-02"]!);
    const running = before.filter((pane) => !pane.startsWith(`${workers["worker-02"]} `));
    expect(running).toHaveLength(3);

    await run.openApp();
    await run.driver.resize(1200, 780);
    // session-workspace::US-002/AC-19
    const sidebar = "return document.querySelector('.swdesk-nav')?.getBoundingClientRect().width ?? null";
    expect(await run.driver.waitFor<number | null>(sidebar, (width) => width === 304)).toBe(304);
    expect(await run.driver.execute(SET_SIDEBAR, [])).toBe(324);
    // worker-02's slot is listed offline (session-workspace::US-003/AC-08).
    const expected = [
      "atlas / dispatcher · atlas · 空闲",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 已离线",
      "beacon / dispatcher · beacon · 空闲",
    ];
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
        "# tmux list-panes -a -f '#{==:#{@sw-keeper},}' -F '#{session_id} #{pane_id} #{pane_pid}', sorted (the keeper's session left out)",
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

  // session-workspace::US-003/AC-01, session-workspace::US-003/AC-08: the failure-mode row "The UI returns, but only some
  // original processes still run", with the dispatcher ended and a worker of its running.
  it("lists a dispatcher that ended offline with its running worker, which can be selected and typed into, and starts nothing", async () => {
    const started = run.sessionsStarted();
    run.tmuxCommand("kill-session", "-t", dispatcherSession(run, "atlas.dispatcher"));

    const expected = [
      "atlas / dispatcher · atlas · 已离线",
      "atlas / dispatcher / worker-01 · 搜索回归 · 工作中",
      "atlas / dispatcher / worker-02 · 已离线",
      "beacon / dispatcher · beacon · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]');
    const worker = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => shown.name === "worker-01" && (shown.terminal ?? "").includes("worker-01 of dispatcher is running the search regression"),
    );
    expect(worker).toMatchObject({ kicker: "atlas / dispatcher /", name: "worker-01" });
    await typeInTerminal(run, "typed to worker-01");
    const pane = () => run.tmuxCommand("capture-pane", "-p", "-t", workers["worker-01"]!);
    expect(await waitUntil(() => pane().includes("typed to worker-01"))).toBe(true);
    await run.driver.screenshot(join(OUTPUT, "us-003-dispatcher-ended.png"));
    expect(run.sessionsStarted()).toEqual(started);
  });
});

/** Writes the look record of the pool of `dispatcher`, as the plugin's mod in it would have written it. */
function writeLookRecord(run: Run, folder: string, dispatcher: string, slots: [string, string, boolean][]): void {
  const states = join(run.home, ".claude-session-pool", "group-states");
  mkdirSync(states, { recursive: true });
  const entries = slots.map(([name, sessionId, worked]) => ({ name, sessionId, state: "idle", seenAt: "2026-12-05T08:00:00.000Z", worked }));
  writeFileSync(join(states, `${groupKey(folder, dispatcher)}.json`), JSON.stringify({ version: 1, directory: folder, dispatcher, slots: entries }));
}

/** The restore buttons of the sidebar, each with whether it is disabled, and whether anything is shown as a notice. */
const RESTORES =
  "return { buttons: [...document.querySelectorAll('.swdesk-restorebtn')].map((button) => [button.getAttribute('aria-label'), button.disabled]), notice: document.querySelector('[role=status]') !== null }";
/** The first button of an offline selection's view, with whether it is disabled; null while it has none. */
const VIEW_BUTTON = "const button = document.querySelector('.swdesk-offline button'); return button ? [button.textContent, button.disabled] : null";
/** The label and reason an offline selection shows in place of its terminal. */
const REASON = "return document.querySelector('.swdesk-offline')?.innerText ?? null";

// session-workspace::US-003/AC-02 to AC-07, AC-09 to AC-11, session-workspace::US-002/AC-05,
// session-workspace::REQ-001/AC-03 and session-workspace::CON-002.
describe("the session workspace after a host restart", () => {
  /** The conversation atlas's dispatcher goes to while the app is closed, and the one atlas's standalone session does. */
  const DISPATCHER = "5848f792-6091-4f71-b52f-898b2cf6064e";
  const NOTES = "9a1f3c2e-5b7d-4e08-a6c4-1d2e3f405162";
  const WORKER_01 = "0b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21";
  const WORKER_02 = "2b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c22";
  const WORKER_03 = "3b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c23";
  const OTHER_WORKER = "4b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c24";
  const SCREENS: Record<string, SessionScript> = {
    "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
    "atlas.dispatcher.worker-01": { status: "idle", screen: "worker-01 of dispatcher finished the search regression" },
    "atlas.dispatcher.worker-02": { status: "idle", screen: "worker-02 of dispatcher has nothing to do" },
    "atlas.dispatcher.worker-03": { status: "idle", screen: "worker-03 of dispatcher wrote the release notes" },
    "atlas-2.dispatcher": { status: "idle", screen: "atlas-2.dispatcher is waiting for the next task" },
    "atlas-2.dispatcher.worker-01": { status: "idle", screen: "worker-01 of atlas-2 finished the keyboard acceptance" },
    "atlas.notes": { status: "idle", screen: "atlas.notes is a plain conversation" },
  };
  let run: Run;
  let atlas: string;
  let terminalPool: { path: string; text: string };
  let startedBefore: string[];

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    atlas = run.folder("atlas");
    // A second folder named atlas: its project is numbered atlas-2 (session-workspace::REQ-001/AC-03).
    const other = run.folder("play/atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await startDispatcher(run, other, "dispatcher");
    await openWorkers(run, atlas, "atlas.dispatcher", [
      ["worker-01", "搜索回归"],
      ["worker-02", "整理文档"],
      ["worker-03", "发布说明"],
    ]);
    await openWorkers(run, other, "atlas-2.dispatcher", [["worker-01", "键盘验收"]]);
    // A standalone session of atlas, which a restore brings back on its own.
    await run.driver.execute(
      "return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'notes', cols: 100, rows: 30 })",
      atlas,
    );
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 7);
    // What the plugin's mods and Claude Code wrote while the sessions ran: worker-02's conversation had no work, and the
    // transcripts of worker-03 and atlas-2's dispatcher are gone by the time the app opens again.
    await converse(run, atlas, "atlas.dispatcher", "看一下任务");
    const lost = await converse(run, other, "atlas-2.dispatcher", "启动 1 个 worker");
    await converse(run, atlas, "atlas.notes", "先试一句");
    writeTranscript(run, atlas, WORKER_01, "atlas.dispatcher.worker-01", "跑搜索回归");
    writeTranscript(run, atlas, WORKER_02, "atlas.dispatcher.worker-02", "看一下");
    writeTranscript(run, other, OTHER_WORKER, "atlas-2.dispatcher.worker-01", "键盘验收");
    writeLookRecord(run, atlas, "atlas.dispatcher", [
      ["worker-01", WORKER_01, true],
      ["worker-02", WORKER_02, false],
      ["worker-03", WORKER_03, true],
    ]);
    writeLookRecord(run, other, "atlas-2.dispatcher", [["worker-01", OTHER_WORKER, true]]);
    // A Terminal.app pool of the same folder, which nothing may touch (session-workspace::CON-002).
    const path = join(run.home, ".claude-session-pool", "pools", `${poolKey(atlas)}.json`);
    mkdirSync(join(run.home, ".claude-session-pool", "pools"), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ version: 1, directory: atlas, slots: [{ name: "w1", origin: "opened", pid: 4711 }] })}\n`);
    terminalPool = { path, text: readFileSync(path, "utf8") };
    startedBefore = run.sessionsStarted();
    await run.closeApp();
    // While the app is closed, `/resume` in atlas's dispatcher, and atlas's standalone session is moved to the background,
    // which the keeper sees at its next look.
    writeTranscript(run, atlas, DISPATCHER, null, "启动 3 个 worker");
    run.goTo("atlas.dispatcher", DISPATCHER);
    writeTranscript(run, atlas, NOTES, "atlas.notes", "记要点");
    run.moveToBackground("atlas.notes", NOTES);
    const isNoted = () => notedConversation(run, atlas, "atlas.dispatcher") === DISPATCHER && notedConversation(run, atlas, "atlas.notes") === NOTES;
    expect(await waitUntil(isNoted, LOOK_INTERVAL_MS + 15_000)).toBe(true);
    rmSync(transcriptPath(run, other, lost));
    // The Mac restarts: every session ends with the app's tmux server.
    run.tmuxCommand("kill-server");
    await run.openApp();
    await run.driver.resize(1200, 780);
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("lists every saved session offline with its reason before any starts, and offers the restore of each project, pool and standalone session it would bring back", async () => {
    const expected = [
      "atlas / dispatcher · 启动 3 个 worker · 已离线",
      "atlas / dispatcher / worker-01 · 已离线",
      "atlas / dispatcher / worker-02 · 已离线",
      "atlas / dispatcher / worker-03 · 已离线",
      "atlas / notes · 记要点 · 已离线",
      "atlas-2 / dispatcher · atlas · 已离线",
      "atlas-2 / dispatcher / worker-01 · 已离线",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    expect(await run.driver.execute<string | null>(ONLINE)).toBe("0 在线");
    // atlas-2 has nothing a restore would bring back: its dispatcher's conversation has no transcript any more.
    const restores = await run.driver.waitFor<{ buttons: [string, boolean][]; notice: boolean }>(RESTORES, (shown) => shown.buttons.length > 0);
    expect(restores).toEqual({
      buttons: [
        ["恢复项目 · atlas", false],
        ["恢复会话池 · atlas / dispatcher", false],
        ["恢复会话 · atlas / notes", false],
      ],
      notice: false,
    });
    const reasons: string[] = [];
    for (const row of expected) {
      await run.driver.click(`button.swdesk-row[aria-label="${row}"]`);
      const path = row.split(" · ")[0]!.split(" / ");
      const name = path.pop();
      await run.driver.waitFor<{ kicker: string | null; name: string | null }>(DETAIL, (shown) => shown.kicker === `${path.join(" / ")} /` && shown.name === name);
      reasons.push(`${row.split(" · ")[0]}: ${await run.driver.execute<string | null>(REASON)}`);
    }
    expect(reasons).toEqual([
      "atlas / dispatcher: 已离线\n进程已结束，可恢复上次对话。\n恢复会话池\n移除",
      "atlas / dispatcher / worker-01: 已离线\n进程已结束，可恢复上次对话。\n恢复会话池",
      "atlas / dispatcher / worker-02: 已离线\n没有需要恢复的对话，工位保留。\n恢复会话池",
      "atlas / dispatcher / worker-03: 已离线\n找不到原对话记录，无法恢复。\n恢复会话池",
      "atlas / notes: 已离线\n进程已结束，可恢复上次对话。\n恢复会话\n移除",
      "atlas-2 / dispatcher: 已离线\n找不到原对话记录，无法恢复。\n移除",
      "atlas-2 / dispatcher / worker-01: 已离线\n主会话未能恢复，这个 worker 暂不恢复。",
    ]);
    await run.driver.click(`button.swdesk-row[aria-label="${expected[0]}"]`);
    await run.driver.screenshot(join(OUTPUT, "us-003-restart-1200.png"));
    await run.driver.resize(720, 780);
    await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === 720);
    await run.driver.screenshot(join(OUTPUT, "us-003-restart-720.png"));
    await run.driver.resize(1200, 780);
    // Nothing was started but the keeper (session-workspace-idle-stop::REQ-004/AC-01).
    expect(run.sessionsStarted()).toEqual(startedBefore);
    expect(run.keeperOptions()).toEqual([expect.stringMatching(KEEPER_IDENTITY)]);
  });

  it("restores a pool, its dispatcher before its workers, while a standalone session's restore waits, then that session, resuming their own conversations and sending them nothing, and labels those left offline", async () => {
    // Selected while offline, and not the first dispatcher, to which the window would fall back.
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]');
    await run.driver.click('.swdesk-offline button');
    await run.driver.click('button[aria-label="恢复会话 · atlas / notes"]');

    // The pool's restore runs and the standalone session's waits (session-workspace::US-003/AC-11).
    const queued = await run.driver.waitFor<{ buttons: [string, boolean][]; notice: boolean }>(RESTORES, (shown) => shown.buttons.length === 2);
    expect(queued.buttons).toEqual([
      ["正在恢复 · atlas / dispatcher", true],
      ["取消等待 · atlas / notes", false],
    ]);
    expect(await run.driver.execute(VIEW_BUTTON)).toEqual(["正在恢复…", true]);
    expect(await run.driver.execute<string[]>(ROW_LABELS)).toContain("atlas / notes · 记要点 · 等待恢复");
    await run.driver.screenshot(join(OUTPUT, "us-003-restoring.png"));

    // The pool's workers hold no task and share a line, the idle one first (session-workspace::US-002/AC-12). atlas-2 is
    // covered by neither restore.
    const expected = [
      "atlas / dispatcher · 启动 3 个 worker · 空闲",
      "atlas / dispatcher / worker-01 · 空闲",
      "atlas / dispatcher / worker-02 · 已跳过",
      "atlas / dispatcher / worker-03 · 恢复失败",
      "atlas / notes · 记要点 · 空闲",
      "atlas-2 / dispatcher · atlas · 已离线",
      "atlas-2 / dispatcher / worker-01 · 已离线",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected), 90_000)).toEqual(expected);
    expect(await run.driver.waitFor<{ buttons: [string, boolean][]; notice: boolean }>(RESTORES, (shown) => shown.buttons.length === 0)).toEqual({ buttons: [], notice: false });
    // The worker selected while offline is still selected, now with its terminal (session-workspace::US-002/AC-05).
    const shown = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(DETAIL, (detail) => detail.terminal !== null);
    expect([shown.kicker, shown.name]).toEqual(["atlas / dispatcher /", "worker-01"]);
    await run.driver.screenshot(join(OUTPUT, "us-002-selection-kept.png"));
    expect(run.sessionsResumed()).toEqual([`atlas.dispatcher ${DISPATCHER}`, `atlas.dispatcher.worker-01 ${WORKER_01}`, `atlas.notes ${NOTES}`]);
    // Each restored session shows its own screen alone: nothing was typed into it (session-workspace::US-003/AC-06).
    const restored = run
      .tmuxCommand("list-sessions", ...NOT_KEEPER, "-F", "#{session_id}\t#{@sw-project}.#{@sw-dispatcher}#{@sw-session}#{@sw-worker-of}#{?@sw-slot,.,}#{@sw-slot}")
      .trim()
      .split("\n")
      .map((line) => line.split("\t") as [string, string]);
    expect(restored.map(([, name]) => name).sort()).toEqual([".atlas.dispatcher.worker-01", "atlas.dispatcher", "atlas.notes"]);
    for (const [id, name] of restored) {
      const screen = SCREENS[name.replace(/^\./, "")]!.screen;
      expect(run.tmuxCommand("capture-pane", "-p", "-t", id).trim()).toBe(screen);
    }
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-03 · "]');
    await run.driver.screenshot(join(OUTPUT, "us-003-restored.png"));
    expect(readFileSync(terminalPool.path, "utf8")).toBe(terminalPool.text);
  });
});

// session-workspace-idle-stop::US-002/AC-01, AC-02, US-005/AC-01, AC-02, US-001/AC-05 and REQ-002/AC-01: the wiring
// from the keeper's marks to the sidebar and the offline views, and from 启动 to the session it brings back alone. The
// marks are written by hand, as the keeper writes them; the rules of each are covered by desktop/tests/ and
// desktop/src-tauri/tests/.
describe("the session workspace's hibernated sessions", () => {
  const WORKER_01 = "6b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21";
  const WORKER_02 = "7b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c22";
  const SCREENS: Record<string, SessionScript> = {
    "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
    "atlas.dispatcher.worker-01": { status: "idle", screen: "worker-01 of dispatcher finished the search regression" },
    "atlas.dispatcher.worker-02": { status: "idle", screen: "worker-02 of dispatcher wrote the release notes" },
    "atlas.notes": { status: "idle", screen: "atlas.notes is a plain conversation" },
  };
  let run: Run;
  let atlas: string;
  let dispatcher: string;
  let notes: string;
  let marks: string;
  let startedBefore: string[];

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await openWorkers(run, atlas, "atlas.dispatcher", [
      ["worker-01", "搜索回归"],
      ["worker-02", "发布说明"],
    ]);
    await run.driver.execute(
      "return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'notes', cols: 100, rows: 30 })",
      atlas,
    );
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 4);
    dispatcher = await converse(run, atlas, "atlas.dispatcher", "启动 2 个 worker");
    notes = await converse(run, atlas, "atlas.notes", "记要点");
    writeTranscript(run, atlas, WORKER_01, "atlas.dispatcher.worker-01", "跑搜索回归");
    writeTranscript(run, atlas, WORKER_02, "atlas.dispatcher.worker-02", "写发布说明");
    writeLookRecord(run, atlas, "atlas.dispatcher", [
      ["worker-01", WORKER_01, true],
      ["worker-02", WORKER_02, true],
    ]);
    // The keeper hibernated the dispatcher, its worker-01 and the standalone session, and worker-02 ended otherwise: the
    // app closes and the run's tmux server ends, and the marks are written as the keeper writes them.
    await run.closeApp();
    run.tmuxCommand("kill-server");
    const root = join(run.home, ".claude-session-pool");
    const folder = realpathSync(atlas);
    const mark = (name: string, afterHours: number) =>
      writeHibernationMark(root, { name, folder, hibernatedAt: "2026-12-13T11:00:00.000Z", afterHours });
    mark("atlas.dispatcher", 2);
    mark("atlas.dispatcher.worker-01", 2);
    mark("atlas.notes", 8);
    marks = join(root, "hibernated");
    startedBefore = run.sessionsStarted();
    await run.openApp();
    await run.driver.resize(1200, 780);
  });

  afterAll(async () => {
    await run?.finish();
  });

  /** The names of the sessions whose marks are left. */
  const marked = () =>
    readdirSync(marks)
      .map((file) => (JSON.parse(readFileSync(join(marks, file), "utf8")) as { name: string }).name)
      .sort();

  it("lists the hibernated sessions as 已休眠 with their reasons, offers 启动 only in a dispatcher's or standalone session's view and the pool's restore only for the worker that ended otherwise, and starts nothing", async () => {
    const expected = [
      "atlas / dispatcher · 启动 2 个 worker · 已休眠",
      "atlas / dispatcher / worker-01 · 已休眠",
      "atlas / dispatcher / worker-02 · 已离线",
      "atlas / notes · 记要点 · 已休眠",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    expect((await run.driver.waitFor<{ buttons: [string, boolean][] }>(RESTORES, (shown) => shown.buttons.length > 0)).buttons).toEqual([
      ["恢复项目 · atlas", false],
      ["恢复会话池 · atlas / dispatcher", false],
    ]);
    const reasons: string[] = [];
    for (const row of expected) {
      await run.driver.click(`button.swdesk-row[aria-label="${row}"]`);
      const path = row.split(" · ")[0]!.split(" / ");
      const name = path.pop();
      await run.driver.waitFor<{ kicker: string | null; name: string | null }>(DETAIL, (shown) => shown.kicker === `${path.join(" / ")} /` && shown.name === name);
      reasons.push(`${row.split(" · ")[0]}: ${await run.driver.execute<string | null>(REASON)}`);
      if (name === "worker-01") await run.driver.screenshot(join(OUTPUT, "hibernation-worker.png"));
    }
    expect(reasons).toEqual([
      "atlas / dispatcher: 已休眠\n空闲超过 2 小时，已自动休眠，对话已保留。\n启动\n移除",
      "atlas / dispatcher / worker-01: 已休眠\n空闲超过 2 小时，已自动休眠。主会话给它派活时会自动接回。",
      "atlas / dispatcher / worker-02: 已离线\n进程已结束，可恢复上次对话。\n恢复会话池",
      "atlas / notes: 已休眠\n空闲超过 8 小时，已自动休眠，对话已保留。\n启动\n移除",
    ]);
    await run.driver.click(`button.swdesk-row[aria-label="${expected[0]}"]`);
    await run.driver.screenshot(join(OUTPUT, "hibernation-dispatcher.png"));
    expect(run.sessionsStarted()).toEqual(startedBefore);
    // Nothing runs on the server but the keeper, and its first look removed no mark.
    expect(run.keeperOptions()).toEqual([expect.stringMatching(KEEPER_IDENTITY)]);
    expect(marked()).toEqual(["atlas.dispatcher", "atlas.dispatcher.worker-01", "atlas.notes"]);
  });

  it("启动 brings back the dispatcher alone and, waiting its turn, the standalone session, resuming their conversations and removing their marks", async () => {
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    await run.driver.click(".swdesk-offline button");

    // The dispatcher's 启动 runs until Claude Code lists it as idle; its workers are not brought back.
    expect(await run.driver.execute(VIEW_BUTTON)).toEqual(["正在恢复…", true]);
    const labels = await run.driver.execute<string[]>(ROW_LABELS);
    expect(labels).toContain("atlas / dispatcher · 启动 2 个 worker · 恢复中");
    expect(labels).toContain("atlas / dispatcher / worker-01 · 已休眠");
    expect(labels).toContain("atlas / dispatcher / worker-02 · 已离线");
    await run.driver.screenshot(join(OUTPUT, "hibernation-starting.png"));
    await run.driver.click('button.swdesk-row[aria-label^="atlas / notes · "]');
    await run.driver.click(".swdesk-offline button");

    const expected = [
      "atlas / dispatcher · 启动 2 个 worker · 空闲",
      "atlas / dispatcher / worker-01 · 已休眠",
      "atlas / dispatcher / worker-02 · 已离线",
      "atlas / notes · 记要点 · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected), 90_000)).toEqual(expected);
    expect(run.sessionsResumed()).toEqual([`atlas.dispatcher ${dispatcher}`, `atlas.notes ${notes}`]);
    expect(marked()).toEqual(["atlas.dispatcher.worker-01"]);
    await run.driver.screenshot(join(OUTPUT, "hibernation-started.png"));
  });
});

// The labels of workers by the tasks they hold on a board the plugin's own code writes, told of its changes over the
// board socket: which session shows what is the rule of desktop/tests/shown.test.ts, and which task a slot holds that of
// desktop/src-tauri/tests/task_board.rs.
describe("the session workspace's workers and the tasks they hold", () => {
  const POOL = "atlas.dispatcher";
  const TITLES = ["整理验收步骤", "运行搜索回归", "下载依赖", "选择发布方式", "补充截图", "核对清单", "键盘验收", "修改发布说明", "复查文档", "整理截图"];
  const slot = (number: number) => `worker-${String(number).padStart(2, "0")}`;
  let run: Run;
  let atlas: string;
  let board: TaskBoard;

  beforeAll(async () => {
    run = await Run.start({
      [POOL]: { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
      [`${POOL}.${slot(7)}`]: { status: "busy", screen: "worker-07 is running the keyboard acceptance" },
      [`${POOL}.${slot(8)}`]: { status: "waiting", screen: "Do you want to make this edit to RELEASE.md?\n> 1. Yes\n  2. No" },
    });
    await run.driver.resize(1200, 780);
    atlas = run.folder("atlas");
    board = liveBoard(run, atlas, POOL);
    for (const title of TITLES) board.create({ title });
    await startDispatcher(run, atlas, "dispatcher");
    // The roster names each slot's work after the task last dispatched to it, as the pool does.
    const ids = await openWorkers(run, atlas, POOL, TITLES.map((title, index) => [slot(index + 1), index === 9 ? null : `#${index + 1} ${title}`]));
    const dispatched = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => [number, board.dispatch(number, slot(number)).id]));
    const report = (number: number, outcome: "succeeded" | "failed") => board.report({ dispatch: dispatched[number]!, outcome, summary: "已交报告" }, slot(number), null);
    report(1, "succeeded");
    report(3, "failed");
    for (const number of [4, 5]) {
      report(number, "succeeded");
      board.putGate({ task: number, question: number === 4 ? "分批发布还是一次发布？" : "要补几张截图？" });
    }
    board.answerGate({ task: 5, answer: "三张" });
    report(6, "succeeded");
    board.setStatus({ task: 6, status: "completed" });
    // worker-02 took its task up and ended its turn without a report, as its mod's activity record says.
    expect(await waitUntil(() => run.conversation(`${POOL}.${slot(2)}`) !== undefined)).toBe(true);
    const now = new Date().toISOString();
    const conversation = run.conversation(`${POOL}.${slot(2)}`)!;
    const activity = join(run.home, ".claude-session-pool", "activity");
    mkdirSync(activity, { recursive: true });
    writeFileSync(join(activity, `${conversation}.json`), JSON.stringify({ version: 1, sessionId: conversation, writtenAt: now, turnRunning: false, worked: true, progressAt: now, lastTurnEndedAt: now }));
    // worker-09 was hibernated on its task, its mark written as the keeper writes it.
    run.tmuxCommand("kill-session", "-t", ids[slot(9)]!);
    writeHibernationMark(join(run.home, ".claude-session-pool"), { name: `${POOL}.${slot(9)}`, folder: realpathSync(atlas), hibernatedAt: now, afterHours: 2 });
  });

  afterAll(async () => {
    await run?.finish();
  });

  // session-workspace::US-002/AC-09, session-workspace::US-002/AC-10, session-workspace::US-002/AC-13,
  // session-workspace::US-002/AC-18, session-workspace-idle-stop::US-002/AC-01
  it("labels each worker by what became of its task, and the dispatcher by its board's gate", async () => {
    const expected = [
      "atlas / dispatcher · atlas · 闸门 1",
      "atlas / dispatcher / worker-01 · #1 整理验收步骤 · 待验收",
      "atlas / dispatcher / worker-02 · #2 运行搜索回归 · 已停下",
      "atlas / dispatcher / worker-03 · #3 下载依赖 · 失败",
      "atlas / dispatcher / worker-04 · #4 选择发布方式 · 闸门",
      "atlas / dispatcher / worker-05 · #5 补充截图 · 待派工",
      "atlas / dispatcher / worker-07 · #7 键盘验收 · 工作中",
      "atlas / dispatcher / worker-08 · #8 修改发布说明 · 等你处理",
      "atlas / dispatcher / worker-09 · #9 复查文档 · 已休眠",
      "atlas / dispatcher / worker-06 · 空闲",
      "atlas / dispatcher / worker-10 · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    // session-workspace::US-002/AC-11, session-workspace::US-002/AC-12: the lines of the rows, and the line of the free workers.
    expect(
      await run.driver.execute<string[]>(
        "return [...document.querySelectorAll('.swdesk-worker')].map((row) => [...row.querySelectorAll('.swdesk-workertitle, .swdesk-workerwho, .swdesk-pill')].map((part) => part.textContent).join(' | ')).concat(document.querySelector('.swdesk-free').textContent, document.querySelector('.swdesk-boardbtn').title)",
      ),
    ).toEqual([
      "整理验收步骤 | worker-01 · #1 | 待验收",
      "运行搜索回归 | worker-02 · #2 | 已停下",
      "下载依赖 | worker-03 · #3 | 失败",
      "选择发布方式 | worker-04 · #4 | 闸门",
      "补充截图 | worker-05 · #5 | 待派工",
      "键盘验收 | worker-07 · #7 | 工作中",
      "修改发布说明 | worker-08 · #8 | 等你处理",
      "复查文档 | worker-09 · #9 | 已休眠",
      "空闲worker-06worker-10",
      "任务板 · 1/10 已完成",
    ]);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]');
    expect(await run.driver.waitFor<string>("return document.querySelector('.swdesk-head').textContent", (text) => text.includes("worker-01"))).toBe("atlas / dispatcher /worker-01#1 整理验收步骤待验收");
    await run.driver.waitFor<string | null>("return document.querySelector('.xterm-rows')?.innerText ?? null", (text) => (text ?? "").includes("atlas.dispatcher.worker-01"));
    for (const width of [1200, 720]) {
      await run.driver.resize(width, 780);
      await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === width);
      await run.driver.screenshot(join(OUTPUT, `us-002-held-tasks-${width}.png`));
    }
    await run.driver.resize(1200, 780);
    await openBoard(run, "atlas / dispatcher");
    await expectBoardText(run, "1/10 已完成，当前进度 10%");
    const slots = "return [...document.querySelectorAll('[aria-label=\"进行中\"] .swboard-meta')].map((line) => line.textContent)";
    expect(await run.driver.execute<string[]>(slots)).toEqual(["工位 worker-02已停下", "工位 worker-07工作中", "工位 worker-08等你处理", "工位 worker-09已休眠"]);
    await run.driver.screenshot(join(OUTPUT, "us-002-held-tasks-board.png"));
    await run.driver.click(DRAWER_CLOSE);
  });

  /** Expects the row of worker-10 to come to be named with `rest` after its place. */
  const shows = async (rest: string) => {
    const label = `return document.querySelector('button.swdesk-row[aria-label^="atlas / dispatcher / worker-10"]')?.getAttribute('aria-label') ?? null`;
    expect(await run.driver.waitFor<string | null>(label, (name) => name === `atlas / dispatcher / worker-10${rest}`)).toBe(`atlas / dispatcher / worker-10${rest}`);
  };

  // session-workspace::US-002/AC-09, session-workspace::US-002/AC-10, task-board::REQ-007/AC-01, task-board::REQ-007/AC-02,
  // session-workspace-task-board::US-005/AC-04, session-workspace-task-board::US-005/AC-07
  it("follows a worker from the dispatch of its task to the task's acceptance, with the drawer closed and open", async () => {
    const worker = `${POOL}.${slot(10)}`;
    await shows(" · 空闲");

    const { id } = board.dispatch(10, slot(10));

    await shows(" · #10 整理截图");
    expect(await run.driver.execute<boolean>(`return document.querySelector('button.swdesk-row[aria-label^="atlas / dispatcher / worker-10"] .swdesk-starting') !== null`)).toBe(true);
    run.setStatus(worker, "busy");
    await shows(" · #10 整理截图 · 工作中");
    await openBoard(run, "atlas / dispatcher");
    const card = "return document.querySelector('[data-task=\"10\"]')?.textContent ?? null";
    expect(await run.driver.waitFor<string | null>(card, (text) => text !== null)).toBe("#10整理截图工位 worker-10工作中");

    board.report({ dispatch: id, outcome: "succeeded", summary: "截图已整理" }, slot(10), null);

    expect(await run.driver.waitFor<string | null>(COLUMN_OF(10), (column) => column === "待验收")).toBe("待验收");
    // It reported in the turn that still runs.
    await shows(" · #10 整理截图 · 工作中");
    run.setStatus(worker, "idle");
    await shows(" · #10 整理截图 · 待验收");

    board.setStatus({ task: 10, status: "completed" });

    await shows(" · 空闲");
    expect(await run.driver.waitFor<string | null>(COLUMN_OF(10), (column) => column === "已完成")).toBe("已完成");
    await run.driver.click(DRAWER_CLOSE);
  });

  // session-workspace::US-002/AC-09, task-board::REQ-007/AC-02
  it("shows a worker cleared after its report as free while its task still waits to be accepted", async () => {
    board.create({ title: "补充说明" });
    const { id } = board.dispatch(11, slot(10));
    board.report({ dispatch: id, outcome: "succeeded", summary: "说明已补充" }, slot(10), null);
    await shows(" · #11 补充说明 · 待验收");

    await board.changeSlot(slot(10), "clear", () => undefined, (error) => { throw error; });

    await shows(" · 空闲");
    await openBoard(run, "atlas / dispatcher");
    expect(await run.driver.waitFor<string | null>(COLUMN_OF(11), (column) => column !== null)).toBe("待验收");
    await run.driver.screenshot(join(OUTPUT, "us-002-cleared-after-report.png"));
    await run.driver.click(DRAWER_CLOSE);
  });
});

// session-workspace-waiting::US-007 in the app's own web view: what 等你处理 lists of the sessions Claude Code lists and of the boards the
// plugin's own code writes, the way from an item to its session, and the rows that stay where they are while the block
// above them changes. The order of its items, their words and which comes next are the rules of desktop/tests/asks.test.ts.
describe("what waits for the owner in the session workspace", () => {
  const POOL = "atlas.dispatcher";
  const beaconWorkers = [1, 2, 3, 4, 5, 6].map((number) => `w${number}`);
  let run: Run;
  let board: TaskBoard;

  beforeAll(async () => {
    run = await Run.start({
      [POOL]: { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
      [`${POOL}.w1`]: { status: "waiting", screen: "Do you want to make this edit to RELEASE.md?\n> 1. Yes\n  2. No" },
      "beacon.dispatcher": { status: "waiting", waitingFor: "input needed", screen: "Which store should the login service use?\n> 1. Redis\n  2. Postgres" },
      // Each has a row of its own, so that the list is longer than a low window.
      ...Object.fromEntries(beaconWorkers.map((name) => [`beacon.dispatcher.${name}`, { status: "busy" as const, screen: `${name} of beacon is working` }])),
      "notes.session": { status: "waiting", waitingFor: "dialog open", screen: "Press Enter to go on" },
    });
    await run.driver.resize(1200, 780);
    const [atlas, beacon, harbor, notes] = ["atlas", "beacon", "harbor", "notes"].map((name) => run.folder(name)) as [string, string, string, string];
    board = liveBoard(run, atlas, POOL);
    board.create({ title: "修改发布说明" });
    board.create({ title: "选择发布方式" });
    board.putGate({ task: 2, question: "分批发布，\n还是<b>一次发布</b>？见 https://example.com/plan" });
    // harbor's dispatcher ends, so the gate on its board waits for nobody.
    const harborBoard = liveBoard(run, harbor, "harbor.dispatcher");
    harborBoard.create({ title: "旧任务" });
    harborBoard.putGate({ task: 1, question: "还做吗？" });
    for (const folder of [atlas, beacon, harbor]) await startDispatcher(run, folder, "dispatcher");
    await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'session', cols: 100, rows: 30 })", notes);
    await openWorkers(run, atlas, POOL, [["w1", "#1 修改发布说明"]]);
    await openWorkers(run, beacon, "beacon.dispatcher", beaconWorkers.map((name) => [name, null]));
    board.dispatch(1, "w1");
    run.tmuxCommand("kill-session", "-t", dispatcherSession(run, "harbor.dispatcher"));
  });

  afterAll(async () => {
    await run?.finish();
  });

  const HEADING = ".swdesk-askhead";
  const MORE = ".swdesk-asksmore";
  const item = (at: number) => `.swdesk-ask:nth-of-type(${at})`;
  /** The heading's text and each item's: its question, where it waits and what it is. */
  const ASKS =
    "return [document.querySelector('.swdesk-askhead')?.textContent ?? null, ...[...document.querySelectorAll('.swdesk-ask')].map((item) => [...item.querySelectorAll('.swdesk-asktext, .swdesk-askline > span')].map((part) => part.textContent).join(' | '))]";
  const GATE = "分批发布，\n还是<b>一次发布</b>？见 https://example.com/plan | atlas · dispatcher | 闸门 #2";
  const PROMPTS = ["要你批准一个操作 | atlas · w1 · 修改发布说明 | 终端", "有一个问题要你回答 | beacon · dispatcher | 终端", "终端里有提示等你 | notes · session | 终端"];
  const expectAsks = async (expected: string[]) => expect(await run.driver.waitFor<(string | null)[]>(ASKS, (asks) => JSON.stringify(asks) === JSON.stringify(expected))).toEqual(expected);
  /** Waits until the terminal area shows `name` of `kicker` with `screen` in its terminal. */
  const expectShown = async (kicker: string, name: string, screen: string) =>
    expect(
      await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(DETAIL, (shown) => shown.kicker === kicker && shown.name === name && (shown.terminal ?? "").includes(screen)),
    ).toMatchObject({ kicker, name, terminal: expect.stringContaining(screen) as unknown });
  /** The text of the element that has the keyboard focus. */
  const FOCUSED = "return document.activeElement?.querySelector('.swdesk-asktext')?.textContent ?? document.activeElement?.textContent ?? null";

  // session-workspace-waiting::US-007/AC-01, session-workspace-waiting::US-007/AC-02, session-workspace-waiting::US-007/AC-03
  it("lists the prompts and gates of every project, with their questions, over the projects", async () => {
    await expectAsks(["等你处理4", GATE, ...PROMPTS.slice(0, 2)]);
    // Every dispatcher is listed with its workers, harbor's offline.
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.includes("harbor / dispatcher · harbor · 已离线") && labels.includes("beacon / dispatcher / w6 · 工作中"));
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / w1 · "]');
    await expectShown("atlas / dispatcher /", "w1", "Do you want to make this edit to RELEASE.md?");
    await run.driver.screenshot(join(OUTPUT, "us-007-asks-1200.png"));

    // beacon is collapsed; its item stays.
    await run.driver.click(".swdesk-project:nth-of-type(2) .swdesk-projecttoggle");
    // session-workspace-waiting::US-007/AC-07
    const strip = "return document.querySelector('.swdesk-project:nth-of-type(2) .swdesk-projecttoggle').getAttribute('aria-label')";
    expect(await run.driver.waitFor<string>(strip, (name) => name !== "beacon")).toBe("beacon · 1 件等你批准或回答，6 个工作中");
    await run.driver.click(MORE);

    await expectAsks(["等你处理4", GATE, ...PROMPTS]);
    expect(await run.driver.execute<string>(FOCUSED)).toBe("收起");
    expect(await run.driver.execute<number[]>("return [...document.querySelectorAll('.swdesk-asktext')].map((question) => question.offsetHeight + question.childElementCount)")).toEqual([18, 18, 18, 18]);
    for (const width of [1200, 720]) {
      await run.driver.resize(width, 780);
      await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === width);
      await run.driver.screenshot(join(OUTPUT, `us-007-asks-all-${width}.png`));
    }
    await run.driver.resize(1200, 780);
    await run.driver.click(MORE);
    await expectAsks(["等你处理4", GATE, ...PROMPTS.slice(0, 2)]);
  });

  // session-workspace-waiting::US-007/AC-04, session-workspace-waiting::US-007/AC-05
  it("goes from an item to its session's terminal, wherever the owner is, and from its heading to the next", async () => {
    await run.driver.click(SETTINGS_BUTTON);
    await run.driver.waitFor<boolean>("return document.querySelector('section[aria-label=\"设置\"]') !== null", (shown) => shown);
    await run.driver.click(item(3));
    await expectShown("beacon /", "dispatcher", "Which store should the login service use?");
    expect(await run.driver.execute<string>(FOCUSED)).toBe("有一个问题要你回答");
    // Its project, collapsed before, is open, and its row in view, clear of the strip and of the list's last 18 px.
    expect(
      await run.driver.execute<boolean[]>(
        "const row = document.querySelector('button.swdesk-row[aria-pressed=\"true\"]'), project = row.closest('.swdesk-project'), box = row.getBoundingClientRect(); return [row.getAttribute('aria-label').startsWith('beacon / dispatcher'), project.dataset.open === 'true', box.top >= project.querySelector('.swdesk-strip').getBoundingClientRect().bottom, box.bottom <= document.querySelector('.swdesk-projects').getBoundingClientRect().bottom - 18]",
      ),
    ).toEqual([true, true, true, true]);
    await run.driver.screenshot(join(OUTPUT, "us-007-asks-chosen.png"));

    await run.driver.click(".swdesk-add");
    await run.driver.waitFor<boolean>("return document.querySelector('.swdesk-create') !== null", (shown) => shown);
    await run.driver.click(item(2));
    await expectShown("atlas / dispatcher /", "w1", "Do you want to make this edit to RELEASE.md?");

    await openBoard(run, "atlas / dispatcher");
    await run.driver.click(item(1));
    expect(await run.driver.waitFor<string>(DRAWER_TEXT, (text) => text === "")).toBe("");
    await expectShown("atlas /", "dispatcher", "atlas.dispatcher is waiting for the next task");

    // From atlas's dispatcher, whose gate is the first item, round to it again.
    for (const [kicker, name, screen] of [
      ["atlas / dispatcher /", "w1", "Do you want to make this edit to RELEASE.md?"],
      ["beacon /", "dispatcher", "Which store should the login service use?"],
      ["notes /", "session", "Press Enter to go on"],
      ["atlas /", "dispatcher", "atlas.dispatcher is waiting for the next task"],
    ] as const) {
      await run.driver.click(HEADING);
      await expectShown(kicker, name, screen);
      expect(await run.driver.execute<string>(FOCUSED)).toBe("等你处理4");
    }
  });

  // session-workspace-waiting::US-007/AC-06
  it("changes its height without moving the rows of a list that is scrolled, and leaves one at its top there", async () => {
    const top = "return document.querySelector('button.swdesk-row[aria-label^=\"beacon / dispatcher / w3\"]').getBoundingClientRect().top";
    /** Scrolls the list of projects to `scrollTop` and returns once the window has been told of it. */
    const scroll = (scrollTop: number) =>
      run.driver.execute<number>(
        "const list = document.querySelector('.swdesk-projects'); return new Promise((resolve) => { list.addEventListener('scroll', () => resolve(list.scrollTop), { once: true }); list.scrollTop = arguments[0]; })",
        scrollTop,
      );
    const count = (shown: string | null) => run.driver.waitFor<(string | null)[]>(ASKS, (asks) => asks[0] === shown);
    const height = "return document.querySelector('.swdesk-asks')?.offsetHeight ?? 0";
    await run.driver.resize(1200, 520);
    await run.driver.waitFor<number>("return window.innerHeight", (inner) => inner < 520);
    expect(await scroll(10_000)).toBeGreaterThan(100);
    // session-workspace::US-002/AC-01: beacon's strip stays at the list's top, over the row that passes under it.
    await scroll(200);
    expect(
      await run.driver.execute<unknown[]>(
        "const view = document.querySelector('.swdesk-projects').getBoundingClientRect(), strip = document.querySelector('.swdesk-project:nth-of-type(2) .swdesk-strip'), box = strip.getBoundingClientRect(), row = document.querySelector('button.swdesk-row[aria-label^=\"beacon / dispatcher · \"]').getBoundingClientRect(); return [box.top - view.top, row.top < box.bottom, strip.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 6))]",
      ),
    ).toEqual([0, true, true]);
    await scroll(10_000);
    const was = await run.driver.execute<number>(top);
    const heights = [await run.driver.execute<number>(height)];

    board.answerGate({ task: 2, answer: "一次发布" });
    await count("等你处理3");
    heights.push(await run.driver.execute<number>(height));
    expect(Math.abs((await run.driver.execute<number>(top)) - was)).toBeLessThan(1);
    for (const name of [`${POOL}.w1`, "beacon.dispatcher"]) run.setStatus(name, "busy");
    await count("等你处理1");
    heights.push(await run.driver.execute<number>(height));
    expect(Math.abs((await run.driver.execute<number>(top)) - was)).toBeLessThan(1);
    run.setStatus("notes.session", "idle");
    await count(null);
    heights.push(await run.driver.execute<number>(height));
    expect(Math.abs((await run.driver.execute<number>(top)) - was)).toBeLessThan(1);
    // Each time it was lower than before, and at last it was gone.
    expect(heights).toEqual([...new Set(heights)].sort((one, other) => other - one));
    expect(heights.at(-1)).toBe(0);
    for (let task = 3; task <= 12; task++) {
      board.create({ title: `任务 ${task}` });
      board.putGate({ task, question: `第 ${task} 个问题？` });
    }
    await count("等你处理10");
    expect(Math.abs((await run.driver.execute<number>(top)) - was)).toBeLessThan(1);

    // All of its items take two fifths of the window's height, which the owner then changes. The list is no longer at
    // its end by then, where a higher window would have nothing more to show below the rows.
    const measured = `return [window.innerHeight, (() => { ${height} })(), (() => { ${top} })()]`;
    await run.driver.click(MORE);
    const opened = await run.driver.waitFor<[number, number, number]>(measured, ([, now, row]) => now > 200 && Math.abs(row - was) < 1);
    expect(Math.abs(opened[2] - was)).toBeLessThan(1);
    expect(await scroll(200)).toBe(200);
    const before = await run.driver.execute<[number, number, number]>(measured);
    await run.driver.resize(1200, 620);
    const after = await run.driver.waitFor<[number, number, number]>(measured, ([inner, , row]) => inner === before[0] + 100 && Math.abs(row - before[2]) < 1);
    expect(after[1] - before[1]).toBe(40);
    expect(Math.abs(after[2] - before[2])).toBeLessThan(1);
    await run.driver.screenshot(join(OUTPUT, "us-007-asks-many.png"));

    expect(await scroll(0)).toBe(0);
    await run.driver.click(MORE);
    for (let task = 3; task <= 12; task++) board.answerGate({ task, answer: "好" });
    await count(null);
    expect(await run.driver.execute<number>("return document.querySelector('.swdesk-projects').scrollTop")).toBe(0);
    board.create({ title: "补充截图" });
    board.putGate({ task: 13, question: "要补几张截图？" });
    await expectAsks(["等你处理1", "要补几张截图？ | atlas · dispatcher | 闸门 #13"]);
    expect(await run.driver.execute<number>("return document.querySelector('.swdesk-projects').scrollTop")).toBe(0);
  });
});

// session-workspace-topology in the app's own web view: a project drawn from the sessions the app lists and from boards the plugin's own
// code writes, and the way from it to a task and to a session. What each node shows, the drawer around them and copying a
// conversation's ID are covered by desktop/tests/session-workspace.test.tsx, and where each task stands by
// desktop/tests/topology-layout.test.ts.
describe("a project's topology in the session workspace", () => {
  const POOL = "atlas.dispatcher";
  const QA = "atlas.dispatcher-qa";
  /** The tasks of the dispatcher's board, with the tasks each depends on. */
  const TASKS: [string, number[]][] = [
    ["梳理会话数据的来源", []],
    ["定下对话文件的格式", [1]],
    ["解析对话文件", [2]],
    ["搜索对话内容", [3]],
    ["搜索结果定位到对话", [4]],
    ["搜索框接进侧栏", [5]],
    ["键盘操作搜索结果", [6]],
    ["发布说明写全每一处改动，再附上截图和链接", [2, 3, 7]],
    ["修复离线原因的文案", []],
    ["补齐恢复失败时每一种原因的文案", [9]],
    ["导出对话记录", []],
  ];
  const EARLIER = "78744021-cd3b-490e-b601-5575fbb91cd6";
  const SCREENS: Record<string, SessionScript> = {
    [POOL]: { status: "busy", screen: "atlas.dispatcher is planning the next release" },
    [`${POOL}.worker-01`]: { status: "busy", screen: "worker-01 is writing the parser" },
    [`${POOL}.worker-02`]: { status: "waiting", screen: "Do you want to make this edit to offline.ts?\n> 1. Yes\n  2. No" },
    [`${QA}.worker-01`]: { status: "busy", screen: "worker-01 of dispatcher-qa is running the first case" },
  };
  let run: Run;
  let atlas: string;
  let board: TaskBoard;
  /** The ID of the dispatch of task 3 to worker-01. */
  let parsing: string;

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    await run.driver.resize(1200, 780);
    atlas = run.folder("atlas");
    board = liveBoard(run, atlas, POOL);
    for (const [title, dependsOn] of TASKS) board.create({ title, dependsOn });
    for (const task of [1, 2]) {
      board.report({ dispatch: board.dispatch(task, "worker-01").id, outcome: "succeeded", summary: "已交报告" }, "worker-01", EARLIER);
      board.setStatus({ task, status: "completed" });
    }
    parsing = board.dispatch(3, "worker-01").id;
    board.dispatch(9, "worker-02");
    board.putGate({ task: 11, question: "导出成什么格式？" });
    // Its lane is higher than the drawer.
    const cases = liveBoard(run, atlas, QA);
    for (let number = 1; number <= 12; number++) cases.create({ title: `验收用例 ${number}` });
    cases.dispatch(1, "worker-01");
    await startDispatcher(run, atlas, "dispatcher");
    await startDispatcher(run, atlas, "dispatcher-qa");
    await openWorkers(run, atlas, POOL, [["worker-01", null], ["worker-02", null]]);
    await openWorkers(run, atlas, QA, [["worker-01", null]]);
    await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'notes', cols: 100, rows: 30 })", atlas);
    const labels = [
      "atlas / dispatcher · atlas · 闸门 1",
      "atlas / dispatcher / worker-01 · #3 解析对话文件 · 工作中",
      "atlas / dispatcher / worker-02 · #9 修复离线原因的文案 · 等你处理",
      "atlas / dispatcher-qa · atlas · 空闲",
      "atlas / dispatcher-qa / worker-01 · #1 验收用例 1 · 工作中",
      "atlas / notes · atlas · 空闲",
    ];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => JSON.stringify(shown) === JSON.stringify(labels))).toEqual(labels);
  });

  afterAll(async () => {
    await run?.finish();
  });

  /** What the scripts below go by: a lane by its name, a task's node in it, and the box of an element. */
  const IN_PAGE = `
    const lane = (name) => document.querySelector('.swtopo-lane[aria-label="' + name + '"]');
    const task = (name, number) => lane(name).querySelector('[data-task="' + number + '"]');
    const box = (element) => { const { left, top, right, bottom, width, height } = element.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };`;
  const inPage = <T>(script: string, ...args: unknown[]) => run.driver.execute<T>(`${IN_PAGE} ${script}`, ...args);
  type Box = Record<"left" | "top" | "right" | "bottom" | "width" | "height", number>;

  async function resize(width: number, height = 780): Promise<void> {
    await run.driver.resize(width, height);
    expect(await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === width)).toBe(width);
  }

  /** Opens the drawer with atlas's topology, over the terminal of atlas's first dispatcher, and returns once its boards are drawn. */
  async function open(): Promise<void> {
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    await run.driver.click(topologyButton("atlas"));
    expect(await run.driver.waitFor<number>("return document.querySelectorAll('.swtopo-task').length", (count) => count === 23)).toBe(23);
  }

  // session-workspace-topology::US-001/AC-05, session-workspace-topology::US-001/AC-09, session-workspace-topology::US-001/AC-14 and
  // docs/specs/session-workspace-topology.md, "Sizes"
  it("joins the tasks' nodes by lines from edge to edge that cross none, in a lane that scrolls sideways within the drawer, which scrolls down", async () => {
    await open();
    const lines = await inPage<{ line: string; off: number; crossed: number }[]>(`
      return [...lane('dispatcher').querySelectorAll('[data-line]')].map((line) => {
        const [from, to] = line.dataset.line.split('>').map((number) => box(task('dispatcher', number)));
        const toWindow = line.getScreenCTM(), length = line.getTotalLength();
        const at = (along) => line.getPointAtLength(along).matrixTransform(toWindow);
        const [start, end] = [at(0), at(length)];
        const nodes = [...lane('dispatcher').querySelectorAll('[data-task]')].map(box);
        let crossed = 0;
        for (let along = 1; along < length - 1; along += 4) {
          const { x, y } = at(along);
          if (nodes.some((node) => x > node.left && x < node.right && y > node.top && y < node.bottom)) crossed += 1;
        }
        const off = Math.max(...[start.x - from.right, start.y - from.top - from.height / 2, end.x - to.left, end.y - to.top - to.height / 2].map(Math.abs));
        return { line: line.dataset.line, off, crossed };
      });`);
    expect(lines.map(({ line }) => line)).toEqual(["2>3", "3>4", "4>5", "5>6", "6>7", "2>8", "3>8", "7>8", "9>10"]);
    expect(lines.filter(({ off, crossed }) => off > 0.1 || crossed > 0)).toEqual([]);

    const columns = await inPage<Box[]>("return [...lane('dispatcher').querySelectorAll('.swtopo-column')].map(box)");
    expect(columns.map(({ width }) => width)).toEqual([160, ...Array<number>(6).fill(170)]);
    expect(columns.slice(1).map(({ left }, at) => left - columns[at]!.right)).toEqual(Array<number>(6).fill(36));
    expect(await inPage<number[]>("return [...document.querySelectorAll('.swtopo-bar')].map((bar) => box(bar).width)")).toEqual([72, 72]);

    // Sideways: the tasks alone.
    const around = "return [...lane('dispatcher').querySelectorAll('header, .swtopo-sessions, .swtopo-session')].filter((each) => !each.closest('.swtopo-graph')).map(box)";
    const before = await inPage<Box[]>(around);
    const graph = "const graph = lane('dispatcher').querySelector('.swtopo-graph');";
    expect(await inPage<boolean>(`${graph} return box(task('dispatcher', 8)).left > box(graph).right`)).toBe(true);
    expect(await inPage<number>(`${graph} graph.scrollLeft = 10_000; return box(graph).right - box(task('dispatcher', 8)).right`)).toBe(12);
    expect(await inPage<Box[]>(around)).toEqual(before);
    await run.driver.screenshot(join(OUTPUT, "topology-us-001-sideways.png"));
    await inPage(`${graph} graph.scrollLeft = 0`);

    // Down: all the lanes, under the drawer's header.
    const drawn = "const view = document.querySelector('.swtopo-lanes'), last = box(lane('普通会话')); return { header: box(document.querySelector('.swtopo-view > header')).top, under: last.bottom - box(view).bottom };";
    const atTop = await inPage<{ header: number; under: number }>(drawn);
    expect(atTop.under).toBeGreaterThan(0);
    await inPage("document.querySelector('.swtopo-lanes').scrollTop = 10_000");
    const atEnd = await inPage<{ header: number; under: number }>(drawn);
    expect(atEnd.header).toBe(atTop.header);
    expect(atEnd.under).toBeLessThanOrEqual(0);
    await run.driver.screenshot(join(OUTPUT, "topology-us-001-down.png"));
  });

  // session-workspace-topology::US-002/AC-02. The ring's fading is covered by desktop/tests/session-workspace.test.tsx: the hidden
  // window's animations do not advance.
  it("brings the task of a worker in 工位 into view, scrolling the tasks sideways and the drawer down no further than that takes, with a ring round it", async () => {
    await open();
    const inPool = (name: string, number: number) => `.swtopo-lane[aria-label="${name}"] > .swtopo-sessions button[aria-label$=" · 定位到 #${number}"]`;
    /** How far the first lane's tasks and the drawer are scrolled. */
    const scrolled = "return [lane('dispatcher').querySelector('.swtopo-graph').scrollLeft, document.querySelector('.swtopo-lanes').scrollTop]";
    const ring = (name: string, number: number) => inPage<string>("return getComputedStyle(task(arguments[0], arguments[1]), '::after').opacity", name, number);
    /** How far a node stands from the left edge of what its lane shows, and from the top of what the drawer shows. */
    const away = (name: string, number: number) => `return ((node) => [node.left - box(lane('${name}').querySelector('.swtopo-graph')).left, node.top - box(document.querySelector('.swtopo-lanes')).top].map(Math.round))(box(task('${name}', ${number})))`;

    // In view already.
    await run.driver.click(inPool("dispatcher", 9));
    expect(await ring("dispatcher", 9)).toBe("1");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await inPage<number[]>(scrolled)).toEqual([0, 0]);

    // Out of view at the left: 24 px are kept free round the node, for the ring.
    await inPage("lane('dispatcher').querySelector('.swtopo-graph').scrollLeft = 10_000");
    const [left] = await inPage<[number, number]>(away("dispatcher", 3));
    expect(left).toBeLessThan(-170);
    await run.driver.click(inPool("dispatcher", 3));
    expect((await run.driver.waitFor<[number, number]>(`${IN_PAGE} ${away("dispatcher", 3)}`, ([now]) => now === 24))[0]).toBe(24);
    expect(await ring("dispatcher", 3)).toBe("1");
    expect((await inPage<[number, number]>(scrolled))[1]).toBe(0);

    // Out of view above, first with the scrolling animated and then without.
    const toEnd = "document.querySelector('.swtopo-lanes').scrollTop = 10_000;";
    const chosenAtEnd = `${toEnd} document.querySelector(arguments[0]).click(); ${away("dispatcher-qa", 1)}`;
    expect((await inPage<[number, number]>(chosenAtEnd, inPool("dispatcher-qa", 1)))[1]).toBeLessThan(-60);
    expect((await run.driver.waitFor<[number, number]>(`${IN_PAGE} ${away("dispatcher-qa", 1)}`, ([, now]) => now === 24))[1]).toBe(24);
    await setReducedMotion(run, true);
    expect((await inPage<[number, number]>(chosenAtEnd, inPool("dispatcher-qa", 1)))[1]).toBe(24);
    await setReducedMotion(run, false);
    expect(await inPage<string | null>("return document.querySelector('aside.swdesk-drawer')?.getAttribute('aria-label') ?? null")).toBe("atlas · 拓扑");
  });

  // session-workspace-topology::US-002/AC-01, session-workspace::US-002/AC-16
  it("goes from a worker on its task to the worker's terminal, and gives its row the focus in a project that was collapsed", async () => {
    // Too low for the project's rows.
    await resize(1200, 460);
    await open();
    await run.driver.click(".swdesk-projecttoggle");
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 0)).toEqual([]);

    await run.driver.click('.swtopo-lane[aria-label="dispatcher-qa"] [data-task="1"] .swtopo-session');

    const screen = SCREENS[`${QA}.worker-01`]!.screen;
    const shown = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(DETAIL, ({ terminal }) => (terminal ?? "").includes(screen));
    expect(shown).toMatchObject({ kicker: "atlas / dispatcher-qa /", name: "worker-01", terminal: expect.stringContaining(screen) as unknown });
    expect(await run.driver.execute<string>(DRAWER_TEXT)).toBe("");
    expect(
      await inPage<unknown[]>(
        "const row = document.querySelector('button.swdesk-row[aria-pressed=\"true\"]'), project = row.closest('.swdesk-project'); return [row.getAttribute('aria-label'), project.dataset.open, document.activeElement === row, document.querySelector('.swdesk-projects').scrollTop > 0, box(row).top >= box(project.querySelector('.swdesk-strip')).bottom, box(row).bottom <= box(document.querySelector('.swdesk-projects')).bottom - 18]",
      ),
    ).toEqual(["atlas / dispatcher-qa / worker-01 · #1 验收用例 1 · 工作中", "true", true, true, true, true]);
    await run.driver.screenshot(join(OUTPUT, "topology-us-002-chosen.png"));
    await resize(1200);
  });

  // session-workspace-topology::US-001/AC-01, session-workspace-topology::US-001/AC-04, session-workspace::US-002/AC-17
  it("keeps its button between the project's restore and create buttons, and the drawer within the window, at each width", async () => {
    // A session that a restore would bring back.
    await converse(run, atlas, "atlas.notes", "记要点");
    const session = run.tmuxCommand("list-sessions", "-F", "#{session_id} #{@sw-session}").split("\n").find((line) => line.endsWith(" notes"))!;
    run.tmuxCommand("kill-session", "-t", session.split(" ")[0]!);
    expect(await run.driver.waitFor<boolean>("return document.querySelector('button[aria-label=\"恢复项目 · atlas\"]') !== null", Boolean)).toBe(true);

    await open();
    for (const width of [1200, 760, 480]) {
      await resize(width);
      const strip = await inPage<{ buttons: (string | null)[]; taken: boolean[]; apart: boolean }>(`
        const buttons = [...document.querySelectorAll('.swdesk-strip > button:not(.swdesk-projecttoggle)')], boxes = buttons.map(box);
        return { buttons: buttons.map((button) => button.getAttribute('aria-label')),
          taken: buttons.map((button, at) => button.contains(document.elementFromPoint(boxes[at].left + boxes[at].width / 2, boxes[at].top + boxes[at].height / 2))),
          apart: boxes.every(({ left }, at) => at === 0 || left >= boxes[at - 1].right) }`);
      expect(strip).toEqual({ buttons: ["恢复项目 · atlas", "拓扑 · atlas", "命令行 · atlas", "在 atlas 新建会话"], taken: [true, true, true, true], apart: true });
      // Nothing of the drawer lies beyond its right edge but what its lanes scroll to.
      expect(await inPage<string[]>("const drawer = box(document.querySelector('aside.swdesk-drawer')); return [...document.querySelectorAll('aside.swdesk-drawer *')].filter((each) => !each.closest('.swtopo-graph') && box(each).right > drawer.right).map((each) => each.className)")).toEqual([]);
      await run.driver.screenshot(join(OUTPUT, `topology-us-001-${width}.png`));
    }
    await resize(1200);
  });

  // session-workspace-topology::US-001/AC-03, session-workspace-topology::US-001/AC-07, session-workspace-topology::US-001/AC-11,
  // session-workspace-topology::US-001/AC-12
  it("follows a task from its worker's report to 已完成, where it names the conversation that gave the report, and the worker to its next task", async () => {
    await open();
    const worker = `${POOL}.worker-01`;
    const conversation = run.conversation(worker)!;
    /** Waits until the node of task `number` has this text. */
    const shows = async (number: number, text: string) =>
      expect(await run.driver.waitFor<string>(`${IN_PAGE} return task('dispatcher', ${number}).textContent`, (now) => now === text)).toBe(text);
    const inPool = "return lane('dispatcher').querySelector('.swtopo-sessions').textContent";
    const joined = "return [...lane('dispatcher').querySelectorAll('[data-line]')].map((line) => line.dataset.line).join(' ')";
    await shows(3, "#3解析对话文件worker-01工作中");
    expect(await inPage<string>(inPool)).toBe("工位worker-01工作中#3worker-02等你处理#9");

    board.report({ dispatch: parsing, outcome: "succeeded", summary: "已交报告" }, "worker-01", conversation);
    // It reported in the turn that still runs.
    await shows(3, "#3解析对话文件待验收worker-01工作中");
    run.setStatus(worker, "idle");
    await shows(3, "#3解析对话文件worker-01待验收");

    board.setStatus({ task: 3, status: "completed" });
    await shows(3, `#3解析对话文件会话 ${conversation.slice(0, 8)}`);
    expect(await inPage<unknown[]>("const node = task('dispatcher', 3); return [node.closest('.swtopo-part').dataset.part, node.querySelector('.swtopo-conversation').title]")).toEqual(["settled", `会话 ${conversation} · 点击复制`]);
    expect(await inPage<string>(joined)).toBe("3>4 4>5 5>6 6>7 2>8 3>8 7>8 9>10");
    await shows(4, "#4搜索对话内容可开工");
    expect(await inPage<string>(inPool)).toBe("工位worker-01空闲worker-02等你处理#9");

    board.dispatch(4, "worker-01");
    run.setStatus(worker, "busy");
    await shows(4, "#4搜索对话内容worker-01工作中");
    expect(await inPage<string>(inPool)).toBe("工位worker-01工作中#4worker-02等你处理#9");
    await run.driver.screenshot(join(OUTPUT, "topology-us-001-next-task.png"));
  });

  // session-workspace-topology::US-003/AC-02, session-workspace-topology::US-003/AC-03, session-workspace-topology::US-003/AC-07. What the
  // other changes move is covered by desktop/tests/session-workspace.test.tsx.
  it("flies a worker onto its task, from there to its next one and back into 工位, each on a curve that the drawer cuts where it is out of view", async () => {
    await open();
    type Place = { left: number; middle: number };
    type Look = { copy: Place | null; scrollable: [number, number] };
    const placeOf = (element: string) => `((node) => ({ left: node.left, middle: node.top + node.height / 2 }))(box(${element}))`;
    const inPool = `lane('dispatcher').querySelector('.swtopo-sessions > [data-worker$="/worker-01"]')`;
    const onTask = (number: number) => `task('dispatcher', ${number}).querySelector('.swtopo-session')`;
    /** Lets `count` animation frames go by, 16 ms apart, and gives where the copy is before them and after each. */
    async function pass(count: number): Promise<Look[]> {
      await inPage(
        `const look = () => {
          const copy = document.querySelector('.swtopo-flights > *'), view = document.querySelector('.swtopo-lanes');
          return { copy: copy && ${placeOf("copy")}, scrollable: [view.scrollWidth, view.scrollHeight] };
        };
        window.__looks = null;
        const looks = [look()];
        (async () => {
          for (let frame = 0; frame < arguments[0]; frame += 1) {
            await window.__frames.next();
            looks.push(look());
          }
          window.__looks = looks;
        })();`,
        count,
      );
      return (await run.driver.waitFor<Look[] | null>("return window.__looks", (looks) => looks !== null))!;
    }
    /** What worker-01's copy does as `change` lets it fly, with a picture of it after `pictured` frames. */
    async function flight(name: string, change: () => void, pictured = 6): Promise<{ places: Place[]; scrollable: Look["scrollable"][] }> {
      // What an earlier change moves has come to rest.
      await pass(60);
      change();
      expect(await run.driver.waitFor<number>("return document.querySelector('.swtopo-flights').childElementCount", (copies) => copies > 0)).toBe(1);
      const looks = await pass(pictured);
      await run.driver.screenshot(join(OUTPUT, `topology-us-003-${name}.png`));
      looks.push(...(await pass(60)).slice(1));
      return { places: looks.flatMap(({ copy }) => copy ?? []), scrollable: looks.map(({ scrollable }) => scrollable) };
    }
    /** Checks that a copy flew from `from` to `to` in the 400 ms after its first frame, on a way that bows upwards from the straight one. */
    function expectCurve({ places }: { places: Place[] }, from: Place, to: Place): void {
      expect(places).toHaveLength(26);
      const [first, last] = [places[0]!, places.at(-1)!];
      expect([first.left - from.left, first.middle - from.middle, last.left - to.left, last.middle - to.middle].filter((off) => Math.abs(off) > 1)).toEqual([]);
      const [x, y] = [to.left - from.left, to.middle - from.middle];
      const aside = places.map(({ left, middle }) => (y * (left - from.left) - x * (middle - from.middle)) / Math.hypot(x, y));
      // Upwards is to the left of a way that leads straight up.
      const up = aside.map((far) => (x === 0 ? (y < 0 ? far : -far) : x > 0 ? far : -far));
      expect(Math.max(...up)).toBeGreaterThan(8);
      expect(Math.min(...up)).toBeGreaterThan(-1);
    }

    await holdFrames(run);
    const fourth = await inPage<Place>(`return ${placeOf(onTask(4))}`);
    const back = await flight("back", () => board.setStatus({ task: 4, status: "completed" }));
    const home = await inPage<Place>(`return ${placeOf(inPool)}`);
    expectCurve(back, fourth, home);

    let searching = "";
    const out = await flight("from-pool", () => (searching = board.dispatch(5, "worker-01").id));
    const fifth = await inPage<Place>(`return ${placeOf(onTask(5))}`);
    expectCurve(out, home, fifth);

    board.report({ dispatch: searching, outcome: "succeeded", summary: "已交报告" }, "worker-01", run.conversation(`${POOL}.worker-01`));
    board.create({ title: "写搜索的使用说明" });
    expect(await run.driver.waitFor<boolean>(`${IN_PAGE} return task('dispatcher', 12) !== null && task('dispatcher', 5).textContent.includes('待验收')`, Boolean)).toBe(true);
    await pass(60);
    const reported = await inPage<Place>(`return ${placeOf(onTask(5))}`);
    const next = await flight("from-reported", () => board.dispatch(12, "worker-01"));
    expectCurve(next, reported, await inPage<Place>(`return ${placeOf(onTask(12))}`));

    // From a task that is scrolled out of view at the left it comes in there.
    await resize(760);
    const [beyond, edge] = await inPage<[Place, number]>(`lane('dispatcher').querySelector('.swtopo-graph').scrollLeft = 10_000; return [${placeOf(onTask(12))}, box(lane('dispatcher')).left]`);
    expect(beyond.left).toBeLessThan(edge - 170);
    const enters = await flight("enters", () => board.setStatus({ task: 12, status: "completed" }));
    expectCurve(enters, beyond, await inPage<Place>(`return ${placeOf(inPool)}`));

    // To a task that is scrolled out of view above it leaves there.
    await resize(1200, 460);
    board.setStatus({ task: 5, status: "ready" });
    expect(await run.driver.waitFor<boolean>(`${IN_PAGE} return task('dispatcher', 5).textContent.includes('可开工')`, Boolean)).toBe(true);
    const [start, top] = await inPage<[Place, number]>(`
      const view = document.querySelector('.swtopo-lanes');
      lane('dispatcher').querySelector('.swtopo-graph').scrollLeft = 0;
      view.scrollTop += ${placeOf(inPool)}.middle - box(view).top - 60;
      return [${placeOf(inPool)}, box(view).top]`);
    expect(start.middle - top).toBeCloseTo(60, 0);
    const leaves = await flight("leaves", () => board.dispatch(5, "worker-01"), 3);
    const above = await inPage<Place>(`return ${placeOf(onTask(5))}`);
    expect(above.middle).toBeLessThan(top - 20);
    expectCurve(leaves, start, above);
    // On neither way is there more to scroll than before.
    for (const { scrollable } of [enters, leaves]) expect(new Set(scrollable.map(String)).size).toBe(1);
    await releaseFrames(run);
    await resize(1200);
  });
});

/** The command line of the process `pid` followed by its environment, as `ps` gives them for a process of the same user. */
function commandAndEnvironment(pid: string): string {
  return execFileSync("ps", ["eww", "-o", "command=", "-p", pid], { encoding: "utf8" }).trim();
}

// session-workspace-creation::US-006/AC-01 and AC-02, session-workspace::US-006/AC-06 and AC-07: the wiring from a
// project's menu to the session the app starts, and from a standalone session's restore to the session it resumes. The rules of each are
// covered by desktop/tests/ and desktop/src-tauri/tests/.
describe("the terminal after another view stood in its place", () => {
  // The session has printed more than a screen, and asks its terminal to bracket what is pasted, as Claude Code does.
  const SCREENS: Record<string, SessionScript> = {
    "atlas.session": { status: "idle", screen: `\x1b[?2004h${Array.from({ length: 120 }, (_, line) => `line ${line + 1}`).join("\n")}` },
  };
  const ROW = 'button.swdesk-row[aria-label^="atlas / session · "]';
  const SHOWN = "return document.querySelector('.xterm-rows')?.innerText ?? null";
  const WHEEL_UP =
    "const screen = document.querySelector('.xterm-screen'); const { x, y, width, height } = screen.getBoundingClientRect(); for (let turn = 0; turn < 3; turn++) screen.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: x + width / 2, clientY: y + height / 2, bubbles: true, cancelable: true }))";
  const PASTE =
    "const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', arguments[0]); document.querySelector('.xterm-helper-textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))";
  let run: Run;
  let id: string;

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'session', cols: 100, rows: 30 })", run.folder("atlas"));
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 1);
    id = run.tmuxCommand("list-sessions", ...NOT_KEEPER, "-F", "#{session_id}").trim();
  });

  afterAll(async () => {
    await run?.finish();
  });

  // session-workspace::REQ-003/AC-03
  it.each([
    { view: "the creation card", button: 'button[aria-label="新建会话池"]' },
    { view: "the settings", button: SETTINGS_BUTTON },
  ])("scrolls with the wheel and hands over several pasted lines as one text after $view", async ({ view, button }) => {
    await run.driver.click(button);
    expect(await run.driver.waitFor<string | null>(SHOWN, (text) => text === null)).toBeNull();
    await run.driver.click(ROW);
    expect(await run.driver.waitFor<string | null>(SHOWN, (text) => text?.includes("line 120") === true)).toContain("line 120");

    await run.driver.execute(WHEEL_UP);

    expect(await waitUntil(() => Number(run.tmuxCommand("display-message", "-p", "-t", id, "#{scroll_position}")) > 0)).toBe(true);
    expect(await run.driver.waitFor<string | null>(SHOWN, (text) => text?.includes("line 120") === false)).not.toContain("line 120");
    run.tmuxCommand("send-keys", "-t", id, "-X", "cancel");

    const state = () => run.tmuxCommand("display-message", "-p", "-t", id, "in mode #{pane_in_mode} scroll #{scroll_position} clients #{session_attached}").trim();
    console.log(view, "before the paste:", state());
    await run.driver.execute(PASTE, `pasted after ${view},\ntwo lines after ${view}`);

    // The pane's terminal echoes what it is given: the text with the marks round it, and nothing else, such as an answer
    // of the window's terminal to what tmux had asked the one before.
    const echoed = [`^[[200~pasted after ${view},`, `two lines after ${view}^[[201~`];
    const pane = () => run.tmuxCommand("capture-pane", "-p", "-t", id).trimEnd().split("\n");
    await waitUntil(() => pane().at(-1) === echoed[1]);
    expect(pane().slice(-2)).toEqual(echoed);
    await typeInTerminal(run, "\r");
  });
});

describe("the session workspace's standalone sessions", () => {
  const SCREENS: Record<string, SessionScript> = {
    "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
    "atlas.session": { status: "idle", screen: "atlas.session is a plain conversation" },
    "notes.session": { status: "idle", screen: "notes.session is a plain conversation" },
    "harbor.dispatcher": { status: "idle", screen: "harbor.dispatcher is waiting for the next task" },
  };
  const CARD = 'section[aria-label="新建普通会话"]';
  /** Each session the app started on the run's tmux server: its id, its name as a dispatcher or as a standalone session, and its process. */
  const started = () =>
    run
      .tmuxCommand("list-sessions", ...NOT_KEEPER, "-F", "#{session_id}\t#{@sw-dispatcher}\t#{@sw-session}\t#{pane_pid}")
      .trim()
      .split("\n")
      .map((line) => line.split("\t") as [string, string, string, string]);
  const workspaceFile = () =>
    JSON.parse(readFileSync(join(run.home, ".claude-session-pool", "workspace.json"), "utf8")) as {
      dispatchers: { name: string }[];
      sessions: { project: string; name: string; folder: string }[];
    };
  let run: Run;
  let atlas: string;

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 1);
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("starts the session chosen in a project's menu without the plugin and the dispatcher mark, lists it after the dispatcher and keeps it in the workspace file", async () => {
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    await run.driver.click('button.swdesk-projectadd[aria-label="在 atlas 新建会话"]');
    const items = await run.driver.waitFor<string[]>(
      "return [...document.querySelectorAll('.swdesk-menu [role=menuitem]')].map((item) => item.textContent)",
      (shown) => shown.length > 0,
    );
    expect(items).toEqual(["会话池", "普通会话"]);
    await run.driver.screenshot(join(OUTPUT, "us-006-create-menu.png"));

    await run.driver.click(".swdesk-menu [role=menuitem]:nth-child(2)");

    const card = await run.driver.waitFor<{ title: string | null; folder: string | null; name: string | null }>(
      `const card = document.querySelector('${CARD}'); return { title: card?.querySelector('.swdesk-cardtitle')?.textContent ?? null, folder: card?.querySelector('.swdesk-path')?.textContent ?? null, name: card?.querySelector('input[type=text], input:not([type])')?.value ?? null }`,
      (shown) => shown.name !== null && shown.name !== "",
    );
    expect(card).toEqual({ title: "新建普通会话", folder: atlas, name: "session" });
    await run.driver.screenshot(join(OUTPUT, "us-006-create-card.png"));

    await run.driver.click(`${CARD} .swdesk-actions button:last-child`);

    const expected = ["atlas / dispatcher · atlas · 空闲", "atlas / session · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    // The new session is selected, and typing reaches it.
    const shown = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (detail) => detail.name === "session" && (detail.terminal ?? "").includes("atlas.session is a plain conversation"),
    );
    expect(shown).toMatchObject({ kicker: "atlas /", name: "session" });
    const sessions = started();
    expect(sessions.map(([, dispatcher, standalone]) => [dispatcher, standalone])).toEqual([
      ["dispatcher", ""],
      ["", "session"],
    ]);
    const [dispatcher, standalone] = sessions as [[string, string, string, string], [string, string, string, string]];
    await typeInTerminal(run, "typed to session");
    expect(await waitUntil(() => run.tmuxCommand("capture-pane", "-p", "-t", standalone[0]).includes("typed to session"))).toBe(true);
    expect(run.tmuxCommand("capture-pane", "-p", "-t", dispatcher[0])).not.toContain("typed to session");
    // A dispatcher is given the plugin, the mark and the board socket; the standalone session none of them.
    const ofDispatcher = commandAndEnvironment(dispatcher[3]);
    const ofStandalone = commandAndEnvironment(standalone[3]);
    expect(ofStandalone).toContain("-n atlas.session");
    for (const given of ["--plugin-dir", "CLAUDE_SESSION_POOL_DISPATCHER_PID=", "CLAUDE_SESSION_POOL_DISPATCHER_NAME=", "CLAUDE_SESSION_POOL_TMUX=", "CLAUDE_SESSION_POOL_TMUX_SOCKET=", "CLAUDE_SESSION_POOL_BOARD_SOCKET="]) {
      expect(ofDispatcher).toContain(given);
      expect(ofStandalone).not.toContain(given);
    }
    const file = workspaceFile();
    expect(file.dispatchers.map((each) => each.name)).toEqual(["dispatcher"]);
    // Nothing was said in it yet, so there is no conversation to bring back.
    expect(file.sessions).toEqual([{ project: atlas, name: "session", folder: atlas, conversationSince: expect.stringMatching(/Z$/) as unknown }]);
    await run.driver.screenshot(join(OUTPUT, "us-006-sidebar-1200.png"));
    await run.driver.resize(410, 780);
    await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === 410);
    await run.driver.screenshot(join(OUTPUT, "us-006-sidebar-410.png"));
    await run.driver.resize(1200, 780);
  });

  it("lists the session offline once it has ended, and its view's restore resumes the conversation it went to, also in the background, not the one of its name that it left, as a standalone session", async () => {
    const left = await converse(run, atlas, "atlas.session", "先试一句");
    // `/resume` in the session goes to a conversation that bears no name, and Claude Code writes into the one it leaves last.
    const resumed = "0c46968e-f033-4a32-bcc4-dcbcfe4040c6";
    writeTranscript(run, atlas, resumed, null, "找一下记录");
    run.goTo("atlas.session", resumed);
    writeTranscript(run, atlas, left, "atlas.session", "先试一句");
    expect(await recordedConversation(run, "atlas.session")).toBe(resumed);
    // ← moves the session to the background, where it goes on in another one (docs/specs/session-workspace.md, "A session
    // moved to the background").
    const conversation = "c6882693-358a-4174-a119-b8340828ac32";
    writeTranscript(run, atlas, conversation, "atlas.session", "记要点");
    run.moveToBackground("atlas.session", conversation);
    expect(await recordedConversation(run, "atlas.session")).toBe(conversation);
    run.tmuxCommand("kill-session", "-t", started().find(([, , standalone]) => standalone === "session")![0]);

    const offline = ["atlas / dispatcher · atlas · 空闲", "atlas / session · 记要点 · 已离线"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(offline))).toEqual(offline);
    // The session selected before it ended is still selected, offline.
    expect(await run.driver.waitFor<string | null>(REASON, (reason) => reason !== null)).toBe("已离线\n进程已结束，可恢复上次对话。\n恢复会话\n移除");
    await run.driver.screenshot(join(OUTPUT, "us-006-offline.png"));

    await run.driver.click(".swdesk-offline button");

    const restored = ["atlas / dispatcher · atlas · 空闲", "atlas / session · 记要点 · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(restored), 90_000)).toEqual(restored);
    expect(run.sessionsResumed()).toEqual([`atlas.session ${conversation}`]);
    const again = started().find(([, , standalone]) => standalone === "session")!;
    const line = commandAndEnvironment(again[3]);
    expect(line).toContain(`-n atlas.session --resume ${conversation}`);
    expect(line).not.toContain("--plugin-dir");
    expect(line).not.toContain("CLAUDE_SESSION_POOL_DISPATCHER_PID=");
    await run.driver.screenshot(join(OUTPUT, "us-006-restored.png"));
  });

  // session-workspace::US-002/AC-01: the wiring from the workspace file's order of projects to the sidebar. Only this
  // case goes red when the snapshot does not carry that order or the window does not follow it: the snapshot lists
  // harbor's dispatcher before notes' standalone session.
  it("lists a project that began with a standalone session before a project whose dispatcher started later", async () => {
    const PROJECTS = "return [...document.querySelectorAll('.swdesk-projectname')].map((name) => name.textContent)";
    await run.driver.execute(
      "return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'session', cols: 100, rows: 30 })",
      run.folder("notes"),
    );
    await run.driver.waitFor<string[]>(PROJECTS, (names) => names.length === 2);
    await startDispatcher(run, run.folder("harbor"), "dispatcher");

    const expected = ["atlas", "notes", "harbor"];
    expect(await run.driver.waitFor<string[]>(PROJECTS, (names) => names.length === 3)).toEqual(expected);
    // Still so once the listing has both sessions' states, as at every later refresh.
    const rows = ["atlas / dispatcher · atlas · 空闲", "atlas / session · 记要点 · 空闲", "notes / session · notes · 空闲", "harbor / dispatcher · harbor · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(rows))).toEqual(rows);
    expect(await run.driver.execute<string[]>(PROJECTS)).toEqual(expected);
    await run.driver.screenshot(join(OUTPUT, "us-002-project-order.png"));
  });
});

// session-workspace-creation::US-006/AC-05 in the app's own backend: once Node is gone, a dispatcher is neither started nor
// restored, and a standalone session is both. Only this case goes red when the backend asks for Node before it starts or
// restores a standalone session, or restores a group without it.
describe("the session workspace on a Mac without Node", () => {
  const SCREENS: Record<string, SessionScript> = {
    "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
    "atlas.session": { status: "idle", screen: "atlas.session is a plain conversation" },
    "atlas.notes": { status: "idle", screen: "atlas.notes is another plain conversation" },
  };
  const start = (command: string, name: string) =>
    run.driver.execute<{ started?: string; refused?: string }>(
      "return window.__TAURI_INTERNALS__.invoke(arguments[0], { path: arguments[1], name: arguments[2], cols: 100, rows: 30 }).then((id) => ({ started: id }), (reason) => ({ refused: String(reason) }))",
      command,
      atlas,
      name,
    );
  const sessionNamed = (name: string) =>
    run
      .tmuxCommand("list-sessions", "-F", "#{session_id}\t#{@sw-dispatcher}#{@sw-session}")
      .trim()
      .split("\n")
      .map((line) => line.split("\t"))
      .find(([, named]) => named === name)![0]!;
  let run: Run;
  let atlas: string;

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    expect(await start("start_standalone", "session")).toHaveProperty("started");
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("starts and restores a standalone session, and neither starts nor restores a dispatcher", async () => {
    run.hideNode();
    await run.restartApp();
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 2);

    expect(await start("start_dispatcher", "second")).toEqual({ refused: "找不到 node" });
    expect(await start("start_standalone", "notes")).toHaveProperty("started");
    const running = ["atlas / dispatcher · atlas · 空闲", "atlas / session · atlas · 空闲", "atlas / notes · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(running))).toEqual(running);

    await converse(run, atlas, "atlas.dispatcher", "排任务");
    const ofSession = await converse(run, atlas, "atlas.session", "记要点");
    run.tmuxCommand("kill-session", "-t", sessionNamed("dispatcher"));
    run.tmuxCommand("kill-session", "-t", sessionNamed("session"));
    const offline = ["atlas / dispatcher · 排任务 · 已离线", "atlas / session · 记要点 · 已离线", "atlas / notes · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(offline))).toEqual(offline);
    // Only the standalone session is one a restore would bring back: no pool's restore is offered.
    const restores = await run.driver.waitFor<{ buttons: [string, boolean][]; notice: boolean }>(RESTORES, (shown) => shown.buttons.length > 0);
    expect(restores.buttons).toEqual([
      ["恢复项目 · atlas", false],
      ["恢复会话 · atlas / session", false],
    ]);

    await run.driver.click('button[aria-label="恢复项目 · atlas"]');

    // The dispatcher, offline when the project's restore started, is left offline and labelled (session-workspace::US-003/AC-07).
    const restored = ["atlas / dispatcher · 排任务 · 恢复失败", "atlas / session · 记要点 · 空闲", "atlas / notes · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(restored), 90_000)).toEqual(restored);
    expect(run.sessionsResumed()).toEqual([`atlas.session ${ofSession}`]);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    expect(await run.driver.waitFor<string | null>(REASON, (shown) => shown !== null)).toContain("找不到 Node，暂时无法恢复。");
  });
});

// session-workspace::US-003/AC-05: a restored dispatcher that Claude Code does not list as idle within 60 seconds.
describe("the session workspace when a restored dispatcher is not ready in time", () => {
  const WORKER_01 = "7a1f3c2e-5b7d-4e08-a6c4-1d2e3f405164";
  // The dispatcher is listed as busy once it runs, resumed too, as one whose conversation goes on working would be.
  const SCREENS: Record<string, SessionScript> = {
    "atlas.dispatcher": { status: "busy", screen: "atlas.dispatcher is still working through its queue" },
    "atlas.dispatcher.worker-01": { status: "idle", screen: "worker-01 of dispatcher finished the search regression" },
  };
  let run: Run;
  let dispatcher: string;

  beforeAll(async () => {
    run = await Run.start(SCREENS);
    const atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await openWorkers(run, atlas, "atlas.dispatcher", [["worker-01", "搜索回归"]]);
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 2);
    dispatcher = await converse(run, atlas, "atlas.dispatcher", "启动 1 个 worker");
    writeTranscript(run, atlas, WORKER_01, "atlas.dispatcher.worker-01", "跑搜索回归");
    writeLookRecord(run, atlas, "atlas.dispatcher", [["worker-01", WORKER_01, true]]);
    // The Mac restarts: the app closes and every session ends with the app's tmux server.
    await run.closeApp();
    run.tmuxCommand("kill-server");
    await run.openApp();
    await run.driver.resize(1200, 780);
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("labels the dispatcher's worker as not restored, leaves the dispatcher's tmux session running and defers its workers", async () => {
    await run.driver.waitFor<{ buttons: [string, boolean][]; notice: boolean }>(RESTORES, (shown) =>
      shown.buttons.some(([label, disabled]) => label === "恢复会话池 · atlas / dispatcher" && !disabled),
    );

    await run.driver.click('button[aria-label="恢复会话池 · atlas / dispatcher"]');
    // While it runs, the app keeps what it covers, whatever the window lets the owner choose (session-workspace-removal::US-001/AC-08).
    const roster = join(run.home, ".claude-session-pool", "groups", `${groupKey(run.folder("atlas"), "atlas.dispatcher")}.json`);
    expect(
      await run.driver.execute<string>(
        "return window.__TAURI_INTERNALS__.invoke('remove_session', { key: arguments[0], name: 'dispatcher' }).then(() => 'removed', (reason) => reason)",
        run.folder("atlas"),
      ),
    ).toBe("正在恢复 dispatcher。");
    expect(existsSync(roster)).toBe(true);

    const expected = ["atlas / dispatcher · 启动 1 个 worker · 工作中", "atlas / dispatcher / worker-01 · 恢复失败"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected), 90_000)).toEqual(expected);
    expect(run.tmuxCommand("list-sessions", ...NOT_KEEPER, "-F", "#{@sw-project}.#{@sw-dispatcher}").trim().split("\n")).toEqual(["atlas.dispatcher"]);
    expect(run.sessionsResumed()).toEqual([`atlas.dispatcher ${dispatcher}`]);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]');
    expect(await run.driver.waitFor<string | null>(REASON, (shown) => shown !== null)).toBe("恢复失败\n主会话未能恢复，这个 worker 暂不恢复。\n恢复会话池");
  });
});

// The failure-mode row "Claude Code's sessions cannot be listed when the owner starts a dispatcher" of
// docs/specs/session-workspace-creation.md, whose failed start is session-workspace-creation::US-001/AC-07; a standalone session is
// started as a dispatcher is (session-workspace-creation::US-006/AC-01).
describe("the session workspace when Claude Code's sessions cannot be listed", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({}, { listingFails: "agents: no session list in this scenario" });
  });

  afterAll(async () => {
    await run?.finish();
  });

  it.each(["start_dispatcher", "start_standalone"])("%s starts nothing, and says that the sessions could not be listed and why", async (command) => {
    const outcome = await run.driver.execute<{ started?: string; refused?: string }>(
      "return window.__TAURI_INTERNALS__.invoke(arguments[1], { path: arguments[0], name: 'dispatcher', cols: 100, rows: 30 }).then((id) => ({ started: id }), (reason) => ({ refused: String(reason) }))",
      run.folder("atlas"),
      command,
    );
    expect(outcome).toEqual({ refused: "无法列出 Claude Code 的会话：agents: no session list in this scenario" });
    // No session was started; the window's refresh starts the keeper, whose session alone the private server may run
    // (session-workspace-idle-stop::REQ-004/AC-01).
    expect(await waitUntil(() => run.keeperOptions().length > 0)).toBe(true);
    expect(run.keeperOptions()).toEqual([expect.stringMatching(KEEPER_IDENTITY)]);
  });
});

// session-workspace-creation::US-001/AC-09 to session-workspace-creation::US-001/AC-11: the app reads the files of Claude Code and of Codex
// when the card opens, and the row the owner chooses names the folder the dispatcher starts in. The rules of what is
// listed and in which order are cases of src-tauri/tests/known_projects.rs and tests/known-projects.test.ts.
describe("the session workspace's known projects", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({
      "first.dispatcher": { status: "idle", screen: "first.dispatcher is waiting for the next task" },
      "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" },
    });
  });

  afterAll(async () => {
    await run?.finish();
  });

  it("lists the projects the two tools' files name, last typed in first, and starts the dispatcher in the folder of the row chosen", async () => {
    await run.driver.resize(1200, 780);
    await startDispatcher(run, run.folder("first"), "dispatcher");
    const atlas = run.folder("atlas");
    const harbor = run.folder("harbor");
    const sketches = run.folder("sketches");
    // A folder that was taken away since the tool listed it.
    const gone = join(run.home, "gone");
    // The files as the tools write them: Claude Code's holds more than projects, and Codex's has other tables.
    writeFileSync(
      join(run.home, ".claude.json"),
      JSON.stringify({
        numStartups: 3,
        oauthAccount: { emailAddress: "owner@example.com" },
        projects: { [atlas]: { allowedTools: [] }, [harbor]: { allowedTools: [] }, [gone]: { allowedTools: [] } },
      }),
    );
    mkdirSync(join(run.home, ".codex"));
    writeFileSync(
      join(run.home, ".codex", "config.toml"),
      `model = "gpt-5"\n\n[projects."${harbor}"]\ntrust_level = "trusted"\n\n[projects."${sketches}"]\ntrust_level = "trusted"\n\n[notice]\nhide_full_access_warning = true\n`,
    );
    mkdirSync(join(run.home, ".claude"));
    const typedIn = (project: string, timestamp: number) => JSON.stringify({ display: "fix the build", pastedContents: {}, timestamp, project });
    writeFileSync(join(run.home, ".claude", "history.jsonl"), `${typedIn(atlas, 100)}\n${typedIn(sketches, 200)}\n`);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 1);

    await run.driver.click("button.swdesk-add");

    // sketches, which only Codex lists, was typed in last; harbor, which both list, has no time; gone is not a folder.
    const expected = [`sketchesCodex${sketches}`, `atlasClaude Code${atlas}`, `harborClaude CodeCodex${harbor}`];
    expect(await run.driver.waitFor<string[]>(KNOWN_ROWS, (rows) => rows.length > 0)).toEqual(expected);
    expect(await run.driver.execute<string | null>("return document.activeElement?.getAttribute('placeholder') ?? null")).toBe("搜索项目名或路径…");
    await run.driver.screenshot(join(OUTPUT, "us-001-known-projects-1200.png"));
    await run.driver.resize(410, 780);
    await run.driver.screenshot(join(OUTPUT, "us-001-known-projects-410.png"));
    await run.driver.resize(1200, 780);

    await run.driver.click("[role=option]:nth-child(2)");

    const chosen = await run.driver.waitFor<{ marked: string[]; folder: string | null; name: string | null }>(
      "return { marked: [...document.querySelectorAll('[role=option][aria-selected=true]')].map((row) => row.textContent), folder: document.querySelector('.swdesk-wherepath')?.textContent ?? null, name: document.activeElement?.value ?? null }",
      (shown) => shown.name === "dispatcher",
    );
    expect(chosen).toEqual({ marked: [`atlasClaude Code${atlas}`], folder: atlas, name: "dispatcher" });
    await run.driver.screenshot(join(OUTPUT, "us-001-known-projects-chosen.png"));

    await run.driver.click(".swdesk-actions button:last-child");

    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.some((label) => label.startsWith("atlas / dispatcher · ")));
    const folders = run.tmuxCommand("list-sessions", ...NOT_KEEPER, "-F", "#{@sw-project}.#{@sw-dispatcher} #{@sw-folder}").trim().split("\n").sort();
    expect(folders).toEqual([`atlas.dispatcher ${atlas}`, `first.dispatcher ${run.folder("first")}`]);
  });
});

const SEARCH = 'input[placeholder="搜索项目名或路径…"]';
const CREATE = 'section[aria-label="新建会话池"]';
const START = `${CREATE} .swdesk-actions button:last-child`;
const SETTINGS = 'section[aria-label="设置"]';
const TERMINAL_TEXT = "return document.querySelector('.xterm-rows')?.innerText ?? ''";

async function fillDraft(run: Run, empty = false): Promise<string> {
  const folder = run.folder("draft-01");
  const projects = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [run.folder(`draft-${String(i + 1).padStart(2, "0")}`), {}]));
  writeFileSync(join(run.home, ".claude.json"), JSON.stringify({ projects }));
  if (empty) {
    // The automatic card reads known projects when the empty workspace opens.
    await run.restartApp();
  } else {
    await startDispatcher(run, run.folder("beacon"), "dispatcher");
    await selectBoardRow(run, "beacon / dispatcher");
    await run.driver.click("button.swdesk-add");
  }
  expect(await run.driver.waitFor<string[]>(KNOWN_ROWS, rows => rows.length === 12)).toHaveLength(12);
  await run.driver.click('[role=option]:first-child');
  expect(await run.driver.waitFor("return document.querySelector('.swdesk-wherepath')?.textContent", path => path === folder)).toBe(folder);
  await run.driver.type(`${CREATE} input:not([placeholder]):not([type=radio]):not([type=hidden]):not([aria-hidden=true])`, "release");
  await run.driver.type(SEARCH, "draft-");
  await run.driver.execute(`const search = document.querySelector(arguments[0]);
    search.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true}));`, SEARCH);
  return folder;
}

async function expectDraft(run: Run, folder: string): Promise<void> {
  const shown = await run.driver.waitFor(`const search = document.querySelector('${SEARCH}');
    if (!search?.checkVisibility()) return null;
    return [search.value, document.querySelector('.swdesk-wherepath')?.textContent,
      document.querySelector('[role=option][aria-selected=true] .swdesk-knownname')?.textContent,
      document.getElementById(search.getAttribute('aria-activedescendant'))?.querySelector('.swdesk-knownname')?.textContent,
      document.querySelector('${CREATE} input:not([placeholder]):not([type=radio]):not([type=hidden]):not([aria-hidden=true])')?.value];`, value => value !== null);
  expect(shown).toEqual(["draft-", folder, "draft-01", "draft-02", "release"]);
}

async function expectTerminal(run: Run, line: string): Promise<void> {
  expect(await run.driver.waitFor<string>(TERMINAL_TEXT, text => text.includes(line))).toContain(line);
}

async function openDraftSettings(run: Run): Promise<void> {
  await run.driver.click(SETTINGS_BUTTON);
  expect(await run.driver.waitFor(`return !!document.querySelector('${SETTINGS} [role=radio][aria-checked=true]')`, Boolean)).toBe(true);
  expect(await run.driver.execute(`return document.querySelector('${SEARCH}')?.checkVisibility() ?? false`)).toBe(false);
}

// session-workspace-task-board::US-005/AC-01, session-workspace-creation::US-001/AC-05.
boardScenario("keeps the creation draft under the task-board drawer, and Cancel then returns to the session", async run => {
  const folder = await fillDraft(run);
  const scroll = await run.driver.execute<number>("const list = document.querySelector('.swdesk-known'); list.scrollTop = 64; return list.scrollTop");
  expect(scroll).toBeGreaterThan(0);
  for (const close of [DRAWER_CLOSE, boardButton("beacon / dispatcher")]) {
    await openBoard(run, "beacon / dispatcher");
    expect(await expectBoardText(run, "beacon / dispatcher")).toContain("任务板");
    // The card stays under the drawer, takes no input there, and no row is selected.
    expect(await run.driver.execute(`const search = document.querySelector('${SEARCH}'), box = search.getBoundingClientRect();
      return [!!search.closest('[inert]'), !!document.querySelector('aside.swdesk-drawer').contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
        document.querySelector('.swdesk-row[aria-pressed=true]')]`)).toEqual([true, true, null]);
    await run.driver.click(close);
    await expectDraft(run, folder);
    expect(await run.driver.execute(`return [!!document.querySelector('aside.swdesk-drawer'), !!document.querySelector('${SEARCH}').closest('[inert]'), document.querySelector('.swdesk-known').scrollTop]`)).toEqual([false, false, scroll]);
  }
  await run.driver.click(`${CREATE} .swdesk-actions button:first-child`);
  await expectTerminal(run, "beacon.dispatcher is waiting for the next task");
});

boardScenario("keeps an empty workspace's creation draft through settings Cancel, 设置 chosen again and Save", async run => {
  const folder = await fillDraft(run, true);
  await openDraftSettings(run);
  const selectMax = `const max = [...document.querySelectorAll('${SETTINGS} [role=radio]')].find(r => r.textContent === '最高'); max.click();`;
  await run.driver.execute(selectMax);
  const effort = `return document.querySelector('${SETTINGS} [role=radio][aria-checked=true]')?.textContent`;
  expect(await run.driver.execute(effort)).toBe("最高");
  await run.driver.click(SETTINGS_BUTTON);
  await expectDraft(run, folder);
  for (const exit of [`${SETTINGS} .swdesk-actions button:first-child`, SETTINGS_BUTTON, `${SETTINGS} .swdesk-actions button:last-child`]) {
    await openDraftSettings(run);
    expect(await run.driver.execute(effort)).toBe("自动");
    await run.driver.execute(selectMax);
    await run.driver.click(exit);
    await expectDraft(run, folder);
  }
});

boardScenario("selecting a sidebar row in settings discards the creation draft", async run => {
  await fillDraft(run);
  await openDraftSettings(run);
  await selectBoardRow(run, "beacon / dispatcher");
  await expectTerminal(run, "beacon.dispatcher is waiting for the next task");
  await run.driver.click("button.swdesk-add");
  expect(await run.driver.waitFor<string[]>(KNOWN_ROWS, rows => rows.length === 12)).toHaveLength(12);
  expect(await run.driver.execute(`return [document.querySelector('${SEARCH}').value, document.querySelector('.swdesk-wherepath')?.textContent ?? null]`)).toEqual(["", null]);
});

// The task-board drawer of the dispatcher the workspace already has, or settings: what the owner opens while a start is
// pending with a button that, chosen again, closes it, and the attribute that marks it as open.
for (const [destination, button, mark] of [["the task-board drawer", boardButton("beacon / dispatcher"), ["aria-pressed", "true"]], ["设置", SETTINGS_BUTTON, ["aria-current", "page"]]] as const) {
  for (const fails of [false, true]) {
    boardScenario(`keeps ${destination} open when a pending start ${fails ? "fails and can be retried" : "succeeds and selects the new dispatcher"}`, async run => {
      const folder = await fillDraft(run);
      if (fails) rmdirSync(folder);
      // Both clicks run on the same JS stack: the await of the native start cannot resume between them.
      await run.driver.execute(`const start = document.querySelector(arguments[0]);
        if (start.disabled) throw Error('Start is disabled');
        start.click(); document.querySelector(arguments[1]).click();`, START, button);
      if (fails) {
        const reason = `文件夹 ${folder} 已不存在。`;
        // Wait until the start has actually settled before testing where it left the owner.
        expect(await run.driver.waitFor(`return document.querySelector('${CREATE} .swdesk-error')?.textContent ?? ''`, text => text === reason)).toBe(reason);
        expect(await run.driver.execute(`return document.querySelector(arguments[0]).getAttribute(arguments[1])`, button, mark[0])).toBe(mark[1]);
        await run.driver.click(button);
        await expectDraft(run, folder);
        expect(await run.driver.execute(`return document.querySelector('${CREATE}').innerText`)).toContain(reason);
        mkdirSync(folder);
        await run.driver.click(START);
      } else {
        expect(await run.driver.waitFor<string[]>(ROW_LABELS, rows => rows.some(label => label.startsWith("draft-01 / release ·")))).toContainEqual(expect.stringMatching(/^draft-01 \/ release ·/));
        expect(await run.driver.waitFor(`return !document.querySelector('${START}')`, Boolean)).toBe(true);
        // The drawer keeps the board it was opened on, not the new dispatcher's.
        if (button !== SETTINGS_BUTTON) expect(await expectBoardText(run, "beacon / dispatcher")).toContain("任务板");
        expect(await run.driver.execute(`return document.querySelector(arguments[0]).getAttribute(arguments[1])`, button, mark[0])).toBe(mark[1]);
        await run.driver.click(button);
      }
      await expectTerminal(run, "draft-01.release");
      expect(await run.driver.execute("return document.querySelector('.swdesk-row[aria-pressed=true]')?.ariaLabel")).toMatch(/^draft-01 \/ release ·/);
    });
  }
}

// session-workspace-creation::US-001/AC-02: the app looks for the tools it needs when it opens and when the owner chooses Recheck.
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
    expect(await run.driver.execute<string | null>(EMPTY_SIDEBAR)).toBe("找不到 tmux无法列出会话。");
    expect(await run.driver.execute<string | null>(ONLINE)).toBeNull();
    // The copy buttons can write to the clipboard: the page is a secure context, which has the clipboard's API.
    expect(await run.driver.execute<unknown[]>("return [window.isSecureContext, typeof navigator.clipboard?.writeText]")).toEqual([
      true,
      "function",
    ]);
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-missing.png"));

    // Recheck cannot be chosen while the app looks again, so its turning back on is the recheck's answer: the picture
    // is of the card after a recheck that still finds tmux missing.
    await run.driver.execute(
      "const button = document.querySelector(arguments[0]); window.recheckStates = []; new MutationObserver(() => window.recheckStates.push(button.disabled)).observe(button, { attributes: true, attributeFilter: ['disabled', 'data-disabled'] })",
      RECHECK,
    );
    await run.driver.click(RECHECK);
    await run.driver.waitFor<boolean[]>("return window.recheckStates", (states) => states.includes(true) && states.at(-1) === false);
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-recheck-missing.png"));

    run.revealTmux();
    await run.driver.click(RECHECK);
    const card = await run.driver.waitFor<{ title: string | null; buttons: string[] }>(
      "return { title: document.querySelector('.swdesk-cardtitle')?.textContent ?? null, buttons: [...document.querySelectorAll('.swdesk-card button')].map((button) => button.textContent) }",
      (shown) => shown.title === "新建会话池",
    );
    expect(card).toEqual({ title: "新建会话池", buttons: ["选择…", "启动"] });
    expect(await run.driver.execute<string | null>(EMPTY_SIDEBAR)).toBe("还没有项目新建的会话会按项目列在这里。");
    // Nothing is counted while no project is listed.
    expect(await run.driver.execute<string | null>(ONLINE)).toBeNull();
    await run.driver.screenshot(join(OUTPUT, "us-001-tools-rechecked.png"));
  });
});

// session-workspace-creation::US-001/AC-02: a missing tool other than tmux stops only a new dispatcher; the sessions running are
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
    // A started session's login shell runs `claude` a moment later; Claude Code goes only once it runs in both.
    expect(await waitUntil(() => run.sessionsStarted().length === 2)).toBe(true);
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
    expect(await run.driver.execute<string | null>(ONLINE)).toBe("2 在线");
    const first = await run.driver.waitFor<{ kicker: string | null; name: string | null; terminal: string | null }>(
      DETAIL,
      (shown) => (shown.terminal ?? "").includes("atlas.dispatcher is waiting for the next task"),
    );
    expect(first).toMatchObject({ kicker: "atlas /", name: "dispatcher" });
    await run.driver.screenshot(join(OUTPUT, "us-001-without-claude-sidebar.png"));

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

// worker-settings::US-004: the settings card writes the file the plugin's server reads when it opens a worker
// session, and with it the hibernation settings file the keeper reads (session-workspace-idle-stop::US-003); tests/claude-session-pool.test.ts shows the server starting a worker with what the file holds. No worker is
// opened here, as a run never starts real Claude Code. The model gateway is a server of the case's own on 127.0.0.1,
// named by the `env` of the run's `~/.claude/settings.json`, which lists models as Magpie does (worker-settings::US-004/AC-10).
describe("the session workspace's worker settings", () => {
  let run: Run;
  let gateway: Server;
  /** The requests the gateway got: the request line and the Authorization header. */
  const asked: string[] = [];

  beforeAll(async () => {
    run = await Run.start({});
    gateway = createServer((request, response) => {
      asked.push(`${request.method} ${request.url} ${request.headers.authorization ?? ""}`);
      if (request.url?.startsWith("/slow/")) return;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          object: "list",
          data: [
            { id: "auto/claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", owned_by: "claude" },
            { id: "codex/gpt-6.2-astra", display_name: "GPT 6.2 Astra", owned_by: "codex" },
            { id: "bare-model", owned_by: "other" },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    gateway?.close();
    await run?.finish();
  });

  const modelNote = `const field = [...document.querySelectorAll('.swdesk-setting')].find(el => el.querySelector('.swdesk-label')?.textContent === '模型');
    return field?.querySelector('.swdesk-help')?.textContent ?? '';`;

  it("names a worker settings file the server refuses, and saves the owner's values with the hibernation timeout in one save for the plugin", async () => {
    await run.driver.resize(1200, 780);
    const claudeDir = join(run.home, ".claude");
    mkdirSync(claudeDir, { recursive: true });
    const { port } = gateway.address() as AddressInfo;
    writeFileSync(
      join(claudeDir, "settings.json"),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/`, ANTHROPIC_AUTH_TOKEN: "e2e-token", NO_PROXY: "*" } }),
    );
    // The workspace the card is opened over has loaded.
    expect(await run.driver.waitFor<string | null>(EMPTY_SIDEBAR, (shown) => shown !== null)).toBe("还没有项目新建的会话会按项目列在这里。");
    const state = join(run.home, ".claude-session-pool");
    const refused = JSON.stringify({ version: 1, model: "opus", effort: "huge", permissionMode: "auto" });
    writeFileSync(workerSettingsPath(state), refused);

    await run.driver.click(SETTINGS_BUTTON);

    const alert = await run.driver.waitFor<string | null>(
      "return document.querySelector('[role=log][aria-label=\"工作者设置文件无法使用\"]')?.textContent ?? null",
      (shown) => shown !== null,
    );
    expect(alert).toBe(
      "工作者设置文件 ~/.claude-session-pool/worker-settings.json 无法使用：effort 的值 huge 不是允许的取值。主会话新开 worker 会被拒绝，直到在这里保存。保存时原文件会改名留在原处。",
    );
    // The card's two groups under its title.
    expect(await run.driver.execute<string[]>("return [...document.querySelectorAll('section[aria-label=\"设置\"] h2, section[aria-label=\"设置\"] h3')].map((heading) => heading.textContent)")).toEqual([
      "设置",
      "新 worker 的默认值",
      "会话休眠",
    ]);
    await run.driver.screenshot(join(OUTPUT, "us-004-worker-settings-unusable.png"));

    // The gateway's models are added to the model drop-down, under a group for each route.
    await clickDropDown(run, "模型");
    const groups = await run.driver.waitFor<string[]>(
      "return [...document.querySelectorAll('[role=group]')].map((group) => group.firstElementChild?.textContent)",
      (shown) => shown.length === 4,
    );
    expect(groups).toEqual(["别名", "auto", "codex", "其他"]);
    await run.driver.screenshot(join(OUTPUT, "us-004-worker-settings-model-list.png"));
    await clickText(run, "option", "Claude Sonnet 5.5auto/claude-sonnet-5-5");
    await clickText(run, "radio", "最高");
    await clickDropDown(run, "权限模式");
    await clickText(run, "option", "免确认编辑");
    await clickDropDown(run, "空闲多久后休眠");
    await clickText(run, "option", "4 小时");
    await run.driver.screenshot(join(OUTPUT, "us-004-settings-before-save.png"));
    await clickText(run, "button", "保存");

    // A save that succeeds leaves the card for the creation card of the empty workspace.
    expect(
      await run.driver.waitFor<boolean>(
        "return document.querySelector('section[aria-label=\"设置\"]') === null && document.querySelector('[aria-label=\"新建会话池\"]') !== null",
        (left) => left,
      ),
    ).toBe(true);
    const files = readdirSync(state).filter((name) => name.startsWith("worker-settings.json")).sort();
    expect(files).toHaveLength(2);
    expect(files[0]).toBe("worker-settings.json");
    expect(files[1]).toMatch(/^worker-settings\.json\.unreadable-\d{8}T\d{6}Z$/);
    expect(readFileSync(join(state, files[1]!), "utf8")).toBe(refused);
    // The plugin's server reads the file back, so it allows a model of a gateway's form.
    expect(readWorkerSettings(workerSettingsPath(state))).toEqual({ model: "auto/claude-sonnet-5-5", effort: "max", permissionMode: "acceptEdits" });
    expect(asked).toEqual(["GET /v1/models?limit=1000 Bearer e2e-token"]);
    // The same save wrote the hibernation settings file the keeper reads (worker-settings::US-004/AC-06).
    expect(readHibernationSettings(hibernationSettingsPath(state))).toEqual({ hours: 4 });
    await run.driver.screenshot(join(OUTPUT, "us-004-worker-settings-saved.png"));
  });

  it("offers the gateway during the startup check and reads changed model settings on the next opening", async () => {
    const dir = join(run.home, ".claude");
    mkdirSync(dir, { recursive: true });
    const config = join(dir, "settings.json");
    const { port } = gateway.address() as AddressInfo;
    const profile = join(run.home, run.shell.endsWith("zsh") ? ".zprofile" : ".bash_profile");
    const original = readFileSync(profile, "utf8");
    await run.closeApp();
    // Leave the initial tool check in flight while the owner opens the settings card.
    const release = join(run.home, "finish-login");
    appendFileSync(profile, '\nprintf "login\\n" >> "$HOME/login-runs"\nwhile [ ! -e "$HOME/finish-login" ]; do /bin/sleep 0.05; done\nexport ANTHROPIC_DEFAULT_SONNET_MODEL=login/sonnet\n');
    try {
      writeFileSync(config, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, NO_PROXY: "*" } }));
      await run.openApp();
      const settings = SETTINGS_BUTTON;
      await run.driver.waitFor(`return !!document.querySelector('${settings}')`, Boolean);
      await expect.poll(() => readdirSync(run.home).includes("login-runs")).toBe(true);
      const requestsBefore = asked.length;
      await run.driver.click(settings);
      const cardReady = "return !!document.querySelector('section[aria-label=设置] [role=combobox]')";
      expect(await run.driver.waitFor(cardReady, Boolean, 2000)).toBe(true);
      await clickDropDown(run, "模型");
      const options = 'return [...document.querySelectorAll("[role=option]")].map(row => row.textContent)';
      expect(await run.driver.waitFor<string[]>(options, rows => rows.includes("Sonnetsonnet"), 1500)).toContain("Sonnetsonnet");
      await clickText(run, "option", "Sonnetsonnet");
      expect(await run.driver.waitFor<string>(modelNote, text => text.includes("读取登录环境超时"), 3500)).toContain("读取登录环境超时");
      expect(asked).toHaveLength(requestsBefore);
      await clickText(run, "button", "取消");
      const workerFile = workerSettingsPath(join(run.home, ".claude-session-pool"));
      writeFileSync(workerFile, JSON.stringify({ version: 1, model: "saved/original", effort: "auto", permissionMode: "auto" }));
      await run.driver.click(settings);
      expect(await run.driver.waitFor(cardReady, Boolean, 2000)).toBe(true);
      await clickDropDown(run, "模型");
      expect(await run.driver.waitFor<string[]>(options, rows => rows.includes("Sonnetsonnet"), 1500)).toContain("Sonnetsonnet");
      await clickText(run, "option", "Sonnetsonnet");
      // This opening already showed the file choices. Change both the destination and picker policy before login ends.
      writeFileSync(config, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/changed`, NO_PROXY: "*" }, modelPicker: { options: [{ model: "replacement" }], replaceBuiltInOptions: true } }));
      writeFileSync(release, "ready");
      await clickDropDown(run, "模型");
      expect(await run.driver.waitFor<string[]>(options, rows => rows.includes("bare-model"), 3500)).toEqual(expect.arrayContaining(["Sonnetlogin/sonnet", "bare-model"]));
      const currentGroup = await run.driver.execute<{ text: string; selected: string | null }[]>(`
        const group = [...document.querySelectorAll('[role=group]')].find(g => g.firstElementChild?.textContent === '当前设置');
        return [...(group?.querySelectorAll('[role=option]') ?? [])].map(row => ({text: row.textContent, selected: row.getAttribute('aria-selected')}));
      `);
      expect(currentGroup).toEqual([{ text: "saved/original", selected: "false" }, { text: "sonnet", selected: "true" }]);
      expect(asked.slice(requestsBefore)).toEqual(["GET /v1/models?limit=1000 "]);
      expect(readFileSync(join(run.home, "login-runs"), "utf8")).toBe("login\n");
      await clickText(run, "option", "bare-model");
      await clickText(run, "button", "取消");
      await run.driver.click(settings);
      expect(await run.driver.waitFor(cardReady, Boolean)).toBe(true);
      await clickDropDown(run, "模型");
      const replacement = "replacementreplacement";
      expect(await run.driver.waitFor<string[]>(options, rows => rows.includes(replacement))).toHaveLength(2);
      await clickText(run, "option", replacement);
      await clickText(run, "button", "取消");
      expect(asked).toHaveLength(requestsBefore + 1);
      writeFileSync(config, JSON.stringify({ env: {
        ANTHROPIC_DEFAULT_FABLE_MODEL: "route/f", ANTHROPIC_DEFAULT_OPUS_MODEL: "route/o",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "route/s", ANTHROPIC_DEFAULT_HAIKU_MODEL: "route/h",
      } }));
      writeFileSync(workerFile, JSON.stringify({ version: 1, model: "opus", effort: "low", permissionMode: "plan" }));
      await run.driver.click(settings);
      await run.driver.waitFor("return !!document.querySelector('.swdesk-card [role=combobox]')", Boolean);
      await clickDropDown(run, "模型");
      expect(await run.driver.waitFor<string[]>(options, rows => rows.length > 0)).toEqual(expect.arrayContaining([
        "Fableroute/f", "Opusroute/o", "Sonnetroute/s", "Haikuroute/h",
      ]));
      await clickText(run, "option", "Haikuroute/h");
      writeFileSync(workerFile, JSON.stringify({ version: 1, model: "external", effort: "max", permissionMode: "auto" }));
      await clickText(run, "button", "保存");
      expect(await run.driver.waitFor("return !document.querySelector('section[aria-label=设置]')", Boolean)).toBe(true);
      expect(readWorkerSettings(workerFile)).toEqual({ model: "route/h", effort: "low", permissionMode: "plan" });
    } finally {
      writeFileSync(release, "ready");
      writeFileSync(profile, original);
    }
  });

  it("names the credential helper when it consumes the gateway deadline", async () => {
    const dir = join(run.home, ".claude");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, NO_PROXY: "*" }, apiKeyHelper: "/bin/sleep 6",
    }));
    await run.driver.click(SETTINGS_BUTTON);
    const text = await run.driver.waitFor<string>(modelNote, s => s.includes("未能取得模型列表"));
    expect(text).toBe("未能取得模型列表：apiKeyHelper 运行失败（3 秒内没有结束）。");

    await clickText(run, "button", "取消");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/slow`, NO_PROXY: "*" }, apiKeyHelper: "printf fixture-token",
    }));
    await run.driver.click(SETTINGS_BUTTON);
    const slow = await run.driver.waitFor<string>(modelNote, s => s.includes("未能取得模型列表"));
    expect(slow).toBe("未能取得模型列表：模型网关 3 秒内没有应答。");
    expect(asked.at(-1)).toBe("GET /slow/v1/models?limit=1000 Bearer fixture-token");
  });
});

// session-workspace-part-failures::REQ-005: a part of the window that throws while it is drawn is replaced by its failure box alone,
// and the window's errors are written to the front-end error log. The test build's switch (src/throwSwitch.ts) makes a
// part throw at each draw, and the window's code throw from a timer and reject a promise.
//
// Gaps:
// - An error thrown in an event handler of the window's own code is not driven: the switch throws only from a timer
//   and a promise, which reach the window's listeners as such an error does.
// - The startup check cannot be held while a case looks: the parts are made to throw before the page loads, so that
//   their first draw, which is always during the check, throws.
describe("a part of the window that fails", () => {
  let run: Run;
  let log: string;

  const BOXES =
    "return [...document.querySelectorAll('.swdesk-fault')].map((box) => ({ where: box.closest('.swdesk-foot') ? 'sidebar foot' : box.closest('nav.swdesk-nav') ? 'sidebar' : box.closest('main') ? 'main' : 'elsewhere', title: box.querySelector('strong')?.textContent ?? null, line: box.querySelector('code')?.textContent ?? null, select: box.querySelector('code') && getComputedStyle(box.querySelector('code')).webkitUserSelect, buttons: [...box.querySelectorAll('button')].map((button) => button.textContent) }))";
  /** What each part shows besides failure boxes. */
  const DRAWN =
    "return { foot: document.querySelector('.swdesk-foot button.swdesk-settingsbtn') !== null, rows: document.querySelectorAll('nav.swdesk-nav button.swdesk-row').length, session: document.querySelector('main .swdesk-head h2')?.textContent ?? null, card: !!document.querySelector('main section[aria-label=\"新建会话池\"]:not([hidden] *)'), board: !!document.querySelector('main .swboard-view'), topology: !!document.querySelector('main .swtopo-view'), commandLine: !!document.querySelector('main section[aria-label=\"命令行\"]'), settings: document.querySelector('main section[aria-label=\"设置\"] .swdesk-cardtitle')?.textContent ?? null, selected: document.querySelector('button.swdesk-row[aria-pressed=\"true\"]')?.getAttribute('aria-label') ?? null }";
  type Box = { where: string; title: string | null; line: string | null; select: string | null; buttons: string[] };
  type Drawn = { foot: boolean; rows: number; session: string | null; card: boolean; board: boolean; topology: boolean; commandLine: boolean; settings: string | null; selected: string | null };
  /** The rows of the sidebar: atlas's two dispatchers and a worker, and beacon's dispatcher. */
  const ROWS = 4;
  const DISPATCHER_ROW = 'button.swdesk-row[aria-label^="atlas / dispatcher · "]';
  const WORKER_ROW = 'button.swdesk-row[aria-label^="atlas / dispatcher / worker-01 · "]';

  beforeAll(async () => {
    run = await Run.start({
      "atlas.dispatcher": SESSIONS["atlas.dispatcher"]!,
      "atlas.dispatcher.worker-01": SESSIONS["atlas.dispatcher.worker-01"]!,
      "atlas.dispatcher-qa": SESSIONS["atlas.dispatcher-qa"]!,
      "beacon.dispatcher": SESSIONS["beacon.dispatcher"]!,
    });
    log = join(run.home, "Library", "Logs", testIdentifier(DESKTOP), "frontend.log");
    const atlas = run.folder("atlas");
    await startDispatcher(run, atlas, "dispatcher");
    await openWorkers(run, atlas, "atlas.dispatcher", [["worker-01", "搜索回归"]]);
    // A second dispatcher, whose task board is another than the first's, and a second project, whose topology is another.
    await startDispatcher(run, atlas, "dispatcher-qa");
    await startDispatcher(run, run.folder("beacon"), "dispatcher");
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<Drawn>(DRAWN, (drawn) => drawn.rows === ROWS);
  });

  afterAll(async () => {
    await run?.finish();
    // The run's log was in its own home; the owner's own folder of logs never held the test build's.
    expect(existsSync(join(userInfo().homedir, "Library", "Logs", testIdentifier(DESKTOP)))).toBe(false);
  });

  const toggle = (call: string, ...args: unknown[]) => run.driver.execute(`window.sessionWorkspaceTestSwitch.${call}`, ...args);
  const boxes = (count: number) => run.driver.waitFor<Box[]>(BOXES, (shown) => shown.length === count);
  const drawn = (done: (shown: Drawn) => boolean) => run.driver.waitFor<Drawn>(DRAWN, done);
  const logText = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

  /** Where each part's box is, and what shows that the part is drawn. */
  const parts = {
    sidebar: { where: "sidebar", isDrawn: (shown: Drawn) => shown.rows === ROWS },
    "sidebar foot": { where: "sidebar foot", isDrawn: (shown: Drawn) => shown.foot },
    session: { where: "main", isDrawn: (shown: Drawn) => shown.session === "dispatcher" },
    "creation card": { where: "main", isDrawn: (shown: Drawn) => shown.card },
    "task board": { where: "main", isDrawn: (shown: Drawn) => shown.board },
    topology: { where: "main", isDrawn: (shown: Drawn) => shown.topology },
    "command line": { where: "main", isDrawn: (shown: Drawn) => shown.commandLine },
    settings: { where: "main", isDrawn: (shown: Drawn) => shown.settings === "设置" },
  } as const;
  type PartName = keyof typeof parts;

  /**
   * Chooses the destination of `part`, with the dispatcher selected and the drawer closed, which choosing its row does;
   * the sidebar and its foot go with its session, the task board is the dispatcher's, and the topology and the command
   * lines are its project's.
   */
  async function goTo(part: PartName): Promise<void> {
    await run.driver.click(DISPATCHER_ROW);
    if (part === "creation card") await run.driver.click("button.swdesk-add");
    if (part === "task board") await run.driver.click(boardButton("atlas / dispatcher"));
    if (part === "topology") await run.driver.click(topologyButton("atlas"));
    if (part === "command line") await run.driver.click(commandLineButton("atlas"));
    if (part === "settings") await run.driver.click(SETTINGS_BUTTON);
  }

  /** Shows the destination of `part` as `goTo` does, once the part is drawn. */
  async function show(part: PartName): Promise<void> {
    await goTo(part);
    expect(parts[part].isDrawn(await drawn(parts[part].isDrawn))).toBe(true);
  }

  /** The one box shown, in `part`, once its line is not `before`. */
  async function boxOf(part: PartName, before?: string): Promise<Box> {
    return boxIn(parts[part].where, part, before);
  }

  /** The one box shown, at `where`, of an error the switch threw in `place`, once its line is not `before`. */
  async function boxIn(where: string, place: string, before?: string): Promise<Box> {
    const shown = await run.driver.waitFor<Box[]>(BOXES, (all) => all.length === 1 && all[0]!.line !== before);
    expect(shown).toHaveLength(1);
    const box = shown[0]!;
    // The summary line can be selected, and so copied (session-workspace-part-failures::REQ-005/AC-02).
    expect(box).toMatchObject({ where, title: "这部分界面出错了。", select: "text", buttons: ["重试"] });
    expect(box.line).toMatch(new RegExp(`^Error: The test build made ${place} throw \\(\\d+\\)$`));
    expect(box.line).not.toBe(before);
    return box;
  }

  /** The log's entry for `line` thrown in `place`, once it is written. */
  async function entryFor(place: string, line: string): Promise<string> {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const entry = logText().split("\n\n").find((each) => each.split("\n").slice(0, 2).join("\n").endsWith(`Z ${place}\n${line}`));
      if (entry !== undefined || Date.now() > deadline) {
        expect(entry, `an entry for ${line} in ${place}`).toBeDefined();
        return entry!;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  // session-workspace-part-failures::REQ-005 (preamble), session-workspace-part-failures::REQ-005/AC-01, AC-02 and AC-04.
  it.each(Object.keys(parts) as PartName[])("replaces the %s alone with its box, logs it, and draws it again on 重试", async (part) => {
    await show(part);
    await toggle("throwIn(arguments[0])", part);
    const box = await boxOf(part);
    await run.driver.screenshot(join(OUTPUT, `req-005-box-${part.replace(" ", "-")}.png`));

    // The entry names the part, with the error, its stack and the components it was thrown in.
    const entry = await entryFor(part, box.line!);
    expect(entry).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /);
    const [, , ...rest] = entry.split("\n");
    const components = rest.indexOf("Components:");
    expect(components, "the stack's lines before the components").toBeGreaterThan(0);
    expect(rest.slice(0, components).some((line) => /:\d+:\d+$/.test(line))).toBe(true);
    expect(rest.slice(components + 1).length).toBeGreaterThan(0);

    // The other parts are drawn and work: a row can be selected, and 设置 changes the destination.
    const others = await run.driver.execute<Drawn>(DRAWN);
    expect(others.foot).toBe(part !== "sidebar foot");
    if (part !== "sidebar") {
      expect(others.rows).toBe(ROWS);
      await run.driver.click(WORKER_ROW);
      expect((await drawn((shown) => shown.selected?.startsWith("atlas / dispatcher / worker-01 · ") ?? false)).selected).toMatch(/^atlas \/ dispatcher \/ worker-01 · /);
    }
    if (part === "settings") {
      expect((await drawn((shown) => shown.session !== null)).session).toBe("worker-01");
    } else if (part !== "sidebar foot") {
      await run.driver.click(SETTINGS_BUTTON);
      expect((await drawn(parts.settings.isDrawn)).settings).toBe("设置");
    }

    // Back at the part, still made to throw: its box again. 重试 while it still throws shows the box with the new error;
    // once it no longer throws, 重试 draws the part.
    if (part !== "sidebar" && part !== "sidebar foot") await goTo(part);
    const again = await boxOf(part);
    await run.driver.click(".swdesk-fault button");
    await boxOf(part, again.line!);
    await toggle("stopThrowing()");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
    expect(parts[part].isDrawn(await drawn(parts[part].isDrawn))).toBe(true);
  });

  // session-workspace-part-failures::REQ-005/AC-06 and AC-04: the window's own code, outside every part.
  it("replaces the whole window with its box when the window's own code throws, logs it, and draws the window again on 重试", async () => {
    await show("session");
    await toggle("throwIn('window')");
    const box = await boxIn("elsewhere", "window");
    expect(await run.driver.execute<Drawn>(DRAWN)).toMatchObject({ foot: false, rows: 0, session: null });
    await run.driver.screenshot(join(OUTPUT, "req-005-box-window.png"));
    const entry = await entryFor("window", box.line!);
    expect(entry.split("\n")).toContain("Components:");

    // 重试 while it still throws shows the box with the new error; once it no longer throws, 重试 draws the window.
    await run.driver.click(".swdesk-fault button");
    await boxIn("elsewhere", "window", box.line!);
    await toggle("stopThrowing()");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
    expect(await drawn((shown) => shown.foot && shown.rows === ROWS)).toMatchObject({ foot: true, rows: ROWS });
  });

  // session-workspace-part-failures::REQ-005 (preamble): the selection, which the sidebar, the session and the topology in the drawer over
  // it need, throws within each.
  it("shows the box of each part that needs a computation they share when it throws, and draws the sidebar's foot and settings", async () => {
    await show("topology");
    await toggle("throwIn('selection')");
    const shown = await run.driver.waitFor<Box[]>(BOXES, (all) => all.length === 3);
    expect(shown.map((box) => box.where).sort()).toEqual(["main", "main", "sidebar"]);
    const line = shown[0]!.line!;
    expect(line).toMatch(/^Error: The test build made selection throw \(\d+\)$/);
    expect(shown.map((box) => box.line)).toEqual([line, line, line]);
    for (const part of ["sidebar", "session", "topology"]) await entryFor(part, line);

    expect((await run.driver.execute<Drawn>(DRAWN)).foot).toBe(true);
    await run.driver.click(SETTINGS_BUTTON);
    expect((await drawn(parts.settings.isDrawn)).settings).toBe("设置");
    expect(await run.driver.execute<Box[]>(BOXES)).toMatchObject([{ where: "sidebar" }]);

    await toggle("stopThrowing()");
    await run.driver.click(SETTINGS_BUTTON);
    expect((await drawn(parts.session.isDrawn)).session).toBe("dispatcher");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
    expect((await drawn(parts.sidebar.isDrawn)).rows).toBe(ROWS);
  });

  // session-workspace-part-failures::REQ-005 (preamble) and AC-01: the sidebar's grouping of the sessions is computed within it.
  it("replaces the sidebar above its foot alone when what it computes for itself throws", async () => {
    await show("session");
    await toggle("throwIn('sidebar projects')");
    const box = await boxIn("sidebar", "sidebar projects");
    await entryFor("sidebar", box.line!);
    expect(await run.driver.execute<Drawn>(DRAWN)).toMatchObject({ foot: true, session: "dispatcher" });
    await run.driver.click(SETTINGS_BUTTON);
    expect((await drawn(parts.settings.isDrawn)).settings).toBe("设置");

    await toggle("stopThrowing()");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
    expect((await drawn(parts.sidebar.isDrawn)).rows).toBe(ROWS);
  });

  /**
   * Whether the page reloaded within 60 s: the mark of the page before is gone and the switch is installed. While the
   * page loads, WebDriver may answer a script with an error, such as a script timeout after 30 s, which is waited out.
   */
  async function reloadedPage(): Promise<boolean> {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const done = await run.driver.execute<boolean>(
          "return !window.beforeReload && document.readyState === 'complete' && !!window.sessionWorkspaceTestSwitch",
        );
        if (done) return true;
      } catch {
        // The page is between the two documents.
      }
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  // session-workspace-part-failures::REQ-005 (preamble): the window's state while the startup check runs and the sidebar is not yet
  // listed. A part made to throw before the page loads throws at its first draw, which is always during the check.
  it.each(["sidebar", "sidebar foot"] as const)("contains the %s when it throws while the startup check runs", async (part) => {
    await toggle("throwIn(arguments[0])", part);
    await boxOf(part);
    // The page before the reload is marked, so that what follows is read from the reloaded page.
    await run.driver.execute("window.beforeReload = true; setTimeout(() => location.reload(), 0)");
    expect(await reloadedPage()).toBe(true);
    // The reloaded page: its box again, with the other parts drawn once the check ends.
    await boxOf(part);
    const other = part === "sidebar" ? "sidebar foot" : "sidebar";
    expect(parts[other].isDrawn(await drawn(parts[other].isDrawn))).toBe(true);
    await run.driver.screenshot(join(OUTPUT, `req-005-box-${part.replace(" ", "-")}-at-start.png`));
    await toggle("stopThrowing()");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
  });

  // session-workspace-part-failures::REQ-005/AC-03: settings, which is drawn only while shown, and the creation card, which is kept
  // drawn while another destination is shown.
  it("draws a destination that failed anew when the owner returns to it from another", async () => {
    await show("settings");
    await toggle("throwIn('settings')");
    await boxOf("settings");
    await run.driver.click(SETTINGS_BUTTON);
    await boxes(0);
    await toggle("stopThrowing()");
    await run.driver.click(SETTINGS_BUTTON);
    expect((await drawn(parts.settings.isDrawn)).settings).toBe("设置");
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);

    await show("creation card");
    await toggle("throwIn('creation card')");
    await boxOf("creation card");
    await run.driver.click(SETTINGS_BUTTON);
    await drawn(parts.settings.isDrawn);
    await toggle("stopThrowing()");
    await run.driver.click(SETTINGS_BUTTON);
    expect((await drawn(parts["creation card"].isDrawn)).card).toBe(true);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);
  });

  // session-workspace-part-failures::REQ-005/AC-07: without 重试, the session's part once another session is selected.
  it("draws the session that failed anew when the owner selects another", async () => {
    await show("session");
    await toggle("throwIn('session')");
    await boxOf("session");
    await toggle("stopThrowing()");
    await run.driver.click(WORKER_ROW);
    const worker = await drawn((shown) => shown.session === "worker-01");
    expect(worker.session).toBe("worker-01");
    expect(worker.selected).toMatch(/^atlas \/ dispatcher \/ worker-01 · /);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);
  });

  // session-workspace-part-failures::REQ-005/AC-07: without 重试, what the drawer shows once it is closed and opened again, or changed to
  // another dispatcher's task board or another project's topology or command lines.
  it.each([
    { part: "task board", other: boardButton("atlas / dispatcher-qa"), shows: /^atlas\s*\/\s*dispatcher-qa\s*任务板/ },
    { part: "topology", other: topologyButton("beacon"), shows: /^beacon\s*拓扑/ },
    { part: "command line", other: commandLineButton("beacon"), shows: /^beacon\s*命令行/ },
  ] as const)("draws the $part that failed anew when the drawer is opened again or changed to another", async ({ part, other, shows }) => {
    await show(part);
    await toggle("throwIn(arguments[0])", part);
    await boxOf(part);
    await toggle("stopThrowing()");
    // The drawer's close button is outside the part.
    await run.driver.click(DRAWER_CLOSE);
    await boxes(0);
    expect(await run.driver.execute<string>(DRAWER_TEXT)).toBe("");
    await show(part);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);

    await toggle("throwIn(arguments[0])", part);
    await boxOf(part);
    await toggle("stopThrowing()");
    await run.driver.click(other);
    expect(parts[part].isDrawn(await drawn(parts[part].isDrawn))).toBe(true);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);
    expect(await run.driver.execute<string>(DRAWER_TEXT)).toMatch(shows);
  });

  // session-workspace-part-failures::REQ-005/AC-07
  it.each([
    { between: "a task board", button: boardButton("atlas / dispatcher") },
    { between: "the project's topology", button: topologyButton("atlas") },
  ])("draws the command lines that failed anew once the drawer has shown $between in between", async ({ button }) => {
    await show("command line");
    await toggle("throwIn('command line')");
    await boxOf("command line");
    await toggle("stopThrowing()");

    await run.driver.click(button);
    await boxes(0);
    await run.driver.click(commandLineButton("atlas"));

    expect((await drawn(parts["command line"].isDrawn)).commandLine).toBe(true);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);
  });

  // session-workspace-part-failures::REQ-005/AC-04: errors no part catches are only logged.
  it("logs an error thrown from a timer and a promise rejected with no handler, naming the window, and changes nothing in it", async () => {
    await show("settings");
    const before = await run.driver.execute<Drawn>(DRAWN);
    await toggle("throwFromTimer(arguments[0])", "The test build threw from a timer");
    await toggle("rejectPromise(arguments[0])", "The test build rejected a promise");
    for (const line of ["Error: The test build threw from a timer", "Error: The test build rejected a promise"]) {
      const entry = await entryFor("window", line);
      expect(entry).not.toContain("Components:");
    }
    expect(await run.driver.execute<Drawn>(DRAWN)).toEqual(before);
    expect(await run.driver.execute<Box[]>(BOXES)).toEqual([]);
  });

  // session-workspace-part-failures::REQ-005/AC-05: a log that cannot be written changes nothing in the window.
  it("shows a part's box as usual, and nothing else, when the log's folder cannot be made", async () => {
    const folder = dirname(log);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(dirname(folder), { recursive: true });
    writeFileSync(folder, "a file where the log's folder would be");
    await show("settings");
    // The log's own failure is never logged: it leaves no promise rejected with no handler, which would be logged as
    // the window's, fail again and be logged again.
    await run.driver.execute("window.rejections = 0; window.addEventListener('unhandledrejection', () => { window.rejections += 1; })");
    await toggle("throwIn('settings')");
    await boxOf("settings");
    expect(await run.driver.execute<number>("return document.querySelectorAll('[role=alert]').length")).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await run.driver.execute<number>("return window.rejections")).toBe(0);
    await run.driver.screenshot(join(OUTPUT, "req-005-box-log-unwritable.png"));
    await toggle("stopThrowing()");
    await run.driver.click(".swdesk-fault button");
    await boxes(0);
    expect(readFileSync(folder, "utf8")).toBe("a file where the log's folder would be");
  });
});
