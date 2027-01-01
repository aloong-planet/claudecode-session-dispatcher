// The `claude` of an end-to-end run, so that the real Claude Code never runs in one. Run by node as
// `stand-in-claude.ts <scenario.json> <claude's arguments>` from the run's `bin/claude`:
//
// - `-n <name> …`, as the app starts a dispatcher and the harness a worker: records the session (its process id, name,
//   folder and conversation, the one `--resume <id>` or `--session-id <id>` names or else a new one) in the scenario's
//   registry, prints the scenario's screen for that name and runs until it is stopped;
// - `agents --json`, as the app reads the sessions' states: lists the recorded sessions that still run, in the shape
//   `claude agents --json` gives (desktop/src-tauri/tests/status.rs), each in the scenario's state for its name; or, when
//   the scenario says the listing fails, prints its reason on stderr and exits with 1.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What a session of the scenario shows, the state in which Claude Code lists it and, while that is `waiting`, what it
 * waits for: `permission prompt` unless given.
 */
export type SessionScript = { status: "idle" | "busy" | "waiting"; waitingFor?: string; screen: string };

export type Scenario = {
  /** The folder in which each started session records itself. */
  registry: string;
  /** By session name; a session without a script is idle and shows its name. */
  sessions: Record<string, SessionScript>;
  /** When given, `agents --json` fails with it as its reason. */
  listingFails?: string | undefined;
};

type Recorded = {
  pid: number;
  name: string;
  cwd: string;
  startedAt: number;
  sessionId: string;
  resumed: boolean;
  /** The background session that it was moved to, as `Run.moveToBackground` has it. */
  background?: { id: string; pid: number };
};

function main(): void {
  const [scenarioPath, ...args] = process.argv.slice(2);
  if (scenarioPath === undefined) fail("the stand-in claude needs its scenario");
  const scenario = JSON.parse(readFileSync(scenarioPath, "utf8")) as Scenario;
  if (args.length === 2 && args[0] === "agents" && args[1] === "--json") {
    if (scenario.listingFails !== undefined) fail(scenario.listingFails, 1);
    process.stdout.write(JSON.stringify(listed(scenario)));
    return;
  }
  const option = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const name = option("-n");
  if (name === undefined) fail(`the stand-in claude does not take ${JSON.stringify(args)}`);
  record(scenario, name, { resumed: option("--resume"), given: option("--session-id") });
  process.stdout.write(`${scenario.sessions[name]?.screen ?? name}\n`);
  // Runs until tmux closes its session.
  setInterval(() => {}, 2 ** 30);
}

/** `resumed`: the conversation it resumes; `given`: the session ID it was started with for a new one. */
function record(scenario: Scenario, name: string, { resumed, given }: { resumed: string | undefined; given: string | undefined }): void {
  mkdirSync(scenario.registry, { recursive: true });
  const session: Recorded = {
    pid: process.pid,
    name,
    cwd: process.cwd(),
    startedAt: Date.now(),
    // Claude Code keeps a resumed conversation's session ID.
    sessionId: resumed ?? given ?? randomUUID(),
    resumed: resumed !== undefined,
  };
  writeFileSync(join(scenario.registry, `${process.pid}.json`), JSON.stringify(session));
}

function listed(scenario: Scenario): object[] {
  let files: string[];
  try {
    files = readdirSync(scenario.registry);
  } catch {
    files = [];
  }
  return files
    .map((file) => JSON.parse(readFileSync(join(scenario.registry, file), "utf8")) as Recorded)
    .filter((session) => running(session.pid))
    .map(({ pid, name, cwd, startedAt, sessionId, background }) => {
      const { status = "idle", waitingFor = "permission prompt" } = scenario.sessions[name] ?? {};
      const process = background === undefined ? { pid, kind: "interactive" } : { ...background, kind: "background" };
      return { ...process, cwd, startedAt, sessionId, name, status, ...(status === "waiting" ? { waitingFor } : {}) };
    });
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

main();
