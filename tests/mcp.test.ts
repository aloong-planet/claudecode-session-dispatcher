/**
 * The tools as an MCP client sees them: the real server object over an in-memory channel, on a pool and a
 * self-compaction that run on `FakeMac`. Each case proves which tools a session is offered, that a tool's arguments
 * reach the operation and that its outcome comes back; the rules themselves are covered in
 * `claude-session-pool.test.ts` and `claude-session-pool-compact-self.test.ts`.
 */
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { floorOfText } from "../plugin/hooks/compaction-limit.ts";
import { FileTranscripts } from "../src/adapters/transcripts.ts";
import { runHook } from "../src/hooks.ts";
import { createServer } from "../src/mcp.ts";
import { Pool } from "../src/pool.ts";
import { RosterStore } from "../src/roster.ts";
import { SelfCompaction } from "../src/self-compaction.ts";
import { WakeState } from "../src/wake.ts";
import { FakeMac } from "./support/fake-mac.ts";
import { modSetup } from "./support/mod-engine.ts";
import { writeLookRecord } from "./support/look-record.ts";
import { modelTurn } from "./support/sessions.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const fakes: FakeMac[] = [];
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.stop();
});
afterEach(cleanUpTemporaryDirectories);

const ATTACHED_PID = 4242;

/** A server attached to a session in the middle of a turn: as a dispatcher session, with a pool, or as any other session. */
async function connect({ dispatcher, app }: { dispatcher: boolean; app?: string } = { dispatcher: true }) {
  const home = temporaryDirectory();
  const directory = join(home, "project");
  const transcriptRoot = join(home, "transcripts");
  for (const path of [directory, transcriptRoot]) mkdirSync(path);
  const mac = new FakeMac();
  fakes.push(mac);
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
  const pool = dispatcher ? new Pool({ directory, dispatcherPid: ATTACHED_PID, rosterRoot: join(home, "rosters"), wake, ...adapters, app: appPool }) : undefined;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ selfCompaction, pool }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    return { isError: result.isError === true, text: content.map((part) => part.text).join("\n") };
  };
  const toolNames = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  const tools = async () => (await client.listTools()).tools;
  return { mac, call, directory, home, attached, toolNames, tools, instructions: client.getInstructions() };
}

describe("the MCP server", () => {
  // task-board::REQ-004/AC-01
  it("offers a dispatcher session the ten pool tools, the task board tools for tasks and decision gates, and compact_self", async () => {
    const { toolNames, instructions } = await connect({ dispatcher: true });
    expect(instructions).toContain("mcp__plugin_cc-session-pool_pool__status");
    expect(instructions).toMatch(/report that pool status is unavailable/i);

    expect(await toolNames()).toEqual(["adopt", "board", "clear", "close", "compact", "compact_self", "gate_answer", "gate_put", "init", "open", "recycle", "release", "restore", "status", "task_create", "task_status", "task_update"]);
  });

  // claude-session-pool::REQ-008/AC-01 to AC-04.
  it("tells a dispatcher session its part in a run, step by step, before anything else", async () => {
    const { instructions } = await connect({ dispatcher: true });

    expect(instructions).toMatch(/^You are the dispatcher session\. .*1\. Define the goal\. .*2\. Dispatch the implementation\. .*3\. Handle exceptions\. .*4\. Accept the result\. .*For pool status, call only/s);
    const step = (n: number) => instructions!.split(/ (?=\d\. [A-Z])/)[n]!;
    expect(step(1)).toMatch(/goal, scope and acceptance criteria.*use them as they are.*would change what is delivered.*authorization.*confirm with the user/s);
    expect(step(2)).toMatch(/to one worker session, even when there is only one ticket.*scope and the acceptance criteria.*implements, tests, fixes what review finds and delivers/s);
    expect(step(3)).toMatch(/premise no longer holds.*scope must change.*other tickets are affected.*check the grounds.*within your authorization.*new authorization, the user decides/s);
    expect(step(4)).toMatch(/evidence against the acceptance criteria.*original source.*failing condition back to the same worker session.*delivers again.*acceptance criteria it affects.*authorization rules/s);
  });

  // session-workspace::REQ-002/AC-02, session-workspace::REQ-002/AC-04, claude-session-pool::REQ-006/AC-01
  it("offers a dispatcher session the desktop app started assign in place of adopt", async () => {
    const { toolNames } = await connect({ dispatcher: true, app: "atlas.d1" });

    expect(await toolNames()).toEqual(["assign", "board", "clear", "close", "compact", "compact_self", "gate_answer", "gate_put", "init", "open", "recycle", "release", "restore", "status", "task_create", "task_status", "task_update"]);
  });

  // claude-session-pool::REQ-010/AC-04
  it("tells a dispatcher session the desktop app started its workers' session names and to name their work with assign", async () => {
    const app = (await connect({ dispatcher: true, app: "atlas.d1" })).instructions!;
    const terminal = (await connect({ dispatcher: true })).instructions!;

    expect(app).toContain('the worker of slot <slot> answers to the session name "atlas.d1.<slot>"');
    expect(app).toMatch(/Name the work you give a worker with assign before you send the worker that work\./);
    expect(terminal).not.toMatch(/assign|session name/);
  });

  // session-workspace::REQ-002/AC-04
  it("assign passes the slot's name and the task name", async () => {
    const { call, home, directory } = await connect({ dispatcher: true, app: "atlas.d1" });
    await call("open", { name: "w1" });

    const result = await call("assign", { name: "w1", task: "修复登录" });

    expect(result.isError).toBe(false);
    const roster = JSON.parse(readFileSync(new RosterStore(join(home, "rosters"), directory, "atlas.d1").path, "utf8")) as { slots: { task?: string }[] };
    expect(roster.slots.map((slot) => slot.task)).toEqual(["修复登录"]);
  });

  // claude-session-pool::US-005/AC-06. Claude Code takes the mod's placement of a tool only where it differs from the one
  // it gives the tool from the server's declaration (2.1.327); the live check of the requests is in claude-session-pool.live.test.ts.
  it.each([
    { kind: "the start-up command", app: undefined },
    { kind: "the desktop app", app: "atlas.d1" },
  ])("has the mod bring every pool tool it offers a dispatcher session $kind started into the model's requests, and leaves compact_self as Claude Code places it", async ({ app }) => {
    const { tools } = await connect({ dispatcher: true, app });
    const { describeTool } = await modSetup();

    const placements = [];
    for (const tool of await tools()) {
      // The plugin's entry for the server sets alwaysLoad, so Claude Code defers a tool only where the tool itself says so.
      const declaredDeferred = tool._meta?.["anthropic/alwaysLoad"] === false;
      const answer = await describeTool(`mcp__plugin_cc-session-pool_pool__${tool.name}`, declaredDeferred);
      placements.push({ name: tool.name, declaredDeferred, isDeferred: answer.isDeferred, breakPromptCache: answer.breakPromptCache === true });
    }

    expect(placements.length).toBe(17);
    expect(placements).toEqual(
      placements.map(({ name }) =>
        name === "compact_self"
          ? { name, declaredDeferred: false, isDeferred: false, breakPromptCache: false }
          : { name, declaredDeferred: true, isDeferred: false, breakPromptCache: true },
      ),
    );
  });

  // task-board::REQ-004/AC-01, task-board::REQ-005, task-board::REQ-001
  it("runs the task board tools on the pool's board: a task_create is listed by board, and a refusal is an error that states its reason", async () => {
    const { call, home } = await connect({ dispatcher: true });

    const created = await call("task_create", { title: "First", tier: "core" });
    const refused = await call("task_create", { title: "Second", dependsOn: [9] });
    const listed = await call("board");

    expect(created).toEqual({ isError: false, text: "Task #1 was added, ready." });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("#9 is not on the board");
    expect(listed.isError).toBe(false);
    expect(listed.text).toBe("#1 First\n  status: ready\n  tier: core");
    expect(readdirSync(join(home, "rosters", "pool-boards")).filter((file) => file.endsWith(".sqlite"))).toHaveLength(1);
  });

  // task-board::US-001/AC-03, task-board::US-004/AC-01 to AC-03
  it("passes task_update's and task_status's arguments to their own operations", async () => {
    const { call } = await connect({ dispatcher: true });
    await call("task_create", { title: "base", description: "foundation" });
    await call("task_create", { title: "next", tier: "light" });

    const updated = await call("task_update", { task: 2, title: "renamed", description: "why", tier: "core", dependsOn: [1] });
    const completed = await call("task_status", { task: 1, status: "completed" });
    const refused = await call("task_status", { task: 2, status: "gated" });
    const listed = await call("board");

    expect(updated).toEqual({ isError: false, text: "Task #2 was changed, pending." });
    expect(completed).toEqual({ isError: false, text: "Task #1 is now completed. #2 is ready." });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("use completed, failed or ready");
    expect(listed.text).toBe("#1 base\n  status: completed\n  description: foundation\n\n#2 renamed\n  status: ready\n  tier: core\n  depends on: #1\n  description: why");
  });

  it("lists a task's earlier decision beside its next unanswered question", async () => {
    const { call } = await connect();
    await call("task_create", { title: "Other" });
    await call("task_create", { title: "Target" });
    expect((await call("gate_put", { task: 1, question: "Other decision?" })).isError).toBe(false);
    expect((await call("gate_put", { task: 2, question: " Colour?\n", options: ["red", " green  "] })).isError).toBe(false);
    expect((await call("gate_answer", { task: 2, answer: "\tgreen " })).isError).toBe(false);
    expect((await call("gate_put", { task: 2, question: "Why?" })).isError).toBe(false);
    expect((await call("board")).text).toBe([
      "#1 Other", "  status: gated", '  gate: "Other decision?"', "    answer: (unanswered)", "",
      "#2 Target", "  status: gated", '  gate: "Colour?"', '    options: ["red","green"]', '    answer: "green"',
      '  gate: "Why?"', "    answer: (unanswered)",
    ].join("\n"));
  });

  it("keeps the board of a dispatcher session the desktop app started apart, under group-boards", async () => {
    const { call, home } = await connect({ dispatcher: true, app: "atlas.d1" });

    await call("task_create", { title: "First" });

    expect(readdirSync(join(home, "rosters", "group-boards")).filter((file) => file.endsWith(".sqlite"))).toHaveLength(1);
  });

  it("offers any other session compact_self alone, and answers a call to a pool tool with an error", async () => {
    const { mac, call, directory, toolNames, instructions } = await connect({ dispatcher: false });
    mac.addSession({ name: "w1", cwd: directory });

    const names = await toolNames();
    const status = await call("status");
    const cleared = await call("clear", { name: "w1" });
    const closed = await call("close", { name: "w1", force: true });
    const restored = await call("restore", { names: ["w1"] });

    expect(names).toEqual(["compact_self"]);
    // claude-session-pool::REQ-008/AC-05
    expect(instructions).toMatch(/^Offers one tool, compact_self/);
    expect(instructions).not.toMatch(/Define the goal|Dispatch the implementation|Handle exceptions|Accept the result/);
    expect(status.isError).toBe(true);
    expect(status.text).toContain("Tool status not found");
    expect(cleared.isError).toBe(true);
    expect(cleared.text).toContain("Tool clear not found");
    expect(closed.isError).toBe(true);
    expect(restored).toEqual({ isError: true, text: expect.stringContaining("Tool restore not found") as unknown });
    expect([mac.typed, mac.terminated, mac.launches]).toEqual([[], [], []]);
  });

  it.each([{ dispatcher: true }, { dispatcher: false }])("compact_self compacts the attached session (dispatcher: $dispatcher)", async ({ dispatcher }) => {
    const { mac, call, attached } = await connect({ dispatcher });

    const result = await call("compact_self");

    expect(result.isError).toBe(false);
    expect(result.text).toContain("is queued");
    expect(mac.typed.map(({ windowId, command }) => ({ windowId, command }))).toEqual([{ windowId: mac.windowOf(attached).id, command: "/compact" }]);
  });

  it("init opens every name in the list it is given", async () => {
    const { mac, call } = await connect();

    const result = await call("init", { names: ["w1", "w2"], model: "sonnet", effort: "high", permissionMode: "plan" });

    expect(result.isError).toBe(false);
    expect([mac.session("w1").model, mac.session("w2").model]).toEqual(["sonnet", "sonnet"]);
    expect([mac.session("w1").effort, mac.session("w2").effort]).toEqual(["high", "high"]);
    expect([mac.session("w1").permissionMode, mac.session("w2").permissionMode]).toEqual(["plan", "plan"]);
  });

  it("open passes the name, the model, the effort and the permission mode", async () => {
    const { mac, call } = await connect();

    const result = await call("open", { name: "w1", model: "sonnet", effort: "high", permissionMode: "plan" });

    expect(result.isError).toBe(false);
    expect([mac.session("w1").model, mac.session("w1").effort, mac.session("w1").permissionMode]).toEqual(["sonnet", "high", "plan"]);
  });

  it("restore passes the names, the model, the effort and the permission mode", async () => {
    const { mac, call, directory, home } = await connect();
    await call("init", { names: ["w1", "w2"] });
    const slots = ["w1", "w2"].map((name) => ({ name, sessionId: mac.session(name).sessionId!, state: "idle", seenAt: "2026-11-22T02:59:00.000Z", worked: true }));
    for (const { name, sessionId } of slots) {
      mac.appendTurnRecord(sessionId);
      mac.endSession(mac.session(name).pid!);
    }
    writeLookRecord(join(home, "rosters"), directory, { version: 1, directory, slots });

    const result = await call("restore", { names: ["w2", "w1"], model: "sonnet", effort: "high", permissionMode: "plan" });

    expect(result.isError).toBe(false);
    expect(mac.launches.slice(2).map(({ argv }) => argv)).toEqual(
      [slots[1]!, slots[0]!].map(({ name, sessionId }) => ["claude", "-n", name, "--resume", sessionId, "--model", "sonnet", "--permission-mode", "plan", "--effort", "high"]),
    );
  });

  it("adopt and status act on the named session", async () => {
    const { mac, call, directory } = await connect();
    const session = mac.addSession({ name: "w1", cwd: directory });
    mac.addSession({ name: "w2", cwd: directory });

    const adopted = await call("adopt", { name: "w1" });
    const status = await call("status");

    expect(adopted.isError).toBe(false);
    expect(status).toEqual({ isError: false, text: `w1: idle, session ${session.sessionId}` });
  });

  it("clear resets the named slot", async () => {
    const { mac, call } = await connect();
    await call("init", { names: ["w1", "w2"] });
    const before = [mac.session("w1").sessionId, mac.session("w2").sessionId];

    const result = await call("clear", { name: "w2" });

    expect(result.isError).toBe(false);
    expect(mac.session("w1").sessionId).toBe(before[0]);
    expect(mac.session("w2").sessionId).not.toBe(before[1]);
  });

  it("compact passes the time limit", async () => {
    const { mac, call } = await connect();
    await call("open", { name: "w1" });
    mac.appendTurnRecord(mac.session("w1").sessionId!);
    mac.compactEffect = "busy-forever";
    const start = mac.now;

    const result = await call("compact", { name: "w1", timeoutMinutes: 5 });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^unconfirmed: /);
    expect(mac.now - start).toBe(300_000);
  });

  it("close passes force", async () => {
    const { mac, call } = await connect();
    await call("open", { name: "w1" });
    const session = mac.session("w1");
    session.status = "busy";

    const result = await call("close", { name: "w1", force: true });

    expect(result.isError).toBe(false);
    expect(mac.terminated).toEqual([session.pid]);
  });

  it("recycle passes force, the model, the effort and the permission mode", async () => {
    const { mac, call } = await connect();
    await call("open", { name: "w1" });
    const old = mac.session("w1");
    old.status = "busy";

    const result = await call("recycle", { name: "w1", force: true, model: "sonnet", effort: "high", permissionMode: "plan" });

    expect(result.isError).toBe(false);
    expect(mac.terminated).toEqual([old.pid]);
    expect([mac.session("w1").model, mac.session("w1").effort, mac.session("w1").permissionMode]).toEqual(["sonnet", "high", "plan"]);
  });

  it("release removes the named slot and no other", async () => {
    const { mac, call } = await connect();
    await call("init", { names: ["w1", "w2"] });

    const result = await call("release", { name: "w1" });

    expect(result.isError).toBe(false);
    expect(await call("status")).toEqual({ isError: false, text: `w2: idle, session ${mac.session("w2").sessionId}` });
  });

  it("returns a refusal as a tool error whose text gives the reason", async () => {
    const { call } = await connect();

    const result = await call("clear", { name: "stranger" });

    expect(result).toEqual({ isError: true, text: '"stranger" is not a slot in this pool\'s roster; nothing was done.' });
  });
});
