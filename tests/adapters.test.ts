/**
 * The adapters to the programs the server relies on. Only the step that runs a program is replaced; the outputs
 * fed in are shaped like what `claude agents --json`, `ps` and Terminal printed on 2026-11-10 (Claude Code 2.1.318).
 * The tmux adapter runs the real tmux, on a server of its own socket that the test starts and stops; it is skipped
 * where tmux is not installed.
 *
 * Not covered here: what Terminal does with the scripts it is sent. That needs the real application; see
 * `claude-session-pool.live.test.ts`. Nor what Claude Code does with the keys tmux sends: the keylogger stands in for it.
 */
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ClaudeCli } from "../src/adapters/claude-cli.ts";
import { type Run, runWith } from "../src/adapters/exec.ts";
import { SystemProcesses } from "../src/adapters/processes.ts";
import { SessionRegistry } from "../src/adapters/session-registry.ts";
import { TerminalApp, windowCommand } from "../src/adapters/terminal-app.ts";
import { TmuxAppServer, TmuxTerminal } from "../src/adapters/tmux.ts";
import { EXCHANGE_PIECE_BYTES, FileTranscripts } from "../src/adapters/transcripts.ts";
import { poolKey } from "../plugin/hooks/pool-rule.ts";
import type { Processes } from "../src/ports.ts";
import { StartOrders } from "../src/start-orders.ts";
import { eventually, eventuallyAsync } from "./support/eventually.ts";
import { repository } from "./support/plugin-processes.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

afterEach(cleanUpTemporaryDirectories);

const printing = (output: string): Run => () => Promise.resolve(output);
const failing = (message: string): Run => () => Promise.reject(new Error(message));

describe("the session listing", () => {
  const listing = JSON.stringify([
    {
      pid: 7321,
      cwd: "/Users/someone/playground/multi-agent",
      kind: "interactive",
      startedAt: 1792596900169,
      sessionId: "78744021-cd3b-490e-b601-5575fbb91cd6",
      name: "multi-agent-play",
      status: "idle",
    },
    {
      pid: 18703,
      cwd: "/Users/someone/git/codex-agents",
      kind: "interactive",
      startedAt: 1794050612904,
      sessionId: "c97a8f9a-26a0-473f-8829-eeb79f7298e0",
      name: "codex-agents-e6",
      status: "waiting",
      waitingFor: "input needed",
    },
    {
      id: "a3bbcb84",
      cwd: "/Users/someone/tmp/debug",
      kind: "background",
      startedAt: 1792336355650,
      sessionId: "a3bbcb84-eb88-4385-b5d7-bff695f6913b",
      name: "限额磁盘镜像复现",
      state: "done",
    },
  ]);

  it("reads interactive and background entries, with and without a process", async () => {
    const sessions = await new ClaudeCli(printing(listing)).list();

    expect(sessions).toEqual([
      {
        kind: "interactive",
        cwd: "/Users/someone/playground/multi-agent",
        pid: 7321,
        name: "multi-agent-play",
        sessionId: "78744021-cd3b-490e-b601-5575fbb91cd6",
        status: "idle",
        waitingFor: undefined,
      },
      {
        kind: "interactive",
        cwd: "/Users/someone/git/codex-agents",
        pid: 18703,
        name: "codex-agents-e6",
        sessionId: "c97a8f9a-26a0-473f-8829-eeb79f7298e0",
        status: "waiting",
        waitingFor: "input needed",
      },
      {
        kind: "background",
        cwd: "/Users/someone/tmp/debug",
        id: "a3bbcb84",
        pid: undefined,
        name: "限额磁盘镜像复现",
        sessionId: "a3bbcb84-eb88-4385-b5d7-bff695f6913b",
        status: undefined,
        waitingFor: undefined,
      },
    ]);
  });

  it("fails with a reason when the command prints something that is not a session list", async () => {
    await expect(new ClaudeCli(printing("error: unknown option '--json'")).list()).rejects.toThrow("did not print JSON");
    await expect(new ClaudeCli(printing('{"sessions": []}')).list()).rejects.toThrow("did not print a list");
  });
});

// docs/specs/session-workspace.md, "A session moved to the background"
describe("what Claude Code notes of a session's process", () => {
  it("names the background session that the session was moved to, and nothing while there is none or the file cannot be used", () => {
    const root = temporaryDirectory();
    // As Claude Code 2.1.354 writes it, but for the path of its socket.
    const noted = { pid: 52134, sessionId: "79c7f6b8-91fd-42e4-a616-0597a39b7878", cwd: "/Users/someone/project", kind: "interactive", name: "atlas.session", status: "idle" };
    const files = {
      1: JSON.stringify({ ...noted, parkedJobId: "c56abdd8" }),
      2: JSON.stringify(noted),
      3: JSON.stringify({ ...noted, parkedJobId: 7 }),
      4: "{",
      5: "null",
    };
    for (const [pid, text] of Object.entries(files)) writeFileSync(join(root, `${pid}.json`), text);
    const registry = new SessionRegistry(root);

    expect([1, 2, 3, 4, 5, 6].map((pid) => registry.movedTo(pid))).toEqual(["c56abdd8", undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("the plugin listing", () => {
  // Shaped like what `claude plugin list --json` printed on 2026-11-13 (Claude Code 2.1.322) for a user-level
  // installation from the repository's marketplace, beside a plugin copied into the cache and one installed for a project.
  const listing = JSON.stringify([
    {
      id: "chrome-devtools-mcp@chrome-devtools-plugins",
      version: "1.6.0",
      scope: "user",
      enabled: true,
      installPath: "/Users/someone/.claude/plugins/cache/chrome-devtools-plugins/chrome-devtools-mcp/1.6.0",
      installedAt: "2026-07-20T03:17:25.888Z",
      lastUpdated: "2026-07-20T03:17:25.888Z",
      projectEnabled: false,
    },
    {
      id: "cc-session-pool@cc-session-pool",
      version: "0.1.0",
      scope: "user",
      enabled: false,
      installPath: "/Users/someone/.claude/plugins/cache/cc-session-pool/cc-session-pool/0.1.0",
      readFromFolder: "/Users/someone/playground/claudecode-session-dispatcher/plugin",
      folderVersion: "0.1.0",
      installedAt: "2026-11-13T06:33:00.023Z",
      lastUpdated: "2026-11-13T06:33:00.023Z",
      mcpServers: { pool: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/../src/server.ts"], timeout: 86_400_000, alwaysLoad: true } },
      projectEnabled: false,
    },
    {
      id: "half-written@somewhere",
      scope: "user",
      enabled: "unknown",
    },
    {
      id: "superpowers@superpowers-marketplace",
      version: "7.0.1",
      scope: "project",
      enabled: false,
      installPath: "/Users/someone/.claude/plugins/cache/superpowers-marketplace/superpowers/7.0.1",
      projectPath: "/Users/someone/playground/skill-context-efficiency",
      projectEnabled: false,
    },
  ]);

  it("reads each installation's ID, whether it is enabled as printed, and the directory a plugin used in place is read from", async () => {
    expect(await new ClaudeCli(printing(listing)).installed()).toEqual([
      { id: "chrome-devtools-mcp@chrome-devtools-plugins", enabled: true, readFromFolder: undefined },
      { id: "cc-session-pool@cc-session-pool", enabled: false, readFromFolder: "/Users/someone/playground/claudecode-session-dispatcher/plugin" },
      { id: "half-written@somewhere", enabled: "unknown", readFromFolder: undefined },
      { id: "superpowers@superpowers-marketplace", enabled: false, readFromFolder: undefined },
    ]);
  });

  it.each([
    { what: "something that is not JSON", output: "error: unknown command 'plugin'", reason: "did not print JSON" },
    { what: "JSON that is not a list", output: '{"plugins": []}', reason: "did not print a list of plugins" },
  ])("fails with a reason when the command prints $what", async ({ output, reason }) => {
    await expect(new ClaudeCli(printing(output)).installed()).rejects.toThrow(reason);
  });
});

describe("processes", () => {
  it.each([
    { output: "ttys007\n", tty: "/dev/ttys007" },
    { output: "??\n", tty: undefined },
    { output: "", tty: undefined },
  ])("reads the controlling terminal $tty from ps output $output", async ({ output, tty }) => {
    expect(await new SystemProcesses(printing(output)).ttyOf(123)).toBe(tty);
  });

  it("reports no terminal for a process that ps cannot find", async () => {
    expect(await new SystemProcesses(failing("ps exited with code 1")).ttyOf(123)).toBeUndefined();
  });

  it.each([
    { output: " 6510\n", group: 6510 },
    { output: "", group: undefined },
  ])("reads the process group $group from ps output $output", async ({ output, group }) => {
    expect(await new SystemProcesses(printing(output)).groupOf(123)).toBe(group);
  });

  it("reports no process group for a process that ps cannot find", async () => {
    expect(await new SystemProcesses(failing("ps exited with code 1")).groupOf(123)).toBeUndefined();
  });

  it("finds the parent of a real process with its whole command line, and none for a process that ps cannot find", async () => {
    const processes = new SystemProcesses(runWith({}));
    const long = "x".repeat(400);
    const shell = spawn("/bin/sh", ["-c", "sleep 30 & echo $!; wait", "a program", long], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const child = Number(await new Promise<Buffer>((resolve) => shell.stdout.once("data", resolve)));

      expect(await processes.parentOf(child)).toEqual({ pid: shell.pid, command: `/bin/sh -c sleep 30 & echo $!; wait a program ${long}` });
      process.kill(child);
    } finally {
      shell.kill("SIGKILL");
    }
    expect(await new SystemProcesses(failing("ps exited with code 1")).parentOf(123)).toBeUndefined();
  });

  it("lists every process with its parent, its age and its whole command line, each form of the age included", async () => {
    // Shaped like `ps -A -ww -o pid=,ppid=,etime=,command=` on macOS 27.2.1.
    const every = [
      "    1     0 05-15:40:02 /sbin/launchd",
      " 6510     1    01:02:03 login -pf someone",
      "14829  6510       00:09 claude -n w1  --resume  two  spaces",
      "",
    ].join("\n");
    expect(await new SystemProcesses(printing(every)).all()).toEqual([
      { pid: 1, parent: 0, seconds: 488_402, command: "/sbin/launchd" },
      { pid: 6510, parent: 1, seconds: 3723, command: "login -pf someone" },
      { pid: 14829, parent: 6510, seconds: 9, command: "claude -n w1  --resume  two  spaces" },
    ]);
    await expect(new SystemProcesses(failing("ps exited with code 1")).all()).rejects.toThrow("ps exited with code 1");
  });

  // Shaped like `ps -A -o tty=,pid=,pgid=,comm=` on macOS 26.0.1: `??` for no terminal, right-aligned process IDs and
  // groups, and commands that hold spaces.
  const listing = [
    "??          1     1 /sbin/launchd",
    "??      26417 26417 /usr/libexec/trustd",
    "ttys000   6510  6510 login",
    "ttys000   6595  6510 claude",
    "ttys000  26417  6510 npm exec chrome-devtools-mcp@1.13.0",
    "ttys0001  4410  4410 -zsh",
    "ttys004   6448  6448 login",
    "ttys004   6449  6449 -zsh",
    "",
  ].join("\n");

  it.each([
    {
      tty: "/dev/ttys000",
      processes: [
        { pid: 6510, group: 6510, command: "login" },
        { pid: 6595, group: 6510, command: "claude" },
        { pid: 26417, group: 6510, command: "npm exec chrome-devtools-mcp@1.13.0" },
      ],
    },
    {
      tty: "/dev/ttys004",
      processes: [
        { pid: 6448, group: 6448, command: "login" },
        { pid: 6449, group: 6449, command: "-zsh" },
      ],
    },
    { tty: "/dev/ttys009", processes: [] },
  ])("lists the processes on $tty from the listing of every process", async ({ tty, processes }) => {
    expect(await new SystemProcesses(printing(listing)).onTty(tty)).toEqual(processes);
  });

  it("rejects when the processes cannot be listed", async () => {
    await expect(new SystemProcesses(failing("ps exited with code 1")).onTty("/dev/ttys000")).rejects.toThrow("ps exited with code 1");
  });

  it("ends a real process and sees that it is gone", async () => {
    const processes = new SystemProcesses(failing("unused"));
    const child = spawn("sleep", ["30"]);
    const exited = new Promise((resolve) => child.on("exit", resolve));
    expect(processes.isAlive(child.pid!)).toBe(true);

    processes.terminate(child.pid!);
    await exited;

    expect(processes.isAlive(child.pid!)).toBe(false);
    expect(() => processes.terminate(child.pid!)).not.toThrow();
  });
});

describe("the command a new window runs", () => {
  it("changes to a directory whose path holds spaces and quotes, and starts the program with each argument of its start order as one word", () => {
    const root = temporaryDirectory();
    const directory = join(root, `it's a "pool" dir`);
    mkdirSync(directory);
    const order = new StartOrders(join(root, "a state 'directory'"), () => Date.now()).first(["-c", 'pwd; printf "%s|" "$@"', "sh", "two words", "it's", "$HOME"]);

    const output = execFileSync("sh", ["-c", windowCommand({ directory, slot: "w1" }, order, "sh")], { encoding: "utf8" });

    expect(output).toBe(`${directory}\ntwo words|it's|$HOME|`);
  });
});

describe("Terminal", () => {
  const noParent = { parentOf: () => Promise.resolve(undefined), isAlive: () => false, all: () => Promise.resolve([]) };

  function recording(output: string | Error, processes: Pick<Processes, "parentOf" | "isAlive" | "all"> = noParent) {
    const calls: { command: string; args: string[] }[] = [];
    const run: Run = (command, args) => {
      calls.push({ command, args });
      return output instanceof Error ? Promise.reject(output) : Promise.resolve(output);
    };
    const orders = new StartOrders(temporaryDirectory(), () => Date.now());
    const left = () => (existsSync(orders.folder) ? readdirSync(orders.folder) : []);
    return { calls, orders, left, terminal: new TerminalApp(run, processes, orders) };
  }

  it("hands the window's command to osascript as an argument, with the arguments of claude in a start order, and reads back the new window and its device", async () => {
    const { calls, orders, left, terminal } = recording("165153 /dev/ttys007\n");
    const launch = { directory: "/Users/someone/project", argv: ["claude", "-n", "w1"], slot: "w1" };

    const opened = await terminal.open(launch);

    expect(opened).toEqual({ windowId: 165153, tty: "/dev/ttys007" });
    expect(calls[0]!.command).toBe("osascript");
    const [order] = left();
    const program = join(repository, "src", "worker-window.sh");
    expect(calls[0]!.args.at(-1)).toBe(`cd '/Users/someone/project' && exec /bin/sh '${program}' '${join(orders.folder, order!)}' 'claude' '${poolKey("/Users/someone/project")}:w1'`);
    expect(readFileSync(join(orders.folder, order!), "utf8")).toMatch(/^1\n\d+\n-n\nw1\n$/);
  });

  // docs/specs/task-conversation.md, "A worker's window in Terminal": what Terminal types is cut at 1,024 bytes.
  it("opens no window whose command Terminal would cut, with the longest directory that fits and one a byte longer", async () => {
    const { calls, orders, left, terminal } = recording("165153 /dev/ttys007\n");
    const rest = Buffer.byteLength(windowCommand({ directory: "", slot: "w1" }, join(orders.folder, "00000000-0000-4000-8000-000000000000"), "claude"));
    const directory = (bytes: number) => `/${"目".repeat(Math.floor((bytes - 1) / 3))}${"x".repeat((bytes - 1) % 3)}`;
    const argv = ["claude", "-n", "w".repeat(64)];

    await terminal.open({ directory: directory(1023 - rest), argv, slot: "w1" });
    await expect(terminal.open({ directory: directory(1024 - rest), argv, slot: "w1" })).rejects.toThrow("too long: Terminal would cut the command");

    expect(calls.map(({ args }) => Buffer.byteLength(args.at(-1)!))).toEqual([1023]);
    expect(left()).toHaveLength(1);
  });

  it("leaves no start order for a window that Terminal failed to open", async () => {
    const { left, terminal } = recording(new Error("Terminal got an error: AppleEvent timed out. (-1712)"));

    await expect(terminal.open({ directory: "/", argv: ["claude"], slot: "w1" })).rejects.toThrow("AppleEvent timed out");

    expect(left()).toEqual([]);
  });

  // docs/specs/claude-session-pool.md, "Failure modes and boundaries": the window came up, and its program has taken the order.
  it("counts the session as started when Terminal fails after the window's program has taken its start order", async () => {
    const orders = new StartOrders(temporaryDirectory(), () => Date.now());
    const terminal = new TerminalApp(() => {
      for (const order of readdirSync(orders.folder)) rmSync(join(orders.folder, order));
      return Promise.reject(new Error("Terminal got an error: AppleEvent timed out. (-1712)"));
    }, noParent, orders);

    expect(await terminal.open({ directory: "/", argv: ["claude"], slot: "w1" })).toBeUndefined();
  });

  // task-conversation::REQ-005; docs/specs/task-conversation.md, "A worker's window in Terminal"
  it("finds the sessions started for a slot by the windows it opened for that slot of the pool alone", async () => {
    const orders = new StartOrders(temporaryDirectory(), () => Date.now());
    const window = (pid: number, key: string, folder = orders.folder) => ({ pid, parent: 1, seconds: 9000, command: `/bin/sh /Users/some one/plugin 1.2/src/worker-window.sh ${folder}/3f0c1c1e-0000-4000-8000-000000000001 claude${key}` });
    const session = (pid: number, parent: number) => ({ pid, parent, seconds: pid, command: "claude -n w1" });
    const key = poolKey("/Users/someone/project");
    const running = [
      ...[window(10, ` ${key}:w1`), session(11, 10), session(12, 11)],
      ...[window(20, ` ${key}:w1`), session(21, 20)],
      // One whose session has ended, one of another slot, of another pool, of an earlier version and of another state directory.
      window(30, ` ${key}:w1`),
      ...[window(40, ` ${key}:w11`), session(41, 40)],
      ...[window(50, ` ${poolKey("/Users/someone/other")}:w1`), session(51, 50)],
      ...[window(60, ""), session(61, 60)],
      ...[window(70, ` ${key}:w1`, "/elsewhere/next-starts"), session(71, 70)],
    ];
    const terminal = new TerminalApp(printing(""), { ...noParent, all: () => Promise.resolve(running) }, orders);

    expect(await terminal.startedFor({ directory: "/Users/someone/project", slot: "w1" })).toEqual([{ pid: 11, seconds: 11 }, { pid: 21, seconds: 21 }]);
    expect(await terminal.startedFor({ directory: "/Users/someone/project", slot: "w2" })).toEqual([]);
  });

  it("finds the tab that owns a device, and reports none when Terminal has no such tab", async () => {
    expect(await recording("148580 2 3\n").terminal.findTab("/dev/ttys023")).toEqual({ windowId: 148580, tab: 2, tabCount: 3 });
    expect(await recording("\n").terminal.findTab("/dev/ttys999")).toBeUndefined();
  });

  it.each(["typeCommand", "typeText"] as const)("%s passes the window, the tab and the text to type as separate arguments", async (method) => {
    const { calls, terminal } = recording("tab 1 of window id 165153\n");

    await terminal[method]({ windowId: 165153, tab: 1, tabCount: 1 }, "/clear");

    expect(calls[0]!.args.slice(-3)).toEqual(["165153", "1", "/clear"]);
  });

  it("returns the last non-empty lines of what a window shows", async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}   `);
    const { calls, terminal } = recording(`${lines.join("\n")}\n\n\n`);

    const visible = await terminal.lastLines({ windowId: 165153, tab: 2 });

    expect(visible.split("\n")).toEqual(Array.from({ length: 15 }, (_, index) => `line ${index + 6}`));
    expect(calls[0]!.args.slice(-2)).toEqual(["165153", "2"]);
  });

  it("fails when Terminal reports that the window is still open", async () => {
    await expect(recording("open\n").terminal.close(165153)).rejects.toThrow("did not close window 165153");
    await expect(recording("closed\n").terminal.close(165153)).resolves.toBeUndefined();
  });

  it("fails with the reply when Terminal answers an open with something unexpected", async () => {
    await expect(recording("missing value\n").terminal.open({ directory: "/", argv: ["true"], slot: "w1" })).rejects.toThrow(
      "unexpected reply when opening a window: missing value",
    );
  });
});

const TMUX = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"].find((path) => existsSync(path));
const keylogger = join(dirname(fileURLToPath(import.meta.url)), "support", "keylogger.ts");

describe.skipIf(TMUX === undefined)("the app's tmux server", () => {
  // A server of the test's own, which nothing else uses; never the app's.
  const socket = `pool-adapter-test-${process.pid}`;
  // Made here rather than with temporaryDirectory, whose directories go after each test: the server runs in it throughout.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "claude-session-pool-tmux-")));
  // The first client starts the server, which hands its environment to every session: the login shell reads no
  // configuration of the person running the tests.
  const tmux = runWith({ env: { PATH: process.env.PATH, HOME: home, ZDOTDIR: home, TERM: "xterm-256color", LANG: "en_US.UTF-8" }, cwd: "/" });
  const terminal = new TmuxTerminal(tmux, { tmux: TMUX!, socket, shell: "/bin/zsh" }, "atlas.d1");
  afterAll(async () => {
    await tmux(TMUX!, ["-L", socket, "kill-server"]).catch(() => undefined);
    // tmux leaves the socket of a server it was told to stop; it lies where tmux puts sockets without TMUX_TMPDIR.
    rmSync(join("/tmp", `tmux-${process.getuid!()}`, socket), { force: true });
    rmSync(home, { recursive: true, force: true });
  });

  async function keyloggerSession(slot = "worker-01") {
    const directory = join(home, `a "#1" dir;`);
    mkdirSync(directory, { recursive: true });
    const log = join(home, `keys-${slot}-${Date.now()}.log`);
    const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    const opened = await terminal.open({ directory, argv: [process.execPath, keylogger, log], slot });
    await eventually(() => lines()[0], "the program to start");
    return { directory, opened, lines };
  }

  // claude-session-pool::REQ-010/AC-01; docs/specs/session-workspace.md, "A worker's tmux session"
  it("opens a session that runs the program in the directory through the login shell, marked with its dispatcher and slot, and finds it by its device", async () => {
    const { directory, opened, lines } = await keyloggerSession();

    expect(lines()[0]).toBe(`ready ${directory}`);
    expect(await tmux(TMUX!, ["-L", socket, "display-message", "-p", "-t", `$${opened.windowId}`, "#{@sw-worker-of}|#{@sw-worker-folder}|#{@sw-slot}|#{==:#{@sw-pane},#{pane_id}}"])).toBe(`atlas.d1|${directory}|worker-01|1\n`);
    expect(await terminal.findTab(opened.tty)).toEqual({ windowId: opened.windowId, tab: 1, tabCount: 1 });
    await terminal.close(opened.windowId);
  }, 20_000);

  it("hands the program each of its arguments as it is: braces, format-like text and a trailing ; included", async () => {
    const out = join(home, `arguments-${Date.now()}.txt`);
    const given = ['{"pluginConfigs":{"cc-session-pool@inline":{"options":{"x":1}}}}', "#{session_id}", "ends;", "two words"];

    const opened = await terminal.open({ directory: home, argv: ["/bin/sh", "-c", 'printf "%s\\n" "$@" > "$0.part" && mv "$0.part" "$0"; sleep 5', out, ...given], slot: "worker-01" });

    const written = await eventually(() => (existsSync(out) ? readFileSync(out, "utf8") : undefined), "the arguments to be written");
    expect(written.split("\n").slice(0, -1)).toEqual(given);
    await terminal.close(opened.windowId);
  }, 20_000);

  // docs/specs/task-board.md, "Board messages": the workers of a dispatcher session the desktop app started get its board socket.
  it("gives the session it opens the app's board socket, where it was given one", async () => {
    const out = join(home, `board-socket-${Date.now()}.txt`);
    const given = new TmuxTerminal(tmux, { tmux: TMUX!, socket, shell: "/bin/zsh", boardSocket: join(home, "a #1 dir;", "board.sock") }, "atlas.d1");

    const opened = await given.open({ directory: home, argv: ["/bin/sh", "-c", 'printf "%s" "$CLAUDE_SESSION_POOL_BOARD_SOCKET" > "$0.part" && mv "$0.part" "$0"; sleep 5', out], slot: "worker-01" });

    expect(await eventually(() => (existsSync(out) ? readFileSync(out, "utf8") : undefined), "the variable to be written")).toBe(join(home, "a #1 dir;", "board.sock"));
    await given.close(opened.windowId);
  }, 20_000);

  it("types a command after Ctrl+C, and a text without it, each followed by Return, into that session only", async () => {
    const first = await keyloggerSession();
    const second = await keyloggerSession("worker-02");
    const tab = (await terminal.findTab(first.opened.tty))!;
    const keys = (lines: () => string[]) => lines().slice(1).join("");

    await terminal.typeCommand(tab, "/clear");
    await eventually(() => (keys(first.lines).endsWith("0d") ? true : undefined), "the command to arrive");
    await terminal.typeText(tab, "plain;");
    await eventually(() => (keys(first.lines).endsWith(`${Buffer.from("plain;").toString("hex")}0d`) ? true : undefined), "the text to arrive");

    expect(keys(first.lines)).toBe(`03${Buffer.from("/clear").toString("hex")}0d${Buffer.from("plain;").toString("hex")}0d`);
    expect(keys(second.lines)).toBe("");
    expect(await terminal.lastLines(tab)).toContain("keylogger ready");
    await terminal.close(first.opened.windowId);
    await terminal.close(second.opened.windowId);
  }, 20_000);

  it("closes a session, after which its device has no session, and closing it again succeeds", async () => {
    const { opened } = await keyloggerSession();

    await terminal.close(opened.windowId);

    expect(await terminal.findTab(opened.tty)).toBeUndefined();
    await expect(terminal.close(opened.windowId)).resolves.toBeUndefined();
  }, 20_000);

  // docs/specs/session-workspace-idle-stop.md, "The keeper"; docs/specs/session-workspace.md, "A worker's tmux session"
  it("lists the app's sessions with the options that name them, their creation and their pane's process, and ends one", async () => {
    const server = new TmuxAppServer(tmux, { tmux: TMUX!, socket });
    const folder = join(home, "a #1 dir;");
    mkdirSync(folder, { recursive: true });
    const before = Math.floor(Date.now() / 1000) * 1000;
    // The folder ends in `;`, which tmux would take as the end of the command unless it is escaped.
    const id = (
      await tmux(TMUX!, ["-L", socket, "new-session", "-d", "-P", "-F", "#{session_id}", "--", "/bin/sleep", "30", ";", "set-option", "@sw-project", "atlas", ";", "set-option", "@sw-dispatcher", "d1", ";", "set-option", "@sw-folder", `${folder.slice(0, -1)}\\;`])
    ).trim();
    const worker = await terminal.open({ directory: folder, argv: ["/bin/sleep", "30"], slot: "worker-01" });

    const rows = await server.sessions();

    const dispatcher = rows.find((row) => row.id === id)!;
    expect(dispatcher).toMatchObject({ project: "atlas", dispatcher: "d1", standalone: "", folder, workerOf: "", workerFolder: "", slot: "" });
    expect(dispatcher.started).toBeGreaterThanOrEqual(before);
    expect(dispatcher.started).toBeLessThanOrEqual(Date.now());
    expect(execFileSync("ps", ["-o", "comm=", "-p", String(dispatcher.panePid)], { encoding: "utf8" }).trim()).toBe("/bin/sleep");
    expect(rows.find((row) => row.id === `$${worker.windowId}`)).toMatchObject({ project: "", dispatcher: "", workerOf: "atlas.d1", workerFolder: folder, slot: "worker-01" });
    expect(await server.clients()).toEqual([]);

    await server.kill(id, dispatcher.started);
    await server.kill(id, dispatcher.started);
    expect((await server.sessions()).map((row) => row.id)).not.toContain(id);
    await terminal.close(worker.windowId);
  }, 20_000);

  /** A worker's tmux session in which a program of no interest runs, for as long as a test takes. */
  async function sleeping(slot: string, seconds = 60) {
    const opened = await terminal.open({ directory: home, argv: ["/bin/sleep", String(seconds)], slot });
    const target = `$${opened.windowId}`;
    const ask = async (format: string) => (await tmux(TMUX!, ["-L", socket, "display-message", "-p", "-t", target, format])).trim();
    // The login shell hands over to the program.
    await eventuallyAsync(async () => ((await ask("#{pane_current_command}")) === "sleep" ? true : undefined), "the program to start");
    const pid = Number(await ask("#{pane_pid}"));
    return {
      ...opened,
      target,
      ask,
      pid,
      session: { pid, tty: opened.tty },
      set: (option: string, value: string) => tmux(TMUX!, ["-L", socket, "set-option", "-t", target, option, value]),
      /** Ends its program and waits until the tmux session is empty, which it stays because it was made ready for another. */
      end: async () => {
        process.kill(pid, "SIGTERM");
        await eventuallyAsync(async () => ((await ask("#{pane_dead}")) === "1" ? true : undefined), "the program to end");
      },
    };
  }
  // The server ends with its last tmux session, and none is there without it.
  const isThere = async (target: string) => (await tmux(TMUX!, ["-L", socket, "list-sessions", "-F", "#{session_id}"]).catch(() => "")).split("\n").includes(target);
  const secondsAgo = (seconds: number) => String(Math.floor(Date.now() / 1000) - seconds);

  // task-conversation::REQ-002/AC-01; docs/specs/session-workspace.md, "A worker's tmux session"
  it("starts the next session where the last one ran, as open starts one, while a client goes on showing it", async () => {
    const out = join(home, `next-${Date.now()}.txt`);
    const given = new TmuxTerminal(tmux, { tmux: TMUX!, socket, shell: "/bin/zsh", boardSocket: join(home, "board.sock") }, "atlas.d1");
    const directory = join(home, `a "#1" dir;`);
    mkdirSync(directory, { recursive: true });
    const last = await sleeping("worker-03");
    const others = await sleeping("worker-04");
    const client = spawn(TMUX!, ["-L", socket, "-C", "attach", "-t", last.target], { stdio: ["pipe", "ignore", "ignore"], env: { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color" } });
    const shows = async () => (await tmux(TMUX!, ["-L", socket, "list-clients", "-F", "#{session_id}"])).trim();
    try {
      await eventuallyAsync(async () => ((await shows()) === last.target ? true : undefined), "the client to attach");
      const created = await last.ask("#{session_created}");

      const next = await given.prepare(last.session, { directory, argv: ["/bin/sh", "-c", 'printf "%s\n" "$PWD" "$CLAUDE_SESSION_POOL_BOARD_SOCKET" "$@" > "$0.part" && mv "$0.part" "$0"; exec sleep 60', out, "two words", "ends;"], slot: "worker-03" });
      await last.end();
      const between = await new TmuxAppServer(tmux, { tmux: TMUX!, socket }).sessions();
      await next!.start();

      const written = await eventually(() => (existsSync(out) ? readFileSync(out, "utf8") : undefined), "the next program to start");
      expect(written).toBe(`${directory}\n${join(home, "board.sock")}\ntwo words\nends;\n`);
      expect(between.find((row) => row.id === last.target)).toMatchObject({ slot: "worker-03", panePid: undefined });
      expect(await terminal.findTab(last.tty)).toEqual({ windowId: last.windowId, tab: 1, tabCount: 1 });
      expect([await last.ask("#{session_created}|#{pane_dead}|#{@sw-slot}"), await shows(), Number(await last.ask("#{pane_pid}")) === last.pid]).toEqual([`${created}|0|worker-03`, last.target, false]);
      expect(Date.now() / 1000 - Number(await last.ask("#{@sw-started}"))).toBeLessThan(10);

      // It closes with the program that runs in it now, as one whose session was never replaced does, and no other has.
      process.kill(Number(await last.ask("#{pane_pid}")), "SIGTERM");
      await eventuallyAsync(async () => ((await isThere(last.target)) ? undefined : true), "the tmux session to close");
      expect(await isThere(others.target)).toBe(true);
    } finally {
      client.kill();
      await terminal.close(last.windowId);
      await terminal.close(others.windowId);
    }
  }, 30_000);

  // As when Claude Code opens panes for its teammates beside its own.
  it("starts the next session in the pane of the last one, although another pane of its tmux session is the active one", async () => {
    const last = await sleeping("worker-10");
    const pane = await last.ask("#{pane_id}");
    const beside = (await tmux(TMUX!, ["-L", socket, "split-window", "-P", "-F", "#{pane_id} #{pane_pid}", "-t", last.target, "--", "/bin/sleep", "62"])).trim();
    const inPane = async (format: string) => (await tmux(TMUX!, ["-L", socket, "display-message", "-p", "-t", pane, format])).trim();

    const next = await terminal.prepare(last.session, { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-10" });
    process.kill(last.pid, "SIGTERM");
    await next!.start();

    await eventuallyAsync(async () => ((await inPane("#{pane_current_command}")) === "sleep" ? true : undefined), "the next program to start");
    const panes = (await tmux(TMUX!, ["-L", socket, "list-panes", "-t", last.target, "-F", "#{pane_id} #{pane_pid} #{pane_dead}"])).trim().split("\n");
    expect(panes).toHaveLength(2);
    expect(panes).toContain(`${beside} 0`);
    expect([Number(await inPane("#{pane_pid}")) === last.pid, await inPane("#{remain-on-exit}")]).toEqual([false, "off"]);
    await terminal.close(last.windowId);
  }, 30_000);

  // task-conversation::REQ-002/AC-02: another session is then opened elsewhere, for which nothing of the slot may count as coming up.
  it("says why the next session does not start where the last one ran, and leaves no empty tmux session behind", async () => {
    const next = { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-11" };
    const refused = await sleeping("worker-11");
    const closed = await sleeping("worker-11");
    const place = await terminal.prepare(closed.session, next);
    await terminal.close(closed.windowId);
    await expect(place!.start()).rejects.toThrow("its tmux pane has closed");
    expect(await place!.cancel()).toBe(true);

    // tmux refuses to start the next program.
    const refusing = new TmuxTerminal((command, args) => (args.includes("respawn-pane") ? Promise.reject(new Error("respawn pane failed")) : tmux(command, args)), { tmux: TMUX!, socket, shell: "/bin/zsh" }, "atlas.d1");
    const other = await refusing.prepare(refused.session, next);
    await refused.end();
    expect(await isThere(refused.target)).toBe(true);
    await expect(other!.start()).rejects.toThrow("respawn pane failed");

    expect(await isThere(refused.target)).toBe(false);
    expect(await terminal.startedFor(next)).toEqual([]);

    // Nor does a tmux session that another pane keeps count as one that is coming up.
    const kept = await sleeping("worker-11");
    await kept.set("@sw-started", "1234567890");
    await tmux(TMUX!, ["-L", socket, "split-window", "-t", kept.target, "--", "/bin/sleep", "62"]);
    const third = await refusing.prepare(kept.session, next);
    process.kill(kept.pid, "SIGTERM");
    await expect(third!.start()).rejects.toThrow("respawn pane failed");
    expect([await kept.ask("#{window_panes}|#{@sw-started}"), await terminal.startedFor(next)]).toEqual(["1|1234567890", []]);
    await terminal.close(kept.windowId);
  }, 30_000);

  it("waits until the last program has ended before it starts the next, for up to 5 seconds", async () => {
    const next = { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-12" };
    const last = await sleeping("worker-12");
    await last.set("@sw-started", "1234567890");

    await expect((await terminal.prepare(last.session, next))!.start()).rejects.toThrow("a program still ran in its tmux pane 5 seconds later");
    expect(await last.ask("#{pane_pid}|#{@sw-started}|#{remain-on-exit}")).toBe(`${last.pid}|1234567890|off`);

    const starting = (await terminal.prepare(last.session, next))!.start();
    setTimeout(() => process.kill(last.pid, "SIGTERM"), 700);
    await starting;
    expect(Number(await last.ask("#{pane_pid}"))).not.toBe(last.pid);
    await terminal.close(last.windowId);
  }, 30_000);

  // task-conversation::REQ-002/AC-04
  it("takes the next session back while the last one runs, and says so when that one has ended just then", async () => {
    const next = { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-05" };
    const last = await sleeping("worker-05");

    const first = await terminal.prepare(last.session, next);
    expect(await first!.cancel()).toBe(true);
    expect(await last.ask("#{@sw-started}|#{remain-on-exit}|#{pane_pid}")).toBe(`|off|${last.pid}`);

    // One whose session was replaced before keeps the time of that.
    await last.set("@sw-started", "1234567890");
    expect(await (await terminal.prepare(last.session, next))!.cancel()).toBe(true);
    expect(await last.ask("#{@sw-started}|#{remain-on-exit}")).toBe("1234567890|off");

    const late = await terminal.prepare(last.session, next);
    await last.end();
    expect(await late!.cancel()).toBe(false);
    await late!.start();
    await eventuallyAsync(async () => ((await last.ask("#{pane_current_command}")) === "sleep" ? true : undefined), "the next program to start");
    await terminal.close(last.windowId);

    expect(await terminal.prepare({ pid: 1, tty: "/dev/ttys999" }, next)).toBeUndefined();
  }, 30_000);

  // docs/specs/task-conversation.md, "Failure modes and boundaries": the server ends between the end of a session and the start of the next
  it("gives a tmux session of the slot in which no program runs as one that is about to start for 15 seconds, counts it as none after that, and closes it when it opens another", async () => {
    const server = new TmuxAppServer(tmux, { tmux: TMUX!, socket });
    const next = { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-06" };
    const left = await sleeping("worker-06");
    await terminal.prepare(left.session, next);
    await left.end();

    const [starting, ...others] = await terminal.startedFor(next);
    expect([starting!.pid, starting!.seconds < 10, others]).toEqual([undefined, true, []]);
    expect((await server.sessions()).map((row) => row.id)).toContain(left.target);

    await left.set("@sw-started", secondsAgo(16));
    expect(await terminal.startedFor(next)).toEqual([]);
    expect((await server.sessions()).map((row) => row.id)).not.toContain(left.target);
    const opened = await terminal.open(next);

    expect(await isThere(left.target)).toBe(false);
    await terminal.close(opened.windowId);
  }, 30_000);

  // task-conversation::REQ-005
  it("gives the sessions started for a slot, however long ago, by the process in the pane of each and the time of its start, and none of other slots, folders and dispatchers", async () => {
    const first = await sleeping("worker-07");
    const second = await sleeping("worker-07");
    const slot = { directory: home, slot: "worker-07" };
    await second.set("@sw-started", secondsAgo(7200));
    // A program of a teammate's beside it, in the active pane.
    await tmux(TMUX!, ["-L", socket, "split-window", "-t", second.target, "--", "/bin/sleep", "62"]);

    const started = await terminal.startedFor(slot);

    expect(started.map(({ pid }) => pid)).toEqual([first.pid, second.pid]);
    expect([started[0]!.seconds < 10, Math.round(started[1]!.seconds / 60)]).toEqual([true, 120]);
    for (const other of [{ ...slot, slot: "worker-09" }, { ...slot, directory: "/" }]) expect(await terminal.startedFor(other)).toEqual([]);
    expect(await new TmuxTerminal(tmux, { tmux: TMUX!, socket, shell: "/bin/zsh" }, "atlas.d2").startedFor(slot)).toEqual([]);

    // The teammate's keeps the tmux session when the worker's own has ended.
    process.kill(second.pid, "SIGTERM");
    await eventuallyAsync(async () => ((await second.ask("#{window_panes}")) === "1" ? true : undefined), "the worker's pane to close");
    expect((await terminal.startedFor(slot)).map(({ pid }) => pid)).toEqual([first.pid]);
    for (const { windowId } of [first, second]) await terminal.close(windowId);
  }, 30_000);

  // As one that an earlier version of the plugin opened, until its session is replaced.
  it("gives the session in a tmux session that names no pane for 60 seconds after its start, and once it is replaced as any other", async () => {
    const last = await sleeping("worker-13");
    const slot = { directory: home, slot: "worker-13" };
    await tmux(TMUX!, ["-L", socket, "set-option", "-u", "-t", last.target, "@sw-pane"]);

    expect(await terminal.startedFor(slot)).toEqual([{ pid: last.pid, seconds: expect.any(Number) as number }]);
    await last.set("@sw-started", secondsAgo(61));
    expect(await terminal.startedFor(slot)).toEqual([]);

    const next = await terminal.prepare(last.session, { ...slot, argv: ["/bin/sleep", "61"] });
    await last.end();
    await next!.start();
    await last.set("@sw-started", secondsAgo(61));
    expect(await terminal.startedFor(slot)).toEqual([{ pid: Number(await last.ask("#{pane_pid}")), seconds: expect.any(Number) as number }]);
    await terminal.close(last.windowId);
  }, 30_000);

  // docs/specs/session-workspace-idle-stop.md, "Failure modes and boundaries": the pool replaces a session while the keeper ends it.
  it("gives as a worker's start the time of its pool and as its process that of the worker's own pane, and ends its tmux session by that time alone: not once the pool has set out to start another session in it, and also while another program runs beside", async () => {
    const server = new TmuxAppServer(tmux, { tmux: TMUX!, socket });
    const next = { directory: home, argv: ["/bin/sleep", "61"], slot: "worker-08" };
    const started = async (target: string) => (await server.sessions()).find((row) => row.id === target)!.started;
    const last = await sleeping("worker-08");
    const replaced = await sleeping("worker-08");
    // As at a look an hour or more after the start.
    const twoHoursAgo = secondsAgo(7200);
    for (const each of [last, replaced]) await each.set("@sw-started", twoHoursAgo);
    const seen = await started(replaced.target);

    const prepared = await terminal.prepare(replaced.session, next);
    await server.kill(replaced.target, seen);
    await replaced.end();
    await server.kill(replaced.target, seen);
    await prepared!.start();
    await server.kill(replaced.target, seen);
    expect([seen % 1000, Math.round((Date.now() - seen) / 60_000), await isThere(replaced.target)]).toEqual([0, 120, true]);

    // A next session that was taken back leaves the time as it was.
    await (await terminal.prepare(last.session, next))!.cancel();
    await tmux(TMUX!, ["-L", socket, "split-window", "-t", last.target, "--", "/bin/sleep", "62"]);
    expect(Number(await last.ask("#{pane_pid}"))).not.toBe(last.pid);
    expect((await server.sessions()).find((row) => row.id === last.target)!.panePid).toBe(last.pid);
    process.kill(last.pid, "SIGTERM");
    await eventuallyAsync(async () => ((await last.ask("#{window_panes}")) === "1" ? true : undefined), "the worker's pane to close");
    expect(await isThere(last.target)).toBe(true);
    await server.kill(last.target, seen);

    expect(await isThere(last.target)).toBe(false);
    await terminal.close(replaced.windowId);
  }, 30_000);

  // docs/specs/session-workspace-idle-stop.md, "Keystrokes"
  it("lists a client with its last activity in milliseconds and the session it shows", async () => {
    const server = new TmuxAppServer(tmux, { tmux: TMUX!, socket });
    const id = (await tmux(TMUX!, ["-L", socket, "new-session", "-d", "-P", "-F", "#{session_id}", "--", "/bin/sleep", "30"])).trim();
    const before = Math.floor(Date.now() / 1000) * 1000;
    // A client in control mode, which needs no terminal: it attaches as a person's terminal would.
    const client = spawn(TMUX!, ["-L", socket, "-C", "attach", "-t", id], { stdio: ["pipe", "ignore", "ignore"], env: { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color" } });
    try {
      const [row] = await eventuallyAsync(async () => {
        const rows = await server.clients();
        return rows.length > 0 ? rows : undefined;
      }, "the client to attach");

      expect(row!.sessionId).toBe(id);
      expect(row!.name).toMatch(/^client-\d+$/);
      expect(row!.activity).toBeGreaterThanOrEqual(before);
      expect(row!.activity).toBeLessThanOrEqual(Date.now());
      expect(row!.activity % 1000).toBe(0);
    } finally {
      client.kill();
      await tmux(TMUX!, ["-L", socket, "kill-session", "-t", id]).catch(() => undefined);
    }
  }, 20_000);

  it("finds no sessions and no clients where no server runs", async () => {
    const nowhere = new TmuxAppServer(tmux, { tmux: TMUX!, socket: `${socket}-none` });

    expect(await nowhere.sessions()).toEqual([]);
    expect(await nowhere.clients()).toEqual([]);
    await expect(nowhere.kill("$1", 1)).resolves.toBeUndefined();
  }, 20_000);

  it("finds no session for a device it does not have, nor on a socket where no server runs", async () => {
    const nowhere = new TmuxTerminal(tmux, { tmux: TMUX!, socket: `${socket}-none`, shell: "/bin/zsh" }, "atlas.d1");

    expect(await terminal.findTab("/dev/ttys999")).toBeUndefined();
    expect(await nowhere.findTab("/dev/ttys001")).toBeUndefined();
    await expect(nowhere.close(1)).resolves.toBeUndefined();
  }, 20_000);
});

describe("transcripts", () => {
  const sessionId = "ef825680-688a-42f1-9f56-63504892ad97";
  const turn = { type: "tools-used", tools: ["ToolSearch", "SendMessage", "Read"], sessionId };
  const compaction = {
    parentUuid: null,
    logicalParentUuid: "88c6cc0e-f025-4c3a-aa3d-586c335ac6c2",
    isSidechain: false,
    type: "system",
    subtype: "compact_boundary",
    content: "Conversation compacted",
    level: "info",
    compactMetadata: { trigger: "manual", preTokens: 57902, postTokens: 10660, cumulativeDroppedTokens: 47242, durationMs: 8908 },
    uuid: "dec74024-2aa2-441e-8dad-edb5e073e5db",
    timestamp: "2026-11-10T15:23:20.408Z",
    sessionId,
    version: "2.1.318",
  };
  const summary = {
    parentUuid: "dec74024-2aa2-441e-8dad-edb5e073e5db",
    type: "user",
    message: { role: "user", content: "This session is being continued from a previous conversation. It mentions compact_boundary in passing." },
    isCompactSummary: true,
    sessionId,
  };

  function transcript() {
    const root = temporaryDirectory();
    const project = join(root, "-Users-someone-project");
    mkdirSync(project);
    mkdirSync(join(root, "-Users-someone-other"));
    writeFileSync(join(root, "a-stray-file"), "");
    const path = join(project, `${sessionId}.jsonl`);
    writeFileSync(path, `${JSON.stringify(turn)}\n`);
    return { path, transcripts: new FileTranscripts(root) };
  }

  it("finds a session's transcript in whichever project directory holds it", () => {
    const { path, transcripts } = transcript();

    expect(transcripts.mark(sessionId)?.path).toBe(path);
    expect(transcripts.mark("00000000-0000-4000-8000-000000000000")).toBeUndefined();
    expect(transcripts.mark("../escape")).toBeUndefined();
    expect(new FileTranscripts(join(tmpdir(), "no-such-root-for-claude-session-pool")).mark(sessionId)).toBeUndefined();
  });

  // session-workspace-idle-stop::US-001/AC-06: a session without a conversation, told apart from one whose transcript cannot be looked for.
  it("says that a session has no conversation when its transcript does not exist or holds no prompt or response, and that it is unknown while a project directory cannot be searched", () => {
    const { path, transcripts } = transcript();
    const absent = "00000000-0000-4000-8000-000000000000";
    // Records a session started with a name writes before any prompt, as in local transcripts of Claude Code 2.1.327.
    const unexchanged = [
      { type: "custom-title", customTitle: "atlas.d1.w1", sessionId },
      { type: "ai-title", aiTitle: "Ship it", sessionId },
      { type: "mode", mode: "normal", sessionId },
      { type: "permission-mode", permissionMode: "auto", sessionId },
      { type: "last-prompt", lastPrompt: "", leafUuid: "dec74024-2aa2-441e-8dad-edb5e073e5db", sessionId },
      summary,
    ];
    appendFileSync(path, unexchanged.map((record) => `${JSON.stringify(record)}\n`).join(""));
    const before = [transcripts.conversation(sessionId), transcripts.conversation(absent)];
    appendFileSync(path, `${JSON.stringify({ type: "user", message: { role: "user", content: "Ship it" }, timestamp: "2026-11-10T15:20:00.000Z", sessionId })}\n`);
    const exchanged = transcripts.conversation(sessionId);
    const other = join(dirname(dirname(path)), "-Users-someone-other");
    chmodSync(other, 0o000);
    let whileBlocked: string[];
    try {
      whileBlocked = [transcripts.conversation(sessionId), transcripts.conversation(absent)];
    } finally {
      chmodSync(other, 0o755);
    }

    expect(before).toEqual(["none", "none"]);
    expect(exchanged).toBe("some");
    expect(whileBlocked).toEqual(["some", "unknown"]);
    expect(new FileTranscripts(join(tmpdir(), "no-such-root-for-claude-session-pool")).conversation(sessionId)).toBe("none");
  });

  it("sees only a compaction that was recorded after the mark", () => {
    const { path, transcripts } = transcript();
    appendFileSync(path, `${JSON.stringify(compaction)}\n`);
    const mark = transcripts.mark(sessionId)!;
    expect(transcripts.compactedSince(mark)).toBe(false);

    appendFileSync(path, `${JSON.stringify(turn)}\n${JSON.stringify(summary)}\n`);
    expect(transcripts.compactedSince(mark)).toBe(false);

    appendFileSync(path, `${JSON.stringify(compaction)}\n${JSON.stringify(summary)}\n`);
    expect(transcripts.compactedSince(mark)).toBe(true);
  });

  it("does not count a compaction record that is still being written", () => {
    const { path, transcripts } = transcript();
    const mark = transcripts.mark(sessionId)!;
    const line = JSON.stringify(compaction);

    appendFileSync(path, line.slice(0, 120));
    expect(transcripts.compactedSince(mark)).toBe(false);

    appendFileSync(path, `${line.slice(120)}\n`);
    expect(transcripts.compactedSince(mark)).toBe(true);
  });

  it("reports no compaction when the transcript has disappeared", () => {
    const { path, transcripts } = transcript();
    const mark = transcripts.mark(sessionId)!;
    rmSync(path);

    expect(transcripts.compactedSince(mark)).toBe(false);
  });

  // Shaped like the records Claude Code 2.1.322 wrote on 2026-11-11 when text was typed into a session during a turn.
  const queued = (content: string) => ({ type: "queue-operation", operation: "enqueue", timestamp: "2026-11-11T06:41:11.708Z", sessionId, content });
  const absorbed = (content: string) => ({
    type: "queue-operation",
    operation: "remove",
    timestamp: "2026-11-11T06:41:34.602Z",
    sessionId,
    content,
    reason: "absorbed_mid_turn",
    commandUuid: "2f09f33c-434f-4560-ba8f-00ae5f9c8e33",
    deliveryId: "3fd41113-4aa3-45c0-93d2-ac28f9a12d37",
  });
  const dequeued = { type: "queue-operation", operation: "dequeue", timestamp: "2026-11-11T06:41:35.002Z", sessionId };

  it("reads the texts queued after the mark, in order, and nothing that was only taken off the queue", () => {
    const { path, transcripts } = transcript();
    appendFileSync(path, `${JSON.stringify(queued("before the mark"))}\n`);
    const mark = transcripts.mark(sessionId)!;
    expect(transcripts.queuedSince(mark)).toEqual([]);

    appendFileSync(path, [queued("half typed/compact"), absorbed("half typed/compact"), turn, queued("/compact"), dequeued].map((record) => JSON.stringify(record)).join("\n") + "\n");

    expect(transcripts.queuedSince(mark)).toEqual(["half typed/compact", "/compact"]);
  });

  it("does not read a queued text whose record is still being written", () => {
    const { path, transcripts } = transcript();
    const mark = transcripts.mark(sessionId)!;
    const line = JSON.stringify(queued("/compact"));

    appendFileSync(path, line.slice(0, 60));
    expect(transcripts.queuedSince(mark)).toEqual([]);

    appendFileSync(path, `${line.slice(60)}\n`);
    expect(transcripts.queuedSince(mark)).toEqual(["/compact"]);
  });

  // Shaped like the records Claude Code 2.1.322 wrote on 2026-11-11 for a session started with `-n` and later renamed.
  const named = (customTitle: string) => [
    { type: "custom-title", customTitle, sessionId },
    { type: "agent-name", agentName: customTitle, sessionId },
  ];
  const mentioning = {
    type: "user",
    message: { role: "user", content: 'The record {"type":"custom-title","customTitle":"x"} is how a name is kept.' },
    sessionId,
  };

  it.each([
    { what: "a name given at the start and replaced later", records: [...named("probe-keep-1"), turn, ...named("probe-keep-1b")], state: "named" },
    { what: "no name record", records: [turn, summary], state: "unnamed" },
    { what: "a message that only quotes a name record", records: [mentioning], state: "unnamed" },
    { what: "a name record that is empty", records: [{ type: "custom-title", customTitle: "", sessionId }], state: "unnamed" },
  ])("tells whether a session was given a name: $what is $state", ({ records, state }) => {
    const { path, transcripts } = transcript();
    appendFileSync(path, records.map((record) => JSON.stringify(record)).join("\n") + "\n");

    expect(transcripts.nameState(sessionId)).toBe(state);
  });

  // docs/specs/session-workspace-idle-stop.md, "Prompts and responses": shaped like what Claude Code 2.1.327 wrote when it
  // compacted an idle session (records seen on 2026-12-13 in local transcripts): the boundary, the summary as a user
  // record timed just before it, attachments, then records without a time.
  const prompt = { type: "user", timestamp: "2026-12-13T09:00:00.000Z", isSidechain: false, message: { role: "user", content: "Go on." }, sessionId };
  const response = { type: "assistant", timestamp: "2026-12-13T09:00:07.250Z", isSidechain: false, message: { role: "assistant", content: [{ type: "text", text: "Done." }] }, sessionId };
  const idleCompaction = [
    { ...compaction, timestamp: "2026-12-13T09:55:10.286Z", compactMetadata: { ...compaction.compactMetadata, trigger: "auto" } },
    { ...summary, isSidechain: false, isVisibleInTranscriptOnly: true, timestamp: "2026-12-13T09:55:10.280Z" },
    { type: "attachment", isSidechain: false, timestamp: "2026-12-13T09:55:10.627Z", attachment: { type: "plan_mode" }, sessionId },
    { type: "last-prompt", lastPrompt: "Go on.", sessionId },
    { type: "custom-title", customTitle: "atlas.d1", sessionId },
  ];
  const jsonl = (records: object[]) => records.map((record) => JSON.stringify(record)).join("\n") + "\n";

  it("finds the time of the last prompt or response, passing over a compaction and records without a time", () => {
    const { path, transcripts } = transcript();
    appendFileSync(path, jsonl([prompt, response, ...idleCompaction]));

    expect(transcripts.lastExchangeAt(sessionId)).toBe(Date.parse("2026-12-13T09:00:07.250Z"));
  });

  it("finds a last response whose record began in an earlier piece of the file, passing over a record still being written", () => {
    const { path, transcripts } = transcript();
    const long = { ...response, message: { role: "assistant", content: [{ type: "text", text: "x".repeat(EXCHANGE_PIECE_BYTES) }] } };
    const attachment = { type: "attachment", timestamp: "2026-12-13T09:55:10.627Z", attachment: { content: "y".repeat(EXCHANGE_PIECE_BYTES / 4) }, sessionId };
    appendFileSync(path, jsonl([prompt, long, attachment, attachment]) + JSON.stringify({ ...response, timestamp: "2026-12-13T10:00:00.000Z" }).slice(0, 80));

    expect(transcripts.lastExchangeAt(sessionId)).toBe(Date.parse("2026-12-13T09:00:07.250Z"));
  });

  it("finds no last prompt or response without a transcript, nor in one that has none", () => {
    const { path, transcripts } = transcript();

    expect(transcripts.lastExchangeAt(sessionId)).toBeUndefined();
    appendFileSync(path, jsonl(idleCompaction));
    expect(transcripts.lastExchangeAt(sessionId)).toBeUndefined();
    expect(transcripts.lastExchangeAt("00000000-0000-4000-8000-000000000000")).toBeUndefined();
    expect(new FileTranscripts(join(tmpdir(), "no-such-root-for-claude-session-pool")).lastExchangeAt(sessionId)).toBeUndefined();
  });

  it("tells whether a conversation has a transcript", () => {
    const { transcripts } = transcript();

    expect(transcripts.exists(sessionId)).toBe(true);
    expect(transcripts.exists("00000000-0000-4000-8000-000000000000")).toBe(false);
    expect(transcripts.exists("../escape")).toBe(false);
    expect(new FileTranscripts(join(tmpdir(), "no-such-root-for-claude-session-pool")).exists(sessionId)).toBe(false);
  });

  // session-workspace-idle-stop::REQ-001/AC-03. Permissions do not bind the superuser, so these cases cannot run as root.
  it.skipIf(process.getuid?.() === 0)("takes a transcript's modification time when its content cannot be read", () => {
    const { path, transcripts } = transcript();
    appendFileSync(path, jsonl([prompt, response]));
    utimesSync(path, new Date("2026-12-13T11:00:00.000Z"), new Date("2026-12-13T11:00:00.000Z"));
    chmodSync(path, 0o000);
    try {
      expect(transcripts.lastExchangeAt(sessionId)).toBe(Date.parse("2026-12-13T11:00:00.000Z"));
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it.skipIf(process.getuid?.() === 0)("throws when neither a transcript's content nor its modification time can be read", () => {
    const { path, transcripts } = transcript();
    const root = dirname(dirname(path));
    chmodSync(root, 0o000);
    try {
      expect(() => transcripts.lastExchangeAt(sessionId)).toThrow(/EACCES/);
    } finally {
      chmodSync(root, 0o755);
    }
  });

  it.skipIf(process.getuid?.() === 0)("throws when the project directory holding a transcript cannot be searched", () => {
    const { path, transcripts } = transcript();
    chmodSync(dirname(path), 0o600);
    try {
      expect(() => transcripts.lastExchangeAt(sessionId)).toThrow(/EACCES/);
      expect(() => transcripts.exists(sessionId)).toThrow(/EACCES/);
    } finally {
      chmodSync(dirname(path), 0o755);
    }
  });

  it.skipIf(process.getuid?.() === 0)("finds a transcript beside a project directory that cannot be searched", () => {
    const { path, transcripts } = transcript();
    appendFileSync(path, jsonl([prompt, response]));
    const other = join(dirname(dirname(path)), "-Users-someone-other");
    chmodSync(other, 0o600);
    try {
      expect(transcripts.lastExchangeAt(sessionId)).toBe(Date.parse("2026-12-13T09:00:07.250Z"));
    } finally {
      chmodSync(other, 0o755);
    }
  });

  it("cannot tell whether a session was given a name when its transcript is not found", () => {
    const { transcripts } = transcript();

    expect(transcripts.nameState("00000000-0000-4000-8000-000000000000")).toBe("unknown");
    expect(transcripts.nameState("../escape")).toBe("unknown");
    expect(new FileTranscripts(join(tmpdir(), "no-such-root-for-claude-session-pool")).nameState(sessionId)).toBe("unknown");
  });
});
