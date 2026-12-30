/**
 * The program of a worker's Terminal window (docs/specs/task-conversation.md, "A worker's window in Terminal" and "Start
 * order"), run with each shell that can be `/bin/sh` on macOS, and the start orders the server writes for it. A program of
 * the test's own stands in for Claude Code; there is no Terminal here, for that see `claude-session-pool.live.test.ts`.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { run } from "../src/adapters/exec.ts";
import { SystemProcesses } from "../src/adapters/processes.ts";
import { TerminalApp, windowCommand } from "../src/adapters/terminal-app.ts";
import { StartOrders } from "../src/start-orders.ts";
import { eventually } from "./support/eventually.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const PROGRAM = join(import.meta.dirname, "..", "src", "worker-window.sh");
/** What `/bin/sh` runs is chosen under `/private/var/select`: one of these. */
const SHELLS = ["/bin/sh", "/bin/bash --posix", "/bin/dash", "/bin/zsh --emulate sh"].filter((command) => existsSync(command.split(" ")[0]!));
const TRICKY = ["-n", "w1", "it's", 'a "quoted" $HOME `date` \\n', "  spaces at both ends  ", "", "*", "-", "名字 ünïcode"];

/** What the stand-in for Claude Code does when it is started: writes the next order, changes a file, ends with a status or waits for a signal. */
type Step = { order?: string; change?: string; status?: number; waits?: boolean };

// One program for all the tests: macOS checks each new one for some tenths of a second when it first runs.
const programs = mkdtempSync(join(tmpdir(), "claude-session-pool-"));
const claude = join(programs, "claude");
beforeAll(() => {
  writeFileSync(
    claude,
    `#!${process.execPath}
// Writes down each call in the state directory that WORLD names, and takes the steps it finds there one after another.
const fs = require("node:fs");
const root = process.env.WORLD;
const [step = {}, ...rest] = JSON.parse(fs.readFileSync(root + "/steps", "utf8"));
fs.writeFileSync(root + "/steps", JSON.stringify(rest));
if (step.order !== undefined) fs.writeFileSync(root + "/next-starts/" + process.ppid, step.order);
if (step.change !== undefined) fs.writeFileSync(step.change, "echo changed; exit 9\\n".repeat(200));
fs.appendFileSync(root + "/calls", JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + "\\n");
if (step.waits) setInterval(() => undefined, 1000);
else process.exit(step.status ?? 0);
`,
  );
  chmodSync(claude, 0o755);
});
afterAll(() => rmSync(programs, { recursive: true, force: true }));

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
  cleanUpTemporaryDirectories();
});

/** A state directory in which the stand-in finds `steps`. */
function setUp(steps: Step[] = []) {
  const root = temporaryDirectory();
  const orders = new StartOrders(root, () => Date.now());
  writeFileSync(join(root, "calls"), "");
  writeFileSync(join(root, "steps"), JSON.stringify(steps));
  const seen = () => readFileSync(join(root, "calls"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { pid: number; args: string[] });
  return { root, orders, env: { ...process.env, WORLD: root }, seen, given: () => seen().map(({ args }) => args), left: () => readdirSync(orders.folder) };
}

const seconds = (ago = 0) => String(Math.floor(Date.now() / 1000) - ago);
const text = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");

describe.each(SHELLS)("a worker's window with %s", (command) => {
  const [shell, ...options] = command.split(" ");
  const runIn = (env: NodeJS.ProcessEnv, order: string, program = PROGRAM) =>
    spawnSync(shell!, [...options, program, order, claude], { env, encoding: "utf8", timeout: 20_000 });

  it("starts the session of its first order and then those whose orders have its process ID, each argument as it is, and ends with the last one's status", () => {
    const { orders, env, given, left } = setUp([{ order: text("1", seconds(), ...TRICKY), status: 1 }, { order: text("1", seconds(58), "third") }, { status: 7 }]);

    const window = runIn(env, orders.first(TRICKY));

    expect(given()).toEqual([TRICKY, TRICKY, ["third"]]);
    expect(window).toMatchObject({ status: 7, stdout: "", stderr: "" });
    expect(left()).toEqual([]);
  });

  it("starts nothing from an order of another version, one older than 60 seconds or one that is no text of lines, and leaves none of them", () => {
    const orders: Record<string, string> = {
      "another version": text("2", seconds(), "other"),
      "older than 60 seconds": text("1", seconds(62), "late"),
      "no time": text("1"),
      "a time that is no number": text("1", "soon", "odd"),
      "a time that is a command to a shell": text("1", "a[$(echo run >&2)]", "odd"),
      "a negative time": text("1", "-5", "odd"),
      empty: "",
      "bytes that are no text": "\u0000\u0001\u0002",
    };
    for (const [what, order] of Object.entries(orders)) {
      const { orders: folder, env, given, left } = setUp([{ order }]);

      const window = runIn(env, folder.first(["first"]));

      expect(given(), what).toEqual([["first"]]);
      expect([window.status, window.stderr.includes("run")], what).toEqual([0, false]);
      expect(left(), what).toEqual([]);
    }
  });

  it("starts the first session however long the window's shell took, and nothing without its first order", () => {
    const { orders, env, given } = setUp();
    mkdirSync(orders.folder);
    const first = join(orders.folder, "first");
    writeFileSync(first, text("1", seconds(7200), "first"));

    expect(runIn(env, first).status).toBe(0);
    expect(runIn(env, join(orders.folder, "none")).status).toBe(1);

    expect(given()).toEqual([["first"]]);
  });

  it("goes on as it was started when an update of the plugin changes it while a session runs", () => {
    const program = join(temporaryDirectory(), "worker-window.sh");
    copyFileSync(PROGRAM, program);
    const { orders, env, given } = setUp([{ order: text("1", seconds(), "second"), change: program }, { status: 4 }]);

    const window = runIn(env, orders.first(["first"]), program);

    expect(given()).toEqual([["first"], ["second"]]);
    expect(window).toMatchObject({ status: 4, stdout: "" });
  });
});

describe("start orders", () => {
  it("are written for the owner alone, and refused for an argument that holds a line break", () => {
    const { orders, left } = setUp();

    const path = orders.next(4711, ["--resume", "a b"]);

    expect(readFileSync(path, "utf8")).toMatch(/^1\n\d{10}\n--resume\na b\n$/);
    expect([path, statSync(path).mode & 0o777, statSync(orders.folder).mode & 0o777]).toEqual([join(orders.folder, "4711"), 0o600, 0o700]);
    expect(() => orders.next(4712, ["two\nlines"])).toThrow('The argument "two\\nlines" of claude holds a line break');
    expect(left()).toEqual(["4711"]);
  });

  it("of windows that closed before they took them go after a day, and no other file goes", () => {
    const { orders, left } = setUp();
    mkdirSync(orders.folder);
    const files = ["100", "101.taken", "102.7.tmp", "3f0c1c1e-0000-4000-8000-000000000001", "mine.txt", "103"];
    for (const file of files) {
      writeFileSync(join(orders.folder, file), "");
      const age = file === "103" ? 23 : 25;
      utimesSync(join(orders.folder, file), Date.now() / 1000 - age * 3600, Date.now() / 1000 - age * 3600);
    }

    orders.next(4711, []);

    expect(left().sort()).toEqual(["103", "4711", "mine.txt"]);
  });
});

// task-conversation::REQ-002/AC-01, task-conversation::REQ-002/AC-02, task-conversation::REQ-002/AC-04
describe("the next session in a worker's window", () => {
  const processes = new SystemProcesses(run);
  const terminal = (orders: StartOrders) => new TerminalApp(() => Promise.reject(new Error("Terminal is not scripted here")), processes, orders);
  const launch = (...args: string[]) => ({ directory: "/", argv: [claude, ...args], slot: "w1" });
  const nth = (seen: () => { pid: number }[], n: number) => eventually(() => seen()[n], `session ${n + 1} of the window`);

  function openWindow(steps: Step[]) {
    const world = setUp(steps);
    const window = spawn("/bin/sh", [PROGRAM, world.orders.first(["-n", "w1"]), claude], { env: world.env, stdio: "ignore" });
    started.push(window);
    const ended = new Promise<number | null>((resolve) => window.on("exit", resolve));
    return { ...world, window, ended, terminal: terminal(world.orders) };
  }

  // task-conversation::REQ-005
  it("is found by its slot and its pool among the running processes, as the one before it was, until it has ended", async () => {
    const { root, orders, env, seen } = setUp([{ waits: true }, { waits: true }]);
    const directory = join(root, `a "pool" of it's own`);
    mkdirSync(directory);
    const window = spawn("/bin/sh", ["-c", windowCommand({ directory, slot: "w1" }, orders.first(["-n", "w1"]), claude)], { env, stdio: "ignore" });
    started.push(window);
    const ended = new Promise((resolve) => window.on("exit", resolve));
    const app = terminal(orders);
    const found = async () => (await app.startedFor({ directory, slot: "w1" })).map(({ pid, seconds }) => [pid, seconds < 10]);

    const first = await nth(seen, 0);
    expect(await found()).toEqual([[first.pid, true]]);
    expect(await app.startedFor({ directory, slot: "w2" })).toEqual([]);
    expect(await app.startedFor({ directory: root, slot: "w1" })).toEqual([]);

    const next = await app.prepare({ pid: first.pid, tty: "/dev/ttys001" }, launch("-n", "w1"));
    process.kill(first.pid, "SIGTERM");
    await next!.start();
    const second = await nth(seen, 1);
    expect(await found()).toEqual([[second.pid, true]]);

    process.kill(second.pid, "SIGTERM");
    await ended;
    expect(await found()).toEqual([]);
  }, 20_000);

  it("starts when the last one has ended, and the window ends with that one when nothing else is to start", async () => {
    const { seen, given, left, ended, terminal } = openWindow([{ waits: true }, { waits: true }]);
    const first = await nth(seen, 0);

    const next = await terminal.prepare({ pid: first.pid, tty: "/dev/ttys001" }, launch("-n", "w1", "--resume", "the conversation"));
    process.kill(first.pid, "SIGTERM");
    await next!.start();
    const second = await nth(seen, 1);

    expect(given()).toEqual([["-n", "w1"], ["-n", "w1", "--resume", "the conversation"]]);
    expect(left()).toEqual([]);
    expect(await next!.cancel()).toBe(false);
    process.kill(second.pid, "SIGTERM");
    await ended;
    expect(given()).toHaveLength(2);
  }, 20_000);

  it("does not start once it was taken back while the last one still ran", async () => {
    const { seen, given, left, ended, terminal } = openWindow([{ waits: true }]);
    const first = await nth(seen, 0);

    const next = await terminal.prepare({ pid: first.pid, tty: "/dev/ttys001" }, launch("second"));
    expect(await next!.cancel()).toBe(true);
    process.kill(first.pid, "SIGTERM");
    await ended;

    expect(given()).toEqual([["-n", "w1"]]);
    expect(left()).toEqual([]);
  }, 20_000);

  // The new session then gets a window of its own, so none may start here after that.
  it("is said not to have begun, and does not begin later, when its window is closed, when its program refuses the order, and when it does not take it in 5 seconds", async () => {
    const closed = openWindow([{ waits: true }, { waits: true }]);
    const inClosed = await nth(closed.seen, 0);
    const first = await closed.terminal.prepare({ pid: inClosed.pid, tty: "/dev/ttys001" }, launch("second"));
    closed.window.kill("SIGKILL");
    await closed.ended;
    process.kill(inClosed.pid, "SIGTERM");
    await expect(first!.start()).rejects.toThrow("the program of its window has ended");
    expect([closed.given().length, closed.left()]).toEqual([1, []]);

    // As when the Mac slept between the order and the end of the session.
    const late = openWindow([{ waits: true }, { waits: true }]);
    const inLate = await nth(late.seen, 0);
    const second = await terminal(new StartOrders(late.root, () => Date.now() - 120_000)).prepare({ pid: inLate.pid, tty: "/dev/ttys001" }, launch("second"));
    process.kill(inLate.pid, "SIGTERM");
    await expect(second!.start()).rejects.toThrow("the program of its window has ended");
    expect([late.given().length, late.left()]).toEqual([1, []]);

    const slow = openWindow([{ waits: true }, { waits: true }]);
    const inSlow = await nth(slow.seen, 0);
    const third = await slow.terminal.prepare({ pid: inSlow.pid, tty: "/dev/ttys001" }, launch("second"));
    await expect(third!.start()).rejects.toThrow("the program of its window had not begun it 5 seconds later");
    process.kill(inSlow.pid, "SIGTERM");
    await slow.ended;
    expect([slow.given().length, slow.left()]).toEqual([1, []]);
  }, 30_000);

  it("cannot start in a window that a shell of the owner or an earlier version of the plugin started the session in", async () => {
    const { orders, env, seen } = setUp([{ waits: true }]);
    started.push(spawn("/bin/sh", ["-c", '"$@"; true', "sh", claude], { env, stdio: "ignore" }));
    const session = await nth(seen, 0);

    expect(await terminal(orders).prepare({ pid: session.pid, tty: "/dev/ttys001" }, launch())).toBeUndefined();

    expect(existsSync(orders.folder)).toBe(false);
    process.kill(session.pid, "SIGTERM");
  }, 20_000);
});
