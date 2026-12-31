// The stand-in `claude` of a run (stand-in-claude.ts): a session it is started for, resuming a conversation or not, as
// `claude agents --json` then lists it.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { Scenario } from "./stand-in-claude.ts";

const STAND_IN = join(import.meta.dirname, "stand-in-claude.ts");

describe("the stand-in claude", () => {
  const ended: (() => void)[] = [];
  afterEach(() => {
    for (const end of ended.splice(0)) end();
  });

  /** Starts the stand-in with `args` under a scenario of its own, and lists the sessions once it has recorded itself. */
  async function startedWith(args: string[]): Promise<{ name: string; sessionId: string }[]> {
    const dir = mkdtempSync(join(tmpdir(), "sw-stand-in-"));
    const scenario: Scenario = { registry: join(dir, "registry"), sessions: {} };
    writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
    const session = spawn(process.execPath, [STAND_IN, join(dir, "scenario.json"), ...args], { stdio: "ignore" });
    ended.push(() => {
      session.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    });
    const list = () =>
      JSON.parse(spawnSync(process.execPath, [STAND_IN, join(dir, "scenario.json"), "agents", "--json"], { encoding: "utf8" }).stdout) as {
        name: string;
        sessionId: string;
      }[];
    for (let tries = 0; tries < 100 && list().length === 0; tries += 1) await sleep(50);
    return list().map(({ name, sessionId }) => ({ name, sessionId }));
  }

  it.each(["--resume", "--session-id"])("lists a session started with %s under the session ID it names, and one started without under a new one", async (flag) => {
    const named = await startedWith(["-n", "atlas.dispatcher", flag, "5848f792-6091-4f71-b52f-898b2cf6064e", "--plugin-dir", "/plugin"]);
    const fresh = await startedWith(["-n", "atlas.dispatcher"]);

    expect(named).toEqual([{ name: "atlas.dispatcher", sessionId: "5848f792-6091-4f71-b52f-898b2cf6064e" }]);
    expect(fresh).toEqual([{ name: "atlas.dispatcher", sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown }]);
    expect(fresh[0]!.sessionId).not.toBe("5848f792-6091-4f71-b52f-898b2cf6064e");
  });
});
