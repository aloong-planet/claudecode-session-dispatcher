// The mark of a session that has stopped until the owner has seen it (docs/specs/session-workspace-waiting.md,
// session-workspace-waiting::US-008) in the running app, driven over WebDriver with its window hidden: from what Claude Code
// writes in a transcript to the window and back to the seen record. Which transcripts tell of a turn that has ended is covered
// by desktop/src-tauri/tests/turn_end.rs, and that the keeper leaves an unseen session running by
// tests/session-workspace-idle-stop.test.ts. The screenshots are saved in e2e/output/.
//
// Gap: the window is never in front here, so the page is told that it is (`standInFront`). That WebKit tells it so while the
// window is in front is not covered.

import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OUTPUT } from "./support/paths.ts";
import { addToTranscript, converse, openWorkers, said, temporaryBoard, writeTranscript } from "./support/pool.ts";
import { Run } from "./support/run.ts";
import { clickText, ROW_LABELS, standInFront, startDispatcher, startStandalone } from "./support/window.ts";

const row = (path: string) => `button.swdesk-row[aria-label^="${path} · "]`;

/** The label of each row by its path, as `atlas / notes`. */
const LABELS = `${ROW_LABELS}.map((label) => label.split(' · ')).map((parts) => [parts[0], parts.at(-1)])`;
type Labels = Record<string, string>;

/** The labels of the rows once they are `expected` for the sessions it names, or what they are after 20 s. */
async function labels(run: Run, expected: Labels): Promise<Labels> {
  const named = (all: [string, string][]) => Object.fromEntries(all.filter(([path]) => path in expected));
  const holds = (all: [string, string][]) => Object.entries(expected).every(([path, label]) => named(all)[path] === label);
  return named(await run.driver.waitFor<[string, string][]>(LABELS, holds));
}

/** The labels of the rows once the window has listed the sessions twice more. */
async function labelsLater(run: Run, expected: Labels): Promise<Labels> {
  await sleep(5_000);
  return labels(run, expected);
}

/** How the element that `css` selects is coloured: its text, its ground and its edge. */
const COLOURS = "const style = getComputedStyle(document.querySelector(arguments[0])); return [style.color, style.backgroundColor, style.borderTopColor]";
const colours = (run: Run, css: string) => run.driver.execute<string[]>(COLOURS, css);

const PURPLE = { ink: "rgb(104, 72, 145)", ground: "color(srgb 0.541176 0.388235 0.721569 / 0.17)", mark: "rgb(138, 99, 184)" };
const RED = { ink: "rgb(153, 27, 27)", ground: "rgb(254, 226, 226)", mark: "rgb(217, 69, 61)" };

/** The pointer moves over the window, as from one place to the next. */
const MOVE_POINTER =
  "window.__pointer = (window.__pointer ?? 100) + 20; for (const at of [window.__pointer - 20, window.__pointer]) document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, screenX: at, screenY: at }));";
/** WebKit tells of a pointer at rest when what is under it has changed. */
const POINTER_AT_REST = "document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, screenX: window.__pointer, screenY: window.__pointer }))";

describe("a session that has stopped in the session workspace", () => {
  let run: Run;
  let atlas: string;
  const conversations: Record<string, string> = {};
  /** Claude Code adds `records` to the conversation of the session named `name`, and lists it in `status` from then on. */
  const goOn = (name: string, status: "idle" | "busy", ...records: object[]) => {
    addToTranscript(run, atlas, conversations[name]!, ...records);
    run.setStatus(name, status);
  };
  /** The session named `name` is given a prompt and answers it, which ends its turn. */
  const takeTurn = (name: string) => goOn(name, "idle", said.prompt("再跑一遍"), said.response("做完了。"));
  /** The tmux sessions of `names` end, as with a restart of the Mac. */
  const end = (...names: string[]) => {
    const sessions = run.tmuxCommand("list-sessions", "-F", "#{session_id}\t#{@sw-project}.#{@sw-dispatcher}#{@sw-session}").trim().split("\n");
    for (const session of sessions) {
      const [id, name] = session.split("\t") as [string, string];
      if (names.includes(name)) run.tmuxCommand("kill-session", "-t", id);
    }
  };

  beforeAll(async () => {
    run = await Run.start({});
    atlas = run.folder("atlas");
    for (const name of ["dispatcher", "qa"]) await startDispatcher(run, atlas, name);
    for (const name of ["notes", "draft"]) await startStandalone(run, atlas, name);
    await openWorkers(run, atlas, "atlas.dispatcher", [["worker-01", null]]);
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => shown.length === 5);
    for (const name of ["dispatcher", "qa", "notes", "draft"]) conversations[`atlas.${name}`] = await converse(run, atlas, `atlas.${name}`, "跑一遍回归");
    const worker = "atlas.dispatcher.worker-01";
    conversations[worker] = run.conversation(worker)!;
    writeTranscript(run, atlas, conversations[worker], worker, "跑一遍回归");
  });

  afterAll(async () => {
    await run?.finish();
  });

  // session-workspace-waiting::US-008/AC-01, session-workspace-waiting::US-008/AC-02, session-workspace::US-002/AC-13
  it("is marked as done or stopped by an error wherever its label is shown, and neither a worker is nor one the owner interrupted", async () => {
    const board = temporaryBoard(run, atlas, "atlas.qa");
    board.create({ title: "选择发布方式" });
    board.putGate({ task: 1, question: "分批发布还是一次发布？" });
    for (const name of Object.keys(conversations)) run.setStatus(name, "busy");
    goOn("atlas.dispatcher", "idle", said.toolCall(), said.toolResult(), said.response("回归都过了。"));
    goOn("atlas.dispatcher.worker-01", "idle", said.response("交了报告。"));
    goOn("atlas.qa", "idle", said.response("要你定一件事。"));
    goOn("atlas.notes", "idle", said.error());
    goOn("atlas.draft", "idle", said.response("我先"), said.interruption());

    const expected = { "atlas / dispatcher": "做完了", "atlas / dispatcher / worker-01": "空闲", "atlas / notes": "出错停下", "atlas / draft": "空闲" };
    expect(await labels(run, expected)).toEqual(expected);

    const titles = "return [...document.querySelectorAll('button.swdesk-row')].map((each) => each.title)";
    expect(await run.driver.execute<string[]>(titles)).toEqual([
      "dispatcher · 跑一遍回归 · 做完了，你还没看过",
      "worker-01",
      expect.stringMatching(/^qa · 跑一遍回归 · /),
      "notes · 跑一遍回归 · 因为出错停下了，你还没看过",
      "draft · 跑一遍回归",
    ]);
    for (const [path, { ink, ground, mark }] of [["atlas / dispatcher", PURPLE], ["atlas / notes", RED]] as const) {
      expect((await colours(run, `${row(path)} > .swdesk-pill`)).slice(0, 2)).toEqual([ink, ground]);
      expect((await colours(run, `${row(path)} > .swdesk-rowicon`))[0]).toBe(mark);
    }
    // The detail header of the dispatcher, which is the one the window shows at first.
    expect((await colours(run, ".swdesk-head .swdesk-pill")).slice(0, 2)).toEqual([PURPLE.ink, PURPLE.ground]);
    expect((await colours(run, ".swdesk-head .swdesk-dot")).slice(1)).toEqual([PURPLE.mark, PURPLE.mark]);
    expect(await run.driver.execute<string>("return getComputedStyle(document.querySelector('.swdesk-head .swdesk-dot')).animationName")).toBe("none");
    await run.driver.screenshot(join(OUTPUT, "waiting-stopped.png"));

    // qa has an open gate, which the window reads as the drawer shows its board: the gate keeps the label.
    await run.driver.click('button[aria-label^="任务板 · atlas / qa"]');
    const gate = { "atlas / qa": "闸门 1" };
    expect(await labels(run, gate)).toEqual(gate);
    expect((await run.driver.execute<string[]>(titles))[2]).toBe("qa · 跑一遍回归 · 任务板上有 1 个闸门等你决定");
    await run.driver.click('button[aria-label^="任务板 · atlas / dispatcher"]');
    const inDrawer = "return [...document.querySelectorAll('aside.swdesk-drawer .swdesk-pill')].map((each) => each.textContent)";
    expect(await run.driver.waitFor<string[]>(inDrawer, (shown) => shown[0] === "做完了")).toEqual(["做完了"]);
    await run.driver.screenshot(join(OUTPUT, "waiting-stopped-board.png"));
    await run.driver.click('button.swdesk-projecttopology[aria-label="拓扑 · atlas"]');
    const inTopology = "return [...document.querySelectorAll('aside.swdesk-drawer .swtopo-session:not([data-kind=\"worker\"]) .swdesk-pill')].map((each) => each.textContent)";
    const sessions = ["做完了", "闸门 1", "出错停下", "空闲"];
    expect(await run.driver.waitFor<string[]>(inTopology, (shown) => shown.length === sessions.length)).toEqual(sessions);
    await run.driver.screenshot(join(OUTPUT, "waiting-stopped-topology.png"));
    await run.driver.click("aside.swdesk-drawer .swdesk-drawerclose");
  });

  it("is marked no more once its next prompt has come, also when it has not answered that", async () => {
    goOn("atlas.notes", "busy", said.prompt("再试一次"));
    expect(await labels(run, { "atlas / notes": "工作中" })).toEqual({ "atlas / notes": "工作中" });
    goOn("atlas.notes", "idle");
    expect(await labels(run, { "atlas / notes": "空闲" })).toEqual({ "atlas / notes": "空闲" });
    goOn("atlas.notes", "idle", said.response("这次好了。"));
    expect(await labels(run, { "atlas / notes": "做完了" })).toEqual({ "atlas / notes": "做完了" });
  });

  // session-workspace-waiting::US-008/AC-04
  it("is seen only once the window in front has shown its terminal for a second and the owner has done something there since it stopped", async () => {
    const done = { "atlas / notes": "做完了" };
    const choose = `const row = document.querySelector(${JSON.stringify(row("atlas / notes"))}); row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); row.click();`;
    // Chosen while another app is in front.
    await run.driver.execute(choose);
    expect(await labelsLater(run, done)).toEqual(done);
    // In front for less than a second.
    await run.driver.execute("document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); setTimeout(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); }, 400);");
    expect(await labelsLater(run, done)).toEqual(done);
    // Under a drawer, and while the settings stand in its place.
    await run.driver.click('button.swdesk-projecttopology[aria-label="拓扑 · atlas"]');
    await run.driver.waitFor<boolean>("return document.querySelector('aside.swdesk-drawer') !== null", Boolean);
    await standInFront(run, true);
    await run.driver.execute(MOVE_POINTER);
    expect(await labelsLater(run, done)).toEqual(done);
    await run.driver.click(".swdesk-foot button.swdesk-settingsbtn");
    const help = "return [...document.querySelectorAll('.swdesk-help')].map((each) => each.textContent).find((text) => text.includes('自动停止')) ?? null";
    // session-workspace-idle-stop::US-003/AC-01
    expect(await run.driver.waitFor<string | null>(help, (shown) => shown !== null)).toBe(
      "主会话、worker 和普通会话空闲超过这个时长后自动停止，对话保留，需要时再启动；主会话和普通会话做完后，从你看过算起；主会话还要等它的 worker 都停了才停。修改立即对正在运行的会话生效。",
    );
    await run.driver.screenshot(join(OUTPUT, "waiting-settings-help.png"));
    await run.driver.execute(MOVE_POINTER);
    expect(await labelsLater(run, done)).toEqual(done);

    await clickText(run, "button", "取消");
    const seen = { "atlas / notes": "空闲" };
    expect(await labels(run, seen)).toEqual(seen);

    // It stops again while the window shows it, and the owner has gone from the desk.
    takeTurn("atlas.notes");
    expect(await labels(run, done)).toEqual(done);
    await run.driver.execute(POINTER_AT_REST);
    expect(await labelsLater(run, done)).toEqual(done);
    await run.driver.execute(MOVE_POINTER);
    expect(await labels(run, seen)).toEqual(seen);
    await standInFront(run, false);
  });

  // session-workspace-waiting::US-008/AC-05, and the failure row "A session's turn ends while the app is not running"
  it("is unseen still, and one seen is not, once the app is opened again and once it runs again", async () => {
    await run.closeApp();
    temporaryBoard(run, atlas, "atlas.qa").answerGate({ task: 1, answer: "分批发布" });
    takeTurn("atlas.draft");
    await run.openApp();
    await run.driver.resize(1200, 780);
    const marked = { "atlas / dispatcher": "做完了", "atlas / qa": "做完了", "atlas / notes": "空闲", "atlas / draft": "做完了" };
    expect(await labels(run, marked)).toEqual(marked);

    end("atlas.notes", "atlas.draft");
    const ended = { "atlas / notes": "已离线", "atlas / draft": "已离线" };
    expect(await labels(run, ended)).toEqual(ended);
    await run.driver.click('button[aria-label="恢复项目 · atlas"]');
    expect(await labels(run, marked)).toEqual(marked);
    // The restore ends only after that, and sets out for no session that ends meanwhile.
    expect(await run.driver.waitFor<number>("return document.querySelectorAll('[data-restore]').length", (running) => running === 0)).toBe(0);
  });

  // session-workspace-waiting::US-008/AC-06
  it("is marked as stopped by an error once it runs again when its turn was cut off", async () => {
    goOn("atlas.qa", "busy", said.prompt("再跑一遍"), said.toolCall());
    goOn("atlas.notes", "busy", said.prompt("再跑一遍"), said.toolCall(), said.toolResult());
    goOn("atlas.draft", "busy", said.prompt("再跑一遍"));
    const working = { "atlas / qa": "工作中", "atlas / notes": "工作中", "atlas / draft": "工作中" };
    expect(await labels(run, working)).toEqual(working);
    // A start is known to the second.
    await sleep(1_100);
    end("atlas.qa", "atlas.notes", "atlas.draft");
    const ended = { "atlas / qa": "已离线", "atlas / notes": "已离线", "atlas / draft": "已离线" };
    expect(await labels(run, ended)).toEqual(ended);

    for (const name of ["atlas.qa", "atlas.notes", "atlas.draft"]) run.setStatus(name, "idle");
    await run.driver.click('button[aria-label="恢复项目 · atlas"]');

    const cutOff = { "atlas / qa": "出错停下", "atlas / notes": "出错停下", "atlas / draft": "出错停下" };
    expect(await labels(run, cutOff)).toEqual(cutOff);
    const hints = "return [...document.querySelectorAll('button.swdesk-row')].map((each) => each.title).filter((title) => title.endsWith('做到一半被切断了，你还没看过')).length";
    expect(await run.driver.execute<number>(hints)).toBe(3);
    await run.driver.screenshot(join(OUTPUT, "waiting-cut-off.png"));
    for (const name of ["atlas.qa", "atlas.notes", "atlas.draft"]) addToTranscript(run, atlas, conversations[name]!, said.noResponse());
    expect(await labelsLater(run, cutOff)).toEqual(cutOff);
  });
});
