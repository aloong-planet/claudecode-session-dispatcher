// The checks that keep a run away from the owner: its tmux socket is its own, the app never comes to the front, the
// owner's tmux server is left as it was, and the `claude` the app finds is the stand-in.

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The socket of the app's own tmux server, on which the owner's dispatchers run; a run never uses it. */
export const OWNERS_SOCKET = "session-dispatcher";

/** `name`, when it names a private tmux socket for a run; a missing name and the owner's socket are refused. */
export function privateSocket(name: string | undefined): string {
  if (name === undefined || name === "") throw new Error("A run needs the name of a private tmux socket.");
  if (name === OWNERS_SOCKET) throw new Error(`A run never uses the tmux socket ${OWNERS_SOCKET}.`);
  return name;
}

/**
 * Why the samples of the frontmost app's process id fail the run: one of them is the app's `appPid`, or there are
 * none, so that nothing was watched. Undefined when every sample is another process.
 */
export function frontmostFailure(samples: readonly number[], appPid: number): string | undefined {
  if (samples.length === 0) return "The frontmost app was never sampled.";
  const front = samples.filter((pid) => pid === appPid).length;
  if (front > 0) return `The app (process ${appPid}) was the frontmost app in ${front} of ${samples.length} samples.`;
  return undefined;
}

/**
 * Why the owner's tmux server processes after a run, `after`, fail it against those before it, `before`: one is gone,
 * new or different (another process or start time). Undefined when they are the same, none at all included.
 */
export function ownerServerFailure(before: readonly string[], after: readonly string[]): string | undefined {
  const gone = before.filter((line) => !after.includes(line));
  const added = after.filter((line) => !before.includes(line));
  if (gone.length === 0 && added.length === 0) return undefined;
  return `The owner's tmux server changed during the run: gone ${JSON.stringify(gone)}, new ${JSON.stringify(added)}.`;
}

/** The owner's tmux server processes `tmux -L session-dispatcher`, as `serverProcesses` finds them. */
export function ownerServer(): string[] {
  return serverProcesses(OWNERS_SOCKET);
}

/**
 * The processes of the tmux server on `socket`, from the process table only: nothing is sent to that server. The
 * server is the one whose parent is launchd; each line holds its process id, start time and command.
 */
export function serverProcesses(socket: string): string[] {
  // The C locale writes the start time in five words, whatever the suite's own locale.
  const table = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  if (table.status !== 0) throw new Error(`ps failed: ${table.stderr}`);
  const named = new RegExp(`(^|\\s)-L\\s*${socket}(\\s|$)`);
  return table.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, ppid, , , , , , command, ...args]) => ppid === "1" && command?.endsWith("tmux") && named.test(args.join(" ")))
    .map(([pid, , ...rest]) => [pid, ...rest].join(" "));
}

/**
 * The processes whose command line names `folder`, each as its process id and command line: those of a run name its
 * folder, as its stand-in `claude` and its tmux program do.
 */
export function processesNaming(folder: string): string[] {
  const table = spawnSync("/bin/ps", ["-axwwo", "pid=,command="], { encoding: "utf8" });
  if (table.status !== 0) throw new Error(`ps failed: ${table.stderr}`);
  return table.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes(folder));
}

/** Why processes of a run that still run after its end, `left`, fail it. Undefined when there are none. */
export function leftoverFailure(left: readonly string[]): string | undefined {
  if (left.length === 0) return undefined;
  return `Processes of the run still run after its end: ${JSON.stringify(left)}.`;
}

const PATH_START = "__SESSION_WORKSPACE_PATH_START__";
const PATH_END = "__SESSION_WORKSPACE_PATH_END__";

/**
 * The program `name` that the app would find with the environment `env`: it searches the PATH that `shell`, the owner's
 * login shell, sets up as an interactive login shell, then its own PATH (desktop/src-tauri/src/tools.rs), and a login
 * shell puts the system's directories first.
 */
function foundByApp(shell: string, env: NodeJS.ProcessEnv, name: string): string | undefined {
  const script = `printf '%s%s%s\\n' '${PATH_START}' "$PATH" '${PATH_END}'`;
  const login = spawnSync(shell, ["-l", "-i", "-c", script], { env, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
  const output = login.stdout ?? "";
  const start = output.indexOf(PATH_START);
  const end = output.indexOf(PATH_END, start);
  const loginPath = start >= 0 && end >= 0 ? output.slice(start + PATH_START.length, end) : "";
  const searched = [loginPath, env.PATH ?? ""].join(delimiter).split(delimiter).filter((dir) => dir !== "");
  return searched.map((dir) => join(dir, name)).find(isExecutable);
}

/**
 * Refuses the run unless the `claude` the app would find with the environment `env` is `standIn`, or, when it is null,
 * unless the app would find none.
 */
export function assertClaudeFound(shell: string, env: NodeJS.ProcessEnv, standIn: string | null): void {
  const found = foundByApp(shell, env, "claude");
  if (standIn === null) {
    if (found !== undefined) throw new Error(`The app would run ${found} though the run hid Claude Code.`);
  } else if (found !== standIn) throw new Error(`The app would run ${found ?? "no claude"} instead of the stand-in ${standIn}.`);
}

/**
 * Refuses the run unless the `node` the app would find with the environment `env` is `own`, the run's link to the
 * suite's own Node: the app runs the plugin's command with it, which another Node, such as one of the owner's, may not
 * run. When `own` is null, refuses it unless the app would find none.
 */
export function assertNodeFound(shell: string, env: NodeJS.ProcessEnv, own: string | null): void {
  const found = foundByApp(shell, env, "node");
  if (own === null) {
    if (found !== undefined) throw new Error(`The app would run ${found} though the run hid Node.`);
  } else if (found !== own) throw new Error(`The app would run ${found ?? "no node"} instead of the run's own ${own}.`);
}

function isExecutable(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** Read one complete line of the frontmost application's lsappinfo output. */
export function frontmostPid(line: string): number | undefined {
  const field = line.trim();
  const match = /^"pid"=([1-9]\d*)$/.exec(field)
    ?? /^pid = ([1-9]\d*) !cgsConnection !signalled type=\[ NULL \] +flavor=\[ NULL \] +Version=\[ NULL \] +Arch=!!none$/.exec(field);
  const pid = Number(match?.[1]);
  return Number.isSafeInteger(pid) ? pid : undefined;
}
