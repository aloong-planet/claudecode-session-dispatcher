// Session hibernation in the running app (docs/specs/session-workspace-idle-stop.md), driven over WebDriver with its
// window hidden: the keeper the app keeps running in its tmux server, and the settings card's hibernation timeout. The
// hibernated sessions the window shows, and the one save of both settings files, are cases of
// session-workspace.e2e.ts. The screenshots are saved in e2e/output/.
//
// Gap: a session hibernated by the keeper on time needs an hour of idleness on the run's server; no case waits for it.
// The keeper's judgement is driven in tests/session-workspace-idle-stop.test.ts, and the hibernation on time was
// taken by hand on a private server for the delivery of the app's start of the keeper.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KEEPER_IDENTITY, OUTPUT } from "./support/paths.ts";
import { Run } from "./support/run.ts";
import { waitUntil } from "./support/wait.ts";
import { hibernationSettingsPath, readHibernationSettings } from "../../src/hibernation.ts";
import { clickDropDown, clickText, dropDownShown, NEWEST_OPTIONS, ROW_LABELS, startDispatcher } from "./support/window.ts";

// session-workspace-idle-stop::REQ-004/AC-01, session-workspace-idle-stop::REQ-004/AC-02
describe("the session workspace's keeper", () => {
  let run: Run;

  beforeAll(async () => {
    run = await Run.start({ "atlas.dispatcher": { status: "idle", screen: "atlas.dispatcher is waiting for the next task" } });
    await run.driver.resize(1200, 780);
  });

  afterAll(async () => {
    await run?.finish();
  });

  /** Each keeper's session on the run's server: its id, the identity it holds, and the command its process runs. */
  const keepers = () =>
    run
      .tmuxCommand("list-sessions", "-F", "#{session_id}\t#{@sw-keeper}\t#{pane_pid}")
      .trim()
      .split("\n")
      .map((line) => line.split("\t") as [string, string, string])
      .filter(([, identity]) => identity !== "")
      .map(([id, identity, pid]) => ({ id, identity, command: execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).trim() }));

  it("starts one keeper of its identity from its plugin as it opens, and lists only the dispatcher beside it", async () => {
    expect(await waitUntil(() => run.keeperOptions().length > 0)).toBe(true);
    const [keeper, ...more] = keepers();
    expect(more).toEqual([]);
    expect(keeper!.identity).toMatch(KEEPER_IDENTITY);
    expect(keeper!.command).toMatch(/ \S*\/src\/keeper-command\.ts --tmux \S+\/bin\/tmux --socket \S+$/);
    expect(keeper!.command).toContain(` --socket ${run.socket}`);

    await startDispatcher(run, run.folder("atlas"), "dispatcher");

    const labels = await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => shown.length > 0);
    expect(labels).toEqual(["atlas / dispatcher · atlas · 空闲"]);
    expect(run.keeperOptions().sort()).toEqual(["", keeper!.identity]);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    await run.driver.screenshot(join(OUTPUT, "req-004-keeper-not-listed.png"));
  });

  it("replaces a keeper of another identity at its next refresh", async () => {
    const [ours] = keepers();
    run.tmuxCommand("kill-session", "-t", ours!.id);
    const other = run.tmuxCommand("new-session", "-d", "-P", "-F", "#{session_id}", "-c", "/", "sleep 600").trim();
    run.tmuxCommand("set-option", "-t", other, "@sw-keeper", "0.0.1");
    expect(run.keeperOptions().sort()).toEqual(["", "0.0.1"]);

    expect(await waitUntil(() => run.keeperOptions().includes(ours!.identity))).toBe(true);

    expect(run.keeperOptions().sort()).toEqual(["", ours!.identity]);
    expect(keepers().map(({ id }) => id)).not.toContain(other);
  });

  it("leaves its keeper running while it is closed, and starts no second one when it opens again", async () => {
    const before = keepers();
    expect(before).toHaveLength(1);

    await run.closeApp();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(keepers()).toEqual(before);

    await run.openApp();
    await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => shown.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(keepers()).toEqual(before);
  });

  it("replaces, as it opens, a keeper that an app holding only its version left running", async () => {
    const record = join(OUTPUT, "req-004-keeper-replaced-at-start.txt");
    const list = (when: string) => {
      const listed = run.tmuxCommand("list-sessions", "-F", "#{session_id} #{@sw-keeper}");
      appendFileSync(record, `$ tmux -L ${run.socket} list-sessions -F '#{session_id} #{@sw-keeper}'   # ${when}, ${new Date().toISOString()}\n${listed}`);
      return listed;
    };
    writeFileSync(record, "");
    const [ours] = keepers();
    await run.closeApp();
    run.tmuxCommand("kill-session", "-t", ours!.id);
    const old = run.tmuxCommand("new-session", "-d", "-P", "-F", "#{session_id}", "-c", "/", "sleep 600").trim();
    run.tmuxCommand("set-option", "-t", old, "@sw-keeper", "0.1.0");
    expect(list("the app closed, a keeper holding only the version 0.1.0")).toContain(`${old} 0.1.0`);

    await run.openApp();

    expect(await waitUntil(() => run.keeperOptions().some((value) => KEEPER_IDENTITY.test(value)))).toBe(true);
    list("after the app opened");
    expect(keepers().map(({ identity }) => identity)).toEqual([ours!.identity]);
  });

  // session-workspace-idle-stop::US-003/AC-01, session-workspace-idle-stop::US-003/AC-03
  it("names a hibernation settings file the keeper cannot use, shows 1 小时 and the timeouts, and saves 不自动停止 in its place for the keeper", async () => {
    const state = join(run.home, ".claude-session-pool");
    const refused = JSON.stringify({ version: 2, hibernateAfterHours: 4 });
    writeFileSync(hibernationSettingsPath(state), refused);

    await run.driver.click('.swdesk-rail button[aria-label="设置"]');

    const alert = await run.driver.waitFor<string | null>(
      "return document.querySelector('[role=log][aria-label=\"休眠设置文件无法使用\"]')?.textContent ?? null",
      (shown) => shown !== null,
    );
    expect(alert).toBe("休眠设置文件 ~/.claude-session-pool/session-settings.json 无法使用：version 不是 1。会话按 1 小时休眠，直到在这里保存。保存时原文件会改名留在原处。");
    expect(await run.driver.execute<string | null>(dropDownShown("空闲多久后休眠"))).toBe("1 小时");
    await run.driver.screenshot(join(OUTPUT, "us-003-hibernation-unusable.png"));
    await clickDropDown(run, "空闲多久后休眠");
    expect(await run.driver.waitFor<string[]>(NEWEST_OPTIONS, (shown) => shown[0] === "1 小时")).toEqual(["1 小时", "2 小时", "4 小时", "8 小时", "不自动停止"]);
    await run.driver.screenshot(join(OUTPUT, "us-003-hibernation-timeouts.png"));
    await clickText(run, "option", "不自动停止");
    expect(await run.driver.waitFor<string | null>(dropDownShown("空闲多久后休眠"), (shown) => shown === "不自动停止")).toBe("不自动停止");
    await clickText(run, "button", "保存");

    expect(await run.driver.waitFor<boolean>("return document.querySelector('section[aria-label=\"设置\"]') === null", (left) => left)).toBe(true);
    expect(readHibernationSettings(hibernationSettingsPath(state))).toEqual({ hours: null });
    const files = readdirSync(state).filter((name) => name.startsWith("session-settings.json")).sort();
    expect(files).toHaveLength(2);
    expect(files[1]).toMatch(/^session-settings\.json\.unreadable-\d{8}T\d{6}Z$/);
    expect(readFileSync(join(state, files[1]!), "utf8")).toBe(refused);
  });
});
