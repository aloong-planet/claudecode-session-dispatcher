// The keeper's process (ADR-0015): the app runs it with Node from the copy of the plugin it ships, in a tmux session of
// its own server, as `node keeper-command.ts --tmux <program> --socket <name>`. It looks every 60 seconds until it is
// ended, and writes what it did and what failed to standard error. `--state-directory <path>` has the hibernation
// settings file, the marks, the conversation records and the app's seen records in another directory than
// ~/.claude-session-pool, for a check by hand on a scratch server.
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ClaudeCli } from "./adapters/claude-cli.ts";
import { run, runWith } from "./adapters/exec.ts";
import { SystemProcesses } from "./adapters/processes.ts";
import { SessionRegistry } from "./adapters/session-registry.ts";
import { TmuxAppServer } from "./adapters/tmux.ts";
import { FileTranscripts } from "./adapters/transcripts.ts";
import { tmuxClientEnvironment } from "./app-pool.ts";
import { TaskBoard, boardPath } from "./board.ts";
import { Keeper, LOOK_INTERVAL_MS } from "./keeper.ts";
import { messageOf } from "./report.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";

const { values } = parseArgs({ options: { tmux: { type: "string" }, socket: { type: "string" }, "state-directory": { type: "string" } } });
if (values.tmux === undefined || values.socket === undefined) {
  process.stderr.write("Give --tmux <program> and --socket <name>.\n");
  process.exit(1);
}

const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const root = values["state-directory"] ?? STATE_DIRECTORY;
const registry = new SessionRegistry(join(homedir(), ".claude", "sessions"));
const keeper = new Keeper({
  root,
  server: new TmuxAppServer(runWith({ env: tmuxClientEnvironment(), cwd: "/" }), { tmux: values.tmux, socket: values.socket }),
  sessions: new ClaudeCli(run),
  transcripts: new FileTranscripts(join(homedir(), ".claude", "projects")),
  movedTo: (pid) => registry.movedTo(pid),
  dispatchedAt: (folder, dispatcher, slot) => new TaskBoard(boardPath(root, folder, dispatcher), folder, dispatcher).dispatchedAt(slot),
  processes: new SystemProcesses(run),
  clock: { now: () => Date.now(), sleep },
  log,
});

for (;;) {
  try {
    await keeper.look();
  } catch (error) {
    log(`The look failed: ${messageOf(error)}`);
  }
  await sleep(LOOK_INTERVAL_MS);
}
