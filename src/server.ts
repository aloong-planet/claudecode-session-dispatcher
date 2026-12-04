import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { floorOfText } from "../plugin/hooks/compaction-limit.ts";
import { ClaudeCli } from "./adapters/claude-cli.ts";
import { run, runWith } from "./adapters/exec.ts";
import { SystemProcesses } from "./adapters/processes.ts";
import { TerminalApp } from "./adapters/terminal-app.ts";
import { TmuxTerminal } from "./adapters/tmux.ts";
import { FileTranscripts } from "./adapters/transcripts.ts";
import { dispatcherKind } from "./dispatcher-kind.ts";
import { createServer } from "./mcp.ts";
import { inlineOptionSettings } from "./plugin-options.ts";
import { Pool } from "./pool.ts";
import { SelfCompaction } from "./self-compaction.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";
import { WakeState } from "./wake.ts";

/** The argument in which the plugin's manifest hands the server the value of the option compact_self_min_input_tokens. */
const FLOOR_ARGUMENT = "--compact-self-min-input-tokens=";

// The attached session is the process that started this one.
const sessionPid = process.ppid;
const wake = new WakeState(STATE_DIRECTORY);
const adapters = {
  sessions: new ClaudeCli(run),
  terminal: new TerminalApp(run),
  processes: new SystemProcesses(run),
  transcripts: new FileTranscripts(join(homedir(), ".claude", "projects")),
  clock: {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  },
};

// Started by something other than the plugin, the server has no such argument and holds the option's default.
const floor = floorOfText(process.argv.slice(2).find((argument) => argument.startsWith(FLOOR_ARGUMENT))?.slice(FLOOR_ARGUMENT.length));

const dispatcher = dispatcherKind(process.env, sessionPid);

/** The plugin this server is part of: the directory beside the server's own `src`. */
const pluginDirectory = join(dirname(import.meta.dirname), "plugin");

/** The arguments that end the command of a worker session of a dispatcher the desktop app started (claude-session-pool::REQ-010/AC-03). */
function workerArguments(): string[] {
  let userSettings: string | undefined;
  try {
    userSettings = readFileSync(join(homedir(), ".claude", "settings.json"), "utf8");
  } catch {
    userSettings = undefined;
  }
  const settings = inlineOptionSettings(userSettings);
  return ["--plugin-dir", pluginDirectory, ...(settings === undefined ? [] : ["--settings", settings])];
}

/**
 * The environment of a tmux client: none of the session's tmux or Claude Code variables, which a server that the client
 * starts would hand every session it opens.
 */
function tmuxClientEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TMUX|CLAUDECODE|CLAUDE_CODE_|CLAUDE_SESSION_POOL_)/.test(name)));
}

function poolFor(kind: NonNullable<typeof dispatcher>): Pool {
  const directory = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  if (kind.kind === "start-up command") return new Pool({ directory, dispatcherPid: sessionPid, rosterRoot: STATE_DIRECTORY, wake, ...adapters });
  return new Pool({
    directory,
    dispatcherPid: sessionPid,
    rosterRoot: STATE_DIRECTORY,
    wake,
    ...adapters,
    // claude-session-pool::REQ-010/AC-01
    terminal: new TmuxTerminal(runWith({ env: tmuxClientEnvironment(), cwd: "/" }), { tmux: kind.tmux, socket: kind.socket, shell: userInfo().shell ?? "/bin/zsh" }, kind.sessionName),
    app: { sessionName: kind.sessionName, workerArguments },
  });
}

await createServer({
  selfCompaction: new SelfCompaction({ sessionPid, wake, floor, ...adapters }),
  pool: dispatcher === undefined ? undefined : poolFor(dispatcher),
}).connect(new StdioServerTransport());
