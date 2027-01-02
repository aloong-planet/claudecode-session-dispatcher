// One run of the test app, kept away from the owner: a private tmux server, a home of its own, the stand-in `claude`,
// the window hidden and never in front. Its end checks that the app never came to the front, that the owner's tmux
// server is as it was, and that none of the run's processes still runs. Whichever way the run ends (its end, a failed
// start, an interrupt or the process exiting), the app, the private tmux server and the run's folder go with it.
//
// Gaps:
// - The frontmost app is sampled every 100 ms, so a shorter flash to the front is not seen.
// - In the hidden window `document.hasFocus()` is false, so behaviour that depends on the window's focus is not what a
//   visible window has.
// - The owner's tmux server is compared by its server process, and the run's processes are looked for once it has
//   ended: a session the run opened and closed again on that server before its end is not seen, nor one it closed.
// - A suite killed with SIGKILL leaves what it started.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { type Server, createServer } from "node:net";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  assertClaudeFound,
  assertNodeFound,
  frontmostFailure,
  frontmostPid,
  leftoverFailure,
  ownerServer,
  ownerServerFailure,
  privateSocket,
  processesNaming,
} from "./guards.ts";
import { testIdentifier } from "./build.ts";
import { APP, DESKTOP, OUTPUT } from "./paths.ts";
import type { Scenario, SessionScript } from "./stand-in-claude.ts";
import { WebDriver } from "./webdriver.ts";

export type { SessionScript };

export type RunOptions = {
  /** The program started as the app; the test build unless given. */
  app?: string;
  /** When given, the stand-in's `claude agents --json` fails with it as its reason. */
  listingFails?: string;
  /** When true, the app's PATH has no tmux until `revealTmux` puts it there. */
  tmuxHidden?: boolean;
  /** When true, another listener answers on the run's board socket path before the app starts, as another app would. */
  boardSocketAnswered?: boolean;
};

export class Run {
  /** The tmux socket of the run's private server. */
  readonly socket: string;
  /** The run's home folder. */
  readonly home: string;
  /** The stand-in `claude`, as the app finds it. */
  readonly claude: string;
  /** The tmux program, as the app finds it. */
  readonly tmux: string;
  /** The tmux program the suite runs with, which `tmux` links to. */
  private readonly installed: string;
  /** The owner's login shell, through which the app and the plugin's pool start sessions. */
  readonly shell: string;
  /** The environment the app runs with, beside its WebDriver port. */
  readonly env: NodeJS.ProcessEnv;
  /** The WebDriver session of the app's latest start. */
  driver: WebDriver;
  private readonly root: string;
  /** The program started as the app. */
  private readonly program: string;
  private app: ChildProcess;
  /** The process id of each start of the app. */
  private readonly appPids: number[];
  private readonly sampler: Sampler;
  private readonly ending: Ending;
  private readonly ownerBefore: string[];
  /** The connections the listener of `boardSocketAnswered` took, if it was given. */
  readonly answered: { connections: number };

  private constructor(fields: {
    socket: string;
    root: string;
    home: string;
    claude: string;
    tmux: string;
    installed: string;
    shell: string;
    env: NodeJS.ProcessEnv;
    program: string;
    driver: WebDriver;
    app: ChildProcess;
    sampler: Sampler;
    ending: Ending;
    ownerBefore: string[];
    answered?: { connections: number };
  }) {
    this.socket = fields.socket;
    this.root = fields.root;
    this.home = fields.home;
    this.claude = fields.claude;
    this.tmux = fields.tmux;
    this.installed = fields.installed;
    this.shell = fields.shell;
    this.env = fields.env;
    this.driver = fields.driver;
    this.program = fields.program;
    this.app = fields.app;
    this.appPids = [fields.app.pid!];
    this.sampler = fields.sampler;
    this.ending = fields.ending;
    this.ownerBefore = fields.ownerBefore;
    this.answered = fields.answered ?? { connections: 0 };
  }

  /** Starts the test app with sessions scripted by `sessions`, and returns once its page is up. */
  static async start(sessions: Record<string, SessionScript>, options: RunOptions = {}): Promise<Run> {
    const socket = privateSocket(`sw-e2e-${process.pid}-${Date.now()}`);
    const installed = installedTmux();
    // Under /tmp rather than the temporary folder of macOS, whose path is long: the app's board socket in the run's own
    // temporary folder must stay within the 104 bytes a Unix socket's path may have.
    const root = realpathSync(mkdtempSync("/tmp/sw-e2e-"));
    const home = join(root, "home");
    const bin = join(root, "bin");
    const tmux = join(bin, "tmux");
    const claude = join(bin, "claude");
    // No directory of the owner's: their PATH may lead to the real Claude Code.
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      USER: userInfo().username,
      LOGNAME: userInfo().username,
      // The run's own: the app's board socket is in it, never beside the owner's app's.
      TMPDIR: join(root, "tmp"),
      LANG: "en_US.UTF-8",
      SESSION_WORKSPACE_E2E_SOCKET: socket,
      // `tmux` typed in a command line is the owner's own (session-workspace-command-line::REQ-002): a run's finds its
      // servers here, never the owner's.
      SESSION_WORKSPACE_E2E_TMUX_FOLDER: join(root, "tmux"),
      // The run's folders are in a temporary folder of macOS, whose projects the app's list leaves out; the test build
      // leaves out this one instead, where no case puts a project.
      SESSION_WORKSPACE_E2E_TEMPORARY: join(root, "temporary"),
    };
    const shell = userInfo().shell ?? "/bin/zsh";
    const ending = new Ending(root, installed, socket, env);
    try {
      mkdirSync(join(home, ".claude-session-pool"), { recursive: true });
      mkdirSync(join(root, "tmp"));
      mkdirSync(join(root, "tmux"));
      let answered: { connections: number } | undefined;
      if (options.boardSocketAnswered) {
        const counted = { connections: 0 };
        const listener: Server = createServer((connection) => { counted.connections += 1; connection.resume(); });
        await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(join(root, "tmp", "claude-session-pool-board.sock"), resolve); });
        ending.listener = listener;
        answered = counted;
      }
      mkdirSync(bin);
      if (!options.tmuxHidden) symlinkSync(installed, tmux);
      // Node, which the app looks for: its program alone, as the folder that holds it may hold the real Claude Code.
      symlinkSync(process.execPath, join(bin, "node"));
      const scenario: Scenario = { registry: join(root, "registry"), sessions, listingFails: options.listingFails };
      writeFileSync(join(root, "scenario.json"), JSON.stringify(scenario));
      const standIn = join(import.meta.dirname, "stand-in-claude.ts");
      writeFileSync(claude, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(standIn)} ${quoted(join(root, "scenario.json"))} "$@"\n`);
      chmodSync(claude, 0o755);
      // A login shell puts the system's directories, where another node may be, before the run's; the run's home has
      // the profiles that put its own first again.
      for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(home, profile), `export PATH=${quoted(bin)}:"$PATH"\n`);
      assertClaudeFound(shell, env, claude);
      assertNodeFound(shell, env, join(bin, "node"));

      const ownerBefore = ownerServer();
      const sampler = (ending.sampler = Sampler.start());
      mkdirSync(OUTPUT, { recursive: true });
      const program = options.app ?? APP;
      const { app, driver } = await launch(program, env, socket, ending);
      return new Run({ socket, root, home, claude, tmux, installed, shell, env, program, driver, app, sampler, ending, ownerBefore, answered });
    } catch (error) {
      ending.now();
      throw error;
    }
  }

  /** The run's own temporary folder, the app's `$TMPDIR`, which holds its board socket. */
  get temporary(): string {
    return join(this.root, "tmp");
  }

  /** The folder in which `tmux` typed in a command line of the run finds its servers. */
  get ownTmux(): string {
    return join(this.root, "tmux");
  }

  /** A new folder `name` for a project, its symbolic links resolved. */
  folder(name: string): string {
    const folder = join(this.root, "projects", name);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Runs tmux on the run's private server and returns what it printed. */
  tmuxCommand(...args: string[]): string {
    return tmuxOn(this.installed, this.socket, this.env, ...args);
  }

  /**
   * What each session on the run's private server holds in `@sw-keeper`, the identity of the keeper for the keeper's
   * session and empty for any other, in tmux's order; none while no server runs.
   */
  keeperOptions(): string[] {
    try {
      return this.tmuxCommand("list-sessions", "-F", "#{@sw-keeper}").replace(/\n$/, "").split("\n");
    } catch (error) {
      if (/no server running|error connecting/.test(String(error))) return [];
      throw error;
    }
  }

  /** Puts tmux on the app's PATH, for a run started with it hidden. */
  revealTmux(): void {
    symlinkSync(this.installed, this.tmux);
  }

  /**
   * Takes the stand-in `claude` off the app's PATH, as when Claude Code is gone from the Mac; the sessions it runs go
   * on. Refuses to go on when the app would then find another `claude`, which may be the real Claude Code.
   */
  hideClaude(): void {
    rmSync(this.claude);
    assertClaudeFound(this.shell, this.env, null);
  }

  /**
   * Takes Node off the app's PATH, as on a Mac without Node; the sessions running go on. The run's profiles then set the
   * whole PATH, as a login shell otherwise adds the system's directories, where another node may be. Refuses to go on
   * when the app would still find a `node`.
   */
  hideNode(): void {
    const bin = dirname(this.tmux);
    rmSync(join(bin, "node"));
    for (const profile of [".zprofile", ".bash_profile"]) writeFileSync(join(this.home, profile), `export PATH=${quoted(bin)}:/usr/bin:/bin:/usr/sbin:/sbin\n`);
    assertNodeFound(this.shell, this.env, null);
  }

  /**
   * Closes the app's window, as the owner does with its close button, and returns once the app has quit on its own; fails
   * when it has not quit within 10 s.
   */
  async closeApp(): Promise<void> {
    const app = this.app;
    const exited = new Promise((resolve) => app.once("exit", resolve));
    if (app.exitCode !== null || app.signalCode !== null) throw new Error("The app had ended before its window was closed.");
    // The app may quit before WebDriver has answered.
    const closing = this.driver.closeWindow().then(
      () => "",
      (error: unknown) => ` Closing it answered: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
    );
    if ((await Promise.race([exited, sleep(10_000).then(() => "late")])) === "late") {
      throw new Error(`The app did not quit within 10 s of its window closing.${await closing}`);
    }
  }

  /** Opens the app again on the run's tmux server, as the owner does; returns once its page is up. */
  async openApp(): Promise<void> {
    const { app, driver } = await launch(this.program, this.env, this.socket, this.ending);
    this.app = app;
    this.driver = driver;
    this.appPids.push(app.pid!);
  }

  /**
   * Starts the app's program a second time with the run's environment and a WebDriver port of its own, as the owner
   * would while it runs, and returns how that start ended; it fails a start that has not ended within 20 s, which it
   * then stops. Its output is added to the run's log, and the run's checks cover it as they do each start of the app.
   */
  async startAgain(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    const port = await freePort();
    const log = openSync(join(OUTPUT, `app-${this.socket}.log`), "a");
    const second = spawn(this.program, [], { env: { ...this.env, TAURI_WEBDRIVER_PORT: String(port) }, detached: true, stdio: ["ignore", log, log] });
    this.appPids.push(second.pid!);
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => second.once("exit", (code, signal) => resolve({ code, signal })));
    const result = await Promise.race([ended, sleep(20_000).then(() => undefined)]);
    if (result === undefined) {
      await stopApp(second);
      throw new Error("The second start of the app did not end within 20 s.");
    }
    return result;
  }

  /** What the app's starts in this run wrote to their log so far. */
  appLog(): string {
    return readFileSync(join(OUTPUT, `app-${this.socket}.log`), "utf8");
  }

  /** Closes the app as `closeApp` does and opens it again as `openApp` does. */
  async restartApp(): Promise<void> {
    await this.closeApp();
    await this.openApp();
  }

  /** From now on the session `name` is in the state `status`, as when a turn of it starts, asks or ends. */
  setStatus(name: string, status: SessionScript["status"]): void {
    const path = join(this.root, "scenario.json");
    const scenario = JSON.parse(readFileSync(path, "utf8")) as Scenario;
    scenario.sessions[name] = { screen: name, ...scenario.sessions[name], status };
    // Replaced at once, as the stand-in may be reading it.
    writeFileSync(`${path}.new`, JSON.stringify(scenario));
    renameSync(`${path}.new`, path);
  }

  /** The ID of the conversation of the session `name`, started once in this run; undefined until it runs. */
  conversation(name: string): string | undefined {
    const registry = join(this.root, "registry");
    const files = existsSync(registry) ? readdirSync(registry) : [];
    return files
      .map((file) => JSON.parse(readFileSync(join(registry, file), "utf8")) as { name: string; sessionId: string })
      .find((session) => session.name === name)?.sessionId;
  }

  /** From now on the session `name`, started once in this run, is in `conversation`, as after `/resume` in it. */
  goTo(name: string, conversation: string): void {
    this.relist(name, { sessionId: conversation });
  }

  /**
   * From now on the session `name`, started once in this run, is in `conversation` in the background, where Claude Code moved
   * it, as ← does: its own process goes on and is listed no more. The harness's process stands for the one in the background.
   */
  moveToBackground(name: string, conversation: string): void {
    const id = conversation.slice(0, 8);
    const noted = join(this.home, ".claude", "sessions");
    mkdirSync(noted, { recursive: true });
    for (const started of this.sessionsStarted()) {
      const [of, pid] = started.split(" ");
      if (of === name) writeFileSync(join(noted, `${pid}.json`), JSON.stringify({ pid: Number(pid), kind: "interactive", name, parkedJobId: id }));
    }
    this.relist(name, { sessionId: conversation, background: { id, pid: process.pid } });
  }

  /** Changes what the stand-in `claude` lists the session `name` with, started once in this run. */
  private relist(name: string, change: object): void {
    const registry = join(this.root, "registry");
    for (const file of readdirSync(registry)) {
      const session = JSON.parse(readFileSync(join(registry, file), "utf8")) as { name: string };
      if (session.name !== name) continue;
      // Replaced at once, as the stand-in may be reading it.
      writeFileSync(join(this.root, `${file}.new`), JSON.stringify({ ...session, ...change }));
      renameSync(join(this.root, `${file}.new`), join(registry, file));
    }
  }

  /** Each Claude Code session the stand-in `claude` was started for in this run, ended or not, as `<name> <process id>`. */
  sessionsStarted(): string[] {
    const registry = join(this.root, "registry");
    const files = existsSync(registry) ? readdirSync(registry) : [];
    return files
      .map((file) => JSON.parse(readFileSync(join(registry, file), "utf8")) as { name: string; pid: number })
      .map(({ name, pid }) => `${name} ${pid}`)
      .sort();
  }

  /** Each session the stand-in `claude` was started for with `--resume`, ended or not, as `<name> <session id>`. */
  sessionsResumed(): string[] {
    const registry = join(this.root, "registry");
    const files = existsSync(registry) ? readdirSync(registry) : [];
    return files
      .map((file) => JSON.parse(readFileSync(join(registry, file), "utf8")) as { name: string; sessionId: string; resumed: boolean })
      .filter(({ resumed }) => resumed)
      .map(({ name, sessionId }) => `${name} ${sessionId}`)
      .sort();
  }

  /**
   * Stops the app and the private tmux server, removes the run's folder, and fails when the app came to the front, the
   * owner's tmux server changed or a process of the run still runs. What it watched is saved in the output folder.
   */
  async finish(): Promise<void> {
    await this.driver.quit().catch(() => {});
    await stopApp(this.app);
    const samples = this.sampler.stop();
    this.ending.now();
    const ownerAfter = ownerServer();
    const left = await processesLeft(this.root);
    const watched = {
      appPids: this.appPids,
      frontmostSamples: samples,
      ownerServerBefore: this.ownerBefore,
      ownerServerAfter: ownerAfter,
      processesLeft: left,
    };
    writeFileSync(join(OUTPUT, `run-${this.socket}.json`), JSON.stringify(watched, null, 1));
    const failures = [
      ...new Set(this.appPids.map((pid) => frontmostFailure(samples, pid))),
      ownerServerFailure(this.ownerBefore, ownerAfter),
      leftoverFailure(left),
    ].filter((failure) => failure !== undefined);
    if (failures.length > 0) throw new Error(failures.join("\n"));
  }
}

/**
 * Starts the app `program` with `env` and a WebDriver port of its own, its output added to the run's log, and returns it
 * with a WebDriver session once its page is up; `ending` stops it whichever way the run ends.
 */
async function launch(
  program: string,
  env: NodeJS.ProcessEnv,
  socket: string,
  ending: Ending,
): Promise<{ app: ChildProcess; driver: WebDriver }> {
  const port = await freePort();
  const log = openSync(join(OUTPUT, `app-${socket}.log`), "a");
  // A process group of its own, so that stopping it stops whatever it started.
  const app = (ending.app = spawn(program, [], {
    env: { ...env, TAURI_WEBDRIVER_PORT: String(port) },
    detached: true,
    stdio: ["ignore", log, log],
  }));
  const driver = await WebDriver.connect(port, () => app.exitCode !== null || app.signalCode !== null, 60_000);
  // Now and then the first script of a new session gets no answer: WebDriver reports a script timeout after 30 s, and
  // the next script is answered at once. A timed-out script is therefore sent again.
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      await driver.waitFor<boolean>("return document.querySelector('.swdesk-app') !== null", (up) => up);
      return { app, driver };
    } catch (error) {
      if (!String(error).includes('"script timeout"') || Date.now() > deadline) throw error;
    }
  }
}

/** The signals that end the suite from outside: Ctrl-C, a closed terminal, and `kill`. */
const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGHUP", "SIGTERM"];

/**
 * What ends a run's app, sampling and private tmux server and removes its folder, at once and whichever way the run
 * ends: called at its end or on a failed start, or on its own when the process gets one of `SIGNALS` or exits.
 */
class Ending {
  app: ChildProcess | undefined;
  /** The listener of `boardSocketAnswered`, if the run has one. */
  listener: Server | undefined;
  sampler: Sampler | undefined;
  private readonly root: string;
  private readonly tmux: string;
  private readonly socket: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly onSignal = (signal: NodeJS.Signals) => {
    this.now();
    // Ends the process as the signal would have, unless something else handles it.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  private readonly onExit = () => this.now();

  constructor(root: string, tmux: string, socket: string, env: NodeJS.ProcessEnv) {
    this.root = root;
    this.tmux = tmux;
    this.socket = socket;
    this.env = env;
    for (const signal of SIGNALS) process.once(signal, this.onSignal);
    process.once("exit", this.onExit);
  }

  now(): void {
    for (const signal of SIGNALS) process.off(signal, this.onSignal);
    process.off("exit", this.onExit);
    if (this.app !== undefined) killGroup(this.app, "SIGKILL");
    this.listener?.close();
    this.sampler?.stop();
    try {
      tmuxOn(this.tmux, this.socket, this.env, "kill-server");
    } catch {
      // No server runs: no session was started, or the last one has ended.
    }
    rmSync(this.root, { recursive: true, force: true });
    // The file the app's guard against a second start listens on, which a killed app leaves: the plugin names it
    // /tmp/<identifier, its dots and dashes made underscores>_si.sock.
    rmSync(`/tmp/${testIdentifier(DESKTOP).replace(/[.-]/g, "_")}_si.sock`, { force: true });
  }
}

/** Samples the process id of the frontmost app every 100 ms. */
class Sampler {
  private readonly process: ChildProcess;
  private readonly samples: number[] = [];

  private constructor(sampling: ChildProcess) {
    this.process = sampling;
    let rest = "";
    sampling.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const pid = frontmostPid(line);
        if (pid !== undefined) this.samples.push(pid);
      }
    });
  }

  static start(): Sampler {
    const loop = 'while :; do /usr/bin/lsappinfo info -only pid "$(/usr/bin/lsappinfo front)"; /bin/sleep 0.1; done';
    return new Sampler(spawn("/bin/sh", ["-c", loop], { stdio: ["ignore", "pipe", "ignore"] }));
  }

  stop(): number[] {
    this.process.kill("SIGKILL");
    return [...this.samples];
  }
}

/** The processes naming the run's folder `root` that still run once they were given 5 s to end. */
async function processesLeft(root: string): Promise<string[]> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const left = processesNaming(root);
    if (left.length === 0 || Date.now() > deadline) return left;
    await sleep(100);
  }
}

function tmuxOn(tmux: string, socket: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const result = spawnSync(tmux, ["-u", "-L", privateSocket(socket), "-f", "/dev/null", ...args], { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`tmux ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** The tmux program on the PATH the suite runs with. */
function installedTmux(): string {
  const found = spawnSync("/bin/sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
  if (found === "") throw new Error("tmux is not on the PATH.");
  return realpathSync(found);
}

async function stopApp(app: ChildProcess): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  const exited = new Promise((resolve) => app.once("exit", resolve));
  killGroup(app, "SIGTERM");
  if ((await Promise.race([exited, sleep(10_000).then(() => "late")])) === "late") {
    killGroup(app, "SIGKILL");
    await exited;
  }
}

function killGroup(app: ChildProcess, signal: NodeJS.Signals): void {
  try {
    process.kill(-app.pid!, signal);
  } catch {
    // The group has ended.
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** `text` as one word of a POSIX shell. */
function quoted(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}
