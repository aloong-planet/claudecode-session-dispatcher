// The run's own guards: what keeps the end-to-end suite away from the owner's tmux server, out of the front and away
// from the real Claude Code.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertStandInFound, frontmostFailure, ownerServerFailure, privateSocket } from "./guards.ts";

describe("a run's tmux socket", () => {
  it.each([
    [undefined, "A run needs the name of a private tmux socket."],
    ["", "A run needs the name of a private tmux socket."],
    ["session-dispatcher", "A run never uses the tmux socket session-dispatcher."],
  ])("is refused when it is %j", (name, refusal) => {
    expect(() => privateSocket(name)).toThrow(refusal);
  });

  it("is accepted when it is a name of its own", () => {
    expect(privateSocket("sw-e2e-41027")).toBe("sw-e2e-41027");
  });
});

describe("the frontmost app during a run", () => {
  it.each([
    [[512, 512, 31337, 512], "The app (process 31337) was the frontmost app in 1 of 4 samples."],
    [[], "The frontmost app was never sampled."],
  ])("fails the run for the samples %j", (samples, failure) => {
    expect(frontmostFailure(samples, 31337)).toBe(failure);
  });

  it("passes the run when every sample is another app", () => {
    expect(frontmostFailure([512, 677, 512], 31337)).toBeUndefined();
  });
});

describe("the owner's tmux server across a run", () => {
  const server = "85434 Fri Dec 4 17:37:55 2026 /opt/homebrew/bin/tmux -u -L session-dispatcher -f /dev/null start-server";
  const restarted = "90211 Sat Dec 5 10:02:11 2026 /opt/homebrew/bin/tmux -u -L session-dispatcher -f /dev/null start-server";

  it.each([
    ["gone", [server], []],
    ["new", [], [restarted]],
    ["restarted", [server], [restarted]],
  ])("fails the run when the server is %s", (_change, before, after) => {
    expect(ownerServerFailure(before, after)).toMatch(/^The owner's tmux server changed during the run/);
  });

  it.each([
    ["running", [server]],
    ["not running", []],
  ])("passes the run when the server is %s throughout", (_state, lines) => {
    expect(ownerServerFailure(lines, [...lines])).toBeUndefined();
  });
});

describe("the claude a run's app finds", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  /** A run's home and two directories each holding a `claude`: the stand-in's and another. */
  function directories() {
    root = mkdtempSync(join(tmpdir(), "sw-e2e-guard-"));
    const home = join(root, "home");
    const standInDir = join(root, "stand-in");
    const otherDir = join(root, "other");
    for (const dir of [home, standInDir, otherDir]) mkdirSync(dir);
    for (const dir of [standInDir, otherDir]) {
      writeFileSync(join(dir, "claude"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(dir, "claude"), 0o755);
    }
    const env = (path: string) => ({ HOME: home, PATH: path, USER: userInfo().username, TMPDIR: tmpdir() });
    return { standIn: join(standInDir, "claude"), other: join(otherDir, "claude"), standInDir, otherDir, env };
  }

  it("refuses the run when the owner's login shell finds another claude before the stand-in", () => {
    const { standIn, other, standInDir, otherDir, env } = directories();
    expect(() => assertStandInFound(userInfo().shell!, env(`${otherDir}:${standInDir}:/usr/bin:/bin`), standIn)).toThrow(
      `The app would run ${other} instead of the stand-in ${standIn}.`,
    );
  });

  it("lets the run start when the stand-in is the claude found", () => {
    const { standIn, standInDir, env } = directories();
    expect(() => assertStandInFound(userInfo().shell!, env(`${standInDir}:/usr/bin:/bin`), standIn)).not.toThrow();
  });
});
