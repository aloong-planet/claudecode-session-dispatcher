// A run's own start and end, with a program standing in for the test app that never answers WebDriver: what a run
// leaves behind when it cannot reach the app, and when the suite is interrupted.
//
// Gaps: no case drives a start that fails before the app is started, the process exiting without the run's end, a
// signal that another listener handles, or a run's end that finds its processes still running (its failure is
// `leftoverFailure`, in guards.test.ts); each needs the test app itself, or a run whose cleanup fails.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { privateSocket, processesNaming } from "./guards.ts";
import { OUTPUT } from "./paths.ts";
import { Run } from "./run.ts";

/** What the stand-in for the app recorded when it started: its process id, the run's home and the run's tmux socket. */
type Started = { pid: number; home: string; socket: string };

describe("a run's end", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir === undefined) return;
    const started = recorded(dir);
    if (started !== undefined) {
      // What a failing case leaves, and the stand-in app's log.
      try {
        process.kill(-started.pid, "SIGKILL");
      } catch {
        // It has ended.
      }
      spawnSync("tmux", ["-L", privateSocket(started.socket), "kill-server"]);
      rmSync(dirname(started.home), { recursive: true, force: true });
      rmSync(join(OUTPUT, `app-${started.socket}.log`), { force: true });
    }
    rmSync(dir, { recursive: true, force: true });
  });

  /** A program in `dir` standing in for the test app: it runs `lines`, in which `$RECORD` records what it started with. */
  function standInApp(lines: string[]): string {
    dir = mkdtempSync(join(tmpdir(), "sw-e2e-run-"));
    const program = join(dir, "app");
    const record = `echo "$$ $HOME $SESSION_WORKSPACE_E2E_SOCKET" > '${join(dir, "started")}'`;
    writeFileSync(program, ["#!/bin/sh", ...lines.map((line) => line.replace("$RECORD", () => record))].join("\n"));
    chmodSync(program, 0o755);
    return program;
  }

  it("fails with the reason the app was not reached, and removes the run's folder", async () => {
    const program = standInApp(["$RECORD", "exit 1"]);
    await expect(Run.start({}, { app: program })).rejects.toThrow("The app ended before its WebDriver server answered.");
    expect(existsSync(dirname(recorded(dir!)!.home))).toBe(false);
  }, 30_000);

  it("ends the app and the run's tmux server, and removes the run's folder, when the suite is interrupted", async () => {
    const program = standInApp([
      `"$(dirname "$HOME")/bin/tmux" -u -L "$SESSION_WORKSPACE_E2E_SOCKET" -f /dev/null new-session -d /bin/sleep 600`,
      "$RECORD",
      "exec /bin/sleep 600",
    ]);
    const start = `const { Run } = await import(${JSON.stringify(join(import.meta.dirname, "run.ts"))}); await Run.start({}, { app: process.argv[1] });`;
    // A process group of its own, which is what Ctrl-C in a terminal interrupts.
    const suite = spawn(process.execPath, ["--input-type=module", "-e", start, program], { detached: true, stdio: "ignore" });
    const ended = new Promise((resolve) => suite.once("exit", (code, signal) => resolve({ code, signal })));
    const started = await waitFor(() => recorded(dir!), 30_000);
    process.kill(-suite.pid!, "SIGINT");
    expect(await ended).toEqual({ code: null, signal: "SIGINT" });
    expect(await holdsAfterWaiting(() => running(started.pid))).toBe(false);
    expect(await holdsAfterWaiting(() => processesNaming(dirname(started.home)).length > 0)).toBe(false);
    expect(existsSync(dirname(started.home))).toBe(false);
  }, 60_000);
});

function recorded(dir: string): Started | undefined {
  try {
    const [pid, home, socket] = readFileSync(join(dir, "started"), "utf8").trim().split(" ");
    return /^\d+$/.test(pid ?? "") && home && socket ? { pid: Number(pid), home, socket } : undefined;
  } catch {
    return undefined;
  }
}

async function waitFor<T>(value: () => T | undefined, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = value();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Nothing within ${timeoutMs} ms.`);
    await sleep(100);
  }
}

/** Whether `condition` still holds after it was given 5 s to stop holding. */
async function holdsAfterWaiting(condition: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 5_000;
  while (condition() && Date.now() < deadline) await sleep(100);
  return condition();
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
