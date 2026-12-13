/**
 * The real MCP server over an in-memory channel, attached to a session of `FakeMac` in the middle of a turn, and an MCP
 * client of it.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { onTestFinished } from "vitest";
import { floorOfText } from "../../plugin/hooks/compaction-limit.ts";
import { FileTranscripts } from "../../src/adapters/transcripts.ts";
import { runHook } from "../../src/hooks.ts";
import { createServer } from "../../src/mcp.ts";
import { Pool } from "../../src/pool.ts";
import { SelfCompaction } from "../../src/self-compaction.ts";
import { taskReporter } from "../../src/task-reporter.ts";
import { WakeState } from "../../src/wake.ts";
import { FakeMac } from "./fake-mac.ts";
import { modelTurn } from "./sessions.ts";
import { temporaryDirectory } from "./temporary.ts";

const ATTACHED_PID = 4242;

/** A server attached to a session in the middle of a turn: as a dispatcher session, with a pool, or as any other session. */
export async function connect({ dispatcher, app, boardSocket }: { dispatcher: boolean; app?: string; boardSocket?: string } = { dispatcher: true }) {
  const home = temporaryDirectory();
  const directory = join(home, "project");
  const transcriptRoot = join(home, "transcripts");
  for (const path of [directory, transcriptRoot]) mkdirSync(path);
  const mac = new FakeMac();
  onTestFinished(() => mac.stop());
  mac.transcriptRoot = transcriptRoot;
  const wake = new WakeState(join(home, "state"));
  // The plugin's hooks and its mod run in the sessions of this Mac, so the attached session has a hook record.
  mac.hooks = (input, sessionPid) => runHook(input, { state: wake, sessionPid, isAlive: (pid) => mac.processes.isAlive(pid), now: Date.now });
  mac.modWatches = join(home, "state", "clear-orders");
  const attached = mac.addSession({ name: "attached", cwd: directory, pid: ATTACHED_PID, status: "busy" });
  mac.appendTurnRecord(attached.sessionId!, modelTurn(attached.sessionId!));
  const adapters = {
    sessions: mac.lister,
    terminal: mac.terminal,
    processes: mac.processes,
    transcripts: new FileTranscripts(transcriptRoot),
    clock: mac.clock,
  };
  const selfCompaction = new SelfCompaction({ sessionPid: ATTACHED_PID, wake, floor: floorOfText(undefined), ...adapters });
  const appPool = app === undefined ? undefined : { sessionName: app, workerArguments: () => [] };
  const pool = dispatcher ? new Pool({ directory, dispatcherPid: ATTACHED_PID, rosterRoot: join(home, "rosters"), wake, ...adapters, app: appPool, boardSocket }) : undefined;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ selfCompaction, pool, report: taskReporter(join(home, "rosters"), mac.lister, ATTACHED_PID, boardSocket) }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    return { isError: result.isError === true, text: content.map((part) => part.text).join("\n") };
  };
  const toolNames = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  const tools = async () => (await client.listTools()).tools;
  const worker = async (pid: number) => {
    const [calling, serving] = InMemoryTransport.createLinkedPair();
    await createServer({ selfCompaction, report: taskReporter(join(home, "rosters"), mac.lister, pid, boardSocket) }).connect(serving);
    const client = new Client({ name: "worker", version: "0" });
    await client.connect(calling);
    return async (dispatch: string, outcome: string, summary: string) => {
      const result = await client.callTool({ name: "task_report", arguments: { dispatch, outcome, summary } });
      return { error: result.isError === true, text: (result.content as { text: string }[])[0]?.text };
    };
  };
  return { pool, mac, call, worker, directory, home, attached, toolNames, tools, instructions: client.getInstructions() };
}
