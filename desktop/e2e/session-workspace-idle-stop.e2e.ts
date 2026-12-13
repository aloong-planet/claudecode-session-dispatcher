// Session hibernation in the running app (docs/specs/session-workspace-idle-stop.md), driven over WebDriver with its
// window hidden: the keeper the app keeps running in its tmux server. The hibernated sessions the window shows, and
// the settings card's hibernation timeout, are cases of session-workspace.e2e.ts. The screenshots are saved in
// e2e/output/.
//
// Gap: a session hibernated by the keeper on time needs an hour of idleness on the run's server; no case waits for it.
// The keeper's judgement is driven in tests/session-workspace-idle-stop.test.ts, and the hibernation on time was
// taken by hand on a private server for the delivery of the app's start of the keeper.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_VERSION, OUTPUT } from "./support/paths.ts";
import { Run } from "./support/run.ts";
import { waitUntil } from "./support/wait.ts";
import { ROW_LABELS, startDispatcher } from "./support/window.ts";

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

  /** Each keeper's session on the run's server: its id, the version it holds, and the command its process runs. */
  const keepers = () =>
    run
      .tmuxCommand("list-sessions", "-F", "#{session_id}\t#{@sw-keeper}\t#{pane_pid}")
      .trim()
      .split("\n")
      .map((line) => line.split("\t") as [string, string, string])
      .filter(([, version]) => version !== "")
      .map(([id, version, pid]) => ({ id, version, command: execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).trim() }));

  it("starts one keeper of its version from its plugin as it opens, and lists only the dispatcher beside it", async () => {
    expect(await waitUntil(() => run.keeperOptions().length > 0)).toBe(true);
    const [keeper, ...more] = keepers();
    expect(more).toEqual([]);
    expect(keeper!.version).toBe(APP_VERSION);
    expect(keeper!.command).toMatch(/ \S*\/src\/keeper-command\.ts --tmux \S+\/bin\/tmux --socket \S+$/);
    expect(keeper!.command).toContain(` --socket ${run.socket}`);

    await startDispatcher(run, run.folder("atlas"), "dispatcher");

    const labels = await run.driver.waitFor<string[]>(ROW_LABELS, (shown) => shown.length > 0);
    expect(labels).toEqual(["atlas / dispatcher · atlas · 空闲"]);
    expect(run.keeperOptions().sort()).toEqual(["", APP_VERSION]);
    await run.driver.click('button.swdesk-row[aria-label^="atlas / dispatcher · "]');
    await run.driver.screenshot(join(OUTPUT, "req-004-keeper-not-listed.png"));
  });

  it("replaces a keeper of another version at its next refresh", async () => {
    const [ours] = keepers();
    run.tmuxCommand("kill-session", "-t", ours!.id);
    const other = run.tmuxCommand("new-session", "-d", "-P", "-F", "#{session_id}", "-c", "/", "sleep 600").trim();
    run.tmuxCommand("set-option", "-t", other, "@sw-keeper", "0.0.1");
    expect(run.keeperOptions().sort()).toEqual(["", "0.0.1"]);

    expect(await waitUntil(() => run.keeperOptions().includes(APP_VERSION))).toBe(true);

    expect(run.keeperOptions().sort()).toEqual(["", APP_VERSION]);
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
});
