// Taking a session out of the workspace (docs/specs/session-workspace-removal.md) in the running app, driven over WebDriver
// with its window hidden: from the button to the files the app and the plugin's pool keep. What the button says and when it
// can be chosen is covered by desktop/tests/session-workspace.test.tsx, and what moves, also when something fails, by
// desktop/src-tauri/tests/removal.rs. The screenshots are saved in e2e/output/.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { groupKey } from "../../plugin/hooks/pool-rule.ts";
import { TaskBoard } from "../../src/board.ts";
import { OUTPUT } from "./support/paths.ts";
import { openWorkers, temporaryBoard, writeTranscript } from "./support/pool.ts";
import { Run } from "./support/run.ts";
import { clickText, ROW_LABELS, startDispatcher } from "./support/window.ts";

/** What stands in place of the terminal: its text, and each button with whether it can be chosen. */
const VIEW =
  "const view = document.querySelector('.swdesk-offline'); return view ? { buttons: [...view.querySelectorAll('button')].map((button) => [button.textContent, !button.disabled]), said: view.querySelector('p')?.textContent ?? null } : null";
type View = { buttons: [string, boolean][]; said: string | null } | null;
/** The label of the row that shows as selected, and of the one that has the keyboard focus. */
const SELECTED =
  "return [document.querySelector('button.swdesk-row[aria-pressed=\"true\"]'), document.activeElement].map((row) => row?.getAttribute('aria-label') ?? null)";

describe("a dispatcher taken out of the session workspace", () => {
  const CONVERSATION = "8848f792-6091-4f71-b52f-898b2cf6064e";
  let run: Run;
  let atlas: string;
  let state: string;
  let key: string;
  let worker: string;

  beforeAll(async () => {
    run = await Run.start({});
    atlas = run.folder("atlas");
    state = join(run.home, ".claude-session-pool");
    key = groupKey(atlas, "atlas.dispatcher");
    await startDispatcher(run, atlas, "dispatcher");
    worker = (await openWorkers(run, atlas, "atlas.dispatcher", [["worker-01", "搜索回归"]]))["worker-01"]!;
    await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'notes', cols: 100, rows: 30 })", atlas);
    await run.driver.resize(1200, 780);
    const board = temporaryBoard(run, atlas, "atlas.dispatcher");
    board.create({ title: "运行搜索回归" });
    board.create({ title: "整理验收步骤" });
    mkdirSync(join(state, "group-states"), { recursive: true });
    writeFileSync(join(state, "group-states", `${key}.json`), JSON.stringify({ version: 1, directory: atlas, dispatcher: "atlas.dispatcher", slots: [] }));
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 3);
    writeTranscript(run, atlas, CONVERSATION, "atlas.dispatcher", "派两个任务");
    // The dispatcher ends, its worker does not.
    const [dispatcher] = run.tmuxCommand("list-sessions", "-f", "#{==:#{@sw-dispatcher},dispatcher}", "-F", "#{session_id}").trim().split("\n");
    run.tmuxCommand("kill-session", "-t", dispatcher!);
  });

  afterAll(async () => {
    await run?.finish();
  });

  const showDispatcher = async () => {
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.some((label) => label.startsWith("atlas / dispatcher · 派两个任务 · 已离线")));
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
  };

  // session-workspace-removal::US-001/AC-04
  it("cannot be taken out while its worker runs", async () => {
    await showDispatcher();

    const expected = { buttons: [["恢复会话池", true], ["移除", false]], said: "还有 worker 在运行，都停了才能移除。" };
    expect(await run.driver.waitFor<View>(VIEW, (view) => JSON.stringify(view) === JSON.stringify(expected))).toEqual(expected);
    await run.driver.screenshot(join(OUTPUT, "removal-worker-runs.png"));
  });

  // session-workspace-removal::US-001/AC-02, session-workspace-removal::US-001/AC-05 to AC-07; "A removed dispatcher's files"
  it("leaves the sidebar with its workers once 确认移除 is chosen, its conversation where it was and its roster and board put aside", async () => {
    run.tmuxCommand("kill-session", "-t", worker);
    await run.driver.waitFor<View>(VIEW, (view) => view?.said === "");
    await run.driver.screenshot(join(OUTPUT, "removal-offered.png"));
    const roster = readFileSync(join(state, "groups", `${key}.json`), "utf8");
    await clickText(run, "button", "移除");
    const asked = await run.driver.waitFor<View>(VIEW, (view) => view?.buttons[1]?.[0] === "确认移除");
    expect(asked).toEqual({
      buttons: [["恢复会话池", true], ["确认移除", true]],
      said: "连同它的 worker 从列表里移除，对话都保留，用 /resume 可以找回；worker 名单和任务板另存，不删除。",
    });
    await run.driver.screenshot(join(OUTPUT, "removal-asked-1200.png"));
    await run.driver.resize(480, 780);
    await run.driver.waitFor<number>("return window.innerWidth", (inner) => inner === 480);
    await run.driver.screenshot(join(OUTPUT, "removal-asked-480.png"));
    await run.driver.resize(1200, 780);
    expect(await run.driver.execute<string[]>(ROW_LABELS)).toHaveLength(3);

    await clickText(run, "button", "确认移除");

    const left = ["atlas / notes · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(left))).toEqual(left);
    expect(await run.driver.execute<(string | null)[]>(SELECTED)).toEqual([left[0], left[0]]);
    await run.driver.screenshot(join(OUTPUT, "removal-done.png"));
    const saved = JSON.parse(readFileSync(join(state, "workspace.json"), "utf8")) as { dispatchers: unknown[]; sessions: unknown[] };
    expect([saved.dispatchers.length, saved.sessions.length]).toEqual([0, 1]);
    const [aside, ...more] = readdirSync(join(state, "removed"));
    expect(more).toEqual([]);
    expect(aside).toMatch(new RegExp(`^${key}-\\d{8}T\\d{6}Z$`));
    expect(readFileSync(join(state, "removed", aside!, "groups", `${key}.json`), "utf8")).toBe(roster);
    const board = new TaskBoard(join(state, "removed", aside!, "group-boards", `${key}.sqlite`), atlas, "atlas.dispatcher");
    for (const title of ["运行搜索回归", "整理验收步骤"]) expect(board.list()).toContain(title);
    expect(existsSync(join(run.home, ".claude", "projects", atlas.replace(/[^A-Za-z0-9]/g, "-"), `${CONVERSATION}.jsonl`))).toBe(true);
  });

  // session-workspace-removal::US-001/AC-05, session-workspace-removal::US-001/AC-06
  it("stays out when the app opens again, and a new one of its name has neither its workers nor its tasks", async () => {
    await run.restartApp();
    await run.driver.resize(1200, 780);
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length > 0)).toEqual(["atlas / notes · atlas · 空闲"]);

    await startDispatcher(run, atlas, "dispatcher");

    const expected = ["atlas / dispatcher · atlas · 空闲", "atlas / notes · atlas · 空闲"];
    expect(await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => JSON.stringify(labels) === JSON.stringify(expected))).toEqual(expected);
    expect(await run.driver.execute<string | null>("return document.querySelector('.swdesk-boardbtn')?.getAttribute('aria-label') ?? null")).toBe("任务板 · atlas / dispatcher");
  });
});
