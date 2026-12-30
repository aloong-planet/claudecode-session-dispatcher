/**
 * The activity record: the file the plugin's mod keeps of its session's activity (claude-session-pool-plugin::REQ-007/AC-02,
 * REQ-008, "State files"), in the fake engine of `support/mod-engine.ts`, which writes a file in place and makes its
 * directories as Claude Code 2.1.327 does; and the plugin's `SessionStart` hook, which deletes old records, as a real
 * process.
 *
 * Not covered here, because it needs a real Claude Code session: that Claude Code tells the mod of the session's turns and
 * tool calls as the fake does (a turn of the main conversation without `agentId`, a tool call when it starts and its
 * return when `next` resolves), and that `$.fs.write` writes under the home directory. These were measured by hand on
 * Claude Code 2.1.327 (the ticket's delivery note, with a live record) and are to be measured again when Claude Code
 * changes the events it tells a mod of.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AFTER_CLEAR, MEASURED, TOOL, modSetup } from "./support/mod-engine.ts";
import { OTHER_SESSION, SESSION } from "./support/sessions.ts";
import { runHookProcess } from "./support/plugin-processes.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

afterEach(cleanUpTemporaryDirectories);

/** The time the fake engine tells the mod at the start, 2026-11-22 03:00:00 UTC. */
const LOADED_AT = "2026-11-22T03:00:00.000Z";
type Mod = Awaited<ReturnType<typeof modSetup>>;
/** Sets the fake's clock to `seconds` after the time the mod was loaded at. */
const at = (mod: Mod, seconds: number) => void (mod.time.now = Date.parse(LOADED_AT) + seconds * 1000);
/** The ISO form of `seconds` after the time the mod was loaded at. */
const iso = (seconds: number) => new Date(Date.parse(LOADED_AT) + seconds * 1000).toISOString();
const SUBAGENT = "a8c24a82d67a3ee4c";
/** Claude Code gives the mod this token count of the session's context, or none. */
const tokens = (mod: Mod, count: number | undefined) =>
  void (mod.usage.answer = () => Promise.resolve({ ...MEASURED, context: count === undefined ? { window: 1_000_000 } : { ...MEASURED.context, tokens: count } }));

describe("the activity record", () => {
  it("stands once the session has started, written when the mod was loaded (claude-session-pool-plugin::REQ-008/AC-01)", async () => {
    const { activity } = await modSetup();

    expect(activity()).toEqual({ version: 1, sessionId: SESSION, writtenAt: LOADED_AT, turnRunning: false, worked: false, progressAt: LOADED_AT });
  });

  it("is written again at every look, with the time of that look (claude-session-pool-plugin::REQ-008/AC-01)", async () => {
    const mod = await modSetup();
    at(mod, 60);
    await mod.look();
    const first = mod.activity();
    at(mod, 120);
    await mod.look();

    expect([first, mod.activity()]).toEqual([
      { version: 1, sessionId: SESSION, writtenAt: iso(60), turnRunning: false, worked: false, progressAt: LOADED_AT },
      { version: 1, sessionId: SESSION, writtenAt: iso(120), turnRunning: false, worked: false, progressAt: LOADED_AT },
    ]);
  });

  it("is written for the new session ID once the ID has changed, as by /clear, and the old one is left as it was (claude-session-pool-plugin::REQ-008/AC-01)", async () => {
    const mod = await modSetup();
    mod.session.id = AFTER_CLEAR;
    at(mod, 60);

    await mod.look();

    expect(mod.activity(SESSION)).toEqual({ version: 1, sessionId: SESSION, writtenAt: LOADED_AT, turnRunning: false, worked: false, progressAt: LOADED_AT });
    expect(mod.activity(AFTER_CLEAR)).toEqual({ version: 1, sessionId: AFTER_CLEAR, writtenAt: iso(60), turnRunning: false, worked: false, progressAt: LOADED_AT });
  });

  it.each([
    { what: "the session is not interactive", options: { interactive: false } },
    { what: "the mod is not told that the session started", options: { told: false } },
  ])("is not written when $what (claude-session-pool-plugin::REQ-008/AC-01)", async ({ options }) => {
    const mod = await modSetup(options);

    await mod.turnStarts();
    await (await mod.startsCall("Bash")).returns();
    await mod.turnEnds();
    await mod.look(3);

    expect(existsSync(join(mod.home, ".claude-session-pool", "activity"))).toBe(false);
    expect(mod.writes).toEqual([]);
  });

  it.each([
    { what: "an underscore, which names no file", id: "c97a8f9a_26a0-473f-8829-eeb79f7298e0", files: 0 },
    { what: "a slash, which names no file", id: "../c97a8f9a-26a0-473f-8829-eeb79f7298e0", files: 0 },
    { what: "letters, digits and hyphens alone, which names its file", id: "C97A8F9A-26a0-473f-8829-eeb79f7298e0", files: 1 },
  ])("for a session ID with $what (claude-session-pool-plugin, \"State files\")", async ({ id, files }) => {
    const mod = await modSetup({ told: false });
    mod.session.id = id;

    await mod.reload();
    await mod.look(2);

    expect(mod.writes).toEqual(Array(files * 3).fill(join(mod.home, ".claude-session-pool", "activity", `${id}.json`)));
  });

  it("states the turn, the longest running tool call and the time of progress after each step of a turn (claude-session-pool-plugin::REQ-008/AC-02, \"State files\")", async () => {
    const mod = await modSetup();
    const records: unknown[] = [];
    const lookAt = async (seconds: number) => {
      at(mod, seconds);
      await mod.look();
      records.push(mod.activity());
    };

    at(mod, 10);
    await mod.turnStarts();
    await lookAt(15);
    at(mod, 20);
    const bash = await mod.startsCall("Bash");
    await lookAt(25);
    at(mod, 30);
    const read = await mod.startsCall("Read");
    await lookAt(35);
    at(mod, 40);
    await bash.returns();
    await lookAt(45);
    at(mod, 50);
    await read.returns();
    await lookAt(55);
    at(mod, 60);
    await mod.turnEnds();
    await lookAt(65);

    const record = { version: 1, sessionId: SESSION, worked: true };
    expect(records).toEqual([
      { ...record, writtenAt: iso(15), turnRunning: true, progressAt: iso(10) },
      { ...record, writtenAt: iso(25), turnRunning: true, progressAt: iso(20), toolCall: { tool: "Bash", startedAt: iso(20) } },
      { ...record, writtenAt: iso(35), turnRunning: true, progressAt: iso(30), toolCall: { tool: "Bash", startedAt: iso(20) } },
      { ...record, writtenAt: iso(45), turnRunning: true, progressAt: iso(40), toolCall: { tool: "Read", startedAt: iso(30) } },
      { ...record, writtenAt: iso(55), turnRunning: true, progressAt: iso(50) },
      { ...record, writtenAt: iso(65), turnRunning: false, progressAt: iso(60), lastTurnEndedAt: iso(60) },
    ]);
  });

  it("is written at once, with no look, when a turn or a tool call of the main conversation starts or ends (claude-session-pool-plugin::REQ-008/AC-01)", async () => {
    const mod = await modSetup();
    const records: unknown[] = [];

    at(mod, 10);
    await mod.turnStarts();
    records.push(mod.activity());
    at(mod, 20);
    const bash = await mod.startsCall("Bash");
    records.push(mod.activity());
    at(mod, 30);
    await bash.returns();
    records.push(mod.activity());
    at(mod, 40);
    await mod.turnEnds();
    records.push(mod.activity());

    const record = { version: 1, sessionId: SESSION, worked: true };
    expect(records).toEqual([
      { ...record, writtenAt: iso(10), turnRunning: true, progressAt: iso(10) },
      { ...record, writtenAt: iso(20), turnRunning: true, progressAt: iso(20), toolCall: { tool: "Bash", startedAt: iso(20) } },
      { ...record, writtenAt: iso(30), turnRunning: true, progressAt: iso(30) },
      { ...record, writtenAt: iso(40), turnRunning: false, progressAt: iso(40), lastTurnEndedAt: iso(40) },
    ]);
  });

  it("is not written when a turn or a tool call of a subagent starts or ends (claude-session-pool-plugin::REQ-008/AC-01)", async () => {
    const mod = await modSetup();
    const before = [...mod.writes];

    at(mod, 10);
    await mod.turnStarts(SUBAGENT);
    await (await mod.startsCall("Bash", SUBAGENT)).returns();
    await mod.turnEnds("answer", SUBAGENT);

    expect(mod.writes).toEqual(before);
  });

  it("states for the conversation after a /clear only the turns of that conversation (claude-session-pool-plugin::REQ-008/AC-02)", async () => {
    const mod = await modSetup();
    at(mod, 10);
    await mod.turnStarts();
    at(mod, 20);
    await mod.turnEnds();
    at(mod, 25);
    await mod.look();
    const before = mod.activity(SESSION);

    mod.session.id = AFTER_CLEAR;
    at(mod, 35);
    await mod.look();
    const cleared = mod.activity(AFTER_CLEAR);
    at(mod, 40);
    await mod.turnStarts();
    at(mod, 45);
    await mod.look();
    const working = mod.activity(AFTER_CLEAR);
    at(mod, 50);
    await mod.turnEnds();
    at(mod, 55);
    await mod.look();

    const record = { version: 1, sessionId: AFTER_CLEAR };
    expect([cleared, working, mod.activity(AFTER_CLEAR)]).toEqual([
      { ...record, writtenAt: iso(35), turnRunning: false, worked: false, progressAt: iso(20) },
      { ...record, writtenAt: iso(45), turnRunning: true, worked: true, progressAt: iso(40) },
      { ...record, writtenAt: iso(55), turnRunning: false, worked: true, progressAt: iso(50), lastTurnEndedAt: iso(50) },
    ]);
    expect(mod.activity(SESSION)).toEqual(before);
    expect(before).toEqual({ version: 1, sessionId: SESSION, writtenAt: iso(25), turnRunning: false, worked: true, progressAt: iso(20), lastTurnEndedAt: iso(20) });
  });

  it("states for a conversation the session goes back to, as by /resume, the turns of that conversation (claude-session-pool-plugin::REQ-008/AC-02)", async () => {
    const mod = await modSetup();
    at(mod, 10);
    await mod.turnStarts();
    at(mod, 20);
    await mod.turnEnds();
    mod.session.id = AFTER_CLEAR;
    at(mod, 30);
    await mod.turnStarts();
    at(mod, 40);
    await mod.turnEnds();
    at(mod, 45);
    await mod.look();

    mod.session.id = SESSION;
    at(mod, 55);
    await mod.look();

    expect(mod.activity(SESSION)).toEqual({ version: 1, sessionId: SESSION, writtenAt: iso(55), turnRunning: false, worked: true, progressAt: iso(40), lastTurnEndedAt: iso(20) });
  });

  it("goes on saying that a turn has started for a conversation the session goes to, as by /resume, whose standing record says so (claude-session-pool-plugin::REQ-008/AC-03)", async () => {
    const mod = await modSetup();
    const standing = { version: 1, sessionId: OTHER_SESSION, writtenAt: "2026-11-21T09:00:00.000Z", turnRunning: false, worked: true, progressAt: "2026-11-21T08:59:00.000Z", lastTurnEndedAt: "2026-11-21T08:59:00.000Z" };
    writeFileSync(join(mod.home, ".claude-session-pool", "activity", `${OTHER_SESSION}.json`), `${JSON.stringify(standing)}\n`);

    mod.session.id = OTHER_SESSION;
    at(mod, 60);
    await mod.look();

    expect(mod.activity(OTHER_SESSION)).toEqual({ version: 1, sessionId: OTHER_SESSION, writtenAt: iso(60), turnRunning: false, worked: true, progressAt: LOADED_AT });
  });
});

describe("progress in the session", () => {
  it.each<{ what: string; move: (mod: Mod) => Promise<unknown> | void; progressAt: string }>([
    { what: "a look finds a token count of the context that differs from the one the look before found", move: (mod) => tokens(mod, 61_101), progressAt: iso(40) },
    { what: "a look finds progress in a subagent", move: (mod) => void (mod.agents.listed[0]!.tokenCount += 1_000), progressAt: iso(40) },
    { what: "a look finds nothing new, nor did the first look, which found the token count and the subagent", move: () => {}, progressAt: LOADED_AT },
    { what: "a look finds no token count", move: (mod) => tokens(mod, undefined), progressAt: LOADED_AT },
    { what: "a tool call of a subagent starts and returns", move: async (mod) => (await mod.startsCall("Bash", SUBAGENT)).returns(), progressAt: LOADED_AT },
    {
      what: "a turn of a subagent starts and ends",
      move: async (mod) => {
        await mod.turnStarts(SUBAGENT);
        await mod.turnEnds("answer", SUBAGENT);
      },
      progressAt: LOADED_AT,
    },
    { what: "a look first finds a subagent", move: (mod) => void mod.startSubagent("a41633a00e77a2aa3"), progressAt: LOADED_AT },
  ])("is found when $what, at that time, and nothing else moves it (claude-session-pool-plugin::REQ-007/AC-02)", async ({ move, progressAt }) => {
    const mod = await modSetup();
    mod.startSubagent(SUBAGENT);
    at(mod, 10);
    await mod.look();
    at(mod, 30);
    await move(mod);
    at(mod, 40);
    await mod.look();

    expect(mod.activity()).toMatchObject({ progressAt });
  });
});

describe("a turn that has started in the conversation", () => {
  const recordPath = (mod: Mod) => join(mod.home, ".claude-session-pool", "activity", `${SESSION}.json`);
  /** Replaces the standing record with what the mod wrote, changed by `change`. */
  const rewritten = (change: (record: Record<string, unknown>) => unknown) => (mod: Mod) =>
    writeFileSync(recordPath(mod), JSON.stringify(change({ ...(mod.activity() as Record<string, unknown>) })));
  it.each([
    { what: "the standing record of the session ID says so", standing: () => {}, worked: true },
    { what: "the standing record of the session ID says none has", standing: rewritten((record) => ({ ...record, worked: false })), worked: false },
    { what: "the standing record is of another session ID", standing: rewritten((record) => ({ ...record, sessionId: OTHER_SESSION })), worked: false },
    { what: "the standing record is not in the stated form", standing: rewritten((record) => ({ ...record, version: 2 })), worked: false },
    { what: "the standing record is not JSON", standing: (mod: Mod) => writeFileSync(recordPath(mod), '{"version":1,"sessionId":"c97a8f9a'), worked: false },
    { what: "no record stands", standing: (mod: Mod) => rmSync(recordPath(mod)), worked: false },
  ])("is kept when the mod is loaded again where $what (claude-session-pool-plugin::REQ-008/AC-03)", async ({ standing, worked }) => {
    const mod = await modSetup();
    at(mod, 5);
    await mod.turnStarts();
    at(mod, 8);
    await mod.turnEnds();
    at(mod, 10);
    await mod.turnStarts();
    at(mod, 20);
    await mod.startsCall("Bash");
    at(mod, 30);
    await mod.look();
    standing(mod);
    at(mod, 100);

    await mod.reload();

    expect(mod.activity()).toEqual({ version: 1, sessionId: SESSION, writtenAt: iso(100), turnRunning: true, worked, progressAt: iso(100) });
  });
});

// The mod is told of no turn that began before Claude Code loaded it, and who reads the record ends sessions by it (task-conversation::REQ-003).
describe("a turn that the mod may not have been told of, or not in time (claude-session-pool-plugin::REQ-008/AC-02)", () => {
  const turnRunning = (mod: Mod) => (mod.activity() as { turnRunning: boolean }).turnRunning;

  it.each<{ what: string; status: Mod["doing"]["status"] }>([
    { what: "says that the session is busy", status: "busy" },
    { what: "says that the session waits on the person", status: "waiting" },
    { what: "does not say what the session is doing, as an earlier version", status: undefined },
  ])("counts as running while Claude Code $what, until the mod is told of a turn's end", async ({ status }) => {
    const mod = await modSetup({ told: false });
    mod.doing.status = status;
    await mod.start();
    await mod.look(2);
    const before = turnRunning(mod);

    await mod.turnEnds();

    expect([before, turnRunning(mod)]).toEqual([true, false]);
    await mod.turnStarts();
    expect(turnRunning(mod)).toBe(true);
  });

  it("does not count as running once a look finds the session idle, and a look changes nothing of a turn that the mod was told of", async () => {
    const mod = await modSetup({ told: false });
    mod.doing.status = "busy";
    await mod.start();
    const loaded = turnRunning(mod);
    mod.doing.status = "idle";
    await mod.look();
    const idle = turnRunning(mod);

    await mod.turnStarts();
    // As at the very start of a turn, of which the mod is told a moment before Claude Code says that the session is busy.
    mod.doing.status = "idle";
    await mod.look();

    expect([loaded, idle, turnRunning(mod)]).toEqual([true, false, true]);
  });

  // Who reads the record ends sessions by it (task-conversation::REQ-003).
  it("counts as running, also at a look, when another plugin's hook holds the end of the turn before it until then", async () => {
    const mod = await modSetup();
    await mod.turnStarts();
    const end = await mod.turnEndsHeld();
    await mod.turnStarts();

    await end.letGo();
    const told = turnRunning(mod);
    await mod.look();
    const looked = turnRunning(mod);
    await mod.turnEnds();

    expect([told, looked, turnRunning(mod)]).toEqual([true, true, false]);
  });

  it("is not taken for none when it begins while the mod asks what the session is doing", async () => {
    const mod = await modSetup({ told: false });

    const starting = mod.start();
    await mod.turnStarts();
    await starting;

    expect(turnRunning(mod)).toBe(true);
  });
});

// Who reads the record ends sessions by it (task-conversation::REQ-003).
describe("a compaction (claude-session-pool-plugin::REQ-007/AC-02, claude-session-pool-plugin::REQ-008/AC-01, claude-session-pool-plugin::REQ-008/AC-02)", () => {
  const stated = (mod: Mod) => {
    const { turnRunning, progressAt, writtenAt } = mod.activity() as Record<string, unknown>;
    return { turnRunning, progressAt, writtenAt };
  };

  it.each<{ what: string; trigger: "manual" | "auto" | "plugin"; how: "ends" | "fails" }>([
    { what: "that the user has asked for", trigger: "manual", how: "ends" },
    { what: "that Claude Code makes by itself", trigger: "auto", how: "ends" },
    { what: "that another plugin has asked for", trigger: "plugin", how: "ends" },
    { what: "that the user stops", trigger: "manual", how: "fails" },
  ])("$what counts as a turn, and as progress, from its start to its end, each recorded at once", async ({ trigger, how }) => {
    const mod = await modSetup();
    at(mod, 100);
    const compaction = await mod.compacts(trigger);
    const started = stated(mod);
    at(mod, 160);
    await mod.look();
    const running = stated(mod);
    at(mod, 200);
    const failure = await compaction[how]();

    expect([started, running, stated(mod)]).toEqual([
      { turnRunning: true, progressAt: iso(100), writtenAt: iso(100) },
      { turnRunning: true, progressAt: iso(100), writtenAt: iso(160) },
      { turnRunning: false, progressAt: iso(200), writtenAt: iso(200) },
    ]);
    // Claude Code learns how it ended as without the mod.
    expect(failure).toBe(how === "ends" ? undefined : "HooksError: API Error: Request was aborted.");
  });

  it("that compact_self has asked for counts so too, once the turn has ended", async () => {
    const mod = await modSetup();
    await mod.turnStarts();
    await mod.calls(TOOL);
    at(mod, 50);
    await mod.turnEnds();
    const running = stated(mod);
    at(mod, 90);
    mod.promptAnswer.kind = "hold";
    await mod.compactions[0]!.finish();

    expect([running, stated(mod)]).toEqual([
      { turnRunning: true, progressAt: iso(50), writtenAt: iso(50) },
      { turnRunning: false, progressAt: iso(90), writtenAt: iso(90) },
    ]);
  });

  // claude-session-pool-compact-self::US-001/AC-06
  it("that compact_self has asked for counts so also between the attempts at it, until it is given up", async () => {
    const mod = await modSetup();
    await mod.turnStarts();
    await mod.calls(TOOL);
    await mod.turnEnds();
    const said = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await mod.compactions[attempt]!.refuse("cc-session-pool: $.session.compact: a turn is in flight; the conversation compacts between turns");
      said.push(stated(mod).turnRunning);
      await mod.runTimers(2000);
    }

    expect([said, mod.compactions.length]).toEqual([[true, true, true, true, true, false], 6]);
  });

  it("within a turn leaves the turn running when it ends", async () => {
    const mod = await modSetup();
    await mod.turnStarts();
    await (await mod.compacts("auto")).ends();
    const after = stated(mod).turnRunning;
    await mod.turnEnds();

    expect([after, stated(mod).turnRunning]).toEqual([true, false]);
  });

  it.each([
    { what: "ahead of time, which changes no conversation yet", trigger: "precompute" as const, agentId: undefined },
    { what: "of a subagent's conversation", trigger: "auto" as const, agentId: SUBAGENT },
  ])("$what counts as neither", async ({ trigger, agentId }) => {
    const mod = await modSetup();
    const before = mod.activity();
    at(mod, 100);

    const compaction = await mod.compacts(trigger, agentId);
    const during = mod.activity();
    await compaction.ends();

    expect([during, mod.activity()]).toEqual([before, before]);
  });

  it("in a session that is not interactive is left as it is", async () => {
    const mod = await modSetup({ interactive: false });
    await (await mod.compacts("auto")).ends();
    expect(mod.writes).toEqual([]);
  });
});

describe("the hook on SessionStart, as the plugin declares it", () => {
  it("deletes the activity records written more than 24 hours before and leaves the rest and the other state directories alone (claude-session-pool-plugin::REQ-008/AC-04)", () => {
    const home = temporaryDirectory();
    const root = join(home, ".claude-session-pool");
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
    /** Writes `name` under `directory` of the state directory, last modified `hours` before now. */
    const written = (directory: string, name: string, hours: number) => {
      mkdirSync(join(root, directory), { recursive: true });
      writeFileSync(join(root, directory, name), "{}");
      utimesSync(join(root, directory, name), hoursAgo(hours), hoursAgo(hours));
    };
    written("activity", `${SESSION}.json`, 25);
    written("activity", `${OTHER_SESSION}.json`, 23);
    for (const directory of ["hooks", "wake-requests", "clear-orders", "pools"]) written(directory, `${SESSION}.json`, 25);

    const ran = runHookProcess("SessionStart", { session_id: AFTER_CLEAR, source: "startup" }, home);

    expect(ran).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(readdirSync(join(root, "activity"))).toEqual([`${OTHER_SESSION}.json`]);
    for (const directory of ["wake-requests", "clear-orders", "pools"]) expect(readdirSync(join(root, directory))).toEqual([`${SESSION}.json`]);
    expect(readdirSync(join(root, "hooks")).sort()).toEqual([`${SESSION}.json`, `${process.pid}.json`].sort());
  });
});
