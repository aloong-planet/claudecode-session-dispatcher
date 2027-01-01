/**
 * The pool's operations, through its public methods.
 *
 * Claude Code's session listing, the Terminal application and process signals are replaced by `FakeMac`; rosters
 * and transcripts are real files in a temporary directory; time is the fake's virtual clock.
 * One case runs the plugin's server as a process instead, with `claude` and `tmux` replaced by scripts on PATH, for the
 * command with which it opens a worker of a dispatcher session the desktop app started.
 *
 * The plugin's hooks and mod are stood in for by the fake: it runs the real hook program, which writes the hook records,
 * and it models what Claude Code and the mod do about a clear order (see `modWatches` in `support/fake-mac.ts`). The real
 * mod's part of `clear` is covered at the end of this file, where it is handed a fake engine.
 *
 * Not covered here, because it needs the real programs: what `/clear` and `/compact` do inside Claude Code, that
 * `claude --resume` resumes the conversation under its own session ID (the fake assumes it, as measured for the fact
 * "Resuming" of the spec), that Ctrl+C empties its input box, that Terminal puts the earlier window back in front, and that Claude Code's file watch
 * tells the mod of a clear order, which the mod then runs. The Terminal part is covered by `claude-session-pool.live.test.ts` when it
 * is enabled; the Claude Code part was checked by hand with real sessions on Claude Code 2.1.327, also with the screen
 * locked for up to five minutes (a longer lock was not checked). The Claude Code part is to be checked again when Claude
 * Code changes its interface for mods.
 *
 * Nor is it covered that a cross-session message one group's session sends to a live session of its own group reaches
 * no session of another group (session-workspace::REQ-002/AC-03): Claude Code delivers it by session name, and the cases
 * here cover only that each worker gets its group's qualified name. Delivery was checked by hand on Claude Code 2.1.327
 * with two dispatchers in one folder, each with a `worker-01`: one worker's report reached its own dispatcher, and no
 * session of the other group received anything. It is to be checked again when Claude Code changes how it addresses
 * cross-session messages.
 *
 * Two boundaries of the spec cannot be driven at all. A message that reaches a slot between the idle check and the
 * typing: the server does not detect it, so there is nothing to assert. The dispatcher session ending while a
 * `compact` call waits: the wait dies with the server process. Driving either needs a real session and a real race.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileTranscripts } from "../src/adapters/transcripts.ts";
import { dispatcherKind } from "../src/dispatcher-kind.ts";
import { runHook } from "../src/hooks.ts";
import { sessionSettings } from "../src/plugin-options.ts";
import { type LookEntry, type RosterSlot, type SessionEntry, judgeRestore } from "../plugin/hooks/pool-rule.ts";
import { TaskBoard, boardPath } from "../src/board.ts";
import { Pool, type PoolDeps } from "../src/pool.ts";
import { RosterStore } from "../src/roster.ts";
import { WakeState } from "../src/wake.ts";
import { FakeMac } from "./support/fake-mac.ts";
import { writeLookRecord } from "./support/look-record.ts";
import { AFTER_CLEAR, modSetup, settle } from "./support/mod-engine.ts";
import { NEW_SESSION } from "./support/new-session.ts";
import { OTHER_SESSION, SESSION, THIRD_SESSION, modelTurn } from "./support/sessions.ts";
import { appVariables, callText, pluginDirectory, repository, standIns, startedByStartupCommand, withServer } from "./support/plugin-processes.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const DISPATCHER_PID = 4242;
const fakes: FakeMac[] = [];

afterEach(() => {
  for (const fake of fakes.splice(0)) fake.stop();
});
afterEach(cleanUpTemporaryDirectories);

/** What of the plugin runs in the worker sessions: nothing, its hooks alone, or its hooks and its mod. */
type Plugin = "absent" | "hooks only" | "hooks and mod";

function setup(options: { plugin?: Plugin } = {}) {
  const home = temporaryDirectory();
  const directory = join(home, "project");
  const elsewhere = join(home, "elsewhere");
  const rosterRoot = join(home, "rosters");
  const transcriptRoot = join(home, "transcripts");
  const stateRoot = join(home, "state");
  for (const path of [directory, elsewhere, transcriptRoot]) mkdirSync(path);
  const mac = new FakeMac();
  fakes.push(mac);
  mac.transcriptRoot = transcriptRoot;
  const wake = new WakeState(stateRoot);
  const plugin = options.plugin ?? "absent";
  if (plugin !== "absent") mac.hooks = (input, sessionPid) => runHook(input, { state: wake, sessionPid, isAlive: (pid) => mac.processes.isAlive(pid), now: Date.now });
  const ordersDirectory = join(stateRoot, "clear-orders");
  if (plugin !== "absent") mac.modWatches = ordersDirectory;
  mac.modRuns = plugin === "hooks and mod";
  /** The names of the clear orders that stand on disk. */
  const standingOrders = () => (existsSync(ordersDirectory) ? readdirSync(ordersDirectory).sort() : []);
  const poolIn = (poolDirectory: string, app?: PoolDeps["app"]) =>
    new Pool({
      app,
      directory: poolDirectory,
      dispatcherPid: DISPATCHER_PID,
      rosterRoot,
      terminalUserSettings: join(home, "user-settings.json"),
      sessions: mac.lister,
      terminal: mac.terminal,
      processes: mac.processes,
      transcripts: new FileTranscripts(transcriptRoot),
      clock: mac.clock,
      wake,
    });
  return { mac, pool: poolIn(directory), poolIn, directory, elsewhere, rosterRoot, home, standingOrders, ordersDirectory, stateRoot };
}

const NO_SLOTS = "The roster has no slots.";

/** A worker settings file in the form the spec gives it ("Worker settings file"). */
const WORKER_SETTINGS = { version: 1, model: "sonnet", effort: "max", permissionMode: "acceptEdits" };

/** Writes `settings` as the desktop app writes the worker settings file (worker-settings::US-004): indented, ending in a newline. */
function writeWorkerSettings(rosterRoot: string, settings: object): void {
  mkdirSync(rosterRoot, { recursive: true });
  writeFileSync(join(rosterRoot, "worker-settings.json"), JSON.stringify(settings, null, 2) + "\n");
}

function setTerminalBypass(home: string, value: unknown): void {
  writeFileSync(join(home, "user-settings.json"), JSON.stringify({ pluginConfigs: { "cc-session-pool@cc-session-pool": { options: { terminal_worker_bypass_permissions: value } } } }));
}

describe("the owner's Terminal worker permission switch", () => {
  const model = "codex/gpt-6.2-astra";
  it("uses the new user choice on every fresh launch, without recording elevated restore permissions", async () => {
    const { pool, mac, home, rosterRoot, directory } = setup();
    const permissions = async (name: string) => {
      expect((await pool.open({ name, model })).ok).toBe(true);
      return mac.launches.at(-1)!.argv;
    };
    expect(await permissions("off")).toEqual(["claude", "-n", "off", "--session-id", NEW_SESSION, "--model", model, "--permission-mode", "auto"]);
    setTerminalBypass(home, true);
    expect(await permissions("on")).toEqual(["claude", "-n", "on", "--session-id", NEW_SESSION, "--model", model, "--permission-mode", "bypassPermissions"]);
    expect(new RosterStore(rosterRoot, directory).read().find(slot => slot.name === "on")?.permissionMode).toBe("auto");
    setTerminalBypass(home, false);
    expect(await permissions("off-again")).toContain("auto");
  });

  it.each([
    ["team/fast", undefined, "auto", true, "bypassPermissions"],
    ["magpie/claude-sonnet-4.5:beta@2+x", undefined, "auto", true, "bypassPermissions"],
    ["sonnet", undefined, "auto", true, "auto"],
    ["/model", undefined, "auto", true, "auto"],
    ["/team/fast", undefined, "auto", true, "auto"],
    ["provider/", undefined, "auto", true, "auto"],
    [model, "auto", "auto", true, "auto"],
    [model, undefined, "plan", true, "plan"],
    [model, undefined, "auto", "true", "auto"],
  ] as const)("model %s, explicit %s, configured %s, switch %s: starts with %s", async (selected, explicit, configured, enabled, expected) => {
    const { pool, mac, home, rosterRoot } = setup();
    writeWorkerSettings(rosterRoot, { ...WORKER_SETTINGS, model: selected, permissionMode: configured });
    setTerminalBypass(home, enabled);
    expect((await pool.init({ names: ["w"], permissionMode: explicit })).ok).toBe(true);
    expect(mac.launches[0]!.argv).toEqual(["claude", "-n", "w", "--session-id", NEW_SESSION, "--model", selected, "--permission-mode", expected, "--effort", "max"]);
  });

  it("does not accept project settings, an inline plugin override or invalid user settings as approval", async () => {
    const { pool, mac, home, directory } = setup();
    mkdirSync(join(directory, ".claude"));
    const options = { terminal_worker_bypass_permissions: true };
    writeFileSync(join(directory, ".claude", "settings.json"), JSON.stringify({ pluginConfigs: { "cc-session-pool@cc-session-pool": { options } } }));
    for (const [name, text] of [["invalid", "{"], ["inline", JSON.stringify({ pluginConfigs: { "cc-session-pool@inline": { options } } })]] as const) {
      writeFileSync(join(home, "user-settings.json"), text);
      expect((await pool.open({ name, model })).ok).toBe(true);
      expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", name, "--session-id", NEW_SESSION, "--model", model, "--permission-mode", "auto"]);
    }
  });

  it("honors omission but not explicit auto on recycle, and never changes an app launch", async () => {
    const { pool, poolIn, directory, mac, home } = setup();
    setTerminalBypass(home, true);
    await pool.open({ name: "w" });
    expect((await pool.recycle({ name: "w", model })).ok).toBe(true);
    expect(mac.launches.at(-1)!.argv).toContain("bypassPermissions");
    expect((await pool.recycle({ name: "w", model, permissionMode: "auto" })).ok).toBe(true);
    expect(mac.launches.at(-1)!.argv).toContain("auto");
    const app = poolIn(directory, { sessionName: "app", workerArguments: () => [] });
    expect((await app.open({ name: "w", model })).ok).toBe(true);
    const started = ["claude", "-n", "app.w", "--session-id", NEW_SESSION, "--model", model, "--permission-mode", "auto"];
    expect(mac.launches.at(-1)!.argv).toEqual(started);
    mac.endSession(mac.session("app.w").pid!);
    app.board.create({ title: "Ship" });
    const launches = mac.launches.length;
    expect((await app.dispatch({ task: 1, slot: "w" })).ok).toBe(true);
    expect(mac.launches.slice(launches).map(({ argv }) => argv)).toEqual([started]);
  });

  // claude-session-pool::REQ-009/AC-03, task-conversation::US-001/AC-03; docs/specs/claude-session-pool.md, "Roster file"
  it.each<{ slot: string; opened?: { permissionMode: string }; restored?: { permissionMode?: string }; since?: (pool: Pool, roster: RosterStore) => unknown; mode: string; omitted: boolean }>([
    { slot: "opened without a permission mode", mode: "bypassPermissions", omitted: true },
    { slot: "opened with auto", opened: { permissionMode: "auto" }, mode: "auto", omitted: false },
    { slot: "recycled since without one", opened: { permissionMode: "auto" }, since: (pool) => pool.recycle({ name: "w1", model }), mode: "bypassPermissions", omitted: true },
    { slot: "restored since without one", restored: {}, mode: "bypassPermissions", omitted: true },
    { slot: "restored since with auto", restored: { permissionMode: "auto" }, mode: "auto", omitted: false },
    { slot: "opened by an earlier version, which did not record whether one was given", since: (_, roster) => roster.write(roster.read().map((slot) => ({ ...slot, permissionModeOmitted: undefined }))), mode: "auto", omitted: false },
  ])("starts a session for a new conversation with $mode in a slot $slot, and records auto", async ({ opened, restored, since, mode, omitted }) => {
    const { mac, pool, home, rosterRoot, directory } = setup();
    setTerminalBypass(home, true);
    await pool.open({ name: "w1", model, ...opened });
    const { sessionId, pid } = mac.session("w1");
    mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: [{ name: "w1", sessionId, state: "idle", seenAt: "2026-12-01T00:00:00.000Z", worked: true }] });
    const roster = new RosterStore(rosterRoot, directory);
    if (restored) {
      mac.endSession(pid!);
      expect((await pool.restore({ names: ["w1"], ...restored })).ok).toBe(true);
    }
    await since?.(pool, roster);
    pool.board.create({ title: "Ship" });
    // Whatever runs in the slot now is used, so the dispatch starts another.
    mac.appendTurnRecord(mac.session("w1").sessionId!, modelTurn(mac.session("w1").sessionId!));
    const launches = mac.launches.length;

    expect((await pool.dispatch({ task: 1, slot: "w1" })).ok).toBe(true);

    expect(mac.launches.slice(launches).map(({ argv }) => argv)).toEqual([["claude", "-n", "w1", "--session-id", NEW_SESSION, "--model", model, "--permission-mode", mode]]);
    const next = mac.session("w1");
    expect(roster.read()).toEqual([
      { name: "w1", origin: "opened", pid: next.pid, model, effort: "auto", permissionMode: "auto", ...(omitted ? { permissionModeOmitted: true } : {}), dispatch: { id: expect.any(String) as string, task: 1, sessionId: next.sessionId } },
    ]);
  });
});

describe("open", () => {
  it("opens a worker session in the pool directory, waits until it is idle and registers the slot", async () => {
    const { mac, pool, directory } = setup();

    const outcome = await pool.open({ name: "w1" });

    const session = mac.session("w1");
    expect(outcome).toEqual({ ok: true, text: `Opened "w1": idle, session ${session.sessionId}.` });
    expect(session.cwd).toBe(directory);
    expect(mac.now).toBeGreaterThanOrEqual(4000);
    expect((await pool.status()).text).toBe(`w1: idle, session ${session.sessionId}; holds no task`);
  });

  it.each([
    ["the model opus, the effort auto and the permission mode auto without a worker settings file", undefined, {}, ["--model", "opus", "--permission-mode", "auto"], ["opus", "auto", "auto"]],
    ["the arguments where they are given", undefined, { model: "sonnet", effort: "high", permissionMode: "plan" }, ["--model", "sonnet", "--permission-mode", "plan", "--effort", "high"], ["sonnet", "high", "plan"]],
    ["the worker settings", WORKER_SETTINGS, {}, ["--model", "sonnet", "--permission-mode", "acceptEdits", "--effort", "max"], ["sonnet", "max", "acceptEdits"]],
    ["an argument for one and the worker settings for the others", WORKER_SETTINGS, { model: "haiku" }, ["--model", "haiku", "--permission-mode", "acceptEdits", "--effort", "max"], ["haiku", "max", "acceptEdits"]],
    ["the effort auto given over that of the worker settings, which passes no --effort", WORKER_SETTINGS, { effort: "auto" }, ["--model", "sonnet", "--permission-mode", "acceptEdits"], ["sonnet", "auto", "acceptEdits"]],
  ])("starts the session with %s, and records what it started with", async (_, settings, args, options, [model, effort, permissionMode]) => {
    const { mac, pool, rosterRoot, directory } = setup();
    if (settings) writeWorkerSettings(rosterRoot, settings);

    await pool.open({ name: "w1", ...args });

    expect(mac.launches).toEqual([{ directory, argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION, ...options], slot: "w1" }]);
    // docs/specs/claude-session-pool.md, "Roster file": and that the call left the permission mode out.
    const omitted = "permissionMode" in args ? {} : { permissionModeOmitted: true };
    expect(new RosterStore(rosterRoot, directory).read()).toEqual([{ name: "w1", origin: "opened", pid: mac.session("w1").pid, model, effort, permissionMode, ...omitted }]);
  });

  // claude-session-pool::REQ-009/AC-02
  it.each([
    { damage: "is not valid JSON", content: "{ not json", reason: "it is not valid JSON" },
    { damage: "is not a JSON object", content: "[]", reason: "it is not a JSON object" },
    { damage: "has another version", content: JSON.stringify({ ...WORKER_SETTINGS, version: 2 }), reason: "its version is 2, and this server reads version 1" },
    { damage: "has no permission mode", content: JSON.stringify({ version: 1, model: "sonnet", effort: "max" }), reason: "its permissionMode is not a text" },
    { damage: "names an effort that is not allowed", content: JSON.stringify({ ...WORKER_SETTINGS, effort: "extreme" }), reason: '"extreme" is not an allowed effort' },
    { damage: "names a model out of form", content: JSON.stringify({ ...WORKER_SETTINGS, model: "opus; touch ~/pwned" }), reason: '"opus; touch ~/pwned" is not a valid model' },
    {
      damage: "names a permission mode that is not allowed",
      content: JSON.stringify({ ...WORKER_SETTINGS, permissionMode: "bypassPermissions" }),
      reason: '"bypassPermissions" is not an allowed permission mode',
    },
  ])("refuses to open, init or recycle while the worker settings file $damage, unless every value is given", async ({ content, reason }) => {
    const { mac, pool, rosterRoot } = setup();
    await pool.open({ name: "w1" });
    writeWorkerSettings(rosterRoot, {});
    writeFileSync(join(rosterRoot, "worker-settings.json"), content);
    const launchesBefore = mac.launches.length;

    const outcomes = [await pool.open({ name: "w2" }), await pool.init({ names: ["w3"] }), await pool.recycle({ name: "w1" })];
    const given = await pool.open({ name: "w4", model: "sonnet", effort: "high", permissionMode: "plan" });

    for (const outcome of outcomes) {
      expect(outcome.ok).toBe(false);
      expect(outcome.text).toContain(`The worker settings file ${join(rosterRoot, "worker-settings.json")} cannot be used: ${reason}`);
    }
    expect(mac.terminated).toEqual([]);
    expect(given.ok).toBe(true);
    expect(mac.launches.length).toBe(launchesBefore + 1);
  });

  it("refuses to open a session while the worker settings file cannot be read", async () => {
    const { mac, pool, rosterRoot } = setup();
    mkdirSync(join(rosterRoot, "worker-settings.json"), { recursive: true });

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^The worker settings file .*worker-settings\.json cannot be used: it cannot be read \(/);
    expect(mac.launches).toEqual([]);
  });

  it("refuses a name that a live session in another directory already answers to", async () => {
    const { mac, pool, elsewhere } = setup();
    mac.addSession({ name: "w1", cwd: elsewhere });

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('already answers to "w1"');
    expect(mac.launches).toEqual([]);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("reports what the window shows when the new session is not idle after 60 seconds, and registers nothing", async () => {
    const { mac, pool } = setup();
    mac.startupMs = undefined;

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(mac.now).toBe(60_000);
    expect(outcome.text).toContain("> Running SessionStart hooks…");
    expect(mac.openWindowIds()).toHaveLength(1);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  // docs/specs/claude-session-pool.md, "While a call waits for the session that it started"
  it.each<{ listed: string; sessionId: string | undefined; says: (started: string) => string }>([
    { listed: "another session ID", sessionId: OTHER_SESSION, says: (started) => `Session ${OTHER_SESSION} answers to "w1", not session ${started}, which was started.` },
    { listed: "no session ID", sessionId: undefined, says: (started) => `A session that the listing gives no session ID answers to "w1", so it is not confirmed that it is session ${started}, which was started.` },
  ])("does not take a session listed with $listed for the one it started, though that one answers to the name", async ({ sessionId, says }) => {
    const { mac, pool, directory } = setup();
    mac.asksAtStart = true;

    const opening = pool.open({ name: "w1" });
    await mac.clock.sleep(1000);
    const started = mac.unlistedSession("w1").sessionId!;
    mac.addSession({ name: "w1", cwd: directory, sessionId });
    const outcome = await opening;

    expect(outcome).toEqual({ ok: false, text: expect.stringContaining(`"w1" was not added to the roster. ${says(started)} The window shows:`) as unknown });
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("brings a gone slot back to life", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.endSession(mac.session("w1").pid!);
    expect((await pool.status()).text).toBe("w1: gone; holds no task");

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect((await pool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });

  it("keeps a gone slot in the roster and records its new session when that session is not idle in time", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.windowOf(mac.session("w1")).open = false;
    mac.endSession(mac.session("w1").pid!);
    mac.startupMs = undefined;

    const outcome = await pool.open({ name: "w1" });

    const stuck = mac.session("w1");
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster.');
    expect(outcome.text).not.toContain("was not added to the roster");
    expect((await pool.status()).text).toBe(`w1: busy, session ${stuck.sessionId}; holds no task`);

    await pool.close({ name: "w1", force: true });

    expect(mac.terminated).toEqual([stuck.pid]);
    expect(mac.closedWindows).toEqual([mac.windowOf(stuck).id]);
  });

  it("still says that a window was opened when the window's contents cannot be read", async () => {
    const { mac, pool } = setup();
    mac.startupMs = undefined;
    mac.contentsFailure = "Terminal got an error: Can’t get window id 100. (-1728)";

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('A window was opened for "w1", but its session was not idle after 60 seconds.');
    expect(outcome.text).toContain("> (the window's contents could not be read: Terminal got an error: Can’t get window id 100. (-1728))");
  });

  it("says that a window was opened when the roster cannot be written afterwards", async () => {
    const { mac, pool, rosterRoot } = setup();
    const pools = join(rosterRoot, "pools");
    mkdirSync(pools, { recursive: true });
    mac.at(1000, () => chmodSync(pools, 0o555));
    try {
      const outcome = await pool.open({ name: "w1" });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(/^A window was opened for "w1", but the roster could not be updated: EACCES/);
      expect(mac.openWindowIds()).toHaveLength(1);
    } finally {
      chmodSync(pools, 0o755);
    }
  });

  it("returns Terminal's own error and registers nothing when Terminal cannot be scripted", async () => {
    const { mac, pool } = setup();
    mac.terminalFailure = "Not authorized to send Apple events to Terminal. (-1743)";

    const outcome = await pool.open({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: "Not authorized to send Apple events to Terminal. (-1743)" });
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  // docs/specs/claude-session-pool.md, "Terminal cannot be scripted": Terminal can fail once the window's program has begun the session.
  it.each([
    { startupMs: 4000, ok: true, says: (session: string | undefined) => `Opened "w1": idle, session ${session}.` },
    { startupMs: undefined, ok: false, says: () => "The window shows:\n> (which window it is in is not known)" },
  ])("waits for a session that was started though Terminal could not say in which window (idle after: $startupMs ms)", async ({ startupMs, ok, says }) => {
    const { mac, pool } = setup();
    mac.startupMs = startupMs;
    const open = mac.terminal.open.bind(mac.terminal);
    mac.terminal.open = async (launch) => {
      await open(launch);
      return undefined;
    };

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(ok);
    expect(outcome.text).toContain(says(mac.session("w1").sessionId));
    expect(mac.launches).toHaveLength(1);
  });

  it("opens one window when two opens of the same name arrive together, and refuses the other call", async () => {
    const { mac, pool } = setup();

    const outcomes = await Promise.all([pool.open({ name: "w1" }), pool.open({ name: "w1" })]);

    expect(outcomes.map((outcome) => outcome.ok).sort()).toEqual([false, true]);
    expect(outcomes.find((outcome) => !outcome.ok)!.text).toBe('Another call is at work on the slot "w1": it is starting the slot\'s session. Nothing was ended or opened.');
    expect(mac.launches).toHaveLength(1);
    expect((await pool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });

  it("says that a window was opened when the sessions cannot be listed afterwards", async () => {
    const { mac, pool } = setup();
    mac.at(1000, () => {
      mac.listingFailure = "`claude agents --json` did not print JSON";
    });

    const outcome = await pool.open({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('A window was opened for "w1", but its session was not idle after 60 seconds.');
    expect(outcome.text).toContain("The sessions could not be listed: `claude agents --json` did not print JSON");
    expect(mac.now).toBe(60_000);
  });

  it("keeps both slots when two opens run at the same time", async () => {
    const { mac, pool } = setup();

    const outcomes = await Promise.all([pool.open({ name: "w1" }), pool.open({ name: "w2" })]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect((await pool.status()).text).toBe(
      `w1: idle, session ${mac.session("w1").sessionId}; holds no task\nw2: idle, session ${mac.session("w2").sessionId}; holds no task`,
    );
  });
});

describe("init", () => {
  it("opens every name in turn, continues past one that fails and reports each outcome", async () => {
    const { mac, pool, elsewhere } = setup();
    mac.addSession({ name: "taken", cwd: elsewhere });

    const outcome = await pool.init({ names: ["w1", "taken", "w3"], model: "sonnet", permissionMode: "plan" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n").map((line) => line.split(".")[0])).toEqual(["w1: opened", "taken: failed", "w3: opened"]);
    expect([mac.session("w3").model, mac.session("w3").permissionMode]).toEqual(["sonnet", "plan"]);
    expect((await pool.status()).text).toBe(
      `w1: idle, session ${mac.session("w1").sessionId}; holds no task\nw3: idle, session ${mac.session("w3").sessionId}; holds no task`,
    );
  });
});

// claude-session-pool::US-001/AC-04; docs/specs/task-board.md, "A pool tool acts on a slot while the board's file is unusable in one of those ways"
describe("init with a task board that cannot be used", () => {
  it("says of each name that it was opened, and why a dispatch on it could not be ended", async () => {
    const { mac, pool } = setup();
    pool.board.create({ title: "Ship" });
    writeFileSync(pool.board.path, "not a board");

    const outcome = await pool.init({ names: ["w1", "w2"] });

    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n").map((line) => line.replace(/ The task board .*$/, ""))).toEqual(
      ["w1", "w2"].map((name) => `${name}: opened. Opened "${name}": idle, session ${mac.session(name).sessionId}. Any dispatch on ${name} could not be ended:`),
    );
  });
});

/**
 * Calls of one dispatcher session at the same moment, as from its main conversation and a subagent of it. Their steps are
 * taken one after another, so each may find its slot otherwise than it was when the call came.
 */
describe("calls that meet at a slot", () => {
  type Call = (pool: Pool) => ReturnType<Pool["open"]>;
  const open: Call = (pool) => pool.open({ name: "w1" });
  const restore: Call = (pool) => pool.restore({ names: ["w1"] });
  const recycle: Call = (pool) => pool.recycle({ name: "w1" });
  const close: Call = (pool) => pool.close({ name: "w1" });

  /** The live slots w1 to w3, each with a conversation that `restore` would resume, and the task #1, which w1 is on with `onTask`. */
  async function threeSlots({ onTask = false } = {}) {
    const context = setup();
    const { mac, pool, rosterRoot, directory } = context;
    await pool.init({ names: ["w1", "w2", "w3"] });
    pool.board.create({ title: "Ship" });
    if (onTask) await pool.dispatch({ task: 1, slot: "w1" });
    const slots = ["w1", "w2", "w3"].map((name) => ({ name, sessionId: mac.session(name).sessionId!, state: "idle", seenAt: "2026-12-01T00:00:00.000Z", worked: true }));
    for (const { sessionId } of slots) mac.appendTurnRecord(sessionId, modelTurn(sessionId));
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots });
    /** Ends the session of the slot, as when the owner closes its window. */
    const end = (name: string) => mac.endSession(mac.session(name).pid!);
    /** Has another call take its step, for 4 more seconds: the end of w3's session. */
    const busyWithAnother = async () => {
      mac.endsAfterMs = 5000;
      const closing = pool.close({ name: "w3" });
      await mac.clock.sleep(1000);
      return { closing };
    };
    const w1 = async () => (await pool.status()).text.split("\n").find((line) => line.startsWith("w1:"));
    return { ...context, end, busyWithAnother, w1 };
  }

  // claude-session-pool::US-001/AC-05, claude-session-pool::US-008/AC-04, task-board::REQ-002/AC-01
  it.each<{ name: string; call: Call; says: (session: string) => string }>([
    { name: "open", call: open, says: () => 'A live session already answers to "w1"' },
    { name: "init", call: (pool) => pool.init({ names: ["w1"] }), says: () => 'w1: failed. A live session already answers to "w1"' },
    { name: "restore", call: restore, says: (session) => `w1: not restored. The slot "w1" is idle, session ${session}, not gone; nothing was opened.` },
    { name: "recycle", call: recycle, says: (session) => `The slot "w1" was gone and is now idle, session ${session}: its session came back while this call waited its turn. Nothing was done.` },
    { name: "close", call: close, says: (session) => `The slot "w1" was gone and is now idle, session ${session}: its session came back while this call waited its turn. Nothing was done.` },
  ])("$name leaves a gone slot alone whose worker came back before the call's turn, and the worker keeps its task", async ({ call, says }) => {
    const { mac, pool, directory, end, busyWithAnother, w1 } = await threeSlots({ onTask: true });
    const sessionId = mac.session("w1").sessionId!;
    end("w1");
    const { closing } = await busyWithAnother();

    const waiting = call(pool);
    await mac.clock.sleep(1000);
    const back = mac.addSession({ name: "w1", cwd: directory, sessionId });
    await closing;
    const outcome = await waiting;

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain(says(sessionId));
    expect([mac.launches.length, mac.terminated.includes(back.pid!)]).toEqual([3, false]);
    expect(await w1()).toBe(`w1: idle, session ${sessionId}; on task #1`);
  });

  // claude-session-pool::US-006/AC-03
  it.each([{ name: "recycle", call: recycle }, { name: "close", call: close }])("$name without force ends no session that started a turn before the call's turn", async ({ call }) => {
    const { mac, pool, busyWithAnother, w1 } = await threeSlots({ onTask: true });
    const worker = mac.session("w1");
    const { closing } = await busyWithAnother();

    const waiting = call(pool);
    await mac.clock.sleep(1000);
    worker.status = "busy";
    await closing;

    expect(await waiting).toEqual({ ok: false, text: 'The slot "w1" is busy; it was not closed. Pass force to close it anyway.' });
    expect(mac.terminated).not.toContain(worker.pid);
    expect(await w1()).toBe(`w1: busy, session ${worker.sessionId}; on task #1`);
  });

  // claude-session-pool::US-006/AC-03: Terminal can take long to say which window hosts the session.
  it.each([{ name: "recycle", call: recycle }, { name: "close", call: close }])("$name without force ends no session that started a turn while Terminal was asked for its window", async ({ call }) => {
    const { mac, pool, w1 } = await threeSlots({ onTask: true });
    const worker = mac.session("w1");
    mac.tabLookupMs = 5000;

    const closing = call(pool);
    await mac.clock.sleep(2000);
    worker.status = "busy";

    expect(await closing).toEqual({ ok: false, text: 'The slot "w1" is busy; it was not closed. Pass force to close it anyway.' });
    expect(mac.terminated).toEqual([]);
    expect(await w1()).toBe(`w1: busy, session ${worker.sessionId}; on task #1`);
  });

  // task-conversation::REQ-002/AC-03, claude-session-pool::US-006/AC-04: as when the owner closes the window of the slot's session and starts another by hand.
  it.each([
    { name: "recycle", call: (pool: Pool, force: boolean) => pool.recycle({ name: "w1", force }), before: "" },
    { name: "close", call: (pool: Pool, force: boolean) => pool.close({ name: "w1", force }), before: "" },
    { name: "restore", call: (pool: Pool, force: boolean) => pool.restore({ names: ["w1"], force }), before: "w1: not restored. " },
  ].flatMap((each) => [{ ...each, when: "Terminal was asked for its window" }, { ...each, when: "the call waited for its turn" }]))("$name ends no session, also with force, that has taken the place of the slot's while $when", async ({ call, before, when }) => {
    for (const force of [false, true]) {
      const { mac, pool, directory, end, busyWithAnother } = await threeSlots({ onTask: true });
      const worker = mac.session("w1");
      // Away from its task's conversation, for which `restore` would end it.
      worker.sessionId = OTHER_SESSION;
      const other = when.startsWith("Terminal") ? undefined : (await busyWithAnother()).closing;
      if (other === undefined) mac.tabLookupMs = 5000;
      const started = mac.launches.length;
      const ended = [...mac.terminated];

      const calling = call(pool, force);
      await mac.clock.sleep(2000);
      end("w1");
      const next = mac.addSession({ name: "w1", cwd: directory });

      expect(await calling).toEqual({
        ok: false,
        text: `${before}The slot "w1" is now idle, session ${next.sessionId}, in another process (pid ${next.pid}, not ${worker.pid}): that session came after this call had begun. Nothing was done.`,
      });
      await other;
      expect([mac.terminated, mac.launches.length, mac.session("w1").pid]).toEqual([ended, started, next.pid]);
      expect(pool.board.list()).toBe("#1 Ship\n  status: dispatched\n  slot: w1 (on it)");
    }
  });

  // task-conversation::REQ-004/AC-04, task-board::REQ-002/AC-01: the step of the call would take the dispatch from the slot again.
  it.each<{ name: string; call: Call; gone: string[]; does: string }>([
    { name: "open", call: open, gone: ["w1"], does: "starting" },
    { name: "restore", call: restore, gone: ["w1"], does: "starting" },
    { name: "init, which opens another slot first,", call: (pool) => pool.init({ names: ["w2", "w1"] }), gone: ["w1", "w2"], does: "starting" },
    { name: "recycle", call: recycle, gone: [], does: "replacing" },
  ])("a dispatch to a slot at which $name is at work is refused at once and changes nothing, until the call is done", async ({ call, gone, does }) => {
    const { mac, pool, end, busyWithAnother } = await threeSlots();
    gone.forEach(end);
    const refusal = { ok: false, text: `Another call is at work on the slot "w1": it is ${does} the slot's session. Task #1 was not dispatched, and nothing was changed on the board.` };
    const { closing } = await busyWithAnother();
    const at = mac.now;

    const running = call(pool);
    const whileItWaits = await pool.dispatch({ task: 1, slot: "w1" });
    const refusedAt = mac.now;
    await closing;
    await mac.clock.sleep(1000);
    const whileItStarts = await pool.dispatch({ task: 1, slot: "w1" });

    expect([whileItWaits, refusedAt]).toEqual([refusal, at]);
    expect(whileItStarts).toEqual(refusal);
    expect((await running).ok).toBe(true);
    expect(pool.board.list()).toBe("#1 Ship\n  status: ready");
    expect((await pool.dispatch({ task: 1, slot: "w1" })).ok).toBe(true);
  });

  // task-conversation::REQ-004/AC-04
  it("an open that comes after a dispatch, while that still looks at the slot, is refused, and the dispatch goes on", async () => {
    const { mac, pool, end, w1 } = await threeSlots();
    end("w1");
    const list = mac.lister.list.bind(mac.lister);
    mac.lister.list = async () => {
      await mac.clock.sleep(100);
      return list();
    };

    const dispatched = pool.dispatch({ task: 1, slot: "w1" });
    await mac.clock.sleep(50);
    const opened = pool.open({ name: "w1" });

    expect(await opened).toEqual({ ok: false, text: 'Another call is at work on the slot "w1": it is starting the slot\'s session. Nothing was ended or opened.' });
    expect((await dispatched).ok).toBe(true);
    expect(await w1()).toMatch(/^w1: idle, session \S+; on task #1$/);
  });

  // task-board::US-002/AC-01
  it.each<{ name: string; call: Call }>([
    { name: "open", call: open },
    { name: "init", call: (pool) => pool.init({ names: ["w1", "w2"] }) },
    { name: "restore", call: restore },
  ])("a dispatch to a live slot is not refused for $name, which starts nothing there", async ({ call }) => {
    const { mac, pool, end, busyWithAnother, w1 } = await threeSlots();
    end("w2");
    const { closing } = await busyWithAnother();

    const dispatched = pool.dispatch({ task: 1, slot: "w1" });
    await mac.clock.sleep(500);
    const refused = call(pool);
    await closing;

    expect((await dispatched).ok).toBe(true);
    expect((await refused).ok).toBe(false);
    expect(await w1()).toMatch(/; on task #1$/);
  });

  // claude-session-pool::US-006/AC-06
  it("an open is refused at once while recycle ends the slot's session, and recycle starts the next one with its own arguments", async () => {
    const { mac, pool } = await threeSlots();

    const recycling = pool.recycle({ name: "w1", model: "sonnet" });
    await mac.clock.sleep(500);
    const at = mac.now;
    const opened = await pool.open({ name: "w1" });

    expect([opened, mac.now]).toEqual([{ ok: false, text: 'Another call is at work on the slot "w1": it is replacing the slot\'s session. Nothing was ended or opened.' }, at]);
    expect((await recycling).ok).toBe(true);
    expect(mac.session("w1").model).toBe("sonnet");
  });

  // claude-session-pool::US-001/AC-06
  it("an open that waited for the close of its slot does not put the slot back when the new session is not idle in time", async () => {
    const { mac, pool, rosterRoot, directory } = await threeSlots();
    mac.startupMs = undefined;

    const closing = pool.close({ name: "w1" });
    await mac.clock.sleep(500);
    const opening = pool.open({ name: "w1" });

    expect((await closing).ok).toBe(true);
    expect((await opening).text).toContain('Its window was left open and "w1" was not added to the roster.');
    expect(new RosterStore(rosterRoot, directory).read().map((slot) => slot.name)).toEqual(["w2", "w3"]);
  });
});

// task-conversation::REQ-005, session-workspace::REQ-002/AC-08; docs/specs/session-workspace.md, "A dispatcher changes its roster while a restore brings back its workers"
describe("a session that was started for the slot and that Claude Code does not list", () => {
  type Refused = { name: string; call: (pool: Pool) => ReturnType<Pool["open"]>; before?: string; nothing: string };
  const REFUSED: Refused[] = [
    { name: "open", call: (pool) => pool.open({ name: "w1" }), nothing: "Nothing was opened." },
    { name: "init", call: (pool) => pool.init({ names: ["w1"] }), before: "w1: failed. ", nothing: "Nothing was opened." },
    { name: "restore", call: (pool) => pool.restore({ names: ["w1"] }), before: "w1: not restored. ", nothing: "Nothing was opened." },
    { name: "recycle", call: (pool) => pool.recycle({ name: "w1" }), nothing: "Nothing was done." },
    { name: "close", call: (pool) => pool.close({ name: "w1" }), nothing: "Nothing was done." },
  ];

  /** The slot w1 on a task, whose session has ended and for which the desktop app's restore has started another, `secondsAgo` seconds ago, that asks a question at its start. */
  async function startedBeside(secondsAgo: number) {
    const context = setup();
    const { mac, pool, directory, rosterRoot } = context;
    await pool.open({ name: "w1" });
    const sessionId = mac.session("w1").sessionId!;
    pool.board.create({ title: "Ship" });
    await pool.dispatch({ task: 1, slot: "w1" });
    mac.appendTurnRecord(sessionId, modelTurn(sessionId));
    mac.endSession(mac.session("w1").pid!);
    mac.asksAtStart = true;
    const started = mac.startBeside({ directory, argv: ["claude", "-n", "w1"], slot: "w1" }, secondsAgo);
    mac.asksAtStart = false;
    const roster = new RosterStore(rosterRoot, directory);
    const state = () => ({ launches: mac.launches.length, ended: [...mac.terminated], closed: [...mac.closedWindows], roster: roster.read(), board: pool.board.list() });
    return { ...context, started, last: sessionId, state };
  }

  it.each(REFUSED)("keeps $name from the gone slot, which keeps its task, while it may still be coming up, and no longer once its window has closed", async ({ call, before = "", nothing }) => {
    const { mac, pool, started, state } = await startedBeside(12);
    const was = state();

    expect(await call(pool)).toEqual({ ok: false, text: `${before}A session was started for the slot "w1" 12 seconds ago, and Claude Code does not list it yet. ${nothing}` });
    expect(state()).toEqual(was);
    expect(was.board).toBe("#1 Ship\n  status: dispatched\n  slot: w1 (on it)");

    mac.endSession(started.pid!);
    expect((await call(pool)).ok).toBe(true);
  });

  it.each(REFUSED)("keeps $name from the slot however long it waits for an answer, saying what its window shows", async ({ call, before = "", nothing }) => {
    const { mac, pool, started, state } = await startedBeside(7200);
    const was = state();

    expect(await call(pool)).toEqual({
      ok: false,
      text: `${before}A session was started for the slot "w1" 120 minutes ago, and Claude Code does not list it: it waits for an answer in its Terminal window, or is about to end. ${nothing} Once it is answered there, the slot has its session again; close or recycle with force ends it. The window shows:\n> Trust this folder?\n> ❯ No, exit\n>   Yes, I trust this folder`,
    });
    expect(state()).toEqual(was);
    mac.answer("w1");
    expect((await pool.status()).text).toMatch(new RegExp(`^w1: idle, session ${started.sessionId}; on task #1`));
  });

  // task-conversation::REQ-005/AC-01: what the pool's records say of the slot's last conversation does not go before it.
  it.each<{ what: string; look?: { sessionId?: string; worked?: boolean }[]; endedSessionId?: (last: string) => string }>([
    { what: "the pool has no look record" },
    { what: "the look record has no entry for the slot", look: [] },
    { what: "the look record says that the slot's conversation had no work in it", look: [{ worked: false }] },
    { what: "the look record names the conversation that recycle ended for the slot", look: [{}], endedSessionId: (last) => last },
    { what: "the transcript of the conversation that the look record names cannot be found", look: [{ sessionId: OTHER_SESSION }] },
  ])("keeps restore from the slot, called with its name or without names, where $what", async ({ look, endedSessionId }) => {
    const { pool, directory, rosterRoot, last, state } = await startedBeside(12);
    pool.board.setStatus({ task: 1, status: "completed" });
    const roster = new RosterStore(rosterRoot, directory);
    if (endedSessionId) roster.write(roster.read().map((slot) => ({ ...slot, endedSessionId: endedSessionId(last) })));
    const slots = look?.map((entry) => ({ name: "w1", sessionId: last, state: "idle", seenAt: "2026-12-31T02:59:00.000Z", worked: true, ...entry }));
    if (slots) writeLookRecord(rosterRoot, directory, { version: 1, directory, slots });
    const was = state();

    for (const names of [["w1"], undefined]) {
      expect(await pool.restore({ names })).toEqual({ ok: false, text: 'w1: not restored. A session was started for the slot "w1" 12 seconds ago, and Claude Code does not list it yet. Nothing was opened.' });
    }
    expect(state()).toEqual(was);
  });

  // task-conversation::REQ-005/AC-01
  it("keeps every call from the slot also while a live session in another directory has the slot's name", async () => {
    const { mac, pool, state } = await startedBeside(12);
    mac.addSession({ name: "w1", cwd: "/elsewhere" });
    const was = state();

    for (const { call, before = "", nothing } of REFUSED) {
      expect(await call(pool)).toEqual({ ok: false, text: `${before}A session was started for the slot "w1" 12 seconds ago, and Claude Code does not list it yet. ${nothing}` });
    }
    expect(state()).toEqual(was);
  });

  // task-conversation::REQ-005/AC-02
  it("is ended with its window by close with force, which takes the slot from the roster, and by recycle with force, which opens another", async () => {
    for (const secondsAgo of [12, 7200]) {
      const closed = await startedBeside(secondsAgo);
      const { pid } = closed.started;
      const window = closed.mac.windowOf(closed.started).id;
      expect(await closed.pool.close({ name: "w1", force: true })).toEqual({ ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window was closed.` });
      expect(closed.state()).toMatchObject({ ended: [pid], closed: [window], roster: [], board: "#1 Ship\n  status: ready" });

      const recycled = await startedBeside(secondsAgo);
      const outcome = await recycled.pool.recycle({ name: "w1", force: true });
      expect(outcome).toEqual({ ok: true, text: `Closed "w1": its session (pid ${recycled.started.pid}) ended. Its Terminal window was closed.\nOpened "w1": idle, session ${recycled.mac.session("w1").sessionId}.` });
      expect(recycled.state()).toMatchObject({ ended: [recycled.started.pid], roster: [{ name: "w1", pid: recycled.mac.session("w1").pid }] });
    }
  });

  // task-conversation::REQ-005/AC-02; the failure row "A start-up file of the login shell".
  it("is ended by close and recycle with force also where the owner's login shell waits in a start-up file and ignores the request to end, in the app's tmux server alone", async () => {
    const { mac, poolIn, directory } = setup();
    const pool = poolIn(directory, { sessionName: "atlas.d1", workerArguments: () => [] });
    const named = "atlas.d1.w1";
    mac.closingEndsSession = true;
    await pool.open({ name: "w1" });
    for (const tool of ["recycle", "close"] as const) {
      mac.endSession(mac.session(named).pid!);
      mac.asksAtStart = true;
      const waiting = mac.startBeside({ directory, argv: ["claude", "-n", named], slot: "w1" }, 600);
      mac.asksAtStart = false;
      const window = mac.windowOf(waiting).id;
      mac.endsWhenAsked = false;

      const outcome = await pool[tool]({ name: "w1", force: true });

      expect(outcome).toEqual({ ok: true, text: expect.stringMatching(new RegExp(`^Closed "w1": its session \\(pid ${waiting.pid}\\) ended\\. Its tmux session was closed\\.${tool === "close" ? "$" : '\\nOpened "w1"'}`)) as unknown });
      expect(mac.closedWindows).toContain(window);
      mac.endsWhenAsked = true;
    }
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  /** The app's pool with w1, whose session waits in a start-up file of the login shell: that ignores the request to end. */
  async function waitingInShell() {
    const { mac, poolIn, directory } = setup();
    const pool = poolIn(directory, { sessionName: "atlas.d1", workerArguments: () => [] });
    mac.closingEndsSession = true;
    await pool.open({ name: "w1" });
    mac.endSession(mac.session("atlas.d1.w1").pid!);
    mac.asksAtStart = true;
    const waiting = mac.startBeside({ directory, argv: ["claude", "-n", "atlas.d1.w1"], slot: "w1" }, 600);
    mac.endsWhenAsked = false;
    return { mac, pool, pid: waiting.pid!, window: mac.windowOf(waiting).id, unended: `The session of the slot "w1" (pid ${waiting.pid}) had not exited 15 seconds after it was asked to end` };
  }

  // task-conversation::REQ-005/AC-02, claude-session-pool::US-006/AC-05
  it("is asked again, and not ended with its tmux session, where the shell has been answered and Claude Code lists it 15 seconds after the request", async () => {
    for (const endsThen of [true, false]) {
      const { mac, pool, pid, window, unended } = await waitingInShell();
      mac.at(5000, () => mac.answer("w1"));
      mac.at(14_000, () => (mac.endsWhenAsked = endsThen));

      expect(await pool.close({ name: "w1", force: true })).toEqual(
        endsThen
          ? { ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its tmux session was closed.` }
          : { ok: false, text: `${unended}. The slot stays in the roster and no window was closed.` },
      );

      expect(mac.terminated).toEqual([pid, pid]);
      expect(mac.closedWindows).toEqual(endsThen ? [window] : []);
      expect((await pool.status()).text).toMatch(endsThen ? NO_SLOTS : /^w1: idle/);
    }
  });

  // task-conversation::REQ-005/AC-02
  it.each([
    {
      when: "the sessions cannot be listed then",
      arrange: (mac: FakeMac) => mac.at(14_000, () => (mac.listingFailure = "claude agents --json failed.")),
      why: ", and its tmux session could not be closed: claude agents --json failed. The slot stays in the roster.",
    },
    {
      when: "its tmux session cannot be closed",
      arrange: (mac: FakeMac) => void (mac.closeFailure = "tmux kill-session failed."),
      why: ", and its tmux session could not be closed: tmux kill-session failed. The slot stays in the roster.",
    },
    {
      when: "it outlives its tmux session",
      arrange: (mac: FakeMac) => void (mac.terminal.close = () => Promise.resolve()),
      why: ", nor 15 seconds after its tmux session was closed. The slot stays in the roster.",
    },
  ])("keeps its slot, and starts no other for a recycle, when the shell has ignored the request to end and $when", async ({ arrange, why }) => {
    for (const tool of ["close", "recycle"] as const) {
      const { mac, pool, pid, unended } = await waitingInShell();
      arrange(mac);

      expect(await pool[tool]({ name: "w1", force: true })).toEqual({ ok: false, text: `${unended}${why}` });

      mac.listingFailure = undefined;
      expect(mac.unlistedSession("w1").pid).toBe(pid);
      expect((await pool.status()).text).toMatch(/^w1: gone/);
    }
  });

  it("is not ended by a close with force that began before it was started", async () => {
    const { mac, pool, directory } = setup();
    await pool.init({ names: ["w1", "w2"] });
    mac.endSession(mac.session("w1").pid!);

    // The other call waits for its turn while this one ends the session of w2.
    const first = pool.close({ name: "w2" });
    const closing = pool.close({ name: "w1", force: true });
    await mac.clock.sleep(1000);
    const { pid } = mac.startBeside({ directory, argv: ["claude", "-n", "w1"], slot: "w1" });

    expect(await closing).toEqual({ ok: false, text: `A session was started for the slot "w1" after this call had begun (pid ${pid}), and Claude Code does not list it yet. Nothing was done.` });
    expect((await first).ok).toBe(true);
    expect(mac.terminated).not.toContain(pid);
  });

  it("does not keep a call from the slot whose session the owner has given another name, nor one from the slot that a program of its ended session has not left yet", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.session("w1").name = "renamed";
    expect((await pool.open({ name: "w1" })).ok).toBe(true);

    mac.childrenOutliveMs = "forever";
    mac.endSession(mac.session("w1").pid!);
    expect((await pool.open({ name: "w1" })).ok).toBe(true);
  });

  // docs/specs/session-workspace.md, "A worker's tmux session"
  it("keeps a call from the slot also while it is about to start where the last one has ended, with force too", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.endSession(mac.session("w1").pid!);
    mac.aboutToStart = 2;

    for (const call of [() => pool.open({ name: "w1" }), () => pool.close({ name: "w1", force: true })]) {
      expect((await call()).text).toMatch(/^A session was started for the slot "w1" 2 seconds ago, and Claude Code does not list it yet\. Nothing was (opened|done)\.$/);
    }
  });

  // claude-session-pool::US-001/AC-03, session-workspace::REQ-002/AC-02
  it.each<{ kind: string; app?: PoolDeps["app"]; named: string; says: string; takesIn: (pool: Pool, mac: FakeMac) => Promise<unknown> }>([
    { kind: "the start-up command", named: "w1", says: "adopt takes it in", takesIn: (pool) => pool.adopt({ name: "w1" }) },
    {
      kind: "the desktop app",
      app: { sessionName: "atlas.d1", workerArguments: () => [] },
      named: "atlas.d1.w1",
      says: "end it there, and open the slot again",
      takesIn: (pool, mac) => (mac.endSession(mac.session("atlas.d1.w1").pid!), pool.open({ name: "w1" })),
    },
  ])("under a name that is not in the roster is ended by no call, and the refusal says how the slot comes to be, for a dispatcher session of $kind", async ({ app, named, says, takesIn }) => {
    const { mac, poolIn, directory } = setup();
    const pool = poolIn(directory, app);
    mac.asksAtStart = true;
    const first = await pool.open({ name: "w1" });
    await mac.clock.sleep(1000);
    mac.asksAtStart = false;

    const second = await pool.open({ name: "w1" });

    expect(first.text).toContain('Its window was left open and "w1" was not added to the roster. Claude Code does not list it, so it may wait for an answer there, and no other session is started for the slot while it runs. The window shows:');
    expect(second.text).toContain(`Nothing was opened. Once it is answered there, the session answers to "${named}" without being in the roster: ${says}. The window shows:`);
    expect(mac.launches).toHaveLength(1);

    mac.answer("w1");
    expect((await pool.open({ name: "w1" })).ok).toBe(false);
    expect((await pool.status()).text).toBe(NO_SLOTS);
    expect(await takesIn(pool, mac)).toMatchObject({ ok: true });
    expect((await pool.status()).text).toMatch(/^w1: idle, /);
  });
});

describe("argument validation", () => {
  it.each(["", "two words", "-leading-dash", "semi;colon", "quote'", "x".repeat(65)])(
    "refuses the slot name %j before anything is run",
    async (name) => {
      const { mac, pool } = setup();

      const outcomes = [
        await pool.open({ name }),
        await pool.init({ names: [name] }),
        await pool.adopt({ name }),
        await pool.clear({ name }),
        await pool.compact({ name }),
        await pool.close({ name }),
        await pool.recycle({ name }),
        await pool.release({ name }),
        await pool.restore({ names: [name] }),
        await pool.dispatch({ task: 1, slot: name }),
      ];

      expect(outcomes).toEqual(outcomes.map(() => ({ ok: false, text: expect.stringContaining("is not a valid slot name") as unknown })));
      expect([mac.launches, mac.typed, mac.terminated]).toEqual([[], [], []]);
    },
  );

  it.each([
    { model: "opus;x", complaint: "is not a valid model" },
    { model: "", complaint: "is not a valid model" },
    { permissionMode: "bypassPermissions", complaint: "is not an allowed permission mode" },
    { permissionMode: "yolo", complaint: "is not an allowed permission mode" },
    { effort: "extreme", complaint: "is not an allowed effort" },
    { effort: "high --dangerously-skip-permissions", complaint: "is not an allowed effort" },
  ])("refuses $model$permissionMode$effort before anything is run", async ({ complaint, ...argument }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const launchesBefore = mac.launches.length;

    const opened = await pool.open({ name: "w2", ...argument });
    const recycled = await pool.recycle({ name: "w1", ...argument });
    const restored = await pool.restore({ ...argument });

    expect([opened.ok, recycled.ok, restored.ok]).toEqual([false, false, false]);
    expect(opened.text).toContain(complaint);
    expect(recycled.text).toContain(complaint);
    expect(restored.text).toContain(complaint);
    expect(mac.launches).toHaveLength(launchesBefore);
    expect(mac.terminated).toEqual([]);
  });

  it("accepts a 64-character name and a model alias with brackets", async () => {
    const { mac, pool } = setup();
    const name = `w${"1".repeat(63)}`;

    const outcome = await pool.open({ name, model: "opus[1m]" });

    expect(outcome.ok).toBe(true);
    expect(mac.session(name).model).toBe("opus[1m]");
  });

  // claude-session-pool::CON-003/AC-02
  it.each(["magpie/claude-sonnet-4.5:beta@2+x", "a".repeat(128)])("passes the model %s as given, in one argument", async (model) => {
    const { mac, pool, directory } = setup();

    const outcome = await pool.open({ name: "w1", model });

    expect(outcome.ok).toBe(true);
    expect(mac.launches[0]).toEqual({ directory, argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION, "--model", model, "--permission-mode", "auto"], slot: "w1" });
  });

  it.each([`m${"a".repeat(128)}`, "opus$(id)", "opus`id`", "opus x", "opus\nx"])("refuses the model %j before anything is run", async (model) => {
    const { mac, pool } = setup();

    const outcome = await pool.open({ name: "w1", model });

    expect(outcome.ok).toBe(false);
    expect(mac.launches).toEqual([]);
  });
});

describe("adopt", () => {
  it("registers a session the owner opened and leaves the session untouched", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    const sessionIdBefore = session.sessionId;

    const outcome = await pool.adopt({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: `Adopted "w1": idle, session ${sessionIdBefore}.` });
    expect((await pool.status()).text).toBe(`w1: idle, session ${sessionIdBefore}; holds no task`);
    expect([mac.typed, mac.terminated, mac.launches]).toEqual([[], [], []]);
  });

  it.each([
    { reason: "no session answers to the name", arrange: () => undefined, complaint: "No live interactive session" },
    {
      reason: "the session runs in another directory",
      arrange: ({ mac, elsewhere }: ReturnType<typeof setup>) => mac.addSession({ name: "w1", cwd: elsewhere }),
      complaint: "not in this pool's directory",
    },
    {
      reason: "two sessions in the pool directory answer to it",
      arrange: ({ mac, directory }: ReturnType<typeof setup>) => {
        mac.addSession({ name: "w1", cwd: directory });
        mac.addSession({ name: "w1", cwd: directory });
      },
      complaint: "2 sessions",
    },
    {
      reason: "it is the dispatcher session",
      arrange: ({ mac, directory }: ReturnType<typeof setup>) => mac.addSession({ name: "w1", cwd: directory, pid: DISPATCHER_PID }),
      complaint: "dispatcher session itself",
    },
    {
      reason: "it does not run in a Terminal window",
      arrange: ({ mac, directory }: ReturnType<typeof setup>) => mac.addSession({ name: "w1", cwd: directory, tty: "/dev/ttys999" }),
      complaint: "does not run in a Terminal window",
    },
  ])("refuses when $reason", async ({ arrange, complaint }) => {
    const context = setup();
    arrange(context);

    const outcome = await context.pool.adopt({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain(complaint);
    expect((await context.pool.status()).text).toBe(NO_SLOTS);
  });

  it("registers the slot once when two adopts of the same name arrive together", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });

    const outcomes = await Promise.all([pool.adopt({ name: "w1" }), pool.adopt({ name: "w1" })]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect((await pool.status()).text).toBe(`w1: idle, session ${session.sessionId}; holds no task`);
  });

  it("recognises a session whose directory is spelled through a symbolic link", async () => {
    const { mac, pool, directory, home } = setup();
    const link = join(home, "link-to-project");
    symlinkSync(directory, link);
    mac.addSession({ name: "w1", cwd: link });

    expect((await pool.adopt({ name: "w1" })).ok).toBe(true);
  });

  it("succeeds without changing anything when the name is already a slot", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });

    const outcome = await pool.adopt({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: '"w1" is already a slot; nothing changed.' });
    expect((await pool.status()).text).toBe(`w1: idle, session ${session.sessionId}; holds no task`);
  });
});

describe("status", () => {
  it("lists every slot with its state, its session ID and what a waiting session waits for", async () => {
    const { mac, pool, directory } = setup();
    const idle = mac.addSession({ name: "w1", cwd: directory });
    const busy = mac.addSession({ name: "w2", cwd: directory, status: "busy" });
    const waiting = mac.addSession({ name: "w3", cwd: directory, status: "waiting", waitingFor: "permission prompt" });
    for (const name of ["w1", "w2", "w3"]) await pool.adopt({ name });

    const outcome = await pool.status();

    expect(outcome.text).toBe(
      [
        `w1: idle, session ${idle.sessionId}; holds no task`,
        `w2: busy, session ${busy.sessionId}; holds no task`,
        `w3: waiting for permission prompt, session ${waiting.sessionId}; holds no task`,
      ].join("\n"),
    );
  });

  it("lists a slot whose session has ended as gone and keeps it in the roster", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.endSession(session.pid!);

    expect((await pool.status()).text).toBe("w1: gone; holds no task");
    expect((await pool.status()).text).toBe("w1: gone; holds no task");
  });

  it("does not take a session in another directory, or a background session, for a gone slot's session", async () => {
    const { mac, pool, directory, elsewhere } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.endSession(session.pid!);
    mac.addSession({ name: "w1", cwd: elsewhere });
    mac.addSession({ name: "w1", cwd: directory, kind: "background" });

    expect((await pool.status()).text).toBe("w1: gone; holds no task");
    expect((await pool.clear({ name: "w1" })).text).toBe('The slot "w1" is gone; nothing was typed or written.');
    expect(mac.typed).toEqual([]);
  });

  it("lists a slot that two sessions in the pool directory answer to as ambiguous", async () => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.addSession({ name: "w1", cwd: directory });

    expect((await pool.status()).text).toBe("w1: ambiguous, 2 sessions answer to this name; holds no task");
  });
});

describe("status, with the pool's look record", () => {
  const SEEN_AT = "2026-11-22T02:59:00.000Z";
  /** A pool with the slots w1 (gone) and w2 (live), and a look record holding an entry for each. */
  async function poolWithEntries(worked: boolean) {
    const context = setup();
    const { mac, pool, directory } = context;
    const ended = mac.addSession({ name: "w1", cwd: directory });
    const live = mac.addSession({ name: "w2", cwd: directory, status: "busy" });
    await pool.adopt({ name: "w1" });
    await pool.adopt({ name: "w2" });
    mac.endSession(ended.pid!);
    const real = realpathSync(directory);
    const entries = [
      { name: "w1", sessionId: ended.sessionId, state: "busy", seenAt: SEEN_AT, worked },
      { name: "w2", sessionId: OTHER_SESSION, state: "idle", seenAt: SEEN_AT, worked: true },
    ];
    writeLookRecord(context.rosterRoot, real, { version: 1, directory: real, slots: entries });
    return { ...context, ended, live, real, entries };
  }

  it.each([
    ["work", true],
    ["no work", false],
  ])("states for a gone slot its entry's session ID, state and time, and that its conversation had %s in it", async (said, worked) => {
    const { pool, ended, live } = await poolWithEntries(worked);

    expect((await pool.status()).text).toBe(
      [`w1: gone, last seen busy at ${SEEN_AT}, session ${ended.sessionId}, whose conversation had ${said} in it; holds no task`, `w2: busy, session ${live.sessionId}; holds no task`].join("\n"),
    );
  });

  it("lists an ambiguous slot that has an entry as ambiguous alone", async () => {
    const { mac, pool, directory } = await poolWithEntries(true);
    mac.addSession({ name: "w2", cwd: directory });

    expect((await pool.status()).text).toMatch(/\nw2: ambiguous, 2 sessions answer to this name; holds no task$/);
  });

  it("lists a gone slot that has no entry as gone alone", async () => {
    const { mac, pool, directory, rosterRoot } = setup();
    const ended = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.endSession(ended.pid!);
    const real = realpathSync(directory);
    writeLookRecord(rosterRoot, real, { version: 1, directory: real, slots: [{ name: "w2", sessionId: OTHER_SESSION, state: "idle", seenAt: SEEN_AT, worked: true }] });

    expect((await pool.status()).text).toBe("w1: gone; holds no task");
  });

  it.each([
    ["there is none", () => undefined],
    ["it is not JSON", () => "{\"version\":1,"],
    ["its version is not 1", (record: Record<string, unknown>) => ({ ...record, version: 2 })],
    ["it belongs to another directory", (record: Record<string, unknown>) => ({ ...record, directory: "/elsewhere" })],
    ["an entry's name is not a slot name", (record: { slots: object[] }) => ({ ...record, slots: [...record.slots, { ...record.slots[0], name: "-w3" }] })],
    ["an entry's session ID is not in the form of one", (record: { slots: object[] }) => ({ ...record, slots: [...record.slots, { ...record.slots[0], name: "w3", sessionId: "s-1" }] })],
  ])("lists a gone slot as gone alone when the look record cannot be used: %s", async (_, change) => {
    const { pool, rosterRoot, real, entries, live } = await poolWithEntries(true);
    const changed = change({ version: 1, directory: real, slots: entries } as never) as unknown;
    if (changed === undefined) rmSync(join(rosterRoot, "pool-states"), { recursive: true });
    else writeLookRecord(rosterRoot, real, changed);

    expect((await pool.status()).text).toBe(`w1: gone; holds no task\nw2: busy, session ${live.sessionId}; holds no task`);
  });
});

describe("clear, in a session in which the plugin's mod runs", () => {
  it("writes a clear order instead of typing, and returns once the session ID has changed", async () => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    const { sessionId: oldId, pid } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));
    const start = mac.now;

    const outcome = await pool.clear({ name: "w1" });

    const newId = mac.session("w1").sessionId;
    expect(newId).not.toBe(oldId);
    expect(outcome).toEqual({ ok: true, text: `Cleared "w1": session ${oldId} was replaced by session ${newId}. Delivered as a clear order; nothing was typed.` });
    expect(mac.typed).toEqual([]);
    expect(mac.ordersSeen).toEqual([
      { at: start, file: `${oldId}.json`, content: { version: 1, sessionId: oldId, requestedAt: new Date(start).toISOString() } },
    ]);
    expect(standingOrders()).toEqual([]);
    expect(mac.session("w1").pid).toBe(pid);
    expect(window.open).toBe(true);
  });

  it("types the command when the hook record names the session's previous session ID", async () => {
    const { mac, pool } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    // The session got a new session ID, and the plugin's hook has not yet written it into the hook record.
    mac.session("w1").sessionId = "00000000-0000-4000-8000-0000000000aa";

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain('Delivered by typing "/clear"');
    expect(mac.typed.map((entry) => entry.command)).toEqual(["/clear"]);
    expect(mac.ordersSeen).toEqual([]);
  });

  it("waits for a busy slot to become idle before it writes the order", async () => {
    const { mac, pool } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    const session = mac.session("w1");
    session.status = "busy";
    const start = mac.now;
    mac.at(20_000, () => {
      session.status = "idle";
    });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(mac.ordersSeen.map((order) => order.at - start)).toEqual([20_000]);
    expect(mac.typed).toEqual([]);
  });

  it.each([
    { status: "busy", waitingFor: undefined, described: "is busy" },
    { status: "waiting", waitingFor: "input needed", described: "is waiting for input needed" },
  ])("refuses and writes nothing when the slot $described for 60 seconds", async ({ status, waitingFor, described }) => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    Object.assign(mac.session("w1"), { status, waitingFor });
    const start = mac.now;

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain(`The slot "w1" ${described}`);
    expect(outcome.text).toContain("nothing was typed or written");
    expect(mac.now - start).toBe(60_000);
    expect([mac.ordersSeen, mac.typed, standingOrders()]).toEqual([[], [], []]);
  });

  it("refuses and writes nothing when the slot is gone or ambiguous", async () => {
    const { mac, pool, directory, standingOrders } = setup({ plugin: "hooks and mod" });
    for (const name of ["gone", "twice"]) {
      mac.addSession({ name, cwd: directory });
      await pool.adopt({ name });
    }
    mac.endSession(mac.session("gone").pid!);
    mac.addSession({ name: "twice", cwd: directory });

    const outcomes = await Promise.all(["gone", "twice"].map((name) => pool.clear({ name })));

    expect(outcomes.map((outcome) => outcome.text)).toEqual([
      'The slot "gone" is gone; nothing was typed or written.',
      'The slot "twice" is ambiguous, 2 sessions answer to this name; nothing was typed or written.',
    ]);
    expect([mac.ordersSeen, mac.typed, standingOrders()]).toEqual([[], [], []]);
  });

  it("writes each slot's order for its own session ID when two calls arrive together", async () => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    await pool.open({ name: "w2" });
    const oldIds = [mac.session("w1").sessionId, mac.session("w2").sessionId];

    const outcomes = await Promise.all([pool.clear({ name: "w1" }), pool.clear({ name: "w2" })]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect(mac.ordersSeen.map((order) => order.file).sort()).toEqual(oldIds.map((id) => `${id}.json`).sort());
    expect([mac.session("w1").sessionId, mac.session("w2").sessionId]).not.toContainEqual(oldIds[0]);
    expect(standingOrders()).toEqual([]);
  });

  it("writes no order for a session ID that could name a file elsewhere", async () => {
    const { mac, pool, directory, stateRoot, standingOrders } = setup({ plugin: "hooks and mod" });
    mac.addSession({ name: "w1", cwd: directory, sessionId: "../escaped" });
    await pool.adopt({ name: "w1" });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("is not a session ID, so no clear order was written for it");
    expect([existsSync(join(stateRoot, "escaped.json")), standingOrders(), mac.typed]).toEqual([false, [], []]);
  });

  it.each([
    { what: "Terminal cannot be scripted", spoil: (mac: FakeMac) => void (mac.terminalFailure = "Not authorized to send Apple events to Terminal. (-1743)") },
    { what: "no Terminal tab hosts the slot", spoil: (mac: FakeMac) => void (mac.windowOf(mac.session("w1")).open = false) },
  ])("delivers the order, which does not script Terminal, when $what", async ({ spoil }) => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    const oldId = mac.session("w1").sessionId;
    spoil(mac);

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain("Delivered as a clear order; nothing was typed.");
    expect(mac.session("w1").sessionId).not.toBe(oldId);
    expect([mac.typed, standingOrders()]).toEqual([[], []]);
  });
});

describe("clear, when the plugin's hooks run in the session and its mod does not", () => {
  it("reports the order as written and not confirmed 30 seconds after it was written, removes it and types nothing", async () => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks only" });
    await pool.open({ name: "w1" });
    const oldId = mac.session("w1").sessionId;
    const start = mac.now;

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome).toEqual({
      ok: false,
      text: `A clear order was written for the slot "w1", but its session ID was still ${oldId} after 30 seconds: not confirmed. The order was removed. Nothing was typed.`,
    });
    expect(mac.now - start).toBe(30_000);
    expect(mac.ordersSeen.map((order) => order.at)).toEqual([start]);
    expect([mac.typed, standingOrders()]).toEqual([[], []]);
  });

  it("says that the order could not be removed when it could not", async () => {
    const { mac, pool, ordersDirectory } = setup({ plugin: "hooks only" });
    await pool.open({ name: "w1" });
    mac.at(500, () => chmodSync(ordersDirectory, 0o555));

    try {
      const outcome = await pool.clear({ name: "w1" });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(/not confirmed\. The order could not be removed \(.+\); it applies to no session 60 seconds after it was written\. Nothing was typed\.$/);
    } finally {
      chmodSync(ordersDirectory, 0o755);
    }
  });

  it("returns at once when the slot's session disappears after the order was written", async () => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks only" });
    await pool.open({ name: "w1" });
    const pid = mac.session("w1").pid!;
    const start = mac.now;
    mac.at(500, () => mac.endSession(pid));

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: 'A clear order was written for the slot "w1", and the slot is now gone: not confirmed.' });
    expect(mac.now - start).toBe(1000);
    expect(standingOrders()).toEqual([]);
  });

  it("says that the order was written when the sessions cannot be listed until the limit", async () => {
    const { mac, pool, standingOrders } = setup({ plugin: "hooks only" });
    await pool.open({ name: "w1" });
    const start = mac.now;
    mac.at(500, () => {
      mac.listingFailure = "claude: command not found";
    });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toBe(
      'A clear order was written for the slot "w1", but the sessions could not be listed (claude: command not found) after 30 seconds: not confirmed. The order was removed. Nothing was typed.',
    );
    expect(mac.now - start).toBe(30_000);
    expect(standingOrders()).toEqual([]);
  });
});

describe("clear, when a turn starts after the order was written", () => {
  it("does not interrupt the turn, and the mod clears the session when the turn ends", async () => {
    const { mac, pool } = setup({ plugin: "hooks and mod" });
    await pool.open({ name: "w1" });
    const session = mac.session("w1");
    const oldId = session.sessionId;
    const start = mac.now;
    mac.at(500, () => {
      session.status = "busy";
    });
    mac.at(10_000, () => mac.endTurn(session));

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(session.sessionId).not.toBe(oldId);
    expect(mac.now - start).toBeGreaterThanOrEqual(10_000);
    expect(mac.typed).toEqual([]);
  });
});

describe("clear", () => {
  it("types /clear into the slot's tab, and says so, when no hook record shows that the plugin's hooks run in its session", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { sessionId: oldId, pid } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));

    const outcome = await pool.clear({ name: "w1" });

    const newId = mac.session("w1").sessionId;
    expect(newId).not.toBe(oldId);
    expect(outcome).toEqual({
      ok: true,
      text: `Cleared "w1": session ${oldId} was replaced by session ${newId}. Delivered by typing "/clear", because no hook record shows that the plugin's hooks run in this session.`,
    });
    expect(mac.typed.map(({ windowId, command }) => ({ windowId, command }))).toEqual([{ windowId: window.id, command: "/clear" }]);
    expect(mac.session("w1").pid).toBe(pid);
    expect(window.open).toBe(true);
  });

  it("reports the command as typed and not confirmed when the session ID is unchanged after 30 seconds", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.clearEffect = "nothing";
    const start = mac.now;

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("not confirmed");
    expect(mac.now - start).toBe(30_000);
    expect(mac.typed).toHaveLength(1);
  });
});

describe("clear, when the slot cannot be observed afterwards", () => {
  it("reports at once that the slot is gone when its session disappears after the command was typed", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.clearEffect = "nothing";
    const pid = mac.session("w1").pid!;
    const start = mac.now;
    mac.at(500, () => mac.endSession(pid));

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: '"/clear" was typed into the slot "w1", and the slot is now gone: not confirmed.' });
    expect(mac.now - start).toBe(1000);
  });

  it("does not take another process that now answers to the name for the cleared session", async () => {
    const { mac, pool, directory } = setup();
    await pool.open({ name: "w1" });
    mac.clearEffect = "nothing";
    const pid = mac.session("w1").pid!;
    mac.at(500, () => {
      mac.endSession(pid);
      mac.addSession({ name: "w1", cwd: directory });
    });

    const outcome = await pool.clear({ name: "w1" });

    const stranger = mac.session("w1");
    expect(outcome).toEqual({
      ok: false,
      text: `"/clear" was typed into the slot "w1", and the slot is now idle, session ${stranger.sessionId}, in another process (pid ${stranger.pid}, not ${pid}): not confirmed.`,
    });
  });

  it("reports at once that the slot is ambiguous when a second session comes to answer to the name", async () => {
    const { mac, pool, directory } = setup();
    await pool.open({ name: "w1" });
    mac.clearEffect = "nothing";
    const start = mac.now;
    mac.at(500, () => mac.addSession({ name: "w1", cwd: directory }));

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome).toEqual({
      ok: false,
      text: '"/clear" was typed into the slot "w1", and the slot is now ambiguous, 2 sessions answer to this name: not confirmed.',
    });
    expect(mac.now - start).toBe(1000);
  });

  it("goes on waiting when the sessions cannot be listed for a while, and succeeds once they can", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const oldId = mac.session("w1").sessionId;
    mac.at(500, () => {
      mac.listingFailure = "claude: command not found";
    });
    mac.at(5500, () => {
      mac.listingFailure = undefined;
    });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain(`session ${oldId} was replaced by session ${mac.session("w1").sessionId}`);
  });

  it("says that the command was typed when the sessions cannot be listed until the limit", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const start = mac.now;
    mac.at(500, () => {
      mac.listingFailure = "claude: command not found";
    });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toBe(
      '"/clear" was typed into the slot "w1", but the sessions could not be listed (claude: command not found) after 30 seconds: not confirmed. The command was not typed again.',
    );
    expect(mac.now - start).toBe(30_000);
  });
});

describe("delivering a typed command", () => {
  it("waits for a busy slot to become idle before typing", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const session = mac.session("w1");
    session.status = "busy";
    const start = mac.now;
    mac.at(20_000, () => {
      session.status = "idle";
    });

    const outcome = await pool.clear({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(mac.typed[0]!.at - start).toBe(20_000);
  });

  it.each([
    { status: "busy", waitingFor: undefined, described: "is busy" },
    { status: "waiting", waitingFor: "input needed", described: "is waiting for input needed" },
  ])("refuses and types nothing when the slot $described for 60 seconds", async ({ status, waitingFor, described }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    Object.assign(mac.session("w1"), { status, waitingFor });
    const start = mac.now;

    const outcomes = [await pool.clear({ name: "w1" }), await pool.compact({ name: "w1" })];

    for (const outcome of outcomes) {
      expect(outcome.ok).toBe(false);
      expect(outcome.text).toContain(`The slot "w1" ${described}`);
    }
    expect(mac.now - start).toBe(120_000);
    expect(mac.typed).toEqual([]);
  });

  it("refuses and types nothing when the slot is gone, ambiguous or has no Terminal tab", async () => {
    const { mac, pool, directory } = setup();
    for (const name of ["gone", "twice", "tabless"]) {
      mac.addSession({ name, cwd: directory });
      await pool.adopt({ name });
    }
    mac.endSession(mac.session("gone").pid!);
    mac.addSession({ name: "twice", cwd: directory });
    mac.windowOf(mac.session("tabless")).open = false;

    const outcomes = await Promise.all(["gone", "twice", "tabless"].map((name) => pool.clear({ name })));

    expect(outcomes.map((outcome) => outcome.text)).toEqual([
      'The slot "gone" is gone; nothing was typed or written.',
      'The slot "twice" is ambiguous, 2 sessions answer to this name; nothing was typed or written.',
      `No Terminal tab hosts the slot "tabless" (pid ${mac.session("tabless").pid}); nothing was typed.`,
    ]);
    expect(mac.typed).toEqual([]);
  });

  it.each(
    (["clear", "compact"] as const).flatMap((tool) => (["terminalFailure", "typingFailure"] as const).map((failure) => ({ tool, failure }))),
  )("returns Terminal's own error and types nothing when $failure, for $tool", async ({ tool, failure }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac[failure] = "Not authorized to send Apple events to Terminal. (-1743)";

    const outcome = await pool[tool]({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: "Not authorized to send Apple events to Terminal. (-1743)" });
    expect(mac.typed).toEqual([]);
  });

  it("types one command at a time when two calls arrive together", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    await pool.open({ name: "w2" });
    mac.typingMs = 500;

    const outcomes = await Promise.all([pool.clear({ name: "w1" }), pool.clear({ name: "w2" })]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect(mac.mostTypingAtOnce).toBe(1);
  });

  it("types into the tab of the slot it was asked about and into no other", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    await pool.open({ name: "w2" });
    const idOfW1 = mac.session("w1").sessionId;

    await pool.clear({ name: "w2" });

    expect(mac.typed.map((entry) => entry.windowId)).toEqual([mac.windowOf(mac.session("w2")).id]);
    expect(mac.session("w1").sessionId).toBe(idOfW1);
  });
});

describe("only slots, and never the dispatcher session", () => {
  it.each(["clear", "compact", "close", "recycle"] as const)("%s refuses a session that is not a slot", async (tool) => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "stranger", cwd: directory });

    const outcome = await pool[tool]({ name: "stranger" });

    expect(outcome).toEqual({ ok: false, text: '"stranger" is not a slot in this pool\'s roster; nothing was done.' });
    expect([mac.typed, mac.terminated, mac.launches]).toEqual([[], [], []]);
  });

  it.each(["absent", "hooks and mod"] as const)(
    "acts on no session when a slot's name is now answered by the dispatcher session, with the plugin %s",
    async (plugin) => {
      const { mac, pool, directory, standingOrders } = setup({ plugin });
      const worker = mac.addSession({ name: "w1", cwd: directory });
      await pool.adopt({ name: "w1" });
      mac.endSession(worker.pid!);
      mac.addSession({ name: "w1", cwd: directory, pid: DISPATCHER_PID });

      const outcomes = [
        await pool.clear({ name: "w1" }),
        await pool.compact({ name: "w1" }),
        await pool.close({ name: "w1", force: true }),
        await pool.recycle({ name: "w1", force: true }),
      ];

      for (const outcome of outcomes) {
        expect(outcome.ok).toBe(false);
        expect(outcome.text).toContain("dispatcher session itself");
      }
      expect([mac.typed, mac.terminated, mac.launches, mac.ordersSeen, standingOrders()]).toEqual([[], [], [], [], []]);
    },
  );
});

describe("compact", () => {
  async function openWithTranscript(context: ReturnType<typeof setup>, name: string) {
    await context.pool.open({ name });
    const session = context.mac.session(name);
    context.mac.appendTurnRecord(session.sessionId!);
    return session;
  }

  it("returns success only after the transcript records a compaction, and keeps the session ID", async () => {
    const context = setup();
    const { mac, pool } = context;
    const session = await openWithTranscript(context, "w1");
    const sessionId = session.sessionId!;
    const start = mac.now;

    const outcome = await pool.compact({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain(`session ${sessionId} records a compaction`);
    expect(mac.now - start).toBe(8000);
    expect(mac.typed.map((entry) => entry.command)).toEqual(["/compact"]);
    expect(mac.session("w1").sessionId).toBe(sessionId);
  });

  it("does not count a compaction that was recorded before the command was typed", async () => {
    const context = setup();
    const { mac, pool } = context;
    const session = await openWithTranscript(context, "w1");
    mac.appendCompactionRecord(session.sessionId!);
    mac.compactEffect = "busy-then-idle";

    const outcome = await pool.compact({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^unconfirmed: /);
  });

  it.each([
    { effect: "nothing" as const, when: "the session never becomes busy", reason: /had not become busy 20 seconds later/, seconds: 20 },
    { effect: "busy-then-idle" as const, when: "the session is idle again without a recorded compaction", reason: /returned to idle/, seconds: 18 },
  ])("returns unconfirmed after $seconds seconds when $when", async ({ effect, reason, seconds }) => {
    const context = setup();
    const { mac, pool } = context;
    await openWithTranscript(context, "w1");
    mac.compactEffect = effect;
    const start = mac.now;

    const outcome = await pool.compact({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^unconfirmed: /);
    expect(outcome.text).toMatch(reason);
    expect(mac.now - start).toBe(seconds * 1000);
  });

  it("returns unconfirmed at once when the slot's session disappears during the wait", async () => {
    const context = setup();
    const { mac, pool } = context;
    const session = await openWithTranscript(context, "w1");
    mac.compactEffect = "busy-forever";
    const start = mac.now;
    mac.at(3000, () => mac.endSession(session.pid!));

    const outcome = await pool.compact({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: 'unconfirmed: "/compact" was typed into the slot "w1", and the slot is now gone.' });
    expect(mac.now - start).toBe(4000);
  });

  it.each([
    { replacement: "busy", described: "busy" },
    { replacement: "idle", described: "idle" },
  ])("returns unconfirmed at once when another process, $replacement, comes to answer to the name", async ({ replacement, described }) => {
    const context = setup();
    const { mac, pool, directory } = context;
    const session = await openWithTranscript(context, "w1");
    mac.compactEffect = "busy-forever";
    const start = mac.now;
    mac.at(3000, () => {
      mac.endSession(session.pid!);
      mac.addSession({ name: "w1", cwd: directory, status: replacement });
    });

    const outcome = await pool.compact({ name: "w1", timeoutMinutes: 5 });

    const stranger = mac.session("w1");
    expect(outcome).toEqual({
      ok: false,
      text: `unconfirmed: "/compact" was typed into the slot "w1", and the slot is now ${described}, session ${stranger.sessionId}, in another process (pid ${stranger.pid}, not ${session.pid}).`,
    });
    expect(mac.now - start).toBe(4000);
  });

  it("returns unconfirmed at once when a second session comes to answer to the name", async () => {
    const context = setup();
    const { mac, pool, directory } = context;
    await openWithTranscript(context, "w1");
    mac.compactEffect = "busy-forever";
    const start = mac.now;
    mac.at(3000, () => mac.addSession({ name: "w1", cwd: directory }));

    const outcome = await pool.compact({ name: "w1", timeoutMinutes: 5 });

    expect(outcome).toEqual({
      ok: false,
      text: 'unconfirmed: "/compact" was typed into the slot "w1", and the slot is now ambiguous, 2 sessions answer to this name.',
    });
    expect(mac.now - start).toBe(4000);
  });

  it("says that the command was typed when the sessions cannot be listed until the time limit", async () => {
    const context = setup();
    const { mac, pool } = context;
    await openWithTranscript(context, "w1");
    mac.compactEffect = "nothing";
    const start = mac.now;
    mac.at(500, () => {
      mac.listingFailure = "claude: command not found";
    });

    const outcome = await pool.compact({ name: "w1", timeoutMinutes: 5 });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toBe(
      'unconfirmed: "/compact" was typed into the slot "w1", and its transcript records no compaction after 5 minutes. The command was not typed again. The sessions could not be listed: claude: command not found',
    );
    expect(mac.now - start).toBe(300_000);
  });

  it.each([
    { timeoutMinutes: undefined, minutes: 30 },
    { timeoutMinutes: 5, minutes: 5 },
  ])("returns unconfirmed after $minutes minutes when no compaction is recorded, without typing again", async ({ timeoutMinutes, minutes }) => {
    const context = setup();
    const { mac, pool } = context;
    await openWithTranscript(context, "w1");
    mac.compactEffect = "busy-forever";
    const start = mac.now;

    const outcome = await pool.compact({ name: "w1", timeoutMinutes });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(new RegExp(`^unconfirmed: .*no compaction after ${minutes} minutes`));
    expect(mac.now - start).toBe(minutes * 60_000);
    expect(mac.typed).toHaveLength(1);
  });

  it("still types the command and returns unconfirmed at once when the transcript cannot be found", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const start = mac.now;

    const outcome = await pool.compact({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^unconfirmed: .*transcript of session .* could not be found or read/);
    expect(mac.typed.map((entry) => entry.command)).toEqual(["/compact"]);
    expect(mac.now - start).toBe(0);
  });

  it("refuses a time limit that is not a positive number", async () => {
    const context = setup();
    await openWithTranscript(context, "w1");

    const outcome = await context.pool.compact({ name: "w1", timeoutMinutes: 0 });

    expect(outcome).toEqual({ ok: false, text: "timeoutMinutes must be a positive number, got 0." });
    expect(context.mac.typed).toEqual([]);
  });

  it("does not delay other calls while it waits", async () => {
    const context = setup();
    const { mac, pool } = context;
    await openWithTranscript(context, "w1");
    await pool.open({ name: "w2" });
    mac.compactEffect = "busy-forever";
    let compactSettled = false;

    const compacting = pool.compact({ name: "w1", timeoutMinutes: 5 }).then((outcome) => {
      compactSettled = true;
      return outcome;
    });
    const status = await pool.status();
    const cleared = await pool.clear({ name: "w2" });

    expect(status.ok).toBe(true);
    expect(cleared.ok).toBe(true);
    expect(compactSettled).toBe(false);
    expect((await compacting).ok).toBe(false);
  });
});

describe("close", () => {
  it("ends an idle slot's session, closes the window the server opened and removes the slot", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));

    const outcome = await pool.close({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window was closed.` });
    expect(mac.terminated).toEqual([pid]);
    expect(mac.closedWindows).toEqual([window.id]);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  // claude-session-pool::US-006/AC-01
  it.each([
    { groups: "the session's process group is found", groupsUnknown: false },
    { groups: "the session's process group cannot be found", groupsUnknown: true },
  ])("closes the window only once the processes its session started have left its tab, when $groups", async ({ groupsUnknown }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));
    mac.childrenOutliveMs = 3000;
    mac.groupsUnknown = groupsUnknown;

    const outcome = await pool.close({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window was closed.` });
    expect(mac.closedWindows).toEqual([window.id]);
  });

  // claude-session-pool::US-006/AC-01
  it("closes the window once its session's processes have left its tab, though a window opened since got its terminal device", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { pid, tty } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));
    mac.childrenOutliveMs = 3000;
    // The moment the last of them ends, the owner opens a window, and the system gives it the device they left.
    mac.at(mac.endsAfterMs + 3000, () => {
      mac.nextWindowTty = tty;
      mac.addSession({ name: "elsewhere", cwd: "/Users/someone/elsewhere" });
    });

    const outcome = await pool.close({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window was closed.` });
    expect(mac.closedWindows).toEqual([window.id]);
    expect(mac.windowOf(mac.session("elsewhere"))).toMatchObject({ tty, open: true });
    expect(mac.terminated).toEqual([pid]);
  });

  // claude-session-pool::US-006/AC-02
  it.each([
    {
      case: "processes still run in its tab",
      arrange: (mac: FakeMac) => {
        mac.childrenOutliveMs = "forever";
      },
      because: (mac: FakeMac) =>
        `because processes still ran in its tab 10 seconds after the session ended: ${mac.lingering[0]!.pid} npm exec chrome-devtools-mcp@1.13.0, ${mac.lingering[1]!.pid} node`,
    },
    {
      case: "the processes in its tab cannot be listed",
      arrange: (mac: FakeMac) => {
        mac.processListingFailure = "ps: sysctl: Operation not permitted";
      },
      because: () => "because the processes in its tab could not be listed 10 seconds after the session ended: ps: sysctl: Operation not permitted",
    },
  ])("leaves the window open and says why when, 10 seconds after the session ended, $case", async ({ arrange, because }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    const window = mac.windowOf(mac.session("w1"));
    arrange(mac);
    const sessionEnds = mac.now + mac.endsAfterMs;
    let returnedAt: number | undefined;

    const outcome = await pool.close({ name: "w1" }).then((result) => {
      returnedAt = mac.now;
      return result;
    });

    expect(outcome).toEqual({ ok: true, text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window was left open, ${because(mac)}` });
    // The pool sees the session gone at its next look, up to a second after it ended.
    expect(returnedAt! - sessionEnds).toBeGreaterThanOrEqual(10_000);
    expect(returnedAt! - sessionEnds).toBeLessThanOrEqual(11_000);
    expect(window.open).toBe(true);
    expect(mac.closedWindows).toEqual([]);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("ends an adopted slot's session and leaves the owner's window open", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });

    const outcome = await pool.close({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain("Its Terminal window was left open, because the roster does not record this session as one the server opened.");
    expect(mac.terminated).toEqual([session.pid]);
    expect(mac.closedWindows).toEqual([]);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("leaves the owner's window open when the owner started the slot's session after the one the server opened ended", async () => {
    const { mac, pool, directory } = setup();
    await pool.open({ name: "w1" });
    const serverWindow = mac.windowOf(mac.session("w1"));
    serverWindow.open = false;
    mac.endSession(mac.session("w1").pid!);
    const byHand = mac.addSession({ name: "w1", cwd: directory });
    const ownersWindow = mac.windowOf(byHand);

    const outcome = await pool.close({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain("Its Terminal window was left open, because the roster does not record this session as one the server opened.");
    expect(mac.terminated).toEqual([byHand.pid]);
    expect(mac.closedWindows).toEqual([]);
    expect(ownersWindow.open).toBe(true);
  });

  it("says that the session ended when the roster cannot be written afterwards", async () => {
    const { mac, pool, rosterRoot } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    const pools = join(rosterRoot, "pools");
    mac.at(500, () => chmodSync(pools, 0o555));
    try {
      const outcome = await pool.close({ name: "w1" });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(
        new RegExp(`^Closed "w1": its session \\(pid ${pid}\\) ended\\. The roster could not be updated, so the slot is still listed: EACCES`),
      );
    } finally {
      chmodSync(pools, 0o755);
    }
    expect((await pool.status()).text).toBe("w1: gone; holds no task");
  });

  it("leaves the window open for an opened slot whose roster entry records no process", async () => {
    const { mac, poolIn, rosterRoot } = setup();
    const session = mac.addSession({ name: "w1", cwd: "/pools/fixture/project" });
    mkdirSync(join(rosterRoot, "pools"), { recursive: true });
    writeFileSync(
      join(rosterRoot, "pools", "cd19260131af8dd8.json"),
      '{"version":1,"directory":"/pools/fixture/project","slots":[{"name":"w1","origin":"opened"}]}',
    );

    const outcome = await poolIn("/pools/fixture/project").close({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(mac.terminated).toEqual([session.pid]);
    expect(mac.closedWindows).toEqual([]);
  });

  it("says so when Terminal has no window for the session it opened", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.windowOf(mac.session("w1")).open = false;

    const outcome = await pool.close({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain("No Terminal window was found for it.");
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("reports a window that could not be closed, with the session ended and the slot removed", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    mac.closeFailure = "Terminal did not close window 100 within 10 seconds.";

    const outcome = await pool.close({ name: "w1" });

    expect(outcome).toEqual({
      ok: false,
      text: `Closed "w1": its session (pid ${pid}) ended. Its Terminal window could not be closed: Terminal did not close window 100 within 10 seconds.`,
    });
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("leaves a window open when it holds other tabs", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.windowOf(mac.session("w1")).tabCount = 2;

    const outcome = await pool.close({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain("Its tab was left open, because its window has other tabs");
    expect(mac.closedWindows).toEqual([]);
  });

  it.each([
    { status: "busy", waitingFor: undefined, described: "busy" },
    { status: "waiting", waitingFor: "permission prompt", described: "waiting for permission prompt" },
  ])("refuses a slot that is $described unless force is given, as recycle does", async ({ status, waitingFor, described }) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const session = mac.session("w1");
    Object.assign(session, { status, waitingFor });

    const refused = [await pool.close({ name: "w1" }), await pool.recycle({ name: "w1" })];

    for (const outcome of refused) {
      expect(outcome.ok).toBe(false);
      expect(outcome.text).toContain(`The slot "w1" is ${described}; it was not closed.`);
    }
    expect(mac.terminated).toEqual([]);
    expect(mac.launches).toHaveLength(1);

    const forced = await pool.close({ name: "w1", force: true });

    expect(forced.ok).toBe(true);
    expect(mac.terminated).toEqual([session.pid]);
  });

  it("removes a gone slot from the roster", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.endSession(session.pid!);

    const outcome = await pool.close({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: 'No live session answered to "w1"; it was removed from the roster.' });
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it.each([false, true])("keeps the slot and closes no window when the process has not exited after 15 seconds (force: %s)", async (force) => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.endsWhenAsked = false;
    const start = mac.now;

    const outcome = await pool.close({ name: "w1", force });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("had not exited 15 seconds after it was asked to end");
    expect(mac.now - start).toBe(15_000);
    expect(mac.closedWindows).toEqual([]);
    expect((await pool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });

  it("refuses an ambiguous slot even with force, as recycle does", async () => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.addSession({ name: "w1", cwd: directory });

    const outcomes = [await pool.close({ name: "w1", force: true }), await pool.recycle({ name: "w1", force: true })];

    expect(outcomes.map((outcome) => outcome.text)).toEqual([
      '2 sessions answer to the slot "w1"; none was ended.',
      '2 sessions answer to the slot "w1"; none was ended.',
    ]);
    expect([mac.terminated, mac.launches]).toEqual([[], []]);
  });
});

describe("recycle", () => {
  it("replaces the slot's session with a new process and a new conversation under the same name", async () => {
    const { mac, pool, rosterRoot, directory } = setup();
    await pool.open({ name: "w1" });
    const old = { ...mac.session("w1") };
    const oldWindow = mac.windowOf(mac.session("w1"));

    const outcome = await pool.recycle({ name: "w1", model: "sonnet", effort: "high", permissionMode: "plan" });

    const fresh = mac.session("w1");
    expect(outcome.ok).toBe(true);
    expect(mac.terminated).toEqual([old.pid]);
    expect(mac.closedWindows).toEqual([oldWindow.id]);
    expect(fresh.pid).not.toBe(old.pid);
    expect(fresh.sessionId).not.toBe(old.sessionId);
    expect([fresh.model, fresh.effort, fresh.permissionMode]).toEqual(["sonnet", "high", "plan"]);
    expect(new RosterStore(rosterRoot, directory).read()).toEqual([{ name: "w1", origin: "opened", pid: fresh.pid, model: "sonnet", effort: "high", permissionMode: "plan" }]);
    expect((await pool.status()).text).toBe(`w1: idle, session ${fresh.sessionId}; holds no task`);
  });

  // docs/specs/claude-session-pool.md, "gone — live"
  it("opens a session for a slot that is gone, and ends none", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const old = { ...mac.session("w1") };
    mac.endSession(old.pid!);

    const outcome = await pool.recycle({ name: "w1" });

    const fresh = mac.session("w1");
    expect(outcome).toEqual({ ok: true, text: expect.stringMatching(/^No live session answered to "w1"\.\nOpened "w1": /) as unknown });
    expect(mac.terminated).toEqual([]);
    expect(fresh.sessionId).not.toBe(old.sessionId);
    expect((await pool.status()).text).toBe(`w1: idle, session ${fresh.sessionId}; holds no task`);
  });

  it("starts the new session with the worker settings where no argument is given", async () => {
    const { mac, pool, rosterRoot } = setup();
    await pool.open({ name: "w1" });
    writeWorkerSettings(rosterRoot, WORKER_SETTINGS);

    const outcome = await pool.recycle({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", "w1", "--session-id", NEW_SESSION, "--model", "sonnet", "--permission-mode", "acceptEdits", "--effort", "max"]);
  });

  it("makes an adopted slot one whose window the server opened", async () => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    await pool.recycle({ name: "w1" });
    const window = mac.windowOf(mac.session("w1"));

    await pool.close({ name: "w1" });

    expect(mac.closedWindows).toEqual([window.id]);
  });

  it("opens nothing when the close step refuses", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.session("w1").status = "busy";

    const outcome = await pool.recycle({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("it was not closed");
    expect(mac.launches).toHaveLength(1);
    expect(mac.terminated).toEqual([]);
  });

  it("keeps the slot, now gone, when the session ended and no new window could be opened", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    const oldPid = mac.session("w1").pid;
    mac.openFailure = "Terminal got an error: AppleEvent timed out. (-1712)";

    const outcome = await pool.recycle({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n")[0]).toBe(`Closed "w1": its session (pid ${oldPid}) ended. Its Terminal window was closed.`);
    expect(outcome.text).toContain("No new session was confirmed: Terminal got an error: AppleEvent timed out. (-1712)");
    expect(outcome.text).toContain('The slot "w1" stays in the roster and is now gone.');
    expect((await pool.status()).text).toBe("w1: gone; holds no task");
  });

  it("reports the slot's real state when the new session starts but is not idle in time, and still owns its window", async () => {
    const { mac, pool, directory } = setup();
    const adopted = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.startupMs = undefined;

    const outcome = await pool.recycle({ name: "w1" });

    const stuck = mac.session("w1");
    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n")[0]).toMatch(new RegExp(`^Closed "w1": its session \\(pid ${adopted.pid}\\) ended\\.`));
    expect(outcome.text).toContain('A window was opened for "w1", but its session was not idle after 60 seconds. Its window was left open.');
    expect(outcome.text).not.toContain("was not added to the roster");
    expect(outcome.text).toContain(`The slot "w1" stays in the roster and is now busy, session ${stuck.sessionId}.`);
    expect((await pool.status()).text).toBe(`w1: busy, session ${stuck.sessionId}; holds no task`);

    await pool.close({ name: "w1", force: true });

    expect(mac.closedWindows).toEqual([mac.windowOf(stuck).id]);
  });

  it("keeps the slot, gone, when the window opened but no session appeared in time", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    mac.startupMs = 120_000;

    const outcome = await pool.recycle({ name: "w1" });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('The slot "w1" stays in the roster and is now gone.');
    expect((await pool.status()).text).toBe("w1: gone; holds no task");

    await mac.clock.sleep(70_000);
    const late = mac.session("w1");
    expect((await pool.status()).text).toBe(`w1: idle, session ${late.sessionId}; holds no task`);

    const closed = await pool.close({ name: "w1" });

    expect(closed.text).toContain("because the roster does not record this session as one the server opened");
    expect(mac.terminated.at(-1)).toBe(late.pid);
    expect(mac.windowOf(late).open).toBe(true);
  });

  it("opens no new session when the roster cannot be written after its close step ended the session", async () => {
    const { mac, pool, rosterRoot } = setup();
    await pool.open({ name: "w1" });
    const { pid } = mac.session("w1");
    const launchesBefore = mac.launches.length;
    const pools = join(rosterRoot, "pools");
    mac.at(500, () => chmodSync(pools, 0o555));
    try {
      const outcome = await pool.recycle({ name: "w1" });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(
        new RegExp(`^Closed "w1": its session \\(pid ${pid}\\) ended\\. The roster could not be updated, so no new session was opened: EACCES`),
      );
      expect(mac.launches).toHaveLength(launchesBefore);
    } finally {
      chmodSync(pools, 0o755);
    }
    expect((await pool.status()).text).toBe("w1: gone; holds no task");
  });
});

describe("restore", () => {
  const SEEN_AT = "2026-11-22T02:59:00.000Z";
  type Ended = { name: string; worked?: boolean; entry?: boolean; model?: string; effort?: string; permissionMode?: string };
  /**
   * A pool whose slots the server opened, each with a turn in its transcript, whose sessions then all ended, as when the
   * Mac restarts; the look record holds an entry for each slot, written while it was busy, unless `entry` is false.
   */
  async function endedPool(slots: Ended[], context = setup()) {
    const { mac, pool, directory, rosterRoot } = context;
    const ended: Record<string, string> = {};
    for (const { name, model, effort, permissionMode } of slots) {
      await pool.open({ name, model, effort, permissionMode });
      ended[name] = mac.session(name).sessionId!;
      mac.appendTurnRecord(ended[name]);
    }
    for (const { name } of slots) mac.endSession(mac.session(name).pid!);
    const entries = slots
      .filter(({ entry }) => entry !== false)
      .map(({ name, worked }) => ({ name, sessionId: ended[name], state: "busy", seenAt: SEEN_AT, worked: worked ?? true }));
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: entries });
    const rosterPath = new RosterStore(rosterRoot, directory).path;
    return { ...context, ended, rosterPath, launchesBefore: mac.launches.length };
  }
  const rosterSlots = (path: string) => (JSON.parse(readFileSync(path, "utf8")) as { slots: unknown[] }).slots;

  it("resumes with auto after a fresh Terminal worker bypassed approvals, even while the switch remains on", async () => {
    const context = setup();
    setTerminalBypass(context.home, true);
    const model = "codex/gpt-6.2-astra";
    const { mac, pool, ended } = await endedPool([{ name: "w1", model }], context);
    expect(mac.launches[0]!.argv).toContain("bypassPermissions");
    expect((await pool.restore({ names: ["w1"] })).ok).toBe(true);
    expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", "w1", "--resume", ended.w1, "--model", model, "--permission-mode", "auto"]);
  });

  it("resumes the entry's conversation in a new window under the slot's name in the pool directory, and waits until it is idle", async () => {
    const { mac, pool, directory, ended, rosterPath } = await endedPool([{ name: "w1" }]);
    const calledAt = mac.now;

    const outcome = await pool.restore({ names: ["w1"] });

    const resumed = mac.session("w1");
    expect(outcome).toEqual({
      ok: true,
      text: `w1: restored. Session ${ended.w1} is idle in a new window; the look record last saw it busy at ${SEEN_AT}. Passed --model opus, --permission-mode auto and the effort auto (no --effort).`,
    });
    expect(mac.launches.at(-1)).toEqual({ directory, argv: ["claude", "-n", "w1", "--resume", ended.w1, "--model", "opus", "--permission-mode", "auto"], slot: "w1" });
    expect(mac.now - calledAt).toBeGreaterThanOrEqual(4000);
    expect(rosterSlots(rosterPath)).toEqual([{ name: "w1", origin: "opened", pid: resumed.pid, model: "opus", effort: "auto", permissionMode: "auto", permissionModeOmitted: true }]);
    expect((await pool.status()).text).toBe(`w1: idle, session ${ended.w1}; holds no task`);
  });

  it.each([
    ["the arguments where they are given", {}, { model: "sonnet", effort: "high", permissionMode: "plan" }, ["sonnet", "high", "plan"]],
    ["what the roster records for the slot", { model: "sonnet", effort: "high", permissionMode: "plan" }, {}, ["sonnet", "high", "plan"]],
    ["an argument for one and what the roster records for the others", { model: "sonnet", effort: "high", permissionMode: "plan" }, { permissionMode: "acceptEdits" }, ["sonnet", "high", "acceptEdits"]],
  ])("starts the session with %s, names them and records them", async (_, opened, args, [model, effort, permissionMode]) => {
    const { mac, pool, ended, rosterPath } = await endedPool([{ name: "w1", ...opened }]);

    const outcome = await pool.restore({ names: ["w1"], ...args });

    expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", "w1", "--resume", ended.w1, "--model", model, "--permission-mode", permissionMode, "--effort", effort]);
    expect(outcome.text).toMatch(new RegExp(`Passed --model ${model}, --permission-mode ${permissionMode} and --effort ${effort}\\.$`));
    expect(rosterSlots(rosterPath)).toEqual([{ name: "w1", origin: "opened", pid: mac.session("w1").pid, model, effort, permissionMode }]);
  });

  it("passes no model, effort or permission mode for an adopted slot, also where worker settings are stored, and says so", async () => {
    const context = setup();
    const { mac, pool, directory, rosterRoot } = context;
    writeWorkerSettings(rosterRoot, WORKER_SETTINGS);
    const adopted = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.appendTurnRecord(adopted.sessionId!);
    mac.endSession(adopted.pid!);
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: [{ name: "w1", sessionId: adopted.sessionId, state: "idle", seenAt: SEEN_AT, worked: true }] });

    const outcome = await pool.restore({ names: ["w1"] });

    expect(mac.launches).toEqual([{ directory, argv: ["claude", "-n", "w1", "--resume", adopted.sessionId], slot: "w1" }]);
    expect(outcome.text).toMatch(/Passed no --model, no --permission-mode and no --effort\. Claude Code chose what was not passed\.$/);
    expect(rosterSlots(new RosterStore(rosterRoot, directory).path)).toEqual([{ name: "w1", origin: "opened", pid: mac.session("w1").pid }]);
  });

  it("without names, acts on every gone slot whose conversation had work in it, in the roster's order, and names the other gone slots", async () => {
    const { mac, pool, ended, launchesBefore } = await endedPool([
      { name: "w1" },
      { name: "w2", worked: false },
      { name: "w3" },
      { name: "w4", entry: false },
    ]);
    await pool.open({ name: "w5" });

    const outcome = await pool.restore({});

    expect(mac.launches.slice(launchesBefore + 1).map((launch) => [launch.slot, launch.argv[4]])).toEqual([
      ["w1", ended.w1],
      ["w3", ended.w3],
    ]);
    expect(outcome.ok).toBe(true);
    expect(outcome.text.split("\n")).toEqual([
      expect.stringMatching(/^w1: restored\. /),
      `w2: not restored. The look record says that the conversation of "w2" (session ${ended.w2}) had no work in it; nothing was opened. open starts a new session under the name.`,
      expect.stringMatching(/^w3: restored\. /),
      'w4: not restored. The look record has no entry for "w4"; nothing was opened.',
    ]);
  });

  it("acts on each name it lists, past one that is refused, and states every outcome", async () => {
    const { mac, pool, ended, launchesBefore } = await endedPool([{ name: "w1" }, { name: "w3" }]);

    const outcome = await pool.restore({ names: ["w1", "nope", "w3"] });

    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n")).toEqual([
      expect.stringMatching(/^w1: restored\. /),
      'nope: not restored. "nope" is not a slot in this pool\'s roster; nothing was done.',
      expect.stringMatching(/^w3: restored\. /),
    ]);
    expect(mac.launches.slice(launchesBefore).map((launch) => launch.argv[4])).toEqual([ended.w1, ended.w3]);
  });

  it("refuses names that lists no slot, opens nothing and leaves the roster as it was, though a slot is gone with work in it", async () => {
    const { mac, pool, rosterPath, launchesBefore } = await endedPool([{ name: "w1" }]);
    const roster = readFileSync(rosterPath, "utf8");

    const outcome = await pool.restore({ names: [] });

    expect(outcome).toEqual({ ok: false, text: "names lists no slot; nothing was restored." });
    expect(mac.launches).toHaveLength(launchesBefore);
    expect(readFileSync(rosterPath, "utf8")).toBe(roster);
  });

  it("without names, says that no slot is gone and opens nothing when every slot is live", async () => {
    const { mac, pool } = setup();
    await pool.open({ name: "w1" });
    await pool.open({ name: "w2" });
    const launchesBefore = mac.launches.length;

    const outcome = await pool.restore({});

    expect(outcome).toEqual({ ok: true, text: "No slot of the roster is gone; nothing was restored." });
    expect(mac.launches).toHaveLength(launchesBefore);
  });

  type Context = Awaited<ReturnType<typeof endedPool>>;
  it.each<[string, Ended, (context: Context) => string, string?]>([
    ["the name is not a slot", { name: "w1" }, ({ mac, directory }) => {
      mac.addSession({ name: "stranger", cwd: directory });
      return '"stranger" is not a slot in this pool\'s roster; nothing was done.';
    }, "stranger"],
    ["the slot is not gone, stating its state", { name: "w1" }, ({ mac, directory }) => {
      const live = mac.addSession({ name: "w1", cwd: directory, status: "busy" });
      return `The slot "w1" is busy, session ${live.sessionId}, not gone; nothing was opened.`;
    }],
    ["the look record has no entry for the slot", { name: "w1", entry: false }, () => 'The look record has no entry for "w1"; nothing was opened.'],
    ["the entry says the conversation had no work in it, saying that open starts a new session", { name: "w1", worked: false }, ({ ended }) =>
      `The look record says that the conversation of "w1" (session ${ended.w1}) had no work in it; nothing was opened. open starts a new session under the name.`],
    ["the transcript of the entry's session cannot be found", { name: "w1" }, ({ home, ended }) => {
      rmSync(join(home, "transcripts"), { recursive: true });
      return `The transcript of session ${ended.w1}, which the look record names for "w1", cannot be found; nothing was opened.`;
    }],
    ["a live session in another directory answers to the name", { name: "w1" }, ({ mac, elsewhere }) => {
      const taken = mac.addSession({ name: "w1", cwd: elsewhere });
      return `A live session already answers to "w1" (pid ${taken.pid}, in ${elsewhere}); nothing was opened.`;
    }],
    ["a live session holds the entry's conversation", { name: "w1" }, ({ mac, elsewhere, ended }) => {
      const holder = mac.addSession({ name: "other", cwd: elsewhere, sessionId: ended.w1 });
      return `Session ${ended.w1}, which the look record names for "w1", is already held by a live session (pid ${holder.pid}, named "other", in ${elsewhere}); nothing was opened.`;
    }],
  ])("refuses a name, opens nothing and leaves the roster as it was when %s", async (_, slot, arrange, name = "w1") => {
    const context = await endedPool([slot]);
    const { mac, pool, rosterPath, launchesBefore } = context;
    const expected = arrange(context);
    const roster = readFileSync(rosterPath, "utf8");

    const outcome = await pool.restore({ names: [name] });

    expect(outcome).toEqual({ ok: false, text: `${name}: not restored. ${expected}` });
    expect(mac.launches).toHaveLength(launchesBefore);
    expect(readFileSync(rosterPath, "utf8")).toBe(roster);
  });

  it.each([
    ["there is none", () => undefined],
    ["an entry's session ID is not in the form of one", (record: { slots: object[] }) => ({ ...record, slots: [{ ...record.slots[0], sessionId: "--resume; rm -rf ~" }] })],
  ])("refuses every slot when the look record cannot be used: %s", async (_, change) => {
    const { mac, pool, directory, rosterRoot, ended, launchesBefore } = await endedPool([{ name: "w1" }, { name: "w2" }]);
    const record = { version: 1, directory, slots: ["w1", "w2"].map((name) => ({ name, sessionId: ended[name], state: "busy", seenAt: SEEN_AT, worked: true })) };
    const changed = change(record) as unknown;
    if (changed === undefined) rmSync(join(rosterRoot, "pool-states"), { recursive: true });
    else writeLookRecord(rosterRoot, directory, changed);

    const outcome = await pool.restore({});

    const missing = (name: string) => `${name}: not restored. The pool has no look record (${join(rosterRoot, "pool-states")}/`;
    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n").map((line) => line.slice(0, missing("w1").length))).toEqual([missing("w1"), missing("w2")]);
    expect(mac.launches).toHaveLength(launchesBefore);
  });

  it("leaves the window open and the slot in the roster, and quotes the window, when the resumed session is not idle in 60 seconds", async () => {
    const { mac, pool, ended } = await endedPool([{ name: "w1" }]);
    mac.startupMs = undefined;
    const calledAt = mac.now;

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('w1: not restored. A window was opened for "w1", but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster.');
    expect(outcome.text).toContain("> Running SessionStart hooks…");
    expect(mac.now - calledAt).toBe(60_000);
    expect(mac.windowOf(mac.session("w1")).open).toBe(true);
    expect((await pool.status()).text).toBe(`w1: busy, session ${ended.w1}; holds no task`);
  });

  it("waits on while the session answering to the name has another session ID, and is done once it has the entry's", async () => {
    const { mac, pool, ended, rosterPath } = await endedPool([{ name: "w1" }]);
    mac.resumedUnder = OTHER_SESSION;
    const calledAt = mac.now;
    mac.at(20_000, () => (mac.session("w1").sessionId = ended.w1));

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toMatch(new RegExp(`^w1: restored\\. Session ${ended.w1} is idle in a new window;`));
    expect(mac.now - calledAt).toBeGreaterThanOrEqual(20_000);
    expect(rosterSlots(rosterPath)).toEqual([expect.objectContaining({ name: "w1", pid: mac.session("w1").pid })]);
  });

  it.each([
    ["another session ID", OTHER_SESSION, (entry: string) => `Session ${OTHER_SESSION} answers to "w1", not session ${entry}, which the look record names for "w1"; the conversation was not resumed.`],
    ["no session ID", undefined, (entry: string) => `A session that the listing gives no session ID answers to "w1", so it is not confirmed that it resumed session ${entry}, which the look record names for "w1".`],
  ])("says what answers instead, ends nothing and records no session, when only a session with %s answers at the limit", async (_, listedAs, answers) => {
    const { mac, pool, ended, rosterPath } = await endedPool([{ name: "w1" }]);
    mac.resumedUnder = OTHER_SESSION;
    const calledAt = mac.now;
    mac.at(10_000, () => (mac.session("w1").sessionId = listedAs));

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain(
      `w1: not restored. A window was opened for "w1", but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster. ${answers(ended.w1!)} The window shows:`,
    );
    expect(mac.now - calledAt).toBe(60_000);
    const other = mac.session("w1");
    expect(mac.terminated).not.toContain(other.pid);
    expect(mac.windowOf(other).open).toBe(true);
    expect(rosterSlots(rosterPath)).toEqual([{ name: "w1", origin: "opened", model: "opus", effort: "auto", permissionMode: "auto", permissionModeOmitted: true }]);
  });

  it("resumes the entry's conversation after an open of the gone slot opened a window in which no session was listed in time, once the owner has closed that window", async () => {
    const { mac, pool, ended, rosterPath } = await endedPool([{ name: "w1" }]);
    mac.asksAtStart = true;
    const opened = await pool.open({ name: "w1" });
    mac.asksAtStart = false;
    mac.endSession(mac.unlistedSession("w1").pid!);

    const outcome = await pool.restore({ names: ["w1"] });

    expect(opened.ok).toBe(false);
    expect(rosterSlots(rosterPath)).toEqual([expect.objectContaining({ name: "w1", pid: mac.session("w1").pid })]);
    expect(outcome.ok).toBe(true);
    expect(mac.launches.at(-1)!.argv.slice(3, 5)).toEqual(["--resume", ended.w1]);
  });

  it("sends the session it starts nothing, and leaves no file for it", async () => {
    const { mac, pool, ended, standingOrders, stateRoot } = await endedPool([{ name: "w1" }], setup({ plugin: "hooks and mod" }));

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome.ok).toBe(true);
    expect(mac.typed).toEqual([]);
    expect(standingOrders()).toEqual([]);
    expect(new WakeState(stateRoot).wakeRequestedAt(ended.w1!)).toBeUndefined();
  });

  it("refuses the dispatcher session's own name as not a slot, and opens nothing", async () => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "lead", cwd: directory, pid: DISPATCHER_PID });

    const outcome = await pool.restore({ names: ["lead"] });

    expect(outcome).toEqual({ ok: false, text: 'lead: not restored. "lead" is not a slot in this pool\'s roster; nothing was done.' });
    expect(mac.launches).toEqual([]);
  });

  it("returns Terminal's own error and leaves the roster as it was when Terminal cannot be scripted", async () => {
    const { mac, pool, rosterPath } = await endedPool([{ name: "w1" }]);
    const roster = readFileSync(rosterPath, "utf8");
    mac.terminalFailure = "Not authorized to send Apple events to Terminal. (-1743)";

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome).toEqual({ ok: false, text: "w1: not restored. Not authorized to send Apple events to Terminal. (-1743)" });
    expect(readFileSync(rosterPath, "utf8")).toBe(roster);
  });

  it("resumes the conversation the entry names when the owner cleared the session after the last look", async () => {
    const context = setup();
    const { mac, pool, directory, rosterRoot } = context;
    await pool.open({ name: "w1" });
    const looked = mac.session("w1").sessionId!;
    mac.appendTurnRecord(looked);
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: [{ name: "w1", sessionId: looked, state: "idle", seenAt: SEEN_AT, worked: true }] });
    mac.session("w1").sessionId = OTHER_SESSION;
    mac.endSession(mac.session("w1").pid!);

    await pool.restore({ names: ["w1"] });

    expect(mac.launches.at(-1)!.argv.slice(3, 5)).toEqual(["--resume", looked]);
  });

  it.each([
    ["a permission mode that may not be passed", { permissionMode: "bypassPermissions" }, "is not an allowed permission mode", { permissionMode: "auto" }],
    ["a model out of form", { model: "opus; touch ~/pwned" }, "is not a valid model", { model: "opus" }],
    ["an effort that may not be passed", { effort: "extreme" }, "is not an allowed effort", { effort: "auto" }],
  ])("passes to no command line %s that the roster records, unless an argument replaces it", async (_, recorded, complaint, argument) => {
    const { mac, pool, rosterPath, launchesBefore } = await endedPool([{ name: "w1" }]);
    const roster = JSON.parse(readFileSync(rosterPath, "utf8")) as { slots: object[] };
    writeFileSync(rosterPath, JSON.stringify({ ...roster, slots: [{ ...roster.slots[0], ...recorded }] }));

    const refused = await pool.restore({ names: ["w1"] });

    expect(refused.ok).toBe(false);
    expect(refused.text).toContain(complaint);
    expect(refused.text).toContain("Nothing was opened; pass model, effort and permissionMode to start it with others.");
    expect(mac.launches).toHaveLength(launchesBefore);

    const replaced = await pool.restore({ names: ["w1"], ...argument });

    expect(replaced.ok).toBe(true);
    expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", "w1", "--resume", expect.any(String), "--model", "opus", "--permission-mode", "auto"]);
  });

  it("starts the session in a pool directory whose path holds a space and quote characters, as that exact path", async () => {
    const context = setup();
    const directory = join(context.home, `the "pool" dir's`);
    mkdirSync(directory);
    const { mac, pool } = await endedPool([{ name: "w1" }], { ...context, pool: context.poolIn(directory), directory });

    const outcome = await pool.restore({ names: ["w1"] });

    expect(outcome.ok).toBe(true);
    expect(mac.launches.at(-1)!.directory).toBe(directory);
  });

  describe("after a recycle whose open step failed", () => {
    /**
     * A live slot w1 whose conversation had work in it, as the look record says, recycled while `breakOpen` keeps the new
     * session from opening; what `breakOpen` returns undoes that afterwards.
     */
    async function recycledPool(breakOpen: (context: ReturnType<typeof setup>) => () => void, endFirst = false) {
      const context = setup();
      const { mac, pool, directory, rosterRoot } = context;
      await pool.open({ name: "w1" });
      const conversation = mac.session("w1").sessionId!;
      mac.appendTurnRecord(conversation);
      writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: [{ name: "w1", sessionId: conversation, state: "idle", seenAt: SEEN_AT, worked: true }] });
      if (endFirst) mac.endSession(mac.session("w1").pid!);
      const undo = breakOpen(context);
      const recycled = await pool.recycle({ name: "w1" });
      undo();
      const rosterPath = new RosterStore(rosterRoot, directory).path;
      return { ...context, conversation, recycled, rosterPath, launchesBefore: mac.launches.length };
    }
    const failOpen = ({ mac }: ReturnType<typeof setup>) => {
      mac.openFailure = "Terminal got an error: AppleEvent timed out. (-1712)";
      return () => (mac.openFailure = undefined);
    };
    const takeName = ({ mac, elsewhere }: ReturnType<typeof setup>) => {
      const taken = mac.addSession({ name: "w1", cwd: elsewhere });
      return () => mac.endSession(taken.pid!);
    };
    const listNoSession = ({ mac }: ReturnType<typeof setup>) => {
      mac.asksAtStart = true;
      return () => {
        mac.asksAtStart = false;
        mac.endSession(mac.unlistedSession("w1").pid!);
      };
    };

    it.each([
      ["no window could be opened", failOpen],
      ["a live session elsewhere answers to the name", takeName],
      ["the window opened but no session was listed within 60 seconds, and the window has been closed since", listNoSession],
    ])("refuses to resume the conversation recycle ended, when %s, and says that open starts a new session", async (_, breakOpen) => {
      const { mac, pool, conversation, recycled, rosterPath, launchesBefore } = await recycledPool(breakOpen);
      const roster = readFileSync(rosterPath, "utf8");

      const outcome = await pool.restore({ names: ["w1"] });

      expect(recycled.ok).toBe(false);
      expect(rosterSlots(rosterPath)).toEqual([expect.objectContaining({ name: "w1", endedSessionId: conversation })]);
      expect(outcome).toEqual({
        ok: false,
        text: `w1: not restored. Session ${conversation}, which the look record names for "w1", is the one that recycle or a dispatch ended for it; nothing was opened. open starts a new session under the name.`,
      });
      expect(mac.launches).toHaveLength(launchesBefore);
      expect(readFileSync(rosterPath, "utf8")).toBe(roster);
    });

    it("names such a slot as not restored when restore is called without names", async () => {
      const { mac, pool, conversation, launchesBefore } = await recycledPool(failOpen);

      const outcome = await pool.restore({});

      expect(outcome).toEqual({
        ok: true,
        text: `w1: not restored. Session ${conversation}, which the look record names for "w1", is the one that recycle or a dispatch ended for it; nothing was opened. open starts a new session under the name.`,
      });
      expect(mac.launches).toHaveLength(launchesBefore);
    });

    it("forgets the ended conversation once open records a new session for the slot", async () => {
      const { mac, pool, rosterPath } = await recycledPool(failOpen);

      await pool.open({ name: "w1" });

      expect(rosterSlots(rosterPath)).toEqual([{ name: "w1", origin: "opened", pid: mac.session("w1").pid, model: "opus", effort: "auto", permissionMode: "auto", permissionModeOmitted: true }]);
    });

    it.each([
      ["the listing gave the ended session no session ID", (context: ReturnType<typeof setup>) => {
        context.mac.session("w1").sessionId = undefined;
        return failOpen(context);
      }, false],
      ["the slot was already gone, so recycle ended no session", failOpen, true],
    ])("resumes the entry's conversation when %s", async (_, breakOpen, endFirst) => {
      const { mac, pool, conversation, rosterPath } = await recycledPool(breakOpen, endFirst);

      const outcome = await pool.restore({ names: ["w1"] });

      expect(rosterSlots(rosterPath)).toEqual([expect.objectContaining({ name: "w1" })]);
      expect(outcome.ok).toBe(true);
      expect(mac.launches.at(-1)!.argv.slice(3, 5)).toEqual(["--resume", conversation]);
    });
  });

  it("opens one window when an open and a restore of the same slot arrive together, and refuses the other call", async () => {
    const { mac, pool, launchesBefore } = await endedPool([{ name: "w1" }]);

    const [opened, restored] = await Promise.all([pool.open({ name: "w1" }), pool.restore({ names: ["w1"] })]);

    expect(mac.launches).toHaveLength(launchesBefore + 1);
    expect([opened.ok, restored.ok]).toContain(false);
    expect([opened.text, restored.text].join("\n")).toContain('Another call is at work on the slot "w1": it is starting the slot\'s session. Nothing was ended or opened.');
  });
});

// The rule alone: which slot `restore` acts on, and why it refuses one (claude-session-pool::US-008/AC-04). The tool is driven below.
describe("which slot restore acts on", () => {
  const POOL = "/pools/fixture/project";
  const same = (path: string) => path;
  const slot: RosterSlot = { name: "w1", origin: "opened", pid: 5000, model: "opus", permissionMode: "auto" };
  const worked: LookEntry = { name: "w1", sessionId: SESSION, state: "busy", seenAt: "2026-11-22T02:59:00.000Z", worked: true };
  const live = (overrides: Partial<SessionEntry>): SessionEntry => ({ kind: "interactive", cwd: POOL, pid: 6000, name: "w1", sessionId: OTHER_SESSION, status: "idle", ...overrides });

  it("resumes the conversation of a gone slot whose entry says it had work in it", () => {
    expect(judgeRestore(slot, [live({ name: "w2" })], POOL, same, [worked])).toEqual({ verdict: "restore", sessionId: SESSION, entry: worked });
  });

  it.each([
    ["live", [live({})], "live"],
    ["ambiguous", [live({}), live({ pid: 6001 })], "ambiguous"],
  ])("refuses a slot that is %s, with its state", (_, sessions, state) => {
    const judgement = judgeRestore(slot, sessions, POOL, same, [worked]);

    expect(judgement.verdict).toBe("not gone");
    expect(judgement.verdict === "not gone" && judgement.resolved.state).toBe(state);
  });

  it.each([
    ["in another directory", live({ cwd: "/elsewhere" })],
    ["of another kind in the pool directory", live({ kind: "background" })],
  ])("refuses a gone slot whose name a live session %s answers to, naming that session", (_, taken) => {
    expect(judgeRestore(slot, [taken], POOL, same, [worked])).toEqual({ verdict: "name taken", session: taken });
  });

  it("refuses every slot when the pool has no look record", () => {
    expect(judgeRestore(slot, [], POOL, same, undefined)).toEqual({ verdict: "no look record" });
  });

  it("refuses a slot that has no entry", () => {
    expect(judgeRestore(slot, [], POOL, same, [{ ...worked, name: "w2" }])).toEqual({ verdict: "no entry" });
  });

  it("refuses a slot whose entry says its conversation had no work in it", () => {
    const cleared = { ...worked, worked: false };

    expect(judgeRestore(slot, [], POOL, same, [cleared])).toEqual({ verdict: "no work", sessionId: SESSION, entry: cleared });
  });

  it("refuses a slot whose entry names the conversation that recycle ended for it", () => {
    expect(judgeRestore({ ...slot, endedSessionId: SESSION }, [], POOL, same, [worked])).toEqual({ verdict: "ended by recycle", sessionId: SESSION, entry: worked });
  });

  it("resumes the entry's conversation when recycle ended another one for the slot", () => {
    expect(judgeRestore({ ...slot, endedSessionId: OTHER_SESSION }, [], POOL, same, [worked]).verdict).toBe("restore");
  });

  it("refuses a slot whose entry's conversation a live session already holds, naming that session", () => {
    const holder = live({ name: "other", cwd: "/elsewhere", sessionId: SESSION });

    expect(judgeRestore(slot, [holder], POOL, same, [worked])).toEqual({ verdict: "conversation held", sessionId: SESSION, entry: worked, session: holder });
  });

  // task-conversation::US-003/AC-01
  describe("a slot that holds a task whose conversation is recorded", () => {
    const judge = (sessions: SessionEntry[], look: LookEntry[] | undefined, of: RosterSlot = slot) => judgeRestore(of, sessions, POOL, same, look, "w1", OTHER_SESSION);

    it.each<{ look: string; entries: LookEntry[] | undefined }>([
      { look: "names another conversation", entries: [worked] },
      { look: "names the task's conversation as one without work", entries: [{ ...worked, sessionId: OTHER_SESSION, worked: false }] },
      { look: "has no entry for the slot", entries: [] },
      { look: "is missing", entries: undefined },
    ])("is restored to the task's conversation when the look record $look", ({ entries }) => {
      expect(judge([], entries)).toEqual({ verdict: "restore", sessionId: OTHER_SESSION });
    });

    it("is restored to it also when recycle ended it for the slot", () => {
      expect(judge([], [worked], { ...slot, endedSessionId: OTHER_SESSION }).verdict).toBe("restore");
    });

    it("is refused while it is not gone, while its name is taken, and while a live session holds the task's conversation", () => {
      const holder = live({ name: "other", cwd: "/elsewhere" });

      expect(judge([live({})], [worked]).verdict).toBe("not gone");
      expect(judge([live({ cwd: "/elsewhere" })], [worked]).verdict).toBe("name taken");
      expect(judge([holder], [worked])).toEqual({ verdict: "conversation held", sessionId: OTHER_SESSION, session: holder });
    });
  });
});

describe("release", () => {
  it("removes a live slot from the roster and leaves its session untouched", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });

    const outcome = await pool.release({ name: "w1" });

    expect(outcome).toEqual({ ok: true, text: 'Released "w1": it was removed from the roster. Its session was not touched.' });
    expect((await pool.status()).text).toBe(NO_SLOTS);
    expect(mac.session("w1").sessionId).toBe(session.sessionId);
    expect([mac.typed, mac.terminated, mac.closedWindows]).toEqual([[], [], []]);
  });

  it.each(["busy", "waiting", "ambiguous"])("removes a slot that is %s and touches nothing", async (state) => {
    const { mac, pool, directory } = setup();
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    if (state === "ambiguous") mac.addSession({ name: "w1", cwd: directory });
    else mac.session("w1").status = state;

    const outcome = await pool.release({ name: "w1" });

    expect(outcome.ok).toBe(true);
    expect((await pool.status()).text).toBe(NO_SLOTS);
    expect(mac.sessions.filter((session) => session.name === "w1")).toHaveLength(state === "ambiguous" ? 2 : 1);
    expect([mac.typed, mac.terminated, mac.closedWindows]).toEqual([[], [], []]);
  });

  it("removes a gone slot, and refuses a name that is not a slot", async () => {
    const { mac, pool, directory } = setup();
    const session = mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
    mac.endSession(session.pid!);

    expect((await pool.release({ name: "w1" })).ok).toBe(true);
    expect(await pool.release({ name: "w1" })).toEqual({ ok: false, text: '"w1" is not a slot in this pool\'s roster; nothing was done.' });
  });
});

describe("the roster", () => {
  it("is shared by a later server process started in the same directory", async () => {
    const { mac, pool, poolIn, directory } = setup();
    await pool.open({ name: "w1" });

    const later = poolIn(directory);

    expect((await later.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });

  it("is seen afresh by two server processes that are alive on the same directory", async () => {
    const { mac, pool, poolIn, directory } = setup();
    const second = poolIn(directory);
    expect((await second.status()).text).toBe(NO_SLOTS);

    await pool.open({ name: "w1" });
    expect((await second.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);

    await second.open({ name: "w2" });
    expect((await pool.status()).text).toBe(
      `w1: idle, session ${mac.session("w1").sessionId}; holds no task\nw2: idle, session ${mac.session("w2").sessionId}; holds no task`,
    );
  });

  it("is the same for a pool started through a symbolic link to the directory", async () => {
    const { mac, pool, poolIn, directory, home } = setup();
    const link = join(home, "link-to-project");
    symlinkSync(directory, link);

    await poolIn(link).open({ name: "w1" });

    expect(mac.session("w1").cwd).toBe(directory);
    expect((await pool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });

  it("is one file per pool, named by a hash of the directory, holding the version, the directory and the slots", async () => {
    const { mac, poolIn, rosterRoot } = setup();
    const pool = poolIn("/pools/fixture/project");
    const adopted = mac.addSession({ name: "by-hand", cwd: "/pools/fixture/project" });

    await pool.open({ name: "w1" });
    await pool.init({ names: ["w2"], model: "sonnet", permissionMode: "plan" });
    await pool.adopt({ name: "by-hand" });

    // sha256("/pools/fixture/project") starts with cd19260131af8dd8; computed with `printf %s … | shasum -a 256`.
    const file = join(rosterRoot, "pools", "cd19260131af8dd8.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: 1,
      directory: "/pools/fixture/project",
      slots: [
        { name: "w1", origin: "opened", pid: mac.session("w1").pid, model: "opus", effort: "auto", permissionMode: "auto", permissionModeOmitted: true },
        { name: "w2", origin: "opened", pid: mac.session("w2").pid, model: "sonnet", effort: "auto", permissionMode: "plan" },
        { name: "by-hand", origin: "adopted" },
      ],
    });
    expect(adopted.pid).not.toBe(mac.session("w1").pid);
  });

  // The key is computed without Node's modules, so that the plugin's mod names the same files; Node's digest is the oracle.
  it.each([
    ["an empty path", ""],
    ["a path that fills one block but for the length", `/${"p".repeat(54)}`],
    ["a path one byte longer, which takes a second block", `/${"p".repeat(55)}`],
    ["a path of exactly one block", `/${"p".repeat(63)}`],
    ["a path of several blocks", `/Users/someone/${"deep/".repeat(40)}project`],
    ["a path with spaces, quotes and letters outside ASCII", `/Users/someone/the "pool" dir's 工作区/é`],
  ])("names its file by the SHA-256 of the directory for %s", (_, directory) => {
    const root = temporaryDirectory();

    const store = new RosterStore(root, directory);

    expect(store.path).toBe(join(root, "pools", `${createHash("sha256").update(directory).digest("hex").slice(0, 16)}.json`));
  });

  it("reads a roster file written by hand in the documented form", async () => {
    const { mac, poolIn, rosterRoot } = setup();
    const session = mac.addSession({ name: "w1", cwd: "/pools/fixture/project" });
    mkdirSync(join(rosterRoot, "pools"), { recursive: true });
    writeFileSync(
      join(rosterRoot, "pools", "cd19260131af8dd8.json"),
      '{"version":1,"directory":"/pools/fixture/project","slots":[{"name":"w1","origin":"opened","pid":4711},{"name":"w2","origin":"adopted"}]}',
    );

    const pool = poolIn("/pools/fixture/project");
    const status = await pool.status();
    const released = await pool.release({ name: "w2" });
    const closed = await pool.close({ name: "w1" });

    expect(status.text).toBe(`w1: idle, session ${session.sessionId}; holds no task\nw2: gone; holds no task`);
    expect([released.ok, closed.ok]).toEqual([true, true]);
    expect(mac.terminated).toEqual([session.pid]);
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  it("is separate for each pool directory, and each pool opens sessions in its own directory", async () => {
    const { mac, pool, poolIn, directory, elsewhere } = setup();
    const other = poolIn(elsewhere);

    await pool.open({ name: "w1" });
    await other.open({ name: "w2" });

    expect((await pool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
    expect((await other.status()).text).toBe(`w2: idle, session ${mac.session("w2").sessionId}; holds no task`);
    expect([mac.session("w1").cwd, mac.session("w2").cwd]).toEqual([directory, elsewhere]);
  });

  it.each([
    { damage: "is not valid JSON", content: "{ not json" },
    { damage: "has an unknown version", content: (directory: string) => JSON.stringify({ version: 2, directory, slots: [] }) },
    { damage: "belongs to another directory", content: JSON.stringify({ version: 1, directory: "/somewhere/else", slots: [] }) },
    {
      damage: "holds a slot in an unexpected form",
      content: (directory: string) => JSON.stringify({ version: 1, directory, slots: [{ name: "w1", origin: "opened", pid: "4711" }] }),
    },
    {
      damage: "holds a slot whose recorded model is not text",
      content: (directory: string) => JSON.stringify({ version: 1, directory, slots: [{ name: "w1", origin: "opened", pid: 4711, model: ["opus"] }] }),
    },
  ])("makes every tool refuse and stays unchanged when its file $damage", async ({ content }) => {
    const { mac, pool, directory, rosterRoot } = setup();
    mac.addSession({ name: "w1", cwd: directory });
    const path = new RosterStore(rosterRoot, directory).path;
    const text = typeof content === "string" ? content : content(directory);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);

    const outcomes = [
      await pool.init({ names: ["w2"] }),
      await pool.open({ name: "w2" }),
      await pool.adopt({ name: "w1" }),
      await pool.status(),
      await pool.clear({ name: "w1" }),
      await pool.compact({ name: "w1" }),
      await pool.close({ name: "w1" }),
      await pool.recycle({ name: "w1" }),
      await pool.release({ name: "w1" }),
      await pool.restore({ names: ["w1"] }),
      await pool.restore({}),
    ];

    for (const outcome of outcomes) {
      expect(outcome.ok).toBe(false);
      expect(outcome.text).toContain(`The roster file ${path} cannot be used`);
    }
    expect(readFileSync(path, "utf8")).toBe(text);
    expect([mac.launches, mac.typed, mac.terminated]).toEqual([[], [], []]);
  });
});

// The mod's part of `clear`: the real mod, handed the fake engine of `support/mod-engine.ts`. The cases above stand the mod in with `FakeMac`.
describe("the pool of a dispatcher session the desktop app started", () => {
  const WORKER_ARGUMENTS = ["--plugin-dir", "/Applications/Session Workspace.app/Contents/Resources/plugin", "--settings", '{"pluginConfigs":{}}'];
  const app = (sessionName: string) => ({ sessionName, workerArguments: () => WORKER_ARGUMENTS });

  /** Writes the look record of the pool of the dispatcher session `dispatcher`, as the mod would have; its key is computed here with node:crypto. */
  function writeGroupLookRecord(rosterRoot: string, key: string, record: object): void {
    mkdirSync(join(rosterRoot, "group-states"), { recursive: true });
    writeFileSync(join(rosterRoot, "group-states", `${key}.json`), JSON.stringify(record));
  }
  const groupKeyOf = (directory: string, dispatcher: string) => createHash("sha256").update(`${directory}\n${dispatcher}`).digest("hex").slice(0, 16);

  // session-workspace::REQ-002/AC-01, session-workspace::REQ-002/AC-03, claude-session-pool::REQ-010/AC-02, claude-session-pool::REQ-010/AC-03
  it("gives two dispatcher sessions in one directory a worker-01 each, under its own session name and in its own roster", async () => {
    const { mac, poolIn, directory } = setup();
    const first = poolIn(directory, app("atlas.d1"));
    const second = poolIn(directory, app("atlas.d2"));

    const opened = [await first.open({ name: "worker-01" }), await second.open({ name: "worker-01" })];

    const [one, two] = [mac.session("atlas.d1.worker-01"), mac.session("atlas.d2.worker-01")];
    expect(mac.launches.map(({ argv }) => argv)).toEqual([
      ["claude", "-n", "atlas.d1.worker-01", "--session-id", NEW_SESSION, "--model", "opus", "--permission-mode", "auto", ...WORKER_ARGUMENTS],
      ["claude", "-n", "atlas.d2.worker-01", "--session-id", NEW_SESSION, "--model", "opus", "--permission-mode", "auto", ...WORKER_ARGUMENTS],
    ]);
    expect(opened).toEqual([
      { ok: true, text: `Opened "worker-01" as "atlas.d1.worker-01": idle, session ${one.sessionId}.` },
      { ok: true, text: `Opened "worker-01" as "atlas.d2.worker-01": idle, session ${two.sessionId}.` },
    ]);
    expect((await first.status()).text).toBe(`worker-01: idle, session ${one.sessionId}; holds no task`);
    expect((await second.status()).text).toBe(`worker-01: idle, session ${two.sessionId}; holds no task`);
  });

  // session-workspace::REQ-002/AC-01
  it("clears and closes one dispatcher session's worker-01 and leaves the other's", async () => {
    const { mac, poolIn, directory } = setup();
    const first = poolIn(directory, app("atlas.d1"));
    const second = poolIn(directory, app("atlas.d2"));
    await first.open({ name: "worker-01" });
    await second.open({ name: "worker-01" });
    const [one, two] = [{ ...mac.session("atlas.d1.worker-01") }, { ...mac.session("atlas.d2.worker-01") }];

    const cleared = await first.clear({ name: "worker-01" });

    expect(cleared.ok).toBe(true);
    expect(mac.session("atlas.d1.worker-01").sessionId).not.toBe(one.sessionId);
    expect(mac.session("atlas.d2.worker-01").sessionId).toBe(two.sessionId);

    const closed = await first.close({ name: "worker-01" });

    expect(closed).toEqual({ ok: true, text: `Closed "worker-01": its session (pid ${one.pid}) ended. Its tmux session was closed.` });
    expect(mac.terminated).toEqual([one.pid]);
    expect((await first.status()).text).toBe(NO_SLOTS);
    expect((await second.status()).text).toBe(`worker-01: idle, session ${two.sessionId}; holds no task`);
  });

  it("keeps its roster in a file named by a hash of the directory and the session name, holding the session name, and nothing under pools", async () => {
    const { mac, poolIn, rosterRoot } = setup();
    const pool = poolIn("/pools/fixture/project", app("atlas.dispatcher-qa"));

    await pool.open({ name: "worker-01" });

    // sha256("/pools/fixture/project\natlas.dispatcher-qa") starts with c2af200679e99ac0; computed with `printf '%s\n%s' … | shasum -a 256`.
    expect(JSON.parse(readFileSync(join(rosterRoot, "groups", "c2af200679e99ac0.json"), "utf8"))).toEqual({
      version: 1,
      directory: "/pools/fixture/project",
      dispatcher: "atlas.dispatcher-qa",
      slots: [{ name: "worker-01", origin: "opened", pid: mac.session("atlas.dispatcher-qa.worker-01").pid, model: "opus", effort: "auto", permissionMode: "auto", permissionModeOmitted: true }],
    });
    expect(existsSync(join(rosterRoot, "pools"))).toBe(false);
  });

  it("makes its tools refuse and leaves its roster file unchanged when the file names another dispatcher session", async () => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const path = join(rosterRoot, "groups", `${groupKeyOf(directory, "atlas.d1")}.json`);
    const text = JSON.stringify({ version: 1, directory, dispatcher: "atlas.d2", slots: [{ name: "worker-01", origin: "opened", pid: 4711 }] });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    const pool = poolIn(directory, app("atlas.d1"));

    const outcomes = [await pool.open({ name: "worker-02" }), await pool.status(), await pool.close({ name: "worker-01" })];

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([false, false, false]);
    expect(outcomes[0]!.text).toBe(`The roster file ${path} cannot be used: it belongs to the dispatcher session "atlas.d2". It was left unchanged.`);
    expect(readFileSync(path, "utf8")).toBe(text);
    expect([mac.launches, mac.terminated]).toEqual([[], []]);
  });

  // claude-session-pool::US-001/AC-05, session-workspace::REQ-002/AC-05
  it("opens no worker under a session name that a live session answers to, and a session that answers to the slot name alone does not stop it", async () => {
    const { mac, poolIn, directory, elsewhere } = setup();
    const holder = mac.addSession({ name: "atlas.d1.worker-01", cwd: elsewhere });
    mac.addSession({ name: "worker-02", cwd: directory });
    const pool = poolIn(directory, app("atlas.d1"));

    const refused = await pool.open({ name: "worker-01" });
    const opened = await pool.open({ name: "worker-02" });

    expect(refused).toEqual({ ok: false, text: `A live session already answers to "atlas.d1.worker-01" (pid ${holder.pid}, in ${elsewhere}); nothing was opened.` });
    expect(opened.ok).toBe(true);
    expect(mac.launches.map(({ argv }) => argv[2])).toEqual(["atlas.d1.worker-02"]);
  });

  it("ends no session when two in its directory answer to a slot's session name", async () => {
    const { mac, poolIn, directory } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    mac.addSession({ name: "atlas.d1.worker-01", cwd: directory });

    const outcome = await pool.close({ name: "worker-01" });

    expect(outcome).toEqual({ ok: false, text: '2 sessions answer to the slot "worker-01"; none was ended.' });
    expect(mac.terminated).toEqual([]);
  });

  // claude-session-pool::REQ-010/AC-02, claude-session-pool::REQ-010/AC-03
  it("restores a slot under its session name, resuming the conversation its own look record names", async () => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    const ended = mac.session("atlas.d1.worker-01").sessionId!;
    mac.appendTurnRecord(ended);
    mac.endSession(mac.session("atlas.d1.worker-01").pid!);
    const entry = { name: "worker-01", sessionId: ended, state: "idle", seenAt: "2026-12-04T02:59:00.000Z", worked: true };
    writeGroupLookRecord(rosterRoot, groupKeyOf(directory, "atlas.d1"), { version: 1, directory, dispatcher: "atlas.d1", slots: [entry] });
    // The Terminal.app pool's look record of the same directory names another conversation.
    writeLookRecord(rosterRoot, directory, { version: 1, directory, slots: [{ ...entry, sessionId: OTHER_SESSION }] });

    const outcome = await pool.restore({ names: ["worker-01"] });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain(`Session ${ended} is idle in a new window as "atlas.d1.worker-01";`);
    expect(mac.launches.at(-1)!.argv).toEqual(["claude", "-n", "atlas.d1.worker-01", "--resume", ended, "--model", "opus", "--permission-mode", "auto", ...WORKER_ARGUMENTS]);
  });

  it("has no look record where the one under its key names another dispatcher session", async () => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    const ended = mac.session("atlas.d1.worker-01").sessionId!;
    mac.appendTurnRecord(ended);
    mac.endSession(mac.session("atlas.d1.worker-01").pid!);
    const entry = { name: "worker-01", sessionId: ended, state: "idle", seenAt: "2026-12-04T02:59:00.000Z", worked: true };
    writeGroupLookRecord(rosterRoot, groupKeyOf(directory, "atlas.d1"), { version: 1, directory, dispatcher: "atlas.d2", slots: [entry] });

    const outcome = await pool.restore({ names: ["worker-01"] });

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("The pool has no look record");
  });

  /**
   * A pool of the dispatcher session atlas.d1 whose slots were opened in `names`' order, each with a turn in its
   * transcript; those in `ended` have ended, and its look record holds an entry for each slot, with work in it unless
   * `idle` names it.
   */
  async function groupWithEnded(names: string[], ended: string[], idle: string[] = []) {
    const context = setup();
    const { mac, poolIn, directory, rosterRoot } = context;
    const pool = poolIn(directory, app("atlas.d1"));
    const ids: Record<string, string> = {};
    for (const name of names) {
      await pool.open({ name });
      ids[name] = mac.session(`atlas.d1.${name}`).sessionId!;
      mac.appendTurnRecord(ids[name]);
    }
    for (const name of ended) mac.endSession(mac.session(`atlas.d1.${name}`).pid!);
    const slots = names.map((name) => ({ name, sessionId: ids[name], state: "busy", seenAt: "2026-12-04T02:59:00.000Z", worked: !idle.includes(name) }));
    writeGroupLookRecord(rosterRoot, groupKeyOf(directory, "atlas.d1"), { version: 1, directory, dispatcher: "atlas.d1", slots });
    /** Removes the transcript of the slot `name`'s conversation. */
    const loseTranscript = (name: string) => rmSync(join(context.home, "transcripts", "-Users-someone-project", `${ids[name]}.jsonl`));
    return { ...context, pool, ids, loseTranscript };
  }

  // session-workspace::US-003/AC-09, claude-session-pool::US-008/AC-04
  it("judges each slot of its roster in the roster's order as restore would, saying whether the transcript of a conversation it would resume can be found", async () => {
    const { pool, ids, loseTranscript } = await groupWithEnded(["w1", "w2", "w3", "w4"], ["w2", "w3", "w4"], ["w4"]);
    loseTranscript("w3");

    const judged = await pool.judge();

    expect(judged).toEqual([
      { name: "w1", sessionName: "atlas.d1.w1", verdict: "not gone" },
      { name: "w2", sessionName: "atlas.d1.w2", verdict: "restore", sessionId: ids.w2, transcript: true },
      { name: "w3", sessionName: "atlas.d1.w3", verdict: "restore", sessionId: ids.w3, transcript: false },
      { name: "w4", sessionName: "atlas.d1.w4", verdict: "no work", sessionId: ids.w4 },
    ]);
  });

  // session-workspace::US-003/AC-04, session-workspace::US-003/AC-09
  it("gives what restore did with each slot it names, with the reason where it refused one", async () => {
    const { mac, pool, ids, loseTranscript, elsewhere } = await groupWithEnded(["w1", "w2", "w3"], ["w1", "w2", "w3"]);
    const holder = mac.addSession({ name: "other", cwd: elsewhere, sessionId: ids.w2 });
    loseTranscript("w3");

    const done = [];
    for await (const slot of pool.restoreSlots({ names: ["w1", "w2", "w3", "nope"] })) done.push(slot);

    expect(done).toEqual([
      { name: "w1", outcome: "restored", text: expect.stringMatching(new RegExp(`^Session ${ids.w1} is idle in a new window as "atlas\\.d1\\.w1";`)) as unknown },
      {
        name: "w2",
        outcome: "not restored",
        refusal: "conversation held",
        text: `Session ${ids.w2}, which the look record names for "w2", is already held by a live session (pid ${holder.pid}, named "other", in ${elsewhere}); nothing was opened.`,
      },
      {
        name: "w3",
        outcome: "not restored",
        refusal: "no transcript",
        text: `The transcript of session ${ids.w3}, which the look record names for "w3", cannot be found; nothing was opened.`,
      },
      { name: "nope", outcome: "not restored", text: '"nope" is not a slot in this pool\'s roster; nothing was done.' },
    ]);
  });

  // claude-session-pool::US-008/AC-03
  it("gives a slot that restore without names only names, with the reason", async () => {
    const { pool, ids } = await groupWithEnded(["w1", "w2"], ["w1", "w2"], ["w2"]);

    const done = [];
    for await (const slot of pool.restoreSlots({})) done.push(slot);

    expect(done).toEqual([
      { name: "w1", outcome: "restored", text: expect.stringMatching(/^Session /) as unknown },
      {
        name: "w2",
        outcome: "named",
        refusal: "no work",
        text: `The look record says that the conversation of "w2" (session ${ids.w2}) had no work in it; nothing was opened. open starts a new session under the name.`,
      },
    ]);
  });

  // session-workspace::REQ-002/AC-02
  it("adopts no session", async () => {
    const { mac, poolIn, directory } = setup();
    mac.addSession({ name: "atlas.d1.w1", cwd: directory });
    const pool = poolIn(directory, app("atlas.d1"));

    const outcome = await pool.adopt({ name: "w1" });

    expect(outcome).toEqual({ ok: false, text: 'A dispatcher session the desktop app started adopts no session; "w1" was not adopted.' });
    expect((await pool.status()).text).toBe(NO_SLOTS);
  });

  /** The slots of the pool's roster file, which the desktop app reads for the task names. */
  const groupSlots = (rosterRoot: string, directory: string, dispatcher: string) =>
    (JSON.parse(readFileSync(new RosterStore(rosterRoot, directory, dispatcher).path, "utf8")) as { slots: Record<string, unknown>[] }).slots;

  // session-workspace::REQ-002/AC-04
  it("records a slot's task name with assign and sends its session nothing", async () => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    const before = { launches: mac.launches.length, typed: mac.typed.length };

    const outcome = await pool.assign({ name: "worker-01", task: "修复登录" });

    expect(outcome).toEqual({ ok: true, text: 'Recorded the task name "修复登录" for "worker-01"; nothing was sent to its session.' });
    expect(groupSlots(rosterRoot, directory, "atlas.d1")).toEqual([expect.objectContaining({ name: "worker-01", task: "修复登录" })]);
    expect([mac.launches.length, mac.typed.length, mac.terminated]).toEqual([before.launches, before.typed, []]);
  });

  // session-workspace::REQ-002/AC-04, session-workspace::REQ-002/AC-06
  it.each([
    ["a name that is not a slot of its roster", { name: "worker-02", task: "修复登录" }, '"worker-02" is not a slot in this pool\'s roster; nothing was done.'],
    ["an empty task name", { name: "worker-01", task: "" }, 'The task name is empty; nothing was recorded for "worker-01".'],
    ["a task name of white space alone", { name: "worker-01", task: " \t\n" }, 'The task name is empty; nothing was recorded for "worker-01".'],
    ["a task name with a line break", { name: "worker-01", task: "修复\n登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name with a tab", { name: "worker-01", task: "修复\t登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name with a line separator", { name: "worker-01", task: "修复\u2028登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name with a paragraph separator", { name: "worker-01", task: "修复\u2029登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name with a delete character", { name: "worker-01", task: "修复\u007f登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name with a next-line character", { name: "worker-01", task: "修复\u0085登录" }, 'The task name holds a line break or another control character; nothing was recorded for "worker-01".'],
    ["a task name of 101 code points", { name: "worker-01", task: "修".repeat(101) }, 'The task name is longer than 100 characters; nothing was recorded for "worker-01".'],
  ])("refuses %s and leaves the roster as it was", async (_, args, text) => {
    const { poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    const path = new RosterStore(rosterRoot, directory, "atlas.d1").path;
    const before = readFileSync(path, "utf8");

    const outcome = await pool.assign(args);

    expect(outcome).toEqual({ ok: false, text });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  // session-workspace::REQ-002/AC-04, session-workspace::REQ-002/AC-06
  it.each([
    ["without the white space around it", "  修复登录 \n", "修复登录"],
    // 100 characters outside the Basic Multilingual Plane are 200 UTF-16 code units.
    ["of exactly 100 code points", "𝒳".repeat(100), "𝒳".repeat(100)],
  ])("records a task name %s, also for a slot whose session has ended", async (_, task, recorded) => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    mac.endSession(mac.session("atlas.d1.worker-01").pid!);

    const outcome = await pool.assign({ name: "worker-01", task });

    expect(outcome.ok).toBe(true);
    expect(groupSlots(rosterRoot, directory, "atlas.d1")).toEqual([expect.objectContaining({ name: "worker-01", task: recorded })]);
  });

  // session-workspace::REQ-002/AC-04
  it("is the only kind of pool that records a task name", async () => {
    const { pool, rosterRoot, directory } = setup();
    await pool.open({ name: "w1" });
    const before = readFileSync(new RosterStore(rosterRoot, directory).path, "utf8");

    const outcome = await pool.assign({ name: "w1", task: "修复登录" });

    expect(outcome).toEqual({ ok: false, text: "assign names the work of a dispatcher session the desktop app started; nothing was recorded." });
    expect(readFileSync(new RosterStore(rosterRoot, directory).path, "utf8")).toBe(before);
  });

  // session-workspace::REQ-002/AC-07
  it.each([
    ["a confirmed clear", async (pool: Pool) => pool.clear({ name: "worker-01" })],
    ["recycle", async (pool: Pool) => pool.recycle({ name: "worker-01" })],
    [
      "a recycle whose open step fails after its session ended",
      async (pool: Pool, mac: FakeMac, elsewhere: string) => {
        mac.addSession({ name: "atlas.d1.worker-01", cwd: elsewhere });
        return pool.recycle({ name: "worker-01" });
      },
    ],
    [
      "an open of the slot after its session ended",
      async (pool: Pool, mac: FakeMac) => {
        mac.endSession(mac.session("atlas.d1.worker-01").pid!);
        return pool.open({ name: "worker-01" });
      },
    ],
  ])("drops the slot's task name on %s", async (_, act) => {
    const { mac, poolIn, directory, elsewhere, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    await pool.assign({ name: "worker-01", task: "修复登录" });

    await act(pool, mac, elsewhere);

    const [slot] = groupSlots(rosterRoot, directory, "atlas.d1");
    expect(slot).toMatchObject({ name: "worker-01" });
    expect(slot).not.toHaveProperty("task");
  });

  // session-workspace::REQ-002/AC-07
  it.each([
    [
      "a clear that is not confirmed",
      false,
      async (pool: Pool, mac: FakeMac) => {
        mac.clearEffect = "nothing";
        return pool.clear({ name: "worker-01" });
      },
    ],
    [
      "a restore of the slot's conversation",
      true,
      async (pool: Pool, mac: FakeMac, rosterRoot: string, directory: string) => {
        const ended = mac.session("atlas.d1.worker-01").sessionId!;
        mac.appendTurnRecord(ended);
        mac.endSession(mac.session("atlas.d1.worker-01").pid!);
        const entry = { name: "worker-01", sessionId: ended, state: "idle", seenAt: "2026-12-04T02:59:00.000Z", worked: true };
        writeGroupLookRecord(rosterRoot, groupKeyOf(directory, "atlas.d1"), { version: 1, directory, dispatcher: "atlas.d1", slots: [entry] });
        return pool.restore({ names: ["worker-01"] });
      },
    ],
  ])("keeps the slot's task name on %s", async (_, succeeds, act) => {
    const { mac, poolIn, directory, rosterRoot } = setup();
    const pool = poolIn(directory, app("atlas.d1"));
    await pool.open({ name: "worker-01" });
    await pool.assign({ name: "worker-01", task: "修复登录" });

    const outcome = await act(pool, mac, rosterRoot, directory);

    expect(outcome.ok).toBe(succeeds);
    expect(groupSlots(rosterRoot, directory, "atlas.d1")).toEqual([expect.objectContaining({ name: "worker-01", task: "修复登录" })]);
  });

  // session-workspace::CON-002
  it("leaves the roster file of the Terminal.app pool of its directory as it was, and writes no look record of that pool", async () => {
    const { mac, pool: terminalPool, poolIn, directory, rosterRoot } = setup();
    await terminalPool.open({ name: "w1" });
    const rosterPath = new RosterStore(rosterRoot, directory).path;
    const before = readFileSync(rosterPath);
    const pool = poolIn(directory, app("atlas.d1"));

    await pool.open({ name: "worker-01" });
    await pool.assign({ name: "worker-01", task: "修复登录" });
    await pool.clear({ name: "worker-01" });
    await pool.recycle({ name: "worker-01" });
    await pool.close({ name: "worker-01" });

    expect(readFileSync(rosterPath).equals(before)).toBe(true);
    expect(existsSync(join(rosterRoot, "pool-states"))).toBe(false);
    expect((await terminalPool.status()).text).toBe(`w1: idle, session ${mac.session("w1").sessionId}; holds no task`);
  });
});

describe("the plugin's server, as a process, for a dispatcher session the desktop app started", { timeout: 20_000 }, () => {
  // claude-session-pool::REQ-010/AC-01, claude-session-pool::REQ-010/AC-02, claude-session-pool::REQ-010/AC-03, session-workspace::CON-003, session-workspace::CON-004, session-workspace-creation::US-001/AC-13; docs/specs/session-workspace.md, "A worker's tmux session"
  it.each([
    {
      stored: "with the stored option values",
      settings: { pluginConfigs: { "cc-session-pool@cc-session-pool": { options: { compact_self_min_input_tokens: 400000 } } } },
      passed: ["--settings", '{"disableAgentView":true,"pluginConfigs":{"cc-session-pool@inline":{"options":{"compact_self_min_input_tokens":400000}}}}'],
    },
    { stored: "without option values when none are stored", settings: undefined, passed: ["--settings", '{"disableAgentView":true}'] },
  ])("opens a worker of a dispatcher the desktop app started in the app's tmux server, under its session name, marked as that dispatcher's, with the app's plugin, $stored", async ({ settings, passed }) => {
    const home = temporaryDirectory();
    const project = join(home, "project");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(project);
    if (settings !== undefined) writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(settings));
    // The stand-in tmux logs its arguments one to a line and, once it has opened a session, the stand-in claude lists it, by the session ID among them.
    const tmuxLog = join(home, "tmux-args.log");
    const opened = join(home, "opened");
    const worker = { kind: "interactive", pid: 99_999, cwd: project, name: "atlas.d1.w1", sessionId: SESSION, status: "idle" };
    const listing = join(home, "worker.json");
    writeFileSync(listing, JSON.stringify([worker]));
    const { path, directory } = standIns([], {
      tmux: `case " $* " in *" new-session "*) printf '%s\\n' "$@" > '${tmuxLog}'; touch '${opened}'; echo '$7 /dev/ttys001';; esac`,
      claude: `if [ -f '${opened}' ]; then sed "s/${SESSION}/$(sed -n '/^--session-id$/{n;p;}' '${tmuxLog}')/" '${listing}'; else echo '[]'; fi`,
    });

    const result = await withServer({ cwd: project, env: { PATH: path, HOME: home, ...startedByStartupCommand, ...appVariables(join(directory, "tmux")) } }, (client) =>
      callText(client, "open", { name: "w1" }),
    );

    const args = readFileSync(tmuxLog, "utf8").trimEnd().split("\n");
    expect(result).toEqual({ isError: false, text: `Opened "w1" as "atlas.d1.w1": idle, session ${args[args.indexOf("--session-id") + 1]}.` });
    expect(args.slice(0, 5)).toEqual(["-u", "-L", "pool-test", "-f", "/dev/null"]);
    expect(args.slice(args.indexOf("--") + 6)).toEqual([
      project,
      "claude",
      "-n",
      "atlas.d1.w1",
      "--session-id",
      NEW_SESSION,
      "--model",
      "opus",
      "--permission-mode",
      "auto",
      "--plugin-dir",
      pluginDirectory,
      ...passed,
      ";",
      "set-option",
      "@sw-worker-of",
      "atlas.d1",
      ";",
      "set-option",
      "@sw-worker-folder",
      project,
      ";",
      "set-option",
      "@sw-slot",
      "w1",
      ";",
      "set-option",
      "-F",
      "@sw-pane",
      "#{pane_id}",
    ]);
    expect(readdirSync(join(home, ".claude-session-pool"))).toEqual(["groups"]);
  });
});

// ADR-0009; docs/specs/session-workspace.md, "Judging and restoring workers"
describe("the command with which the desktop app judges and restores a dispatcher's slots, as a process", { timeout: 20_000 }, () => {
  const groupKeyOf = (directory: string, dispatcher: string) => createHash("sha256").update(`${directory}\n${dispatcher}`).digest("hex").slice(0, 16);
  const SEEN_AT = "2026-12-04T02:59:00.000Z";
  const entry = (name: string, sessionId: string) => ({ name, sessionId, state: "busy", seenAt: SEEN_AT, worked: true });

  /** A home whose state folder holds the roster `slots` and the look record `entries` of the dispatcher session `dispatcher` started in its folder `project`. */
  function homeWith(slots: object[], entries: object[], dispatcher = "atlas.d1") {
    const home = temporaryDirectory();
    const project = join(home, "project");
    mkdirSync(project);
    const key = groupKeyOf(project, dispatcher);
    for (const [folder, record] of [
      ["groups", { version: 1, directory: project, dispatcher, slots }],
      ["group-states", { version: 1, directory: project, dispatcher, slots: entries }],
    ] as const) {
      mkdirSync(join(home, ".claude-session-pool", folder), { recursive: true });
      writeFileSync(join(home, ".claude-session-pool", folder, `${key}.json`), JSON.stringify(record));
    }
    /** Writes a transcript of the conversation `sessionId`, as Claude Code keeps it. */
    const transcript = (sessionId: string) => {
      mkdirSync(join(home, ".claude", "projects", "-project"), { recursive: true });
      writeFileSync(join(home, ".claude", "projects", "-project", `${sessionId}.jsonl`), modelTurn(sessionId));
    };
    /** Puts each slot of `conversations` on a task of its own, #1 and on, which its dispatch gave the conversation named. */
    const onTasks = (conversations: Record<string, string>) => {
      const board = new TaskBoard(boardPath(join(home, ".claude-session-pool"), project, dispatcher), project, dispatcher);
      for (const [index, [slot, sessionId]] of Object.entries(conversations).entries()) {
        board.create({ title: `Task of ${slot}` });
        board.dispatch(index + 1, slot, sessionId);
      }
    };
    return { home, project, key, transcript, onTasks };
  }

  const runCommand = (mode: string, request: object, env: Record<string, string>) =>
    spawnSync(process.execPath, [join(repository, "src", "group-command.ts"), mode], { encoding: "utf8", input: JSON.stringify(request), env, timeout: 15_000 });

  // session-workspace::US-003/AC-09
  it("judges the slots of each group it is given against the listing it is given, and gives a group whose roster cannot be read its error", () => {
    const { home, project, transcript } = homeWith(
      [{ name: "w1", origin: "opened" }, { name: "w2", origin: "opened" }, { name: "w3", origin: "opened" }],
      [entry("w1", SESSION), entry("w2", OTHER_SESSION), entry("w3", THIRD_SESSION)],
    );
    transcript(SESSION);
    transcript(OTHER_SESSION);
    // The roster under atlas.d2's key names atlas.d1.
    const otherKey = groupKeyOf(project, "atlas.d2");
    writeFileSync(join(home, ".claude-session-pool", "groups", `${otherKey}.json`), JSON.stringify({ version: 1, directory: project, dispatcher: "atlas.d1", slots: [] }));
    const listing = JSON.stringify([{ kind: "interactive", pid: 777, cwd: "/elsewhere", name: "other", sessionId: OTHER_SESSION, status: "idle" }]);

    const ran = runCommand(
      "judge",
      { listing, groups: [{ folder: project, dispatcher: "atlas.d1" }, { folder: project, dispatcher: "atlas.d2" }] },
      { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home },
    );

    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(JSON.parse(ran.stdout)).toEqual({
      groups: [
        {
          slots: [
            { name: "w1", sessionName: "atlas.d1.w1", verdict: "restore", sessionId: SESSION, transcript: true },
            { name: "w2", sessionName: "atlas.d1.w2", verdict: "conversation held", sessionId: OTHER_SESSION },
            { name: "w3", sessionName: "atlas.d1.w3", verdict: "restore", sessionId: THIRD_SESSION, transcript: false },
          ],
        },
        { error: expect.stringContaining('cannot be used: it belongs to the dispatcher session "atlas.d1"') as unknown },
      ],
    });
  });

  // session-workspace::US-003/AC-09, for workers that hold a task
  it("judges a slot that holds a task by the task's conversation, whatever the look record says of the slot", () => {
    const FOURTH_SESSION = "3f1d6a52-90c7-4b1e-8a34-6e5d4c3b2a19";
    const { home, project, transcript, onTasks } = homeWith(
      ["w1", "w2", "w3", "w4"].map((name) => ({ name, origin: "opened" })),
      [entry("w2", FOURTH_SESSION), entry("w3", FOURTH_SESSION)],
    );
    for (const sessionId of [SESSION, OTHER_SESSION, FOURTH_SESSION]) transcript(sessionId);
    const lost = "5a0e1b7c-2d3f-4c6b-9e8d-1f2a3b4c5d6e";
    onTasks({ w1: SESSION, w2: OTHER_SESSION, w3: THIRD_SESSION, w4: lost });
    // A turn has started in w4's conversation, whose transcript is gone; none has in w3's.
    const now = new Date().toISOString();
    mkdirSync(join(home, ".claude-session-pool", "activity"));
    writeFileSync(join(home, ".claude-session-pool", "activity", `${lost}.json`), JSON.stringify({ version: 1, sessionId: lost, writtenAt: now, turnRunning: false, worked: true, progressAt: now }));
    const listing = JSON.stringify([{ kind: "interactive", pid: 777, cwd: "/elsewhere", name: "other", sessionId: OTHER_SESSION, status: "idle" }]);

    const ran = runCommand("judge", { listing, groups: [{ folder: project, dispatcher: "atlas.d1" }] }, { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home });

    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(JSON.parse(ran.stdout)).toEqual({
      groups: [
        {
          slots: [
            { name: "w1", sessionName: "atlas.d1.w1", verdict: "restore", sessionId: SESSION, transcript: true },
            { name: "w2", sessionName: "atlas.d1.w2", verdict: "conversation held", sessionId: OTHER_SESSION },
            { name: "w3", sessionName: "atlas.d1.w3", verdict: "no work", sessionId: THIRD_SESSION },
            { name: "w4", sessionName: "atlas.d1.w4", verdict: "restore", sessionId: lost, transcript: false },
          ],
        },
      ],
    });
  });

  // session-workspace::US-003/AC-03, session-workspace::US-003/AC-11
  it("ends no session that a slot runs by then, also one that has left the conversation of the slot's task", () => {
    const { home, project, transcript, onTasks } = homeWith([{ name: "w1", origin: "opened" }], [entry("w1", SESSION)]);
    transcript(SESSION);
    onTasks({ w1: SESSION });
    const tmuxLog = join(home, "tmux-args.log");
    const { path, directory } = standIns([], {
      tmux: `printf '%s\\n' "$*" >> '${tmuxLog}'`,
      claude: `echo '${JSON.stringify([{ kind: "interactive", pid: 99_999, cwd: project, name: "atlas.d1.w1", sessionId: OTHER_SESSION, status: "idle" }])}'`,
    });

    const ran = runCommand("restore", { folder: project, dispatcher: "atlas.d1", tmux: join(directory, "tmux"), socket: "pool-test", names: ["w1"] }, { PATH: path, HOME: home });

    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(JSON.parse(ran.stdout)).toEqual({ name: "w1", outcome: "not restored", refusal: "not gone", text: `The slot "w1" is idle, session ${OTHER_SESSION}, not gone; nothing was opened.` });
    expect(existsSync(tmuxLog)).toBe(false);
  });

  // session-workspace::US-003/AC-04, claude-session-pool::REQ-010/AC-01, claude-session-pool::REQ-010/AC-03; docs/specs/session-workspace.md, "A worker's tmux session"
  it.each([
    { what: "the conversation its look record names", looked: SESSION, onTask: false, known: "" },
    { what: "the conversation of its task", looked: OTHER_SESSION, onTask: true, known: ", the conversation of task #1," },
  ])("restores a slot in the app's tmux server under its session name, resuming $what with the app's plugin, and prints what it did", ({ looked, onTask, known }) => {
    const { home, project, transcript, onTasks } = homeWith([{ name: "w1", origin: "opened" }], [entry("w1", looked)]);
    for (const sessionId of [SESSION, looked]) transcript(sessionId);
    if (onTask) onTasks({ w1: SESSION });
    // The stand-in tmux logs its arguments one to a line and, once it has opened a session, the stand-in claude lists it.
    const tmuxLog = join(home, "tmux-args.log");
    const opened = join(home, "opened");
    const listing = join(home, "worker.json");
    writeFileSync(listing, JSON.stringify([{ kind: "interactive", pid: 99_999, cwd: project, name: "atlas.d1.w1", sessionId: SESSION, status: "idle" }]));
    const { path, directory } = standIns([], {
      tmux: `case " $* " in *" new-session "*) printf '%s\\n' "$@" > '${tmuxLog}'; touch '${opened}'; echo '$7 /dev/ttys001';; esac`,
      claude: `if [ -f '${opened}' ]; then cat '${listing}'; else echo '[]'; fi`,
    });

    const ran = runCommand(
      "restore",
      { folder: project, dispatcher: "atlas.d1", tmux: join(directory, "tmux"), socket: "pool-test", names: ["w1"] },
      { PATH: path, HOME: home },
    );

    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(ran.stdout.trimEnd().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual([
      { name: "w1", outcome: "restored", text: expect.stringMatching(new RegExp(`^Session ${SESSION}${known} is idle in a new window as "atlas\\.d1\\.w1"`)) as unknown },
    ]);
    const args = readFileSync(tmuxLog, "utf8").trimEnd().split("\n");
    expect(args.slice(0, 5)).toEqual(["-u", "-L", "pool-test", "-f", "/dev/null"]);
    expect(args.slice(args.indexOf("--") + 6)).toEqual([
      project,
      ...["claude", "-n", "atlas.d1.w1", "--resume", SESSION, "--plugin-dir", pluginDirectory, "--settings", '{"disableAgentView":true}'],
      ...[";", "set-option", "@sw-worker-of", "atlas.d1"],
      ...[";", "set-option", "@sw-worker-folder", project],
      ...[";", "set-option", "@sw-slot", "w1"],
      ...[";", "set-option", "-F", "@sw-pane", "#{pane_id}"],
    ]);
  });
});

// docs/specs/claude-session-pool.md, "Which session is the dispatcher session"; claude-session-pool::REQ-006/AC-03
describe("which kind of dispatcher session the attached session is", () => {
  const APP = {
    CLAUDE_SESSION_POOL_DISPATCHER_NAME: "atlas.dispatcher-qa",
    CLAUDE_SESSION_POOL_TMUX: "/opt/homebrew/bin/tmux",
    CLAUDE_SESSION_POOL_TMUX_SOCKET: "session-dispatcher",
  };
  const MARKED = { CLAUDE_SESSION_POOL_DISPATCHER_PID: "4242" };

  it.each([
    ["one the start-up command started, by the mark alone", MARKED, { kind: "start-up command" }],
    [
      "one the desktop app started, by the mark and the app's variables",
      { ...MARKED, ...APP },
      { kind: "desktop app", sessionName: "atlas.dispatcher-qa", tmux: "/opt/homebrew/bin/tmux", socket: "session-dispatcher" },
    ],
    ["none, when the mark names another process", { CLAUDE_SESSION_POOL_DISPATCHER_PID: "4243", ...APP }, undefined],
    ["none, without the mark", APP, undefined],
    ["none, when the app's variables do not name its tmux server", { ...MARKED, CLAUDE_SESSION_POOL_DISPATCHER_NAME: "atlas.dispatcher-qa" }, undefined],
    ["none, when a variable of the app is empty", { ...MARKED, ...APP, CLAUDE_SESSION_POOL_TMUX_SOCKET: "" }, undefined],
  ])("is %s", (_, env, expected) => {
    expect(dispatcherKind(env, 4242)).toEqual(expected);
  });
});

// session-workspace::CON-004, session-workspace-creation::US-001/AC-13. No user settings on this Mac hold option values
// of the plugin (2026-12-04), so the fixtures take the form the README documents: `options` of the entry
// `cc-session-pool@cc-session-pool` in `pluginConfigs`.
describe("the settings that a session loading the app's copy of the plugin is given", () => {
  const installed = (entry: unknown) => JSON.stringify({ model: "opus", pluginConfigs: { "cc-session-pool@cc-session-pool": entry, "other@market": { options: { x: 1 } } } });
  const AGENT_VIEW_OFF = '{"disableAgentView":true}';

  it.each([
    [
      "turn off the agent view and hold the option values stored for the installed plugin, under the entry of a plugin loaded from a directory",
      installed({ options: { compact_self_min_input_tokens: 400000 } }),
      '{"disableAgentView":true,"pluginConfigs":{"cc-session-pool@inline":{"options":{"compact_self_min_input_tokens":400000}}}}',
    ],
    ["only turn off the agent view without user settings", undefined, AGENT_VIEW_OFF],
    ["only turn off the agent view for user settings that are not JSON", "{ not json", AGENT_VIEW_OFF],
    ["only turn off the agent view for user settings without the plugin's entry", JSON.stringify({ pluginConfigs: { "other@market": { options: { x: 1 } } } }), AGENT_VIEW_OFF],
    ["only turn off the agent view for an entry without options", installed({}), AGENT_VIEW_OFF],
    ["only turn off the agent view for an entry that holds no option value", installed({ options: {} }), AGENT_VIEW_OFF],
  ])("%s", (_, userSettings, expected) => {
    expect(sessionSettings(userSettings)).toBe(expected);
  });
});

describe("the directory of the clear orders", () => {
  const ORDERS = (home: string) => `${home}/.claude-session-pool/clear-orders`;

  it.each(["startup", "clear", "resume", "compact"])("is watched from every session start, on top of the paths others ask for: a start from %s", async (source) => {
    const { home, classicStart } = await modSetup();

    const answered = await classicStart(source, { watchPaths: ["/elsewhere"], additionalContext: ["kept"] });

    expect(answered).toEqual({ watchPaths: ["/elsewhere", ORDERS(home)], additionalContext: ["kept"] });
  });

  it("is the only path the mod asks to be watched when no other hook names one", async () => {
    const { home, classicStart } = await modSetup();

    expect(await classicStart("startup", undefined)).toEqual({ watchPaths: [ORDERS(home)] });
  });

  it("is not watched, and the result of the other hooks stands, when the mod cannot learn the user's home directory", async () => {
    const { classicStart } = await modSetup({ homeKnown: false });

    expect(await classicStart("startup", { watchPaths: ["/elsewhere"] })).toEqual({ watchPaths: ["/elsewhere"] });
  });
});

describe("a clear order that the server left for the session", () => {
  /** An order file as the server writes it, left `agoMs` before the time the mod has. */
  const leave = ({ wake, time }: { wake: WakeState; time: { now: number } }, agoMs = 1000) => wake.writeClearOrder(SESSION, time.now - agoMs);

  it("makes the mod run /clear once, when Claude Code tells it of a change under the directory of the orders", async () => {
    const context = await modSetup();
    leave(context);

    await context.fileChanged();

    expect(context.commands).toEqual(["clear"]);
    expect(context.session.id).toBe(AFTER_CLEAR);
  });

  it("is passed on to the hooks under the mod's own, which keep their answer", async () => {
    const context = await modSetup();
    leave(context);

    const { answered } = await context.fileChanged(undefined, undefined, { fromCore: { answeredBy: "a hook under the mod's" } });

    expect(answered).toEqual({ answeredBy: "a hook under the mod's" });
    expect(context.commands).toEqual(["clear"]);
  });

  it.each(["answer", "aborted", "error", "refusal"])(
    "makes the mod wait until the turn that is running has ended, however it ended: %s",
    async (reason) => {
      const context = await modSetup();
      await context.turnStarts();
      leave(context);

      await context.fileChanged();
      expect(context.commands).toEqual([]);
      await context.turnEnds(reason);

      expect(context.commands).toEqual(["clear"]);
      expect(context.session.id).toBe(AFTER_CLEAR);
    },
  );

  it("makes the mod wait for the end of the turn that runs, not of the one before it, which another plugin's hook held until then", async () => {
    const context = await modSetup();
    await context.turnStarts();
    const end = await context.turnEndsHeld();
    await context.turnStarts();
    leave(context);

    await end.letGo();
    expect(context.commands).toEqual([]);
    await context.turnEnds();

    expect(context.commands).toEqual(["clear"]);
  });

  it("does not make the mod run /clear when the order was removed while the turn was running", async () => {
    const context = await modSetup();
    await context.turnStarts();
    leave(context);
    await context.fileChanged();

    context.wake.removeClearOrder(SESSION);
    await context.turnEnds();

    expect(context.commands).toEqual([]);
  });

  it.each([
    { what: "the file is named for another session and so is its content", prepare: (c: Context) => c.wake.writeClearOrder(OTHER_SESSION, c.time.now) },
    {
      what: "the file is named for this session and its content names another",
      prepare: (c: Context) => put(c, JSON.stringify({ version: 1, sessionId: OTHER_SESSION, requestedAt: new Date(c.time.now).toISOString() })),
    },
    { what: "it was written 60 seconds ago", prepare: (c: Context) => c.wake.writeClearOrder(SESSION, c.time.now - 60_000) },
    { what: "it is dated in the future", prepare: (c: Context) => c.wake.writeClearOrder(SESSION, c.time.now + 1) },
    { what: "it is not valid JSON", prepare: (c: Context) => put(c, '{"version": 1, "sessionId"') },
    {
      what: "it carries another version",
      prepare: (c: Context) => put(c, JSON.stringify({ version: 2, sessionId: SESSION, requestedAt: new Date(c.time.now).toISOString() })),
    },
    { what: "its time is not a date", prepare: (c: Context) => put(c, JSON.stringify({ version: 1, sessionId: SESSION, requestedAt: "yesterday" })) },
    {
      what: "its time is a list that holds a date",
      prepare: (c: Context) => put(c, JSON.stringify({ version: 1, sessionId: SESSION, requestedAt: [new Date(c.time.now).toISOString()] })),
    },
    { what: "it is a list", prepare: (c: Context) => put(c, "[]") },
  ])("does not make the mod run /clear when $what", async ({ prepare }) => {
    const context = await modSetup();
    prepare(context);

    await context.fileChanged();
    await context.turnEnds();

    expect(context.commands).toEqual([]);
  });

  it("makes the mod run /clear when the order was written just under 60 seconds ago", async () => {
    const context = await modSetup();
    leave(context, 59_999);

    await context.fileChanged();

    expect(context.commands).toEqual(["clear"]);
  });

  it("makes the mod run /clear once when Claude Code tells it of several changes while the command is queued", async () => {
    const context = await modSetup();
    context.clears.held = true;
    leave(context);

    await Promise.all([context.fileChanged(), context.fileChanged(), context.fileChanged()]);
    await context.turnEnds();
    context.clears.release();
    await settle();

    expect(context.commands).toEqual(["clear"]);
  });

  it("does not apply to the session after the clear: no second /clear for the same order", async () => {
    const context = await modSetup();
    leave(context);

    await context.fileChanged();
    await context.fileChanged();
    await context.turnEnds();

    expect(context.commands).toEqual(["clear"]);
  });

  it("is not read from a path built of a session ID that could name a file elsewhere", async () => {
    const context = await modSetup();
    context.session.id = "../escaped";

    await context.fileChanged();
    await context.turnEnds();

    // The one read is the mod's own activity record, at load, under the session ID the session had then.
    expect(context.reads).toEqual([join(context.home, ".claude-session-pool", "activity", `${SESSION}.json`)]);
    expect(context.commands).toEqual([]);
  });

  it("is passed over when Claude Code does not give the mod the session's ID", async () => {
    const context = await modSetup();
    leave(context);
    context.session.idFails = true;

    await context.fileChanged();

    expect(context.commands).toEqual([]);
  });

  it("is tried again every 2 seconds when Claude Code rejects the command, and given up after five more tries", async () => {
    const context = await modSetup();
    context.clears.fails = true;
    leave(context);

    await context.fileChanged();
    for (let again = 0; again < 5; again += 1) {
      expect(context.timers.map((timer) => timer.ms)).toEqual([2000]);
      await context.runTimers(2000);
    }

    expect(context.commands).toEqual(Array<string>(6).fill("clear"));
    expect(context.timers).toEqual([]);
  });

  it("makes the mod run /clear on a later try when the rejection was for a moment only", async () => {
    const context = await modSetup();
    context.clears.fails = true;
    leave(context);
    await context.fileChanged();

    context.clears.fails = false;
    await context.runTimers(2000);

    expect(context.commands).toEqual(["clear", "clear"]);
    expect(context.session.id).toBe(AFTER_CLEAR);
  });

  it("makes the mod run /clear on a later try when a hook under its own holds the event that told it", async () => {
    const context = await modSetup();
    leave(context);

    const held = await context.fileChanged(undefined, undefined, { holdBelow: true });
    expect(context.commands).toEqual(["clear"]);
    expect(context.session.id).toBe(SESSION);
    await held.end();
    await context.runTimers(2000);

    expect(context.commands).toEqual(["clear", "clear"]);
    expect(context.session.id).toBe(AFTER_CLEAR);
  });

  it("does not try again when the order was removed after Claude Code rejected the command", async () => {
    const context = await modSetup();
    context.clears.fails = true;
    leave(context);
    await context.fileChanged();

    context.wake.removeClearOrder(SESSION);
    await context.runTimers(2000);

    expect(context.commands).toEqual(["clear"]);
  });
});

type Context = Awaited<ReturnType<typeof modSetup>>;

/** Writes `text` as the order file of the session, as a process of the same user could. */
function put(context: Context, text: string): void {
  mkdirSync(join(context.home, ".claude-session-pool", "clear-orders"), { recursive: true });
  writeFileSync(join(context.home, ".claude-session-pool", "clear-orders", `${SESSION}.json`), text);
}
