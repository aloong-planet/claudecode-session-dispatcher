/**
 * The tools as an MCP client sees them: the real server object over an in-memory channel, on a pool and a
 * self-compaction that run on `FakeMac`. Each case proves which tools a session is offered, that a tool's arguments
 * reach the operation and that its outcome comes back; the rules themselves are covered in
 * `claude-session-pool.test.ts` and `claude-session-pool-compact-self.test.ts`.
 */
import { chmodSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer as createSocketServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { boardPath } from "../src/board.ts";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { Pool } from "../src/pool.ts";
import { RosterStore } from "../src/roster.ts";
import { modSetup } from "./support/mod-engine.ts";
import { writeLookRecord } from "./support/look-record.ts";
import { appVariables, callText, standIns, startedByStartupCommand, withServer } from "./support/plugin-processes.ts";
import { connect } from "./support/mcp-client.ts";
import { modelTurn } from "./support/sessions.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";
import { DEFINITIONS } from "./support/tool-definitions.ts";

afterEach(cleanUpTemporaryDirectories);


describe("the MCP server", () => {
  // task-board::REQ-004/AC-01
  it("offers a dispatcher session the ten pool tools, the task board tools for tasks and decision gates, and compact_self", async () => {
    const { toolNames, instructions } = await connect({ dispatcher: true });
    expect(instructions).toContain("mcp__plugin_cc-session-pool_pool__status");
    expect(instructions).toMatch(/report that pool status is unavailable/i);
    expect(instructions).toMatch(/keep the run's tasks on the board.*task_dispatch.*pass its returned text.*message.*merged under the authorization rules.*accept it with task_status.*gate only with the owner's decision or under the owner's authorization/is);

    expect(await toolNames()).toEqual(["adopt", "board", "clear", "close", "compact", "compact_self", "gate_answer", "gate_put", "init", "open", "recycle", "release", "restore", "status", "task_create", "task_dispatch", "task_status", "task_update"]);
  });

  // docs/specs/claude-session-pool.md, "Tools", and docs/specs/task-board.md, "Tools"
  it("names for each tool of a dispatcher session its arguments and those it requires, and says what the tool does", async () => {
    const tools = await (await connect({ dispatcher: true })).tools();

    expect(Object.fromEntries(tools.map(({ name, inputSchema }) => [name, [Object.keys(inputSchema.properties ?? {}).sort(), [...(inputSchema.required ?? [])].sort()]]))).toEqual(DEFINITIONS);
    expect(tools.filter(({ description }) => !description?.trim())).toEqual([]);
  });

  // task-conversation::US-003/AC-01, task-conversation::US-003/AC-02
  it("says of restore which conversation it brings back, and when it ends a session for that", async () => {
    const restore = (await (await connect({ dispatcher: true })).tools()).find(({ name }) => name === "restore")!;
    const force = (restore.inputSchema.properties as Record<string, { description?: string }>).force;

    expect(restore.description).toMatch(/the conversation of the task the slot holds or, when it holds none, the one the pool's look record names/);
    expect(restore.description).toMatch(/With names, also ends the session of a live slot that has gone to another conversation than its task's/);
    expect(force?.description).toMatch(/turn/);
  });

  // task-board::REQ-004/AC-03, task-board::REQ-004/AC-04; docs/specs/claude-session-pool.md, "claude-session-pool::US-003"
  it("tells a dispatcher session that a dispatch gives its task a conversation of its own, and what follows for clearing, sending, correcting and choosing a worker", async () => {
    for (const app of [undefined, "atlas.d1"]) {
      const { instructions, tools } = await connect({ dispatcher: true, app });
      const described = Object.fromEntries((await tools()).map(({ name, description }) => [name, description]));

      expect(instructions).toMatch(/A dispatch gives the task a conversation of its own, so clear no worker between two tasks, and send a worker what a task needs after the task's dispatch, not before it\./);
      expect(instructions).toMatch(/dispatch it again to the worker that reported it: it goes on in the conversation that reported it, unless task_status has set the task since\./);
      expect(instructions).toMatch(/can take another before that task is settled, but choose a worker that holds no task over such a one: what that one left running for the acceptance ends with its next task\./);
      expect(described.task_dispatch).toMatch(/in a conversation of the task's own: a new one or, .* the one that reported it\. .*ends the session, .*refuses while a turn or a compaction runs there\. .*sends the worker nothing\.$/);
      expect(described.clear).toMatch(/for work that is no task of the task board/);
    }
  });

  // claude-session-pool::REQ-008/AC-01 to AC-04.
  it("tells a dispatcher session its part in a run, step by step, before anything else", async () => {
    const { instructions } = await connect({ dispatcher: true });

    expect(instructions).toMatch(/^You are the dispatcher session\. .*1\. Define the goal\. .*2\. Dispatch the implementation\. .*3\. Handle exceptions\. .*4\. Accept the result\. .*For pool status, call only/s);
    const step = (n: number) => instructions!.split(/ (?=\d\. [A-Z])/)[n]!;
    expect(step(1)).toMatch(/goal, scope and acceptance criteria.*use them as they are.*would change what is delivered.*authorization.*confirm with the user/s);
    expect(step(2)).toMatch(/to one worker session, even when there is only one ticket.*scope and the acceptance criteria.*implements, tests, fixes what review finds and delivers/s);
    expect(step(3)).toMatch(/premise no longer holds.*scope must change.*other tickets are affected.*check the grounds.*within your authorization.*new authorization, the user decides/s);
    expect(step(4)).toMatch(/evidence against the acceptance criteria.*original source.*dispatch its task again to the worker that reported it, then send that worker the exact failing condition.*delivers again.*acceptance criteria it affects.*authorization rules/s);
  });

  // session-workspace::REQ-002/AC-02, session-workspace::REQ-002/AC-04, claude-session-pool::REQ-006/AC-01
  it("offers a dispatcher session the desktop app started assign in place of adopt", async () => {
    const { toolNames } = await connect({ dispatcher: true, app: "atlas.d1" });

    expect(await toolNames()).toEqual(["assign", "board", "clear", "close", "compact", "compact_self", "gate_answer", "gate_put", "init", "open", "recycle", "release", "restore", "status", "task_create", "task_dispatch", "task_status", "task_update"]);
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

    expect(placements.length).toBe(18);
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

  // task-board::REQ-002/AC-01, task-board::REQ-007/AC-02
  describe.each(["clear", "close", "recycle", "release", "open", "init"] as const)("%s on a slot that holds a task", (operation) => {
    /**
     * A slot whose task it is on, or has `reported`; its session has ended for a tool that opens it. Without the plugin's
     * `hooks` in it, a clear is typed.
     */
    async function holdingSlot({ reported, hooks }: { reported: boolean; hooks: boolean }) {
      const made = await connect();
      const { call, mac, worker } = made;
      if (!hooks) mac.hooks = undefined;
      await call("open", { name: "a" });
      await call("task_create", { title: "Ship" });
      const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
      if (reported) expect((await (await worker(mac.session("a").pid!))(id, "succeeded", "Done")).error).toBe(false);
      if (operation === "open" || operation === "init") mac.endSession(mac.session("a").pid!);
      const act = () => call(operation, operation === "init" ? { names: ["a"] } : { name: "a" });
      return { ...made, act };
    }
    const DONE = /^#1 Ship\n {2}status: awaiting_acceptance\n {2}slot: a \(has reported it\)\n {2}latest report: succeeded from a at \S+: Done$/;

    // Each fails after its step; release has nothing after it.
    it.each(operation === "release" ? [false] : [false, true])("takes it off the slot after its step (later failure: %s)", async (lateFailure) => {
      for (const reported of [false, true]) {
        const { call, mac, home, directory, act } = await holdingSlot({ reported, hooks: true });
        if (reported) expect((await call("board")).text).toMatch(DONE);
        if (lateFailure) {
          if (operation === "clear") mac.modWatches = undefined;
          else if (operation === "recycle") mac.openFailure = "no window";
          else if (operation === "close") mac.closeFailure = "window refused";
          else mac.startupMs = undefined;
        }

        expect((await act()).isError).toBe(lateFailure);

        // Reported work keeps its status; work the slot was on can be dispatched again.
        expect((await call("board")).text).toMatch(reported ? /^#1 Ship\n {2}status: awaiting_acceptance\n {2}latest report: [^\n]+$/ : /^#1 Ship\n {2}status: ready$/);
        const slots = (await call("status")).text;
        expect(slots).toMatch(operation === "close" || operation === "release" ? /^The roster has no slots\.$/ : /^a: [^\n]*; holds no task$/);
        // docs/specs/task-board.md, "Board file"
        const db = new DatabaseSync(boardPath(join(home, "rosters"), directory), { readOnly: true });
        const record = { ...db.prepare("SELECT ended_by, left_at IS NOT NULL AS hasLeft FROM dispatches").get() };
        db.close();
        const action = operation === "open" || operation === "init" ? "recycle" : operation;
        expect(record).toEqual(reported ? { ended_by: "report", hasLeft: 1 } : { ended_by: action, hasLeft: 0 });
      }
    });

    it("leaves it on the slot when its step fails", async () => {
      for (const reported of [false, true]) {
        const { call, home, directory, mac, act } = await holdingSlot({ reported, hooks: false });
        const before = await call("board");
        mac.typingFailure = "could not type";
        mac.endsWhenAsked = false;
        mac.openFailure = "no window";
        const folder = dirname(new RosterStore(join(home, "rosters"), directory).path);
        if (operation === "release") chmodSync(folder, 0o500);
        try { expect((await act()).isError).toBe(true); }
        finally { if (operation === "release") chmodSync(folder, 0o700); }

        expect(await call("board")).toEqual(before);
        expect((await call("status")).text).toMatch(reported ? /^a: [^\n]*; has reported task #1$/ : /^a: [^\n]*; on task #1$/);
      }
    });
  });

  // docs/specs/task-board.md, "A pool tool acts on a slot that holds a task"
  it.each([["release", false], ["clear", false], ["close", false], ["recycle", false], ["open", false], ["clear", true]] as const)("%s refuses before acting on a slot that holds a task of a locked board, then retries (the task reported: %s)", { timeout: 12000 }, async (operation, reported) => {
    const { call, home, directory, mac, worker } = await connect();
    await call("open", { name: "a" });
    const original = mac.session("a");
    const roster = new RosterStore(join(home, "rosters"), directory);
    await call("task_create", { title: "Ship" });
    await call("task_create", { title: "Prerequisite" });
    await call("task_status", { task: 2, status: "completed" });
    await call("task_update", { task: 1, dependsOn: [2] });
    const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    if (reported) expect((await (await worker(original.pid!))(id, "succeeded", "Done")).error).toBe(false);
    await call("task_status", { task: 2, status: "ready" });
    if (operation === "open") mac.endSession(original.pid!);
    const before = roster.read();
    const db = new DatabaseSync(boardPath(join(home, "rosters"), directory));
    try {
      db.exec("BEGIN IMMEDIATE");
      const blocked = await call(operation, { name: "a" });
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain("locked");
    } finally { db.close(); }
    expect(roster.read()).toEqual(before);
    expect(mac.processes.isAlive(original.pid!)).toBe(operation !== "open");
    expect(mac.launches).toHaveLength(1);
    expect(mac.typed).toEqual([]);
    expect(mac.terminated).toEqual([]);
    expect(existsSync(join(home, "state", "clear-orders", `${original.sessionId!}.json`))).toBe(false);
    expect((await call("board")).text).toContain(reported ? "slot: a (has reported it)" : "slot: a (on it)");
    expect(await call(operation, { name: "a" })).toMatchObject({ isError: false });
    const after = (await call("board")).text;
    expect(after).toContain(`#1 Ship\n  status: ${reported ? "awaiting_acceptance" : "pending"}`);
    expect(after).not.toContain("slot: a");
  });

  it.each([true, false])("refuses an ambiguous pool lookup when a candidate roster is unreadable (app: %s)", async isApp => {
    const app = isApp ? "atlas.d1" : undefined;
    const slot = isApp ? "a" : "atlas.d1.a";
    const { call, mac, directory, home, worker } = await connect({ dispatcher: true, app });
    await call("open", { name: slot });
    await call("task_create", { title: "Ship" });
    const id = (await call("task_dispatch", { task: 1, slot })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const before = await call("board");
    const root = join(home, "rosters");
    const other = new RosterStore(root, directory, isApp ? undefined : "atlas.d1");
    other.write([]);
    writeFileSync(other.path, "{");
    const result = await (await worker(mac.session("atlas.d1.a").pid!))(id, "failed", "unfinished");
    expect(result.error).toBe(true);
    expect(result.text).toContain(other.path);
    expect(result.text).toContain("unchanged");
    expect(await call("board")).toEqual(before);
    expect(existsSync(join(boardPath(root, directory, app).replace(/\.sqlite$/, ".notices"), `${id}.json`))).toBe(false);
  });

  // task-board::REQ-002/AC-01: a tool that refuses has taken no step.
  it.each([["open", { name: "a" }], ["init", { names: ["a"] }]] as const)("%s of a slot whose worker runs is refused and leaves the worker its task", async (operation, args) => {
    const { call } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    await call("task_dispatch", { task: 1, slot: "a" });
    const before = await call("board");

    const refused = await call(operation, args);

    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('already answers to "a"');
    expect(await call("board")).toEqual(before);
    expect((await call("status")).text).toMatch(/^a: idle, [^\n]*; on task #1$/);
  });

  // claude-session-pool::US-005/AC-07
  it("status gives each slot's task and whether the slot is on it or has reported it, and in its place the reason once when the board cannot be used", async () => {
    const { call, mac, worker, home, directory } = await connect();
    await call("init", { names: ["a", "b", "c", "d"] });
    for (const slot of ["a", "b", "d"]) await call("task_create", { title: `Work of ${slot}` });
    await call("task_dispatch", { task: 1, slot: "a" });
    const id = (await call("task_dispatch", { task: 2, slot: "b" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    await (await worker(mac.session("b").pid!))(id, "failed", "Not finished");
    await call("task_dispatch", { task: 3, slot: "d" });
    mac.endSession(mac.session("d").pid!);
    const [a, b, c] = ["a", "b", "c"].map((name) => `${name}: idle, session ${mac.session(name).sessionId}`);

    expect(await call("status")).toEqual({ isError: false, text: [`${a}; on task #1`, `${b}; has reported task #2`, `${c}; holds no task`, "d: gone; on task #3"].join("\n") });

    const file = boardPath(join(home, "rosters"), directory);
    writeFileSync(file, "not a board");
    const unusable = await call("status");
    expect(unusable.isError).toBe(false);
    expect(unusable.text.split("\n").slice(0, 4)).toEqual([a, b, c, "d: gone"]);
    expect(unusable.text.split("\n").slice(4)).toEqual([expect.stringMatching(/^Which task each slot holds is not known: The task board .* cannot be used: /) as unknown]);
    expect(unusable.text).toContain(file);
  });

  // task-board::US-003/AC-01; docs/specs/task-board.md, "Board file" and "The session listing identifies the reporting slot's session but gives no valid session ID"
  it("records the conversation the listing gives the slot's session at the dispatch, and the one it gives at the report", async () => {
    const { call, mac, worker, home, directory } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    const session = mac.session("a");
    const dispatched = session.sessionId!;
    const recorded = () => {
      const db = new DatabaseSync(boardPath(join(home, "rosters"), directory), { readOnly: true });
      try {
        return db.prepare("SELECT dispatches.session_id AS dispatched, reports.session_id AS reported FROM dispatches LEFT JOIN reports ON dispatch = id ORDER BY dispatches.rowid").all().map((row) => ({ ...row })).at(-1);
      } finally {
        db.close();
      }
    };
    const dispatch = async () => {
      const sent = await call("task_dispatch", { task: 1, slot: "a" });
      expect(sent.isError).toBe(false);
      return sent.text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    };
    const report = async (id: string) => expect((await (await worker(session.pid!))(id, "failed", "Not finished")).error).toBe(false);

    const first = await dispatch();
    expect(recorded()).toEqual({ dispatched, reported: null });
    // The owner types /clear into the worker's session, which then runs another conversation.
    session.sessionId = "00000000-0000-4000-8000-0000000000aa";
    await report(first);
    expect(recorded()).toEqual({ dispatched, reported: session.sessionId });

    // Sent back, it goes on where it was reported. Then the listing gives the session no ID in the form of one.
    const second = await dispatch();
    expect(recorded()).toEqual({ dispatched: "00000000-0000-4000-8000-0000000000aa", reported: null });
    session.sessionId = "not-a-uuid";
    await report(second);
    expect(recorded()).toEqual({ dispatched: "00000000-0000-4000-8000-0000000000aa", reported: null });

    // task-conversation::US-002/AC-03: sent back without a record of where it was reported, it goes on in the slot's session.
    const third = await dispatch();
    expect(recorded()).toEqual({ dispatched: null, reported: null });
    session.sessionId = dispatched;
    await report(third);
    expect(recorded()).toEqual({ dispatched: null, reported: dispatched });
  });

  it("runs another dispatcher write after a live close without blocking its event loop on its own lock", { timeout: 12000 }, async () => {
    const { call, mac } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Closing" });
    await call("task_dispatch", { task: 1, slot: "a" });
    let notify!: () => void;
    const terminating = new Promise<void>(resolve => { notify = resolve; });
    const terminate = mac.processes.terminate.bind(mac.processes);
    mac.processes.terminate = pid => { terminate(pid); notify(); };
    const closing = call("close", { name: "a" });
    await terminating;
    const creating = call("task_create", { title: "Next" });
    expect((await closing).isError).toBe(false);
    expect(await creating).toEqual({ isError: false, text: "Task #2 was added, ready." });
  });

  it("refuses a dispatch queued while closing its slot", async () => {
    const { pool, call, mac } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Closing" });
    await call("task_dispatch", { task: 1, slot: "a" });
    await call("task_create", { title: "Next" });
    const terminate = mac.processes.terminate.bind(mac.processes);
    let dispatch!: ReturnType<Pool["dispatch"]>;
    mac.processes.terminate = pid => {
      terminate(pid);
      dispatch = pool!.dispatch({ task: 2, slot: "a" });
    };
    expect((await call("close", { name: "a" })).isError).toBe(false);
    expect((await dispatch).ok).toBe(false);
    expect((await call("board")).text).toContain("#2 Next\n  status: ready");
  });

  // task-conversation::REQ-004/AC-04: the dispatch would name the conversation that is about to go.
  it("refuses a dispatch from the same server between the clear's board check and its typed step", async () => {
    const { call, mac } = await connect();
    mac.hooks = undefined;
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    const type = mac.terminal.typeCommand.bind(mac.terminal);
    let dispatch!: ReturnType<typeof call>;
    mac.terminal.typeCommand = async (...args) => {
      dispatch = call("task_dispatch", { task: 1, slot: "a" });
      // Both tool calls share the MCP transport: a read behind the dispatch can proceed while the write waits.
      expect((await call("board")).text).toBe("#1 Ship\n  status: ready");
      await type(...args);
    };
    expect((await call("clear", { name: "a" })).isError).toBe(false);
    expect(await dispatch).toEqual({ isError: true, text: 'Another call is at work on the slot "a": it is clearing the slot\'s conversation. Task #1 was not dispatched, and nothing was changed on the board.' });
    expect((await call("board")).text).toBe("#1 Ship\n  status: ready");
  });

  // The slot holds no task in either case, so no lock of another writer stands in the way.
  it.each(["clear", "release", "close", "recycle", "open"].flatMap(operation =>
    ["absent", "unusable", "locked"].map(board => ({ operation, board }))))("does the $operation step with a board that is $board", async ({ operation, board }) => {
    const { call, directory, home, mac } = await connect();
    await call("open", { name: "a" });
    const original = mac.session("a");
    const id = original.sessionId;
    const root = join(home, "rosters");
    const file = boardPath(root, directory);
    if (board === "unusable" && operation === "recycle") {
      mac.openFailure = "replacement unavailable";
      mac.appendTurnRecord(id!);
      writeLookRecord(root, directory, { version: 1, directory, slots: [{ name: "a", sessionId: id!, state: "idle", worked: true, seenAt: "2026-12-01T00:00:00.000Z" }] });
    }
    if (board !== "absent") await call("task_create", { title: "Not held by a" });
    if (board === "unusable") writeFileSync(file, "not a board");
    if (operation === "open") mac.endSession(original.pid!);
    const lock = board === "locked" ? new DatabaseSync(file) : undefined;
    try {
      lock?.exec("BEGIN IMMEDIATE");
      const result = await call(operation, { name: "a" });
      expect(result.isError).toBe(board === "unusable");
      if (board === "unusable") {
        expect(result.text).toContain("dispatch on a could not be ended");
        if (operation === "recycle") expect(result.text).toContain("replacement unavailable");
        if (operation === "open") expect(result.text).toContain(`Opened "a": idle, session ${mac.session("a").sessionId}.`);
        expect(result.text).toContain(file);
      }
      if (operation === "release") expect(new RosterStore(root, directory).read()).toEqual([]);
      else if (operation === "clear") {
        expect(existsSync(join(home, "state", "clear-orders", `${id!}.json`))).toBe(false);
        expect(mac.session("a").sessionId).not.toBe(id);
      } else expect(mac.processes.isAlive(original.pid!)).toBe(false);
      if (operation === "open") expect(mac.launches).toHaveLength(2);
      if (operation === "recycle" && board === "unusable") {
        expect((await call("restore", { names: ["a"] })).text).toContain("is the one that recycle or a dispatch ended for it; nothing was opened");
      }
      if (board === "absent") expect(existsSync(file)).toBe(false);
    } finally { lock?.close(); }
  });

  it.each(["order", "typed", "close", "recycle", "release", "open"])("finishes the app slot operation %s when its board is unusable", async path => {
    const app = "atlas.d1";
    const { call, home, directory, mac } = await connect({ dispatcher: true, app });
    if (path === "typed") mac.hooks = undefined;
    await call("open", { name: "a" });
    await call("task_create", { title: "Work" });
    await call("task_dispatch", { task: 1, slot: "a" });
    const original = mac.session(`${app}.a`);
    const oldId = original.sessionId!;
    const root = join(home, "rosters");
    writeFileSync(boardPath(root, directory, app), "not a board");
    if (path === "open") mac.endSession(original.pid!);
    const clearing = path === "typed" || path === "order";
    const result = await call(clearing ? "clear" : path, { name: "a" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("dispatch on a could not be ended");
    const slots = new RosterStore(root, directory, app).read();
    if (clearing) {
      const newId = mac.session(`${app}.a`).sessionId!;
      expect(newId).not.toBe(oldId);
      expect(result.text).toContain(`session ${oldId} was replaced by session ${newId}`);
      expect(slots[0]?.task).toBeUndefined();
    } else if (path === "release") {
      expect(result.text).toContain("removed from the roster");
      expect(slots).toEqual([]);
      expect(mac.processes.isAlive(original.pid!)).toBe(true);
    } else if (path === "open") {
      expect(result.text).toContain(`Opened "a" as "${app}.a": idle, session ${mac.session(`${app}.a`).sessionId}.`);
      expect(slots).toMatchObject([{ name: "a", pid: mac.session(`${app}.a`).pid }]);
      expect(slots[0]?.task).toBeUndefined();
    } else {
      expect(mac.closedWindows).toHaveLength(1);
      expect(result.text).toContain("was closed");
      if (path === "recycle") {
        expect(mac.session(`${app}.a`).sessionId).not.toBe(oldId);
        expect(slots).toMatchObject([{ name: "a", pid: mac.session(`${app}.a`).pid }]);
        expect(slots[0]?.task).toBeUndefined();
      } else expect(slots).toEqual([]);
    }
  });

  it("returns the committed dispatch handoff when the app roster cannot record its task name", async () => {
    const app = "atlas.d1";
    const { call, worker, mac, directory, home } = await connect({ dispatcher: true, app });
    await call("open", { name: "a" });
    await call("task_create", { title: "Work" });
    const roster = new RosterStore(join(home, "rosters"), directory, app);
    const folder = dirname(roster.path);
    chmodSync(folder, 0o500);
    try {
      const result = await call("task_dispatch", { task: 1, slot: "a" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("The dispatch stands");
      const id = result.text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
      expect(result.text).toContain(`#1 Work. End the task with task_report naming dispatch ${id}`);
      expect(roster.read()[0]?.task).toBeUndefined();
      expect((await call("board")).text).toContain("status: dispatched\n  slot: a");
      expect((await (await worker(mac.session(`${app}.a`).pid!))(id, "succeeded", "done")).error).toBe(false);
    } finally { chmodSync(folder, 0o700); }
  });

  it.each(["absent", "duplicate PID", "unnamed", "duplicate name", "two rosters"])("refuses a report with ambiguous or missing slot identity: %s", async condition => {
    const app = "atlas.d1";
    const { call, worker, mac, home, directory } = await connect({ dispatcher: true, app });
    await call("open", { name: "a" });
    await call("task_create", { title: "Work" });
    const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const session = mac.session(`${app}.a`);
    const report = await worker(session.pid!);
    const root = join(home, "rosters");
    const before = await call("board");
    if (condition === "absent") mac.endSession(session.pid!);
    else if (condition === "unnamed") delete session.name;
    else if (condition === "two rosters") new RosterStore(root, directory).write([{ name: `${app}.a`, origin: "adopted" }]);
    else mac.addSession({ name: `${app}.a`, cwd: directory, ...(condition === "duplicate PID" ? { pid: session.pid } : {}) });
    expect((await report(id, "succeeded", "done")).error).toBe(true);
    expect(await call("board")).toEqual(before);
    expect(existsSync(join(boardPath(root, directory, app).replace(/\.sqlite$/, ".notices"), `${id}.json`))).toBe(false);
  });

  it("withdraws an unconfirmed clear order when its task board is unusable", async () => {
    const { call, directory, home, mac } = await connect();
    await call("open", { name: "a" });
    const id = mac.session("a").sessionId!;
    mac.modWatches = undefined;
    await call("task_create", { title: "Work" });
    writeFileSync(boardPath(join(home, "rosters"), directory), "not a board");
    const result = await call("clear", { name: "a" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("dispatch on a could not be ended");
    expect(result.text).toContain("after 30 seconds: not confirmed. The order was removed.");
    expect(existsSync(join(home, "state", "clear-orders", `${id}.json`))).toBe(false);
    expect(mac.session("a").sessionId).toBe(id);
  });

  it("lets the restored session settle an adopted slot's dispatch even when its notice cannot be written", async () => {
    const { call, mac, worker, home, directory } = await connect();
    const initial = mac.addSession({ cwd: directory, name: "a" });
    expect((await call("adopt", { name: "a" })).isError).toBe(false);
    await call("task_create", { title: "Resume" });
    const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    mac.appendTurnRecord(initial.sessionId!, modelTurn(initial.sessionId!));
    mac.endSession(initial.pid!);
    writeLookRecord(join(home, "rosters"), directory, { version: 1, directory, slots: [{ name: "a", sessionId: initial.sessionId!, state: "idle", worked: true, seenAt: "2026-12-01T00:00:00.000Z" }] });
    expect((await call("board")).text).toContain("slot: a");
    expect((await call("restore", { names: ["a"] })).isError).toBe(false);
    const resumed = mac.session("a");
    expect(resumed.sessionId).toBe(initial.sessionId);
    const parent = join(home, "rosters", "pool-boards");
    const key = readdirSync(parent).find(file => file.endsWith(".sqlite"))!.replace(/\.sqlite$/, "");
    writeFileSync(join(parent, `${key}.notices`), "not a directory");
    expect(await (await worker(resumed.pid!))(id, "succeeded", "ready to merge")).toMatchObject({ error: false, text: expect.stringContaining("dispatcher session will not be told") as unknown });
    expect((await call("board")).text).toContain("status: awaiting_acceptance");
  });

  it.each([
    ["task_status", { status: "completed" }, { status: "dispatched" }],
    ["task_dispatch", { slot: "a" }, { slot: "unknown" }],
    ["gate_put", { question: "Accept?" }, { question: " " }],
  ] as const)("%s removes only the changed task's notices and leaves no notice of its own", async (tool, args, refused) => {
    const { mac, home, directory, call, worker } = await connect();
    const notices = boardPath(join(home, "rosters"), directory).replace(/\.sqlite$/, ".notices");
    await call("open", { name: "a" });
    const ids: string[] = [];
    for (const task of [1, 2]) {
      await call("task_create", { title: `Work ${task}` });
      const sent = await call("task_dispatch", { task, slot: "a" });
      const id = sent.text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
      const { pid, sessionId } = mac.session("a");
      mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
      expect((await (await worker(pid!))(id, "succeeded", "Done")).error).toBe(false);
      ids.push(`${id}.json`);
    }
    await call("task_create", { title: "Dependent", dependsOn: [1] });
    expect((await call(tool, { task: 1, ...refused })).isError).toBe(true);
    expect(readdirSync(notices).sort()).toEqual([...ids].sort());

    const changed = await call(tool, { task: 1, ...args });
    expect(changed.isError).toBe(false);
    if (tool === "task_status") expect(changed.text).toContain("#3 is ready");
    expect(readdirSync(notices)).toEqual([ids[1]]);
  });

  it.each(["task_status", "gate_put", "task_dispatch", "dispatch with unwritable roster"])("returns the committed result and retries failed notice removal: %s", async operation => {
    const app = "atlas.d1";
    const { call, worker, mac, directory, home } = await connect({ dispatcher: true, app });
    await call("open", { name: "a" });
    await call("task_create", { title: "Work" });
    const original = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const report = await worker(mac.session(`${app}.a`).pid!);
    expect((await report(original, "succeeded", "Done")).error).toBe(false);
    await call("task_update", { task: 1, title: "Revised" });
    const root = join(home, "rosters");
    const roster = new RosterStore(root, directory, app);
    const notices = boardPath(root, directory, app).replace(/\.sqlite$/, ".notices");
    const rosterFails = operation === "dispatch with unwritable roster";
    chmodSync(notices, 0o500);
    if (rosterFails) chmodSync(dirname(roster.path), 0o500);
    try {
      const answer = operation === "gate_put" ? await call(operation, { task: 1, question: "Ship?" }) : operation === "task_status" ? await call(operation, { task: 1, status: "completed" }) : await call("task_dispatch", { task: 1, slot: "a" });
      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/earlier notices could not be removed.*permission denied/is);
      expect(answer.text).toContain("may still be reported");
      if (operation === "gate_put") expect(answer.text).toContain("Task #1 is now gated.");
      else if (operation === "task_status") expect(answer.text).toContain("Task #1 is now completed.");
      else {
        const id = answer.text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
        expect(answer.text).toContain(`#1 Revised. End the task with task_report naming dispatch ${id}`);
        expect(roster.read()[0]?.task).toBe(rosterFails ? "#1 Work" : "#1 Revised");
        if (rosterFails) expect(answer.text).toContain("task name could not be recorded");
      }
    } finally {
      chmodSync(notices, 0o700);
      if (rosterFails) chmodSync(dirname(roster.path), 0o700);
    }
    if (operation === "gate_put") await call("gate_answer", { task: 1, answer: "Yes" });
    expect((await call("task_status", { task: 1, status: "ready" })).isError).toBe(false);
    expect(readdirSync(notices)).toEqual([]);
  });

  it.each([undefined, "not-a-uuid"])("settles work and writes a notice with an explicit null when the listed ID is %s", async listedId => {
    const { mac, home, call, worker } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    const dispatch = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const session = mac.session("a");
    // SessionStart has already recorded an ID for this process. The notice must not borrow it.
    session.sessionId = listedId;
    expect(await (await worker(session.pid!))(dispatch, "succeeded", "finished")).toEqual({ error: false, text: "Task #1: report accepted (succeeded)." });
    expect((await call("board")).text).toContain("status: awaiting_acceptance");
    const parent = join(home, "rosters", "pool-boards");
    const notices = readdirSync(parent).find(file => file.endsWith(".notices"))!;
    expect(JSON.parse(readFileSync(join(parent, notices, `${dispatch}.json`), "utf8"))).toHaveProperty("sessionId", null);
  });

  it.each([undefined, "atlas.d1"])('accepts reports only from the dispatched slot, including after redispatch (dispatcher %s)', async (app) => {
    const { call, worker, mac, home, directory } = await connect({ dispatcher: true, app });
    await call("task_create", { title: "Ship" });
    expect(await call("task_dispatch", { task: 1, slot: "a" })).toMatchObject({ isError: true, text: expect.stringContaining("not a slot") as unknown });
    for (const name of ["a", "b"]) expect((await call("open", { name })).isError).toBe(false);
    const entries = await mac.lister.list();
    const entry = (slot: string) => entries.find(e => e.name === (app ? `${app}.${slot}` : slot))!;
    const report = await worker(entry("a").pid!);
    const other = await worker(entry("b").pid!);
    for (const outcome of ["succeeded", "failed", "succeeded"]) {
      const sent = await call("task_dispatch", { task: 1, slot: "a" });
      expect(sent.isError).toBe(false);
      expect(mac.typed).toEqual([]);
      const id = sent.text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
      if (app) expect(new RosterStore(join(home, "rosters"), directory, app).read().find(s => s.name === "a")?.task).toBe("#1 Ship");
      const before = await call("board");
      for (const [result, reason] of [
        [await other(id, outcome, "wrong worker"), /does not hold/],
        [await report("missing", outcome, "wrong id"), /unknown dispatch/i],
        [await report(id, "done", "finished"), /outcome/],
        [await report(id, outcome, " "), /nonempty/],
        [await report(id, outcome, "a\ud800b"), /well-formed Unicode/],
        [await report(id, outcome, "x".repeat(2001)), /2,000/],
      ] as const) { expect(result.error).toBe(true); expect(result.text).toMatch(reason); }
      expect(await call("board")).toEqual(before);
      const stateRoot = join(home, "rosters");
      expect(existsSync(join(boardPath(stateRoot, directory, app).replace(/\.sqlite$/, ".notices"), `${id}.json`))).toBe(false);
      const summary = "🚀".repeat(2000);
      expect((await report(id, outcome, summary)).error).toBe(false);
      expect((await report(id, outcome, "duplicate")).text).toMatch(/has ended/);
      const listed = (await call("board")).text;
      expect(listed).toContain(`status: ${outcome === "succeeded" ? "awaiting_acceptance" : "failed"}`);
      expect(listed).toContain(`latest report: ${outcome} from a at `);
      expect(listed).toContain(summary);
      const parent = join(home, "rosters", app ? "group-boards" : "pool-boards");
      const notices = readdirSync(parent).find(file => file.endsWith(".notices"))!;
      expect(JSON.parse(readFileSync(join(parent, notices, `${id}.json`), "utf8"))).toEqual({ version: 1, task: 1, title: "Ship", slot: "a", sessionId: entry("a").sessionId, outcome, summary, reportedAt: expect.stringMatching(/Z$/) as unknown });
    }
  });

  it("refuses a gate during dispatch, accepts one after a successful report, and blocks dispatch until answered", async () => {
    const { call, mac, worker } = await connect();
    await call("open", { name: "a" });
    await call("task_create", { title: "Review" });
    const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const before = await call("board");
    const put = () => call("gate_put", { task: 1, question: "Accept?" });
    const refused = await put();
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("dispatched");
    expect(await call("board")).toEqual(before);
    expect((await (await worker(mac.session("a").pid!))(id, "succeeded", "Delivered")).error).toBe(false);
    expect((await put()).isError).toBe(false);
    const gated = await call("board");
    expect(gated.text).toContain("status: gated");
    const blocked = await call("task_dispatch", { task: 1, slot: "a" });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toContain("unanswered gate");
    expect(await call("board")).toEqual(gated);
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

  it("offers any other session compact_self and task_report, and answers a call to a pool tool with an error", async () => {
    const { mac, call, directory, toolNames, tools, instructions } = await connect({ dispatcher: false });
    expect((await tools()).find(tool => tool.name === "task_report")?.description).toMatch(/failed only when you could not finish.*finished work whose checks found problems as succeeded.*problems in the summary/is);
    expect((await call("task_report", { dispatch: "123456789abc", outcome: "failed", summary: "not mine" })).isError).toBe(true);
    mac.addSession({ name: "w1", cwd: directory });

    const names = await toolNames();
    const status = await call("status");
    const cleared = await call("clear", { name: "w1" });
    const closed = await call("close", { name: "w1", force: true });
    const restored = await call("restore", { names: ["w1"] });

    expect(names).toEqual(["compact_self", "task_report"]);
    // claude-session-pool::REQ-008/AC-05
    expect(instructions).toMatch(/^Offers task_report.*compact_self/);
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

  // task-conversation::US-003/AC-02, task-board::REQ-002/AC-02
  it("restore passes force, and the session it brings back to its task's conversation reports the task", async () => {
    const { mac, call, worker } = await connect();
    await call("open", { name: "w1" });
    await call("task_create", { title: "Ship" });
    const id = (await call("task_dispatch", { task: 1, slot: "w1" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    const left = mac.session("w1");
    const given = left.sessionId!;
    mac.appendTurnRecord(given, modelTurn(given));
    Object.assign(left, { sessionId: "00000000-0000-4000-8000-0000000000aa", status: "busy" });

    const refused = await call("restore", { names: ["w1"] });
    const forced = await call("restore", { names: ["w1"], force: true });

    expect(refused).toEqual({ isError: true, text: expect.stringContaining("Pass force to end that session anyway") as unknown });
    expect(forced.isError).toBe(false);
    const back = mac.session("w1");
    expect([mac.terminated, back.sessionId]).toEqual([[left.pid], given]);
    expect((await (await worker(back.pid!))(id, "succeeded", "ready to merge")).error).toBe(false);
    expect((await call("board")).text).toContain("status: awaiting_acceptance\n  slot: w1 (has reported it)");
  });

  it("adopt and status act on the named session", async () => {
    const { mac, call, directory } = await connect();
    const session = mac.addSession({ name: "w1", cwd: directory });
    mac.addSession({ name: "w2", cwd: directory });

    const adopted = await call("adopt", { name: "w1" });
    const status = await call("status");

    expect(adopted.isError).toBe(false);
    expect(status).toEqual({ isError: false, text: `w1: idle, session ${session.sessionId}; holds no task` });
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
    expect(await call("status")).toEqual({ isError: false, text: `w2: idle, session ${mac.session("w2").sessionId}; holds no task` });
  });

  it("returns a refusal as a tool error whose text gives the reason", async () => {
    const { call } = await connect();

    const result = await call("clear", { name: "stranger" });

    expect(result).toEqual({ isError: true, text: '"stranger" is not a slot in this pool\'s roster; nothing was done.' });
  });
});

/** A board socket of the test's own, as the desktop app listens on one: every line a connection sends, in order. */
async function listeningBoardSocket() {
  const path = join(temporaryDirectory(), "board.sock");
  const lines: string[] = [];
  const server = createSocketServer((connection) => {
    let text = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk: string) => { text += chunk; });
    connection.on("end", () => lines.push(...text.split("\n").filter(Boolean)));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { path, lines };
}

/** Waits until no connection to the socket has been pending for a moment: a server sends a board message without waiting for it. */
async function settled(lines: string[]): Promise<string[]> {
  let count = -1;
  while (count !== lines.length) {
    count = lines.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return lines;
}

describe("board messages", () => {
  // task-board::REQ-006/AC-01
  it("sends the app's board socket one message naming the board after each committed change, and none after a refused one", async () => {
    const socket = await listeningBoardSocket();
    const app = "atlas.d1";
    const { call, worker, mac, home, directory } = await connect({ dispatcher: true, app, boardSocket: socket.path });
    await call("open", { name: "a" });
    await call("open", { name: "b" });
    const changes: [string, Record<string, unknown>][] = [
      ["task_create", { title: "Ship" }],
      ["task_create", { title: "Follow" }],
      ["task_update", { task: 2, title: "Follow up" }],
      ["gate_put", { task: 1, question: "Now?" }],
      ["gate_answer", { task: 1, answer: "yes" }],
      ["task_status", { task: 2, status: "failed" }],
    ];
    for (const [tool, args] of changes) expect((await call(tool, args)).isError, tool).toBe(false);
    const first = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    expect((await (await worker(mac.session(`${app}.a`).pid!))(first, "succeeded", "done")).error).toBe(false);
    expect((await call("task_dispatch", { task: 2, slot: "b" })).isError).toBe(false);
    expect((await call("release", { name: "b" })).isError).toBe(false);
    expect((await call("task_status", { task: 9, status: "completed" })).isError).toBe(true);

    const key = basename(boardPath(join(home, "rosters"), directory, app), ".sqlite");
    expect(await settled(socket.lines)).toEqual(Array(10).fill(`{"version":1,"board":"${key}"}`));
  });

  // task-board::REQ-006/AC-01, task-board::REQ-007/AC-02
  it("sends one when a pool tool only takes a reported task off its slot, and none when the slot holds no task", async () => {
    const socket = await listeningBoardSocket();
    const app = "atlas.d1";
    const { call, worker, mac } = await connect({ dispatcher: true, app, boardSocket: socket.path });
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    const id = (await call("task_dispatch", { task: 1, slot: "a" })).text.match(/Dispatch ([a-f0-9]{12})/)![1]!;
    await (await worker(mac.session(`${app}.a`).pid!))(id, "succeeded", "done");
    const before = (await settled(socket.lines)).length;

    expect((await call("clear", { name: "a" })).isError).toBe(false);
    expect((await settled(socket.lines)).length).toBe(before + 1);
    expect((await call("clear", { name: "a" })).isError).toBe(false);
    expect((await settled(socket.lines)).length).toBe(before + 1);
  });

  // task-board::REQ-006/AC-01
  it("sends nothing for the board of a dispatcher session the start-up command started", async () => {
    const socket = await listeningBoardSocket();
    const { call } = await connect({ dispatcher: true, boardSocket: socket.path });
    await call("open", { name: "a" });
    await call("task_create", { title: "Ship" });
    await call("task_dispatch", { task: 1, slot: "a" });

    expect(await settled(socket.lines)).toEqual([]);
  });

  // task-board::REQ-006/AC-02. Gap: a socket that accepts no connection for more than 1 second is not driven; only one
  // that cannot be reached at all.
  it.each(["no socket path", "a socket path nothing listens on"])("with %s changes the board and returns what it returns with a listening socket", async (condition) => {
    const socket = await listeningBoardSocket();
    const run = async (boardSocket: string | undefined) => {
      const { call } = await connect({ dispatcher: true, app: "atlas.d1", boardSocket });
      await call("open", { name: "a" });
      return [await call("task_create", { title: "Ship" }), await call("task_dispatch", { task: 1, slot: "a" }), await call("board")]
        .map(({ isError, text }) => ({ isError, text: text.replace(/([a-f0-9]{4,8}-){4}[a-f0-9]{12}|[a-f0-9]{12}/g, "<id>") }));
    };
    const expected = await run(socket.path);

    const given = condition === "no socket path" ? undefined : join(temporaryDirectory(), "board.sock");
    expect(await run(given)).toEqual(expected);
    expect(expected[2]!.text).toBe("#1 Ship\n  status: dispatched\n  slot: a (on it)");
  });

  // task-board::REQ-006/AC-01: the server takes the socket's path from the variable the app gives its sessions. Gap: that
  // the server hands it to its `task_report` as well is not driven, which needs a worker's server whose session is the
  // slot of a live dispatch.
  it("is sent by the server the plugin starts for a dispatcher the app started, to the socket its environment names", { timeout: 20_000 }, async () => {
    const socket = await listeningBoardSocket();
    const home = temporaryDirectory();
    const project = realpathSync(temporaryDirectory());
    const { path } = standIns([]);
    const env = { PATH: path, HOME: home, ...startedByStartupCommand, ...appVariables("/usr/bin/false"), CLAUDE_SESSION_POOL_BOARD_SOCKET: socket.path };

    const created = await withServer({ cwd: project, env }, (client) => callText(client, "task_create", { title: "Ship" }));

    expect(created.isError).toBe(false);
    const key = basename(boardPath(join(home, ".claude-session-pool"), project, "atlas.d1"), ".sqlite");
    expect(await settled(socket.lines)).toEqual([`{"version":1,"board":"${key}"}`]);
  });
});
