// The run's own guards: what keeps the end-to-end suite away from the owner's tmux server, out of the front and away
// from the real Claude Code.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertClaudeFound,
  assertNodeFound,
  frontmostFailure,
  frontmostPid,
  leftoverFailure,
  ownerServerFailure,
  privateSocket,
  processesNaming,
  serverProcesses,
} from "./guards.ts";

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

describe("a tmux server in the process table", () => {
  const socket = privateSocket(`sw-e2e-guard-${process.pid}`);
  const tmux = (...args: string[]) => spawnSync("tmux", ["-u", "-L", socket, "-f", "/dev/null", ...args], { encoding: "utf8" });
  afterEach(() => {
    vi.unstubAllEnvs();
    tmux("kill-server");
  });

  // Each locale writes a process's start time in another number of words: 5, 7 and 4.
  it.each(["en_US.UTF-8", "ko_KR.UTF-8", "he_IL.UTF-8"])("is found when the suite runs under the locale %s", (locale) => {
    expect(tmux("new-session", "-d", "/bin/sleep 600").status).toBe(0);
    const pid = tmux("display-message", "-p", "#{pid}").stdout.trim();
    vi.stubEnv("LC_ALL", locale);
    const found = serverProcesses(socket);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^${pid} .* -L ${socket} `));
  });
});

describe("the processes a run leaves", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  it("are found by the run's folder in their command line, until they end", async () => {
    root = mkdtempSync(join(tmpdir(), "sw-e2e-guard-"));
    const left = spawn("/bin/sh", ["-c", "/bin/sleep 600; :", join(root, "pane")], { detached: true, stdio: "ignore" });
    const ended = new Promise((resolve) => left.once("exit", resolve));
    const found = processesNaming(root);
    process.kill(-left.pid!, "SIGKILL");
    await ended;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^${left.pid} `));
    expect(processesNaming(root)).toEqual([]);
  });

  it("fail the run when one still runs", () => {
    expect(leftoverFailure(["90211 /bin/sh -c sleep 600 /private/var/folders/T/sw-e2e-x/pane"])).toBe(
      'Processes of the run still run after its end: ["90211 /bin/sh -c sleep 600 /private/var/folders/T/sw-e2e-x/pane"].',
    );
  });

  it("pass the run when none runs", () => {
    expect(leftoverFailure([])).toBeUndefined();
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
    return { home, standIn: join(standInDir, "claude"), other: join(otherDir, "claude"), standInDir, otherDir, env };
  }

  it("refuses the run when the owner's login shell puts another claude before the stand-in", () => {
    const { home, standIn, other, standInDir, otherDir, env } = directories();
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH='${otherDir}':"$PATH"\n`);
    expect(() => assertClaudeFound(userInfo().shell!, env(`${standInDir}:/usr/bin:/bin`), standIn)).toThrow(
      `The app would run ${other} instead of the stand-in ${standIn}.`,
    );
  });

  it("lets the run start when the stand-in is the claude found", () => {
    const { standIn, standInDir, env } = directories();
    expect(() => assertClaudeFound(userInfo().shell!, env(`${standInDir}:/usr/bin:/bin`), standIn)).not.toThrow();
  });

  it("refuses a run that hid the stand-in when the owner's login shell still leads to another claude", () => {
    const { home, other, otherDir, env } = directories();
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH='${otherDir}':"$PATH"\n`);
    expect(() => assertClaudeFound(userInfo().shell!, env("/usr/bin:/bin"), null)).toThrow(
      `The app would run ${other} though the run hid Claude Code.`,
    );
  });

  it("lets a run that hid the stand-in go on when the app would find no claude", () => {
    const { env } = directories();
    expect(() => assertClaudeFound(userInfo().shell!, env("/usr/bin:/bin"), null)).not.toThrow();
  });
});

describe("the node a run's app finds", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  /** A run's home and two directories each holding a `node`: the run's own and another. */
  function directories() {
    root = mkdtempSync(join(tmpdir(), "sw-e2e-guard-"));
    const home = join(root, "home");
    const ownDir = join(root, "own");
    const otherDir = join(root, "other");
    for (const dir of [home, ownDir, otherDir]) mkdirSync(dir);
    for (const dir of [ownDir, otherDir]) {
      writeFileSync(join(dir, "node"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(dir, "node"), 0o755);
    }
    const env = { HOME: home, PATH: `${ownDir}:/usr/bin:/bin`, USER: userInfo().username, TMPDIR: tmpdir() };
    return { home, own: join(ownDir, "node"), other: join(otherDir, "node"), ownDir, otherDir, env };
  }

  it("refuses the run when the owner's login shell puts another node before the run's own", () => {
    const { home, own, other, otherDir, env } = directories();
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH='${otherDir}':"$PATH"\n`);
    expect(() => assertNodeFound(userInfo().shell!, env, own)).toThrow(`The app would run ${other} instead of the run's own ${own}.`);
  });

  it("lets the run start when its own node is found first", () => {
    const { home, own, ownDir, env } = directories();
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH='${ownDir}':"$PATH"\n`);
    expect(() => assertNodeFound(userInfo().shell!, env, own)).not.toThrow();
  });

  it("refuses a run that hid Node while the app would still find one, and lets it go on once the app finds none", () => {
    const { home, other, otherDir, env } = directories();
    const hidden = { ...env, PATH: "/usr/bin:/bin" };
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH='${otherDir}':/usr/bin:/bin\n`);
    expect(() => assertNodeFound(userInfo().shell!, hidden, null)).toThrow(`The app would run ${other} though the run hid Node.`);
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), "export PATH=/usr/bin:/bin\n");
    expect(() => assertNodeFound(userInfo().shell!, hidden, null)).not.toThrow();
  });
});

describe("the frontmost pid from lsappinfo", () => {
  const record = `[ NULL ]  [ NULL ]
    bundleID=[ NULL ]
    bundle path=[ NULL ]
    executable path=[ NULL ]
    pid = 1919 !cgsConnection !signalled type=[ NULL ]  flavor=[ NULL ]  Version=[ NULL ]  Arch=!!none`;

  it.each([['"pid"=677', 677], [record, 1919]] as const)("reads one pid from %s", (output, pid) => {
    const samples = output.split("\n").map(frontmostPid).filter((n) => n !== undefined);
    expect(samples).toEqual([pid]);
    expect(frontmostFailure(samples, pid)).toBe(`The app (process ${pid}) was the frontmost app in 1 of 1 samples.`);
  });

  it.each(["diagnostic: pid = 1919", "pid = 1919 !cgsConnection", `${record.split("\n").at(-1)} trailing`, '"pid"=677 trailing', '"pid"=0', '"pid"=99999999999999999999'])("ignores unrecognised output: %s", (line) => {
    expect(frontmostPid(line)).toBeUndefined();
  });
});
