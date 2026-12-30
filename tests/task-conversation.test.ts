/**
 * A worker brought back to the conversation of its task (docs/specs/task-conversation.md), through the pool's public
 * methods.
 *
 * Claude Code's session listing, the window or tmux session a worker runs in, process signals and time are those of
 * `FakeMac`; rosters, task boards, look and activity records and transcripts are real files in a temporary directory. What
 * Terminal and tmux do for a replacement is covered by `adapters.test.ts`, the program of a worker's window by
 * `worker-window.test.ts`, and a replacement in a real Terminal window by `claude-session-pool.live.test.ts` when it is
 * enabled.
 *
 * Not covered here, because it needs the real Claude Code: what ends with a session that is asked to end, and that a
 * conversation whose turn was cut off can be resumed ("What ends with a session").
 */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityRecord } from "../plugin/hooks/activity.ts";
import { FileTranscripts } from "../src/adapters/transcripts.ts";
import { LookRecordStore } from "../src/look-records.ts";
import { Pool } from "../src/pool.ts";
import type { NextStart } from "../src/ports.ts";
import { RosterStore } from "../src/roster.ts";
import { WakeState } from "../src/wake.ts";
import { FakeMac } from "./support/fake-mac.ts";
import { OTHER_SESSION, THIRD_SESSION, modelTurn } from "./support/sessions.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const DISPATCHER_PID = 4242;
const APP = "atlas.d1";
/** What ends the command of each session that the pool of a dispatcher session of the desktop app starts. */
const APP_ARGUMENTS = ["--plugin-dir", "/the app's copy"];
const PASSED = "Passed --model sonnet, --permission-mode plan and --effort high.";
const fakes: FakeMac[] = [];

afterEach(() => {
  for (const fake of fakes.splice(0)) fake.stop();
});
afterEach(cleanUpTemporaryDirectories);

type Workers = Awaited<ReturnType<typeof workers>>;

/**
 * A pool, of the dispatcher session `app` the desktop app started where one is given, whose slots w1 to w3 run idle. The
 * server opened them in that order with the values of `PASSED`, or, with `adopted`, the owner opened w1. The slot w1 is on
 * the task #1: its dispatch gave the task the conversation `given`, which holds a prompt and a response, and recorded it
 * unless `recorded` is false. The task #2 is ready.
 */
async function workers({ app, adopted = false, recorded = true }: { app?: string; adopted?: boolean; recorded?: boolean } = {}) {
  const home = temporaryDirectory();
  const directory = join(home, "project");
  const root = join(home, "state");
  const transcriptRoot = join(home, "transcripts");
  for (const path of [directory, transcriptRoot]) mkdirSync(path);
  const mac = new FakeMac();
  fakes.push(mac);
  mac.transcriptRoot = transcriptRoot;
  const pool = new Pool({
    app: app === undefined ? undefined : { sessionName: app, workerArguments: () => APP_ARGUMENTS },
    directory,
    dispatcherPid: DISPATCHER_PID,
    rosterRoot: root,
    sessions: mac.lister,
    terminal: mac.terminal,
    processes: mac.processes,
    transcripts: new FileTranscripts(transcriptRoot),
    clock: mac.clock,
    wake: new WakeState(root),
  });
  if (adopted) {
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
  }
  for (const name of adopted ? ["w2", "w3"] : ["w1", "w2", "w3"]) await pool.open({ name, model: "sonnet", effort: "high", permissionMode: "plan" });

  /** The session of w1. */
  const worker = () => mac.session(app === undefined ? "w1" : `${app}.w1`);
  const given = worker().sessionId!;
  mac.appendTurnRecord(given, modelTurn(given));
  pool.board.create({ title: "Ship" });
  pool.board.create({ title: "Another" });
  if (!recorded) worker().sessionId = undefined;
  await pool.dispatch({ task: 1, slot: "w1" });
  worker().sessionId = given;
  const opened = { launches: mac.launches.length, windows: mac.windows.length };

  return {
    mac,
    pool,
    directory,
    root,
    transcriptRoot,
    given,
    worker,
    /** Has the session of w1 go to the conversation `OTHER_SESSION`, as when the owner types /clear into it. */
    leave: () => {
      worker().sessionId = OTHER_SESSION;
      return worker();
    },
    /** Ends the session of w1, as when the owner closes its window. */
    end: () => mac.endSession(worker().pid!),
    /** Has w1 report the task from `conversation`. */
    report: (conversation: string | undefined) => pool.board.report({ dispatch: pool.board.held().get("w1")!.dispatch, outcome: "succeeded", summary: "done" }, "w1", conversation),
    /** Writes the pool's look record with an entry for w1 that names `sessionId`, or with none. */
    look: (sessionId?: string, worked = true) => {
      const { path } = new LookRecordStore(root, directory, app);
      mkdirSync(dirname(path), { recursive: true });
      const slots = sessionId === undefined ? [] : [{ name: "w1", sessionId, state: "idle", seenAt: "2026-12-30T10:00:00.000Z", worked }];
      writeFileSync(path, JSON.stringify({ version: 1, directory, dispatcher: app, slots }));
    },
    /** Writes the activity record of the conversation `sessionId` as of now, which says that no turn runs and none has started, but for `fields`. */
    activity: (sessionId: string, fields: Partial<ActivityRecord> = {}) => {
      const now = new Date(mac.now).toISOString();
      mkdirSync(join(root, "activity"), { recursive: true });
      writeFileSync(join(root, "activity", `${sessionId}.json`), JSON.stringify({ version: 1, sessionId, writtenAt: now, turnRunning: false, worked: false, progressAt: now, ...fields }));
    },
    transcript: (sessionId: string) => join(transcriptRoot, "-Users-someone-project", `${sessionId}.jsonl`),
    /** What has been started, ended, opened, closed and typed since, and what the roster and the board hold. */
    state: () => ({
      launched: mac.launches.slice(opened.launches).map(({ argv }) => argv),
      ended: [...mac.terminated],
      opened: mac.windows.length - opened.windows,
      closed: [...mac.closedWindows],
      typed: mac.typed.map(({ command }) => command),
      roster: new RosterStore(root, directory, app).read(),
      board: pool.board.list(),
    }),
    /** What `status` says of w1. */
    status: async () => (await pool.status()).text.split("\n").find((line) => line.startsWith("w1: "))!,
  };
}

/** `restore` of w1 by its name. */
const restore = (pool: Pool, force?: boolean) => pool.restore({ names: ["w1"], force });
const resumes = (name: string, sessionId: string) => ["claude", "-n", name, "--resume", sessionId, "--model", "sonnet", "--permission-mode", "plan", "--effort", "high"];
const STARTED_OVER = "task_status can set task #1 to ready, after which a dispatch to a live slot gives it that slot's conversation.";
const noPrompt = (sessionId: string) => `w1: not restored. No transcript of session ${sessionId}, the conversation of task #1, holds a prompt or a response; nothing was opened. ${STARTED_OVER}`;
const noTranscript = (sessionId: string) => `w1: not restored. The transcript of session ${sessionId}, the conversation of task #1, cannot be found; nothing was opened. ${STARTED_OVER}`;

/** Leaves the transcript of the task's conversation without a prompt or a response, as Claude Code writes one at the start of a named session. */
const withoutPrompt = (w: Workers) => writeFileSync(w.transcript(w.given), `${JSON.stringify({ type: "custom-title", customTitle: "w1", sessionId: w.given })}\n`);
const withoutTranscript = (w: Workers) => rmSync(w.transcript(w.given));

describe("restore of a gone slot that holds a task", () => {
  // task-conversation::US-003/AC-01, task-conversation::REQ-002/AC-05, claude-session-pool::US-008/AC-02
  it.each<{ record: string; look: (w: Workers, conversation: string) => void }>([
    { record: "names another conversation, with work in it", look: (w) => w.look(THIRD_SESSION) },
    { record: "says that the task's conversation had no work in it", look: (w, conversation) => w.look(conversation, false) },
    { record: "has no entry for the slot", look: (w) => w.look() },
    { record: "is missing", look: () => undefined },
  ])("resumes the conversation its dispatch gave the task or, once it is reported, the one that reported it, when the look record $record", async ({ look }) => {
    for (const reported of [false, true]) {
      const w = await workers();
      const conversation = reported ? OTHER_SESSION : w.given;
      if (reported) {
        w.mac.appendTurnRecord(conversation, modelTurn(conversation));
        w.report(conversation);
      }
      w.end();
      look(w, conversation);

      const outcome = await w.pool.restore(reported ? {} : { names: ["w1"] });

      expect(outcome).toEqual({ ok: true, text: `w1: restored. Session ${conversation}, the conversation of task #1, is idle in a new window. ${PASSED}` });
      const { launched, roster } = w.state();
      expect(launched).toEqual([resumes("w1", conversation)]);
      expect(roster.map(({ name, pid }) => ({ name, pid }))).toEqual(["w1", "w2", "w3"].map((name) => ({ name, pid: w.mac.session(name).pid })));
      expect(await w.status()).toBe(`w1: idle, session ${conversation}; ${reported ? "has reported" : "on"} task #1`);
    }
  });

  const RESTORED = (sessionId: string) => `w1: restored. Session ${sessionId}, the conversation of task #1, is idle in a new window. ${PASSED}`;
  // task-conversation::REQ-001/AC-01, task-conversation::US-003/AC-01: one that is empty is named alone; another one is acted on, and refused where it cannot be resumed.
  it.each<{ what: string; record?: Partial<ActivityRecord> | ((w: Workers) => Partial<ActivityRecord>); transcript?: (w: Workers) => void; ok: boolean; says: (sessionId: string) => string }>([
    { what: "no record and no transcript", transcript: withoutTranscript, ok: true, says: noPrompt },
    { what: "no record and a transcript without a prompt", transcript: withoutPrompt, ok: true, says: noPrompt },
    { what: "a record of no turn, and no transcript", record: {}, transcript: withoutTranscript, ok: true, says: noPrompt },
    { what: "a record of a turn that is 3 minutes old, and no transcript", record: ({ mac }) => ({ worked: true, writtenAt: new Date(mac.now - 180_000).toISOString() }), transcript: withoutTranscript, ok: true, says: noPrompt },
    { what: "a record of a turn in another conversation, and no transcript", record: { worked: true, sessionId: OTHER_SESSION }, transcript: withoutTranscript, ok: true, says: noPrompt },
    { what: "a record that is not in its form, and no transcript", record: { worked: true, progressAt: "now" }, transcript: withoutTranscript, ok: true, says: noPrompt },
    { what: "a record of a turn, and no transcript", record: { worked: true }, transcript: withoutTranscript, ok: false, says: noTranscript },
    { what: "a record of a turn, and a transcript without a prompt", record: { worked: true }, transcript: withoutPrompt, ok: false, says: noPrompt },
    { what: "a record of no turn, and a transcript with a prompt", record: {}, ok: true, says: RESTORED },
    { what: "no record, and a transcript that cannot be read", transcript: (w) => chmodSync(w.transcript(w.given), 0o000), ok: true, says: RESTORED },
  ])("without names, judges by $what whether the task's conversation is empty", async ({ record, transcript, ok, says }) => {
    const w = await workers();
    w.end();
    if (record) w.activity(w.given, typeof record === "function" ? record(w) : record);
    transcript?.(w);

    expect(await w.pool.restore({})).toEqual({ ok, text: says(w.given) });
    expect(w.state().launched).toHaveLength(says === RESTORED ? 1 : 0);
  });

  // task-conversation::REQ-001/AC-01
  it("without names, takes a conversation whose transcript cannot be looked for as one with work, and refuses it", async () => {
    const w = await workers();
    w.end();
    withoutTranscript(w);
    const blocked = join(w.transcriptRoot, "-Users-someone-blocked");
    mkdirSync(blocked);
    chmodSync(blocked, 0o000);
    try {
      expect(await w.pool.restore({})).toEqual({ ok: false, text: noTranscript(w.given) });
    } finally {
      chmodSync(blocked, 0o755);
    }
  });
});

// claude-session-pool::US-008/AC-03, task-conversation::US-003/AC-01
it("restore without names goes through the gone slots in the roster's order: by the task's conversation where a slot holds a task, and by the look record where it holds none", async () => {
  const w = await workers();
  const look = new LookRecordStore(w.root, w.directory);
  mkdirSync(dirname(look.path), { recursive: true });
  const entry = (name: string, sessionId: string, worked: boolean) => ({ name, sessionId, state: "idle", seenAt: "2026-12-30T10:00:00.000Z", worked });
  writeFileSync(look.path, JSON.stringify({ version: 1, directory: w.directory, slots: [entry("w1", THIRD_SESSION, false), entry("w2", OTHER_SESSION, true), entry("w3", THIRD_SESSION, false)] }));
  w.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
  for (const name of ["w1", "w2", "w3"]) w.mac.endSession(w.mac.session(name).pid!);

  const outcome = await w.pool.restore({});

  expect(outcome).toEqual({
    ok: true,
    text: [
      `w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window. ${PASSED}`,
      `w2: restored. Session ${OTHER_SESSION} is idle in a new window; the look record last saw it idle at 2026-12-30T10:00:00.000Z. ${PASSED}`,
      `w3: not restored. The look record says that the conversation of "w3" (session ${THIRD_SESSION}) had no work in it; nothing was opened. open starts a new session under the name.`,
    ].join("\n"),
  });
  expect(w.state().launched).toEqual([resumes("w1", w.given), resumes("w2", OTHER_SESSION)]);
});

// task-conversation::US-003/AC-02: only a slot that is named has its live session ended.
it("restore without names, also with force, leaves alone a session that has come up for a slot while it brought back another", async () => {
  const w = await workers();
  const second = w.mac.session("w2");
  w.mac.appendTurnRecord(second.sessionId!, modelTurn(second.sessionId!));
  await w.pool.dispatch({ task: 2, slot: "w2" });
  for (const name of ["w1", "w2"]) w.mac.endSession(w.mac.session(name).pid!);

  const restoring = w.pool.restore({ force: true });
  await w.mac.clock.sleep(2000);
  w.mac.addSession({ name: "w2", cwd: w.directory, sessionId: OTHER_SESSION, status: "busy" });

  expect(await restoring).toEqual({
    ok: false,
    text: [
      `w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window. ${PASSED}`,
      `w2: not restored. The slot "w2" is busy, session ${OTHER_SESSION}, not gone; nothing was opened.`,
    ].join("\n"),
  });
  expect([w.mac.terminated, w.mac.session("w2").sessionId]).toEqual([[], OTHER_SESSION]);
});

describe("restore of a live slot whose session has left its task's conversation", () => {
  // task-conversation::US-003/AC-02, task-conversation::REQ-002/AC-01, task-conversation::REQ-002/AC-05, claude-session-pool::REQ-010/AC-02, claude-session-pool::REQ-010/AC-03
  it.each([
    { kind: "the start-up command", app: undefined, launched: (id: string) => resumes("w1", id), told: "in the same Terminal window" },
    { kind: "the desktop app", app: APP, launched: (id: string) => [...resumes(`${APP}.w1`, id), ...APP_ARGUMENTS], told: `as "${APP}.w1" in the same tmux session` },
  ])("ends the session and resumes the task's conversation where it ran, once the slot is named, for a dispatcher session of $kind", async ({ app, launched, told }) => {
    const w = await workers({ app });
    const left = w.leave();
    const window = w.mac.windowOf(left).id;
    const before = w.state();

    expect(await w.pool.restore({})).toEqual({ ok: true, text: "No slot of the roster is gone; nothing was restored." });
    expect(w.state()).toEqual(before);

    const outcome = await restore(w.pool);

    const back = w.worker();
    expect(outcome).toEqual({ ok: true, text: `w1: restored. Session ${w.given}, the conversation of task #1, is idle ${told} as session ${OTHER_SESSION}, which was ended for it. ${PASSED}` });
    expect(w.state()).toEqual({
      ...before,
      launched: [launched(w.given)],
      ended: [left.pid],
      roster: before.roster.map((slot) => (slot.name === "w1" ? { ...slot, pid: back.pid } : slot)),
    });
    expect([w.mac.windowOf(back).id, back.pid === left.pid]).toEqual([window, false]);
    expect(await w.status()).toBe(`w1: idle, session ${w.given}; on task #1`);
  });

  // task-conversation::REQ-002/AC-02, claude-session-pool::US-006/AC-01, claude-session-pool::US-006/AC-02
  it.each<{ what: string; adopted: boolean; arrange: (w: Workers) => void; window: string; closed: boolean }>([
    { what: "an earlier version of the plugin opened", adopted: false, arrange: () => undefined, window: "Its Terminal window was closed.", closed: true },
    { what: "the owner opened", adopted: true, arrange: () => undefined, window: "Its Terminal window was left open, because the roster does not record this session as one the server opened.", closed: false },
    { what: "Terminal does not close", adopted: false, arrange: ({ mac }) => void (mac.closeFailure = "Terminal did not close window 100 within 10 seconds."), window: "Its Terminal window could not be closed: Terminal did not close window 100 within 10 seconds.", closed: false },
  ])("opens a new window where the session's can start no other: one that $what", async ({ adopted, arrange, window, closed }) => {
    const w = await workers({ adopted });
    const left = w.leave();
    const old = w.mac.windowOf(left);
    old.startsNext = false;
    arrange(w);

    const outcome = await restore(w.pool);

    const back = w.worker();
    const passed = adopted ? "Passed no --model, no --permission-mode and no --effort. Claude Code chose what was not passed." : PASSED;
    expect(outcome).toEqual({ ok: true, text: `w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window. Session ${OTHER_SESSION} (pid ${left.pid}) was ended for it. ${window} ${passed}` });
    const { ended, opened, closed: closedWindows, roster } = w.state();
    expect({ ended, opened, closedWindows }).toEqual({ ended: [left.pid], opened: 1, closedWindows: closed ? [old.id] : [] });
    expect(roster.map(({ name, origin, pid }) => ({ name, origin, pid }))[0]).toEqual({ name: "w1", origin: "opened", pid: back.pid });
    expect(roster.map(({ name }) => name)).toEqual(["w1", "w2", "w3"]);
    expect(w.mac.windowOf(back).id).not.toBe(old.id);
  });

  // docs/specs/claude-session-pool.md, "live — gone"
  it("says that the session was ended and the slot is gone when its new window cannot be opened, and brings it back when asked again", async () => {
    const w = await workers();
    const left = w.leave();
    w.mac.windowOf(left).startsNext = false;
    w.mac.openFailure = "AppleEvent timed out. (-1712)";

    const outcome = await restore(w.pool);

    expect(outcome).toEqual({
      ok: false,
      text: [
        `w1: not restored. Session ${OTHER_SESSION} (pid ${left.pid}) was ended for it. Its Terminal window was closed.`,
        "No new session was confirmed: AppleEvent timed out. (-1712)",
        'The slot "w1" stays in the roster and is now gone.',
      ].join("\n"),
    });
    w.mac.openFailure = undefined;
    expect((await restore(w.pool)).text).toBe(`w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window. ${PASSED}`);
  });

  const RECORDS: { record: string; write: (w: Workers) => void; saysNoTurn: boolean }[] = [
    { record: "none", write: () => undefined, saysNoTurn: false },
    { record: "a turn runs", write: (w) => w.activity(OTHER_SESSION, { turnRunning: true }), saysNoTurn: false },
    { record: "no turn runs", write: (w) => w.activity(OTHER_SESSION), saysNoTurn: true },
    { record: "no turn ran 3 minutes ago", write: (w) => w.activity(OTHER_SESSION, { writtenAt: new Date(w.mac.now - 180_000).toISOString() }), saysNoTurn: false },
    { record: "no turn runs, in the conversation the session had before", write: (w) => w.activity(w.given), saysNoTurn: false },
    { record: "no turn runs, not in its form", write: (w) => w.activity(OTHER_SESSION, { progressAt: "now" }), saysNoTurn: false },
  ];
  // task-conversation::REQ-003, task-conversation::REQ-002/AC-03, task-conversation::US-003/AC-02
  it.each([
    { status: "idle", said: "idle" },
    { status: "busy", said: "busy" },
    { status: "waiting", said: "waiting for permission prompt" },
    { status: "starting", said: "starting" },
    { status: undefined, said: "in an unknown state" },
  ])("ends one that is listed as $status only where no turn runs in it by what its activity record says, or with force", async ({ status, said }) => {
    for (const { record, write, saysNoTurn } of RECORDS) {
      const w = await workers();
      Object.assign(w.leave(), { status, waitingFor: status === "waiting" ? "permission prompt" : undefined });
      write(w);
      const before = w.state();
      const inTurn = status !== "idle" && !(status === "busy" && saysNoTurn);

      const outcome = await restore(w.pool);

      expect({ record, ok: outcome.ok }).toEqual({ record, ok: !inTurn });
      if (inTurn) {
        expect(outcome.text).toBe(`w1: not restored. The slot "w1" is ${said} in session ${OTHER_SESSION}, not in the conversation of task #1; nothing was ended. Pass force to end that session anyway and bring the task's conversation back.`);
        expect(w.state()).toEqual(before);
        expect((await restore(w.pool, true)).ok).toBe(true);
      }
      expect(w.worker().sessionId).toBe(w.given);
    }
  });

  // task-conversation::REQ-002/AC-03, task-conversation::US-003/AC-02
  it.each<{ what: string; arrange: (w: Workers) => void; refusal: (w: Workers) => string }>([
    { what: "two sessions answer to the slot", arrange: (w) => void w.mac.addSession({ name: "w1", cwd: w.directory }), refusal: () => 'The slot "w1" is ambiguous, 2 sessions answer to this name, not gone; nothing was opened.' },
    {
      what: "the dispatcher session answers to it",
      arrange: (w) => {
        w.end();
        w.mac.addSession({ name: "w1", cwd: w.directory, pid: DISPATCHER_PID });
      },
      refusal: () => 'The slot "w1" is answered by the dispatcher session itself; nothing was ended.',
    },
    { what: "it is in the task's conversation after all", arrange: (w) => void (w.worker().sessionId = w.given), refusal: (w) => `The slot "w1" is idle, session ${w.given}, not gone; nothing was opened.` },
    { what: "the listing does not say in which conversation it is", arrange: (w) => void (w.worker().sessionId = undefined), refusal: () => 'The slot "w1" is idle, session undefined, not gone; nothing was opened.' },
    // claude-session-pool::US-008/AC-02
    {
      what: "the roster records a value for it that may not be passed",
      arrange: (w) => {
        const roster = new RosterStore(w.root, w.directory);
        roster.write(roster.read().map((slot) => (slot.name === "w1" ? { ...slot, effort: "utmost" } : slot)));
      },
      refusal: () => 'The roster records for "w1" a value that may not be passed: ',
    },
  ])("ends nothing, also with force, when $what", async ({ arrange, refusal }) => {
    const w = await workers();
    w.leave();
    arrange(w);
    const before = w.state();

    const outcome = await restore(w.pool, true);

    expect([outcome.ok, outcome.text.startsWith(`w1: not restored. ${refusal(w)}`)]).toEqual([false, true]);
    expect(w.state()).toEqual(before);
  });

  // task-conversation::REQ-002/AC-03: Terminal can take long to say which window the session is in, so the session is looked at again after that.
  it.each<{ what: string; meanwhile: (w: Workers) => void; force?: boolean; says: (w: Workers) => string; ended: boolean }>([
    {
      what: "ends nothing when a turn starts in it",
      meanwhile: (w) => {
        w.worker().status = "busy";
        w.activity(OTHER_SESSION, { turnRunning: true });
      },
      says: () => `w1: not restored. The slot "w1" is busy in session ${OTHER_SESSION}, not in the conversation of task #1; nothing was ended.`,
      ended: false,
    },
    { what: "ends it with force although a turn starts in it", meanwhile: (w) => void (w.worker().status = "busy"), force: true, says: (w) => `w1: restored. Session ${w.given}, the conversation of task #1, is idle in the same Terminal window as session ${OTHER_SESSION}`, ended: true },
    { what: "ends nothing when it goes back to the task's conversation", meanwhile: (w) => void (w.worker().sessionId = w.given), says: (w) => `w1: not restored. The slot "w1" is idle, session ${w.given}, not gone; nothing was opened.`, ended: false },
    { what: "opens a new window when it ends", meanwhile: (w) => w.end(), says: (w) => `w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window. ${PASSED}`, ended: false },
  ])("$what while Terminal is asked for its window", async ({ meanwhile, force, says, ended }) => {
    const w = await workers();
    const { pid } = w.leave();
    w.mac.tabLookupMs = 5000;
    w.mac.at(2000, () => meanwhile(w));

    const outcome = await restore(w.pool, force);

    expect(outcome.text.slice(0, says(w).length)).toBe(says(w));
    expect(w.mac.terminated).toEqual(ended ? [pid] : []);
  });

  // task-conversation::REQ-002/AC-03: whoever called did not know of that session.
  it("ends no session that came for the gone slot while the call waited for its turn, and ends it when it is called again", async () => {
    const w = await workers();
    w.end();
    const other = w.pool.close({ name: "w3" });
    await w.mac.clock.sleep(500);

    const restoring = restore(w.pool);
    await w.mac.clock.sleep(500);
    const come = w.mac.addSession({ name: "w1", cwd: w.directory, sessionId: OTHER_SESSION });

    expect(await restoring).toEqual({ ok: false, text: `w1: not restored. The slot "w1" was gone and is now idle, session ${OTHER_SESSION}: its session came back while this call waited its turn. Nothing was done.` });
    await other;
    expect(w.mac.terminated).not.toContain(come.pid);
    expect((await restore(w.pool)).ok).toBe(true);
    expect([w.mac.terminated.includes(come.pid!), w.worker().sessionId]).toEqual([true, w.given]);
  });

  /** Has each place that is made ready for another session take part of its `NextStart` from `change`. */
  function changeNext({ mac }: Workers, change: (next: NextStart) => Partial<NextStart>): void {
    const prepare = mac.terminal.prepare.bind(mac.terminal);
    mac.terminal.prepare = async (...args) => {
      const next = await prepare(...args);
      return next && { ...next, ...change(next) };
    };
  }

  // task-conversation::REQ-002/AC-04, claude-session-pool::US-006/AC-05
  it("starts nothing when the session has not ended 15 seconds after it was asked to, nor once it does end", async () => {
    const w = await workers();
    const left = w.leave();
    w.mac.endsWhenAsked = false;
    const before = w.state();
    const asked = w.mac.now;

    const outcome = await restore(w.pool);

    expect(outcome).toEqual({ ok: false, text: `w1: not restored. The session of the slot "w1" (pid ${left.pid}) had not exited 15 seconds after it was asked to end. No other session was started.` });
    expect(w.mac.now - asked).toBe(15_000);
    w.mac.endSession(left.pid!);
    await w.mac.clock.sleep(10_000);
    expect(w.state()).toEqual({ ...before, ended: [left.pid] });
  });

  it("goes on when the session ends just as the next one is called off", async () => {
    const w = await workers();
    const left = w.leave();
    w.mac.endsWhenAsked = false;
    changeNext(w, (next) => ({
      cancel: () => {
        w.mac.endSession(left.pid!);
        return next.cancel();
      },
    }));

    expect((await restore(w.pool)).ok).toBe(true);
    expect([w.worker().sessionId, w.state().launched.length]).toEqual([w.given, 1]);
  });

  // task-conversation::REQ-002/AC-02
  it.each([
    { kind: "the start-up command", app: undefined, as: "", window: "Terminal window", launched: (id: string) => resumes("w1", id) },
    { kind: "the desktop app", app: APP, as: ` as "${APP}.w1"`, window: "tmux session", launched: (id: string) => [...resumes(`${APP}.w1`, id), ...APP_ARGUMENTS] },
  ])("opens a new window when no other session begins where the ended one ran, for a dispatcher session of $kind", async ({ app, as, window, launched }) => {
    const w = await workers({ app });
    const left = w.leave();
    const old = w.mac.windowOf(left);
    changeNext(w, () => ({ start: () => Promise.reject(new Error("the program of its window has ended")) }));
    const terminate = w.mac.processes.terminate.bind(w.mac.processes);
    w.mac.processes.terminate = (pid) => {
      old.next = undefined;
      terminate(pid);
    };

    const outcome = await restore(w.pool);

    expect(outcome).toEqual({
      ok: true,
      text: `w1: restored. Session ${w.given}, the conversation of task #1, is idle in a new window${as}. Session ${OTHER_SESSION} (pid ${left.pid}) was ended for it. No other could be started where it ran: the program of its window has ended. Its ${window} was closed. ${PASSED}`,
    });
    const { launched: started, ended, opened, closed, roster } = w.state();
    expect({ started, ended, opened, closed }).toEqual({ started: [launched(w.given)], ended: [left.pid], opened: 1, closed: [old.id] });
    expect(roster.map(({ name, pid }) => ({ name, pid }))[0]).toEqual({ name: "w1", pid: w.worker().pid });
  });

  it.each<{ what: string; arrange: (w: Workers) => void; says: (w: Workers, pid: number) => string }>([
    {
      what: "its place cannot be made ready for another session",
      arrange: ({ mac }) => void (mac.terminal.prepare = () => Promise.reject(new Error("No space left on device"))),
      says: () => "Nothing was ended, because its place could not be made ready for another session: No space left on device",
    },
    {
      what: "its window can start no other and Terminal does not say which that is, nor would open one",
      arrange: (w) => {
        w.mac.windowOf(w.worker()).startsNext = false;
        w.mac.terminalFailure = "Not authorized to send Apple events to Terminal. (-1743)";
      },
      says: () => "Nothing was ended, because its place could not be made ready for another session: Not authorized to send Apple events to Terminal. (-1743)",
    },
    {
      what: "the next session cannot be called off",
      arrange: (w) => {
        w.mac.endsWhenAsked = false;
        changeNext(w, () => ({ cancel: () => Promise.reject(new Error("Permission denied")) }));
      },
      says: (_, pid) => `The session of the slot "w1" (pid ${pid}) had not exited 15 seconds after it was asked to end. No other session was started. The next session could not be called off, so it may start when this one ends: Permission denied`,
    },
  ])("says what was done when $what", async ({ arrange, says }) => {
    const w = await workers({ app: APP });
    const left = w.leave();
    arrange(w);

    expect(await restore(w.pool)).toEqual({ ok: false, text: `w1: not restored. ${says(w, left.pid!)}` });
    expect(w.state()).toMatchObject({ launched: [], roster: [{ name: "w1", pid: left.pid }, { name: "w2" }, { name: "w3" }] });
    expect(await w.status()).toBe(`w1: idle, session ${OTHER_SESSION}; on task #1, but away from its conversation, session ${w.given}`);
  });

  // task-conversation::REQ-002/AC-04, claude-session-pool::US-001/AC-06
  it.each<{ what: string; arrange: (w: Workers) => void; shows: string }>([
    { what: "quotes its window", arrange: () => undefined, shows: "> Do you trust the files in this folder?" },
    { what: "says that its window is not known where it is not", arrange: ({ mac }) => void (mac.terminal.findTab = () => Promise.reject(new Error("Not authorized to send Apple events to Terminal. (-1743)"))), shows: "> (which window it is in is not known)" },
  ])("keeps the slot when the next session is not idle 60 seconds after it was started, and $what", async ({ arrange, shows }) => {
    const w = await workers();
    w.leave();
    w.mac.startupMs = undefined;
    arrange(w);
    const { roster } = w.state();

    const outcome = await restore(w.pool);

    expect(outcome.ok).toBe(false);
    expect(outcome.text.split("\n").slice(0, 2)).toEqual([
      `w1: not restored. Session ${OTHER_SESSION} of "w1" was ended and another started in its place, but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster. The window shows:`,
      shows,
    ]);
    expect(w.state().roster).toEqual(roster.map((slot) => (slot.name === "w1" ? { ...slot, pid: w.worker().pid } : slot)));
  });
});

// task-conversation::US-003/AC-03
describe("restore of a slot whose task's conversation cannot be resumed", () => {
  it.each<{ reason: string; arrange: (w: Workers) => void; says: (w: Workers) => string }>([
    { reason: "its transcript cannot be found", arrange: (w) => (withoutTranscript(w), w.activity(w.given, { worked: true })), says: (w) => noTranscript(w.given) },
    { reason: "its transcript holds no prompt or response", arrange: withoutPrompt, says: (w) => noPrompt(w.given) },
    {
      reason: "another live session holds it",
      arrange: (w) => void w.mac.addSession({ name: "other", cwd: "/elsewhere", pid: 7000, sessionId: w.given }),
      says: (w) => `w1: not restored. Session ${w.given}, the conversation of task #1, is already held by a live session (pid 7000, named "other", in /elsewhere); nothing was opened. ${STARTED_OVER}`,
    },
  ])("refuses the name, ending and opening nothing, when $reason", async ({ arrange, says }) => {
    for (const gone of [true, false]) {
      const w = await workers();
      if (gone) w.end();
      else w.leave();
      w.look(THIRD_SESSION);
      arrange(w);
      const before = w.state();

      expect(await restore(w.pool, true)).toEqual({ ok: false, text: says(w) });
      expect(w.state()).toEqual(before);
    }
  });
});

// task-conversation::US-003/AC-04, task-conversation::US-003/AC-05
describe("a slot whose task's conversation the board does not give", () => {
  it.each<{ why: string; recorded: boolean; arrange: (w: Workers) => void; held: string }>([
    { why: "its dispatch recorded none", recorded: false, arrange: () => undefined, held: "; on task #1" },
    { why: "its report recorded none", recorded: true, arrange: (w) => w.report(undefined), held: "; has reported task #1" },
    { why: "the board cannot be used", recorded: true, arrange: (w) => writeFileSync(w.pool.board.path, "not a board"), held: "" },
  ])("is restored by the look record alone, and left alone while it is live, when $why", async ({ recorded, arrange, held }) => {
    const w = await workers({ recorded });
    w.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
    w.look(OTHER_SESSION);
    w.leave();
    arrange(w);

    expect(await w.status()).toBe(`w1: idle, session ${OTHER_SESSION}${held}`);
    expect(await restore(w.pool, true)).toEqual({ ok: false, text: `w1: not restored. The slot "w1" is idle, session ${OTHER_SESSION}, not gone; nothing was opened.` });
    w.end();
    expect(await restore(w.pool)).toEqual({ ok: true, text: `w1: restored. Session ${OTHER_SESSION} is idle in a new window; the look record last saw it idle at 2026-12-30T10:00:00.000Z. ${PASSED}` });
  });
});

// task-conversation::US-003/AC-05
it("status says of a live slot, on its task or having reported it, that its session has left the task's conversation", async () => {
  const w = await workers();

  expect(await w.status()).toBe(`w1: idle, session ${w.given}; on task #1`);
  w.leave();
  expect(await w.status()).toBe(`w1: idle, session ${OTHER_SESSION}; on task #1, but away from its conversation, session ${w.given}`);
  w.report(OTHER_SESSION);
  expect(await w.status()).toBe(`w1: idle, session ${OTHER_SESSION}; has reported task #1`);
  w.worker().sessionId = w.given;
  expect(await w.status()).toBe(`w1: idle, session ${w.given}; has reported task #1, but away from its conversation, session ${OTHER_SESSION}`);
});

// task-conversation::REQ-004/AC-04
describe("a call beside another that is at work on the slot", () => {
  type Call = { name: string; app?: string; call: (pool: Pool) => ReturnType<Pool["open"]>; before?: string; nothing: string };
  const CALLS: Call[] = [
    { name: "open", call: (pool) => pool.open({ name: "w1" }), nothing: "Nothing was ended or opened." },
    { name: "init", call: (pool) => pool.init({ names: ["w1"] }), before: "w1: failed. ", nothing: "Nothing was ended or opened." },
    { name: "restore", call: (pool) => restore(pool, true), before: "w1: not restored. ", nothing: "Nothing was ended or opened." },
    { name: "recycle", call: (pool) => pool.recycle({ name: "w1", force: true }), nothing: "Nothing was ended or opened." },
    { name: "close", call: (pool) => pool.close({ name: "w1", force: true }), nothing: '"w1" was not closed.' },
    { name: "clear", call: (pool) => pool.clear({ name: "w1" }), nothing: "Nothing was typed or written." },
    { name: "compact", call: (pool) => pool.compact({ name: "w1" }), nothing: "Nothing was typed." },
    { name: "release", call: (pool) => pool.release({ name: "w1" }), nothing: '"w1" was not released.' },
    { name: "adopt", call: (pool) => pool.adopt({ name: "w1" }), nothing: '"w1" was not adopted.' },
    { name: "assign", app: APP, call: (pool) => pool.assign({ name: "w1", task: "Another" }), nothing: 'No task name was recorded for "w1".' },
    { name: "task_dispatch", call: (pool) => pool.dispatch({ task: 2, slot: "w1" }), nothing: "Task #2 was not dispatched, and nothing was changed on the board." },
  ];

  it.each(CALLS)("$name is refused at once, and changes nothing, while restore replaces or starts the slot's session", async ({ app, call, before = "", nothing }) => {
    for (const gone of [false, true]) {
      const w = await workers({ app });
      const left = w.leave();
      if (gone) w.end();
      const start = w.state();
      const refusal = { ok: false, text: `${before}Another call is at work on the slot "w1": it is ${gone ? "starting" : "replacing"} the slot's session. ${nothing}` };

      const running = restore(w.pool);
      // As it begins, while it ends the session, or waits for the new one, and shortly before the new one is idle.
      for (const wait of [0, 1000, 2000]) {
        await w.mac.clock.sleep(wait);
        const asked = w.mac.now;
        expect([await call(w.pool), w.mac.now]).toEqual([refusal, asked]);
      }

      expect((await running).ok).toBe(true);
      expect(w.state()).toEqual({
        ...start,
        launched: [app === undefined ? resumes("w1", w.given) : [...resumes(`${app}.w1`, w.given), ...APP_ARGUMENTS]],
        ended: gone ? [] : [left.pid],
        opened: gone ? 1 : 0,
        roster: start.roster.map((slot) => (slot.name === "w1" ? { ...slot, pid: w.worker().pid } : slot)),
      });
      expect((await call(w.pool)).text).not.toContain("Another call is at work");
    }
  });

  it.each([
    { name: "clear", call: (pool: Pool) => pool.clear({ name: "w1" }), nothing: "Nothing was typed or written." },
    { name: "compact", call: (pool: Pool) => pool.compact({ name: "w1" }), nothing: "Nothing was typed." },
  ])("$name stops waiting for the slot to be idle, and types nothing, once restore replaces its session", async ({ call, nothing }) => {
    const w = await workers();
    w.leave().status = "busy";
    w.activity(OTHER_SESSION);

    const waiting = call(w.pool);
    await w.mac.clock.sleep(3500);
    const restored = restore(w.pool);

    expect(await waiting).toEqual({ ok: false, text: `Another call is at work on the slot "w1": it is replacing the slot's session. ${nothing}` });
    expect((await restored).ok).toBe(true);
    expect(w.state().typed).toEqual([]);
  });

  // A `restore` of several slots is at work on each from its beginning.
  it.each<{ name: string; call: (pool: Pool) => ReturnType<Pool["open"]>; nothing: string }>([
    { name: "clear, which was waiting for the slot to be idle,", call: (pool) => pool.clear({ name: "w2" }), nothing: "Nothing was typed or written." },
    { name: "task_dispatch", call: (pool) => pool.dispatch({ task: 3, slot: "w2" }), nothing: "Task #3 was not dispatched, and nothing was changed on the board." },
  ])("$name is refused, and changes nothing, before a restore of several slots has come to the slot", async ({ name, call, nothing }) => {
    const w = await workers();
    const second = w.mac.session("w2");
    const { sessionId } = second;
    w.mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
    await w.pool.dispatch({ task: 2, slot: "w2" });
    w.pool.board.create({ title: "Third" });
    w.leave();
    Object.assign(second, { sessionId: THIRD_SESSION, status: "busy" });
    const refusal = { ok: false, text: `Another call is at work on the slot "w2": it is replacing the slot's session. ${nothing}` };
    const waits = name !== "task_dispatch";

    const waiting = waits ? call(w.pool) : undefined;
    await w.mac.clock.sleep(1500);
    const restoring = w.pool.restore({ names: ["w1", "w2"], force: true });
    await w.mac.clock.sleep(waits ? 1000 : 0);
    const refused = await (waiting ?? call(w.pool));
    const endedByThen = [...w.mac.terminated];

    expect(refused).toEqual(refusal);
    expect(endedByThen).not.toContain(second.pid);
    expect((await restoring).ok).toBe(true);
    expect([w.state().typed, w.mac.session("w2").sessionId]).toEqual([[], sessionId]);
  });

  it.each<{ when: string; lookupMs: number; says: (pid: number) => string }>([
    { when: "while restore waits for that session", lookupMs: 500, says: () => 'Another call is at work on the slot "w1": it is replacing the slot\'s session. Nothing was typed.' },
    { when: "after restore is done", lookupMs: 20_000, says: (pid) => `The session of the slot "w1" (pid ${pid}) ended before the command could be typed; nothing was typed.` },
  ])("clear, slow to find the slot's tab, types nothing into the session that has taken the place of the one it found idle: $when", async ({ lookupMs, says }) => {
    const w = await workers();
    const left = w.leave();
    w.mac.tabLookupMs = lookupMs;

    const clearing = w.pool.clear({ name: "w1" });
    await w.mac.clock.sleep(100);
    w.mac.tabLookupMs = 0;
    const restored = restore(w.pool);

    expect(await clearing).toEqual({ ok: false, text: says(left.pid!) });
    expect((await restored).ok).toBe(true);
    expect([w.state().typed, w.worker().sessionId]).toEqual([[], w.given]);
  });

  // The first has done nothing to the slot yet, for all that it has found it idle (task-conversation::REQ-004/AC-04).
  it.each<{ when: string; prepare: (w: Workers) => Promise<unknown> | void; nothing: string }>([
    { when: "asks for the slot's tab", prepare: (w) => void (w.mac.tabLookupMs = 3000), nothing: "Nothing was typed." },
    {
      when: "waits for its turn to write its order",
      prepare: (w) => {
        const { pid, sessionId } = w.mac.session("w2");
        new WakeState(w.root).writeHookRecord(pid!, sessionId!);
        return w.pool.close({ name: "w3" });
      },
      nothing: "No clear order was written.",
    },
  ])("clear is refused, and changes nothing, when a restore of several slots begins while it $when, and restore brings the slot back", async ({ prepare, nothing }) => {
    const w = await workers();
    const second = w.mac.session("w2");
    const { sessionId } = second;
    await w.pool.dispatch({ task: 2, slot: "w2" });
    w.mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
    w.leave();
    second.sessionId = THIRD_SESSION;
    const before = prepare(w);

    const clearing = w.pool.clear({ name: "w2" });
    await w.mac.clock.sleep(500);
    w.mac.tabLookupMs = 0;
    const restoring = w.pool.restore({ names: ["w1", "w2"] });

    expect(await clearing).toEqual({ ok: false, text: `Another call is at work on the slot "w2": it is replacing the slot's session. ${nothing}` });
    expect((await restoring).ok).toBe(true);
    await before;
    expect([w.state().typed, w.mac.session("w2").sessionId, w.pool.board.held().get("w2")]).toEqual([[], sessionId, expect.objectContaining({ task: 2, reported: false })]);
  });

  it("open, called while a close of the slot waits for its turn, does not keep that one from it, and opens the slot after it", async () => {
    const w = await workers();
    const last = w.worker();
    const other = w.pool.close({ name: "w3" });
    await w.mac.clock.sleep(500);

    const closing = w.pool.close({ name: "w1" });
    await w.mac.clock.sleep(100);
    const opening = w.pool.open({ name: "w1" });

    expect([(await other).ok, (await closing).ok, (await opening).ok]).toEqual([true, true, true]);
    expect(w.worker().pid).not.toBe(last.pid);
    expect(w.state().roster.map(({ name, pid }) => ({ name, pid }))).toEqual(["w2", "w1"].map((name) => ({ name, pid: w.mac.session(name).pid })));
  });

  // Its step would take the task from the slot again, or have it recorded with the conversation that is about to go.
  it.each([
    { name: "clear", call: (pool: Pool) => pool.clear({ name: "w1" }), does: "clearing the slot's conversation" },
    { name: "close", call: (pool: Pool) => pool.close({ name: "w1" }), does: "closing the slot" },
    { name: "release", call: (pool: Pool) => pool.release({ name: "w1" }), does: "releasing the slot" },
  ])("task_dispatch is refused at once, and changes nothing, while $name is at work on the slot or waits for its turn", async ({ call, does }) => {
    const w = await workers();
    w.pool.board.setStatus({ task: 1, status: "completed" });
    const board = w.pool.board.list();
    const other = w.pool.close({ name: "w3" });
    await w.mac.clock.sleep(500);
    const refusal = { ok: false, text: `Another call is at work on the slot "w1": it is ${does}. Task #2 was not dispatched, and nothing was changed on the board.` };

    const running = call(w.pool);
    const asked = w.mac.now;
    expect([await w.pool.dispatch({ task: 2, slot: "w1" }), w.mac.now]).toEqual([refusal, asked]);

    expect([(await other).ok, (await running).ok]).toEqual([true, true]);
    expect(w.pool.board.list()).toBe(board);
  });
});

// task-conversation::REQ-002/AC-05
it.each<{ name: string; call: (pool: Pool) => ReturnType<Pool["open"]>; gone: boolean }>([
  { name: "open", call: (pool) => pool.open({ name: "w1" }), gone: true },
  { name: "recycle", call: (pool) => pool.recycle({ name: "w1" }), gone: false },
])("$name keeps the slot's place in the roster", async ({ call, gone }) => {
  const w = await workers();
  if (gone) w.end();

  expect((await call(w.pool)).ok).toBe(true);
  expect(w.state().roster.map(({ name, pid }) => ({ name, pid }))).toEqual(["w1", "w2", "w3"].map((name) => ({ name, pid: w.mac.session(name).pid })));
});
