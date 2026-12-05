// One run of the test app, kept away from the owner: a private tmux server, a home of its own, the stand-in `claude`,
// the window hidden and never in front. Its end checks that the app never came to the front and that the owner's
// tmux server is as it was.
//
// Gaps: the frontmost app is sampled every 100 ms, so a shorter flash to the front is not seen; and in the hidden window
// `document.hasFocus()` is false, so behaviour that depends on the window's focus is not what a visible window has.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { assertStandInFound, frontmostFailure, ownerServer, ownerServerFailure, privateSocket } from "./guards.ts";
import { APP, OUTPUT } from "./paths.ts";
import type { Scenario, SessionScript } from "./stand-in-claude.ts";
import { WebDriver } from "./webdriver.ts";

export type { SessionScript };

export class Run {
  /** The tmux socket of the run's private server. */
  readonly socket: string;
  /** The run's home folder. */
  readonly home: string;
  /** The stand-in `claude`, as the app finds it. */
  readonly claude: string;
  /** The tmux program, as the app finds it. */
  readonly tmux: string;
  /** The owner's login shell, through which the app and the plugin's pool start sessions. */
  readonly shell: string;
  /** The environment the app runs with. */
  readonly env: NodeJS.ProcessEnv;
  readonly driver: WebDriver;
  private readonly root: string;
  private readonly app: ChildProcess;
  private readonly sampler: Sampler;
  private readonly ownerBefore: string[];

  private constructor(fields: {
    socket: string;
    root: string;
    home: string;
    claude: string;
    tmux: string;
    shell: string;
    env: NodeJS.ProcessEnv;
    driver: WebDriver;
    app: ChildProcess;
    sampler: Sampler;
    ownerBefore: string[];
  }) {
    this.socket = fields.socket;
    this.root = fields.root;
    this.home = fields.home;
    this.claude = fields.claude;
    this.tmux = fields.tmux;
    this.shell = fields.shell;
    this.env = fields.env;
    this.driver = fields.driver;
    this.app = fields.app;
    this.sampler = fields.sampler;
    this.ownerBefore = fields.ownerBefore;
  }

  /** Starts the test app with sessions scripted by `sessions`, and returns once its page is up. */
  static async start(sessions: Record<string, SessionScript>): Promise<Run> {
    const socket = privateSocket(`sw-e2e-${process.pid}-${Date.now()}`);
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sw-e2e-")));
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(join(home, ".claude-session-pool"), { recursive: true });
    mkdirSync(bin);
    const tmux = join(bin, "tmux");
    symlinkSync(installedTmux(), tmux);
    const scenario: Scenario = { registry: join(root, "registry"), sessions };
    writeFileSync(join(root, "scenario.json"), JSON.stringify(scenario));
    const claude = join(bin, "claude");
    const standIn = join(import.meta.dirname, "stand-in-claude.ts");
    writeFileSync(claude, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(standIn)} ${quoted(join(root, "scenario.json"))} "$@"\n`);
    chmodSync(claude, 0o755);
    const port = await freePort();
    // No directory of the owner's: their PATH may lead to the real Claude Code.
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      USER: userInfo().username,
      LOGNAME: userInfo().username,
      TMPDIR: tmpdir(),
      LANG: "en_US.UTF-8",
      SESSION_WORKSPACE_E2E_SOCKET: socket,
      TAURI_WEBDRIVER_PORT: String(port),
    };
    const shell = userInfo().shell ?? "/bin/zsh";
    assertStandInFound(shell, env, claude);

    const ownerBefore = ownerServer();
    const sampler = Sampler.start();
    const log = openSync(join(OUTPUT, `app-${socket}.log`), "w");
    // A process group of its own, so that stopping it stops whatever it started.
    const app = spawn(APP, [], { env, detached: true, stdio: ["ignore", log, log] });
    const stop = () => killGroup(app, "SIGKILL");
    process.once("exit", stop);
    app.once("exit", () => process.off("exit", stop));
    try {
      const driver = await WebDriver.connect(port, () => app.exitCode !== null || app.signalCode !== null, 60_000);
      await driver.waitFor<boolean>("return document.querySelector('.swdesk-app') !== null", (up) => up);
      return new Run({ socket, root, home, claude, tmux, shell, env, driver, app, sampler, ownerBefore });
    } catch (error) {
      await stopApp(app);
      sampler.stop();
      tmuxOn(tmux, socket, env, "kill-server");
      throw error;
    }
  }

  /** A new folder `name` for a project, its symbolic links resolved. */
  folder(name: string): string {
    const folder = join(this.root, "projects", name);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Runs tmux on the run's private server and returns what it printed. */
  tmuxCommand(...args: string[]): string {
    return tmuxOn(this.tmux, this.socket, this.env, ...args);
  }

  /**
   * Stops the app and the private tmux server, and fails when the app came to the front or the owner's tmux server
   * changed. What it watched is saved in the output folder.
   */
  async finish(): Promise<void> {
    await this.driver.quit().catch(() => {});
    await stopApp(this.app);
    try {
      this.tmuxCommand("kill-server");
    } catch {
      // A server without sessions has ended already.
    }
    const samples = this.sampler.stop();
    const ownerAfter = ownerServer();
    const watched = { appPid: this.app.pid, frontmostSamples: samples, ownerServerBefore: this.ownerBefore, ownerServerAfter: ownerAfter };
    writeFileSync(join(OUTPUT, `run-${this.socket}.json`), JSON.stringify(watched, null, 1));
    rmSync(this.root, { recursive: true, force: true });
    const failures = [frontmostFailure(samples, this.app.pid!), ownerServerFailure(this.ownerBefore, ownerAfter)].filter(
      (failure) => failure !== undefined,
    );
    if (failures.length > 0) throw new Error(failures.join("\n"));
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
        const pid = /^"pid"=(\d+)$/.exec(line.trim());
        if (pid) this.samples.push(Number(pid[1]));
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
