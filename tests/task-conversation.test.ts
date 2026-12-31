/**
 * The conversation that a dispatch gives its task, and a worker brought back to the conversation of its task
 * (docs/specs/task-conversation.md), through the pool's public methods.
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
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { NEW_SESSION } from "./support/new-session.ts";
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
  const poolOf = () =>
    new Pool({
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
  const pool = poolOf();
  if (adopted) {
    mac.addSession({ name: "w1", cwd: directory });
    await pool.adopt({ name: "w1" });
  }
  for (const name of adopted ? ["w2", "w3"] : ["w1", "w2", "w3"]) await pool.open({ name, model: "sonnet", effort: "high", permissionMode: "plan" });

  /** The session of w1. */
  const worker = () => mac.session(app === undefined ? "w1" : `${app}.w1`);
  const given = worker().sessionId!;
  pool.board.create({ title: "Ship" });
  pool.board.create({ title: "Another" });
  if (recorded) await pool.dispatch({ task: 1, slot: "w1" });
  else pool.board.dispatch(1, "w1", null);
  mac.appendTurnRecord(given, modelTurn(given));
  const opened = { launches: mac.launches.length, windows: mac.windows.length };

  return {
    mac,
    pool,
    directory,
    root,
    transcriptRoot,
    given,
    worker,
    /** What the desktop app's restore does for w1, a process of its own beside the one of `pool`. */
    appRestores: async () => {
      const slots = [];
      for await (const slot of poolOf().restoreSlots({ names: ["w1"] }, { goneOnly: true })) slots.push(slot);
      return slots;
    },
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
const STARTED_OVER = "task_status can set task #1 to ready, after which a dispatch gives it a new conversation.";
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
  await w.pool.dispatch({ task: 2, slot: "w2" });
  w.mac.appendTurnRecord(second.sessionId!, modelTurn(second.sessionId!));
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

  // task-conversation::REQ-002/AC-03, for a slot that a call of several slots could not act on as it began.
  it("ends no session that came for a slot while the call was at work on another one, though it could not act on the slot as it began", async () => {
    const w = await workers();
    await w.pool.dispatch({ task: 2, slot: "w2" });
    const { pid, sessionId } = w.mac.session("w2");
    w.mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
    w.mac.endSession(pid!);
    w.end();
    w.mac.asksAtStart = true;
    const asking = w.mac.startBeside({ directory: w.directory, argv: ["claude", "-n", "w1"], slot: "w1" });
    w.mac.asksAtStart = false;

    const restoring = w.pool.restore({ names: ["w2", "w1"] });
    await w.mac.clock.sleep(1000);
    // The owner says no to the question, and starts another session by hand.
    w.mac.endSession(asking.pid!);
    const come = w.mac.addSession({ name: "w1", cwd: w.directory, sessionId: OTHER_SESSION });

    const { text } = await restoring;
    expect(text).toMatch(/^w2: restored\. /);
    expect(text).toContain(`\nw1: not restored. The slot "w1" was gone and is now idle, session ${OTHER_SESSION}: its session came back while this call waited its turn. Nothing was done.`);
    expect(w.mac.terminated).toEqual([]);
    expect((await restore(w.pool)).ok).toBe(true);
    expect([w.mac.terminated, w.worker().sessionId]).toEqual([[come.pid], w.given]);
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
    { what: "quotes its window", arrange: () => undefined, shows: "> Running SessionStart hooks…" },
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

/** `task_dispatch` of the task `task`, or of #2, to w1. */
const dispatch = (pool: Pool, task = 2) => pool.dispatch({ task, slot: "w1" });
const startsNew = (name: string, sessionId = NEW_SESSION) => ["claude", "-n", name, "--session-id", sessionId, "--model", "sonnet", "--permission-mode", "plan", "--effort", "high"];
const undispatched = (task: number) => `Task #${task} was not dispatched, and nothing was changed on the board.`;

/** What a dispatch says of the conversation it gave the task `task`, once its result is seen to go on with the text for the worker. */
async function givenBy(dispatching: ReturnType<Pool["dispatch"]>, task = 2): Promise<string | undefined> {
  const { ok, text } = await dispatching;
  const [said, passOn, ...rest] = text.split("\n");
  expect({ ok, text, passOn, rest }).toEqual({ ok: true, text, passOn: expect.stringMatching(new RegExp(`^Dispatch [0-9a-f]{12}\\. Pass this text to w\\d: #${task} `)) as unknown, rest: [] });
  return said;
}

/** What the roster records of the dispatch in force of the slot `name` (docs/specs/claude-session-pool.md, "Roster file"), by the board. */
function dispatchOn(w: Workers, name = "w1") {
  const { dispatch: id, task, conversation: sessionId } = w.pool.board.held().get(name)!;
  return { id, task, sessionId };
}
/** `roster` with the dispatch in force of the slot `name` recorded for it. */
const withDispatch = (w: Workers, roster: ReturnType<RosterStore["read"]>, name = "w1") => roster.map((slot) => (slot.name === name ? { ...slot, dispatch: dispatchOn(w, name) } : slot));

/** `workers`, with w1 free again in the conversation in which it has reported the task #1. */
async function reported(options?: Parameters<typeof workers>[0]) {
  const w = await workers(options);
  w.report(w.given);
  return w;
}

describe("task_dispatch of a task that is new to the slot", () => {
  // task-conversation::US-001/AC-01, task-conversation::US-001/AC-02, task-conversation::US-001/AC-06
  it("gives it the conversation of a session just opened, and ends and starts nothing", async () => {
    const w = await workers();
    const fresh = w.mac.session("w2");
    const before = w.state();

    const said = await givenBy(w.pool.dispatch({ task: 2, slot: "w2" }));

    expect(said).toBe(`Task #2 has a new conversation: session ${fresh.sessionId}, which "w2" is in already.`);
    expect(w.state()).toEqual({
      ...before,
      roster: withDispatch(w, before.roster, "w2"),
      board: before.board.replace("#2 Another\n  status: ready", "#2 Another\n  status: dispatched\n  slot: w2 (on it)"),
    });
    expect(w.pool.board.held().get("w2")).toMatchObject({ task: 2, reported: false, conversation: fresh.sessionId });
  });

  // task-conversation::US-001/AC-02, task-conversation::US-001/AC-03, task-conversation::US-001/AC-06, task-conversation::REQ-002/AC-01, task-board::US-002/AC-03, claude-session-pool::REQ-010/AC-03, session-workspace::REQ-002/AC-07;
  // the task-conversation failure row on a message still on its way, which is addressed to the session's name.
  it.each([
    { kind: "the start-up command", app: undefined, launched: (sessionId: string) => startsNew("w1", sessionId), told: "in the same Terminal window", task: undefined },
    { kind: "the desktop app", app: APP, launched: (sessionId: string) => [...startsNew(`${APP}.w1`, sessionId), ...APP_ARGUMENTS], told: `as "${APP}.w1" in the same tmux session`, task: "#2 Another" },
  ])("ends the session of an earlier task and starts one with a new conversation where it ran, under the same name and with the same values, for a dispatcher session of $kind", async ({ app, launched, told, task }) => {
    const w = await reported({ app });
    const last = w.worker();
    const window = w.mac.windowOf(last).id;
    const before = w.state();

    const said = await givenBy(dispatch(w.pool));

    const next = w.worker();
    expect(said).toBe(`Task #2 has a new conversation: session ${next.sessionId} ${told} as session ${w.given}, which was ended for it.`);
    expect([w.given, OTHER_SESSION]).not.toContain(next.sessionId);
    expect(w.state()).toEqual({
      ...before,
      launched: [launched(next.sessionId!)],
      ended: [last.pid],
      roster: before.roster.map((slot) => {
        if (slot.name !== "w1") return slot;
        const now = { ...slot, pid: next.pid, dispatch: dispatchOn(w) };
        return task === undefined ? now : { ...now, task };
      }),
      // The one reported keeps its status and leaves the slot (task-board::US-002/AC-01).
      board: before.board.replace("\n  slot: w1 (has reported it)", "").replace("#2 Another\n  status: ready", "#2 Another\n  status: dispatched\n  slot: w1 (on it)"),
    });
    expect([w.mac.windowOf(next).id, w.pool.board.held().get("w1")?.conversation]).toEqual([window, next.sessionId]);
  });

  // task-conversation::REQ-001, task-conversation::US-001/AC-02
  it.each<{ what: string; arrange: (w: Workers, sessionId: string) => void }>([
    { what: "holds a prompt", arrange: (w, sessionId) => w.mac.appendTurnRecord(sessionId, modelTurn(sessionId)) },
    { what: "has had a turn by its activity record, though its transcript holds no prompt yet", arrange: (w, sessionId) => w.activity(sessionId, { worked: true }) },
    { what: "has a transcript that cannot be read", arrange: (w, sessionId) => (w.mac.appendTurnRecord(sessionId, modelTurn(sessionId)), chmodSync(w.transcript(sessionId), 0o000)) },
    {
      what: "was given to a task by a dispatch that task_status ended before any turn",
      arrange: (w) => {
        w.pool.board.dispatch(2, "w2", w.mac.session("w2").sessionId);
        w.pool.board.setStatus({ task: 2, status: "ready" });
      },
    },
    {
      what: "is empty, while the session still runs a program in its background",
      arrange: (w, sessionId) => {
        w.mac.session("w2").status = "busy";
        w.activity(sessionId);
      },
    },
    { what: "is not named by the listing", arrange: (w) => void (w.mac.session("w2").sessionId = undefined) },
  ])("starts another conversation where the session's $what", async ({ arrange }) => {
    const w = await workers();
    const last = w.mac.session("w2");
    arrange(w, last.sessionId!);

    await givenBy(w.pool.dispatch({ task: 2, slot: "w2" }));

    const { launched, ended } = w.state();
    expect([launched, ended]).toEqual([[startsNew("w2")], [last.pid]]);
    expect(w.pool.board.held().get("w2")).toMatchObject({ task: 2, conversation: w.mac.session("w2").sessionId });
  });

  // task-conversation::US-001/AC-02; docs/specs/claude-session-pool.md, "gone — live"
  it("starts a session for a slot that has none, and keeps its place in the roster", async () => {
    const w = await reported();
    w.end();

    const said = await givenBy(dispatch(w.pool));

    expect(said).toBe(`Task #2 has a new conversation: session ${w.worker().sessionId} in a new window.`);
    const { launched, ended, opened, roster } = w.state();
    expect({ launched, ended, opened }).toEqual({ launched: [startsNew("w1")], ended: [], opened: 1 });
    expect(roster.map(({ name, pid }) => ({ name, pid }))).toEqual(["w1", "w2", "w3"].map((name) => ({ name, pid: w.mac.session(name).pid })));
  });

  // task-conversation::US-001/AC-03, task-conversation::US-001/AC-06: a value the roster does not record is Claude Code's own to choose.
  it.each([
    { missing: ["model"], argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION, "--permission-mode", "plan", "--effort", "high"], chose: "no model for the slot, so Claude Code chose it" },
    { missing: ["permissionMode"], argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION, "--model", "sonnet", "--effort", "high"], chose: "no permission mode for the slot, so Claude Code chose it" },
    { missing: ["effort"], argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION, "--model", "sonnet", "--permission-mode", "plan"], chose: "no effort for the slot, so Claude Code chose it" },
    { missing: ["model", "effort", "permissionMode"], argv: ["claude", "-n", "w1", "--session-id", NEW_SESSION], chose: "no model, effort or permission mode for the slot, so Claude Code chose them" },
  ])("passes no $missing where the roster records none for the slot, records none and says so", async ({ missing, argv, chose }) => {
    const w = await reported();
    const roster = new RosterStore(w.root, w.directory);
    roster.write(roster.read().map((slot) => ({ ...slot, ...Object.fromEntries(missing.map((value) => [value, undefined])) })));

    const said = await givenBy(dispatch(w.pool));

    expect(said).toBe(`Task #2 has a new conversation: session ${w.worker().sessionId} in the same Terminal window as session ${w.given}, which was ended for it. The roster records ${chose}.`);
    expect(w.state().launched).toEqual([argv]);
    for (const value of missing) expect(roster.read()[0]).not.toHaveProperty(value);
  });

  // task-conversation::REQ-002/AC-02: in a window that the owner opened, or an earlier version of the plugin, no other session can start.
  it.each([
    { whose: "the owner", adopted: true, left: 'Its Terminal window was left open, because the roster does not record this session as one the server opened. The roster records no model, effort or permission mode for the slot, so Claude Code chose them.', closed: false },
    { whose: "an earlier version of the plugin", adopted: false, left: "Its Terminal window was closed.", closed: true },
  ])("ends the session and starts the next in a new window where $whose had opened the last one", async ({ adopted, left, closed }) => {
    const w = await reported({ adopted });
    const last = w.worker();
    const window = w.mac.windowOf(last);
    window.startsNext = false;

    const said = await givenBy(dispatch(w.pool));

    expect(said).toBe(`Task #2 has a new conversation: session ${w.worker().sessionId} in a new window. Session ${w.given} (pid ${last.pid}) was ended for it. ${left}`);
    const { ended, opened, closed: closedNow, roster } = w.state();
    expect({ ended, opened, closedNow }).toEqual({ ended: [last.pid], opened: 1, closedNow: closed ? [window.id] : [] });
    expect(roster.find(({ name }) => name === "w1")).toMatchObject({ origin: "opened", pid: w.worker().pid });
    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 2, conversation: w.worker().sessionId });
  });

  // task-conversation::REQ-003, task-conversation::REQ-002/AC-03; the failure row "The owner is using a worker that is on no task when one is dispatched to it".
  it.each<{ status: string | undefined; said: string; record?: Partial<ActivityRecord>; inTurn: boolean }>([
    { status: "busy", said: "busy", inTurn: true },
    { status: "busy", said: "busy", record: { turnRunning: true }, inTurn: true },
    { status: "busy", said: "busy", record: {}, inTurn: false },
    { status: "waiting", said: "waiting for permission prompt", record: {}, inTurn: true },
    { status: undefined, said: "in an unknown state", inTurn: true },
  ])("does not end a session listed as $status with the activity record $record during a turn, and does once it is over", async ({ status, said, record, inTurn }) => {
    const w = await reported();
    Object.assign(w.worker(), { status, waitingFor: status === "waiting" ? "permission prompt" : undefined });
    if (record) w.activity(w.given, record);
    const before = w.state();

    const outcome = await dispatch(w.pool);

    expect(outcome.ok).toBe(!inTurn);
    if (inTurn) {
      expect(outcome.text).toBe(`The slot "w1" is ${said}, session ${w.given}, which would be ended to give task #2 a new conversation. Dispatch the task once the turn or the compaction there has ended, or to another slot. ${undispatched(2)}`);
      expect(w.state()).toEqual(before);
      w.worker().status = "idle";
      await givenBy(dispatch(w.pool));
    }
    expect(w.state().launched).toEqual([startsNew("w1")]);
  });
});

describe("task_dispatch of a task back to the slot that reported it", () => {
  const WENT_ON = (w: Workers, where: string) => `Task #1 goes on in the conversation that reported it: session ${w.given}${where}`;
  /** Has the slot take the task #2 after #1 and report it. */
  const takesAnother = async (w: Workers) => {
    await givenBy(dispatch(w.pool));
    w.mac.appendTurnRecord(w.worker().sessionId!, modelTurn(w.worker().sessionId!));
    w.report(w.worker().sessionId);
  };

  // task-conversation::US-002/AC-01, task-conversation::US-002/AC-02, task-conversation::US-001/AC-04
  it.each<{ after: string; arrange: (w: Workers) => Promise<unknown> }>([
    { after: "it took another task", arrange: takesAnother },
    { after: "it was cleared", arrange: (w) => w.pool.clear({ name: "w1" }) },
    { after: "it was closed and opened again under its name", arrange: async (w) => (await w.pool.close({ name: "w1" }), w.pool.open({ name: "w1", model: "sonnet", effort: "high", permissionMode: "plan" })) },
    { after: "the task was dispatched to it again, and a clear ended that dispatch", arrange: async (w) => (await givenBy(dispatch(w.pool, 1), 1), w.pool.clear({ name: "w1" })) },
  ])("resumes the conversation that reported it after $after", async ({ arrange }) => {
    const w = await reported();
    await arrange(w);
    const last = w.worker();
    const { launched } = w.state();
    const ended = [...w.mac.terminated];

    const said = await givenBy(dispatch(w.pool, 1), 1);

    expect(said).toBe(WENT_ON(w, ` in the same Terminal window as session ${last.sessionId}, which was ended for it.`));
    expect(w.state()).toMatchObject({ launched: [...launched, resumes("w1", w.given)], ended: [...ended, last.pid] });
    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 1, reported: false, conversation: w.given });
  });

  // task-conversation::US-002/AC-02
  it.each<{ what: string; arrange: (w: Workers) => void }>([
    { what: "idle", arrange: () => undefined },
    { what: "in a turn", arrange: (w) => void (w.worker().status = "busy") },
    { what: "waiting on a prompt", arrange: (w) => void Object.assign(w.worker(), { status: "waiting", waitingFor: "permission prompt" }) },
    {
      what: "idle, after a gate on the task was answered",
      arrange: ({ pool }) => {
        pool.board.putGate({ task: 1, question: "Ship on Friday?" });
        pool.board.answerGate({ task: 1, answer: "Yes" });
      },
    },
  ])("ends and starts nothing where the session is in that conversation, $what", async ({ arrange }) => {
    const w = await reported();
    arrange(w);
    const before = w.state();

    expect(await givenBy(dispatch(w.pool, 1), 1)).toBe(WENT_ON(w, ', which "w1" is in already.'));

    const after = w.state();
    expect(after).toEqual({ ...before, roster: withDispatch(w, before.roster), board: after.board });
    expect(after.board).toContain("#1 Ship\n  status: dispatched\n");
    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 1, reported: false, conversation: w.given });
  });

  // task-conversation::US-002/AC-02
  it("resumes it in a new window where no session runs, and refuses to end a turn in another conversation for it", async () => {
    const w = await reported();
    Object.assign(w.leave(), { status: "busy" });
    const before = w.state();

    expect(await dispatch(w.pool, 1)).toEqual({
      ok: false,
      text: `The slot "w1" is busy, session ${OTHER_SESSION}, which would be ended to give task #1 the conversation that reported it, session ${w.given}. Dispatch the task once the turn or the compaction there has ended. ${undispatched(1)}`,
    });
    expect(w.state()).toEqual(before);
    w.end();

    expect(await givenBy(dispatch(w.pool, 1), 1)).toBe(WENT_ON(w, " in a new window."));
    expect(w.state().launched).toEqual([resumes("w1", w.given)]);
  });

  // task-conversation::US-002/AC-01
  it.each<{ what: string; slot: string; arrange: (w: Workers) => void }>([
    { what: "task_status has set it to ready since", slot: "w1", arrange: ({ pool }) => void pool.board.setStatus({ task: 1, status: "ready" }) },
    { what: "task_status has set it to failed since", slot: "w1", arrange: ({ pool }) => void pool.board.setStatus({ task: 1, status: "failed" }) },
    { what: "it goes to another slot", slot: "w2", arrange: ({ mac }) => mac.appendTurnRecord(mac.session("w2").sessionId!, modelTurn(mac.session("w2").sessionId!)) },
  ])("gives it a new conversation instead when $what", async ({ slot, arrange }) => {
    const w = await reported();
    arrange(w);

    const said = await givenBy(w.pool.dispatch({ task: 1, slot }), 1);

    expect(said).toMatch(/^Task #1 has a new conversation: session /);
    expect(w.state().launched).toEqual([startsNew(slot)]);
  });

  // task-conversation::US-002/AC-03
  it("goes on wherever the slot's session is, or in the conversation that the look record names, where the board does not say which reported it, and only while the slot holds it", async () => {
    const live = await workers();
    live.report(undefined);
    live.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
    live.leave().status = "busy";
    expect(await givenBy(dispatch(live.pool, 1), 1)).toBe(`Task #1 goes on in the conversation that reported it: session ${OTHER_SESSION}, which "w1" is in already.`);
    expect(live.state().launched).toEqual([]);

    const gone = await workers();
    gone.report(undefined);
    gone.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
    gone.end();
    gone.look();
    const before = gone.state();
    expect(await dispatch(gone.pool, 1)).toEqual({
      ok: false,
      text: `The conversation in which "w1" reported task #1 is not known: the board does not record it, and the look record has no entry for the slot. The task gets a new conversation once task_status has set it to ready, or when it is dispatched to another slot. ${undispatched(1)}`,
    });
    expect(gone.state()).toEqual(before);
    gone.look(OTHER_SESSION, false);
    expect(await givenBy(dispatch(gone.pool, 1), 1)).toBe(`Task #1 goes on in the conversation that reported it: session ${OTHER_SESSION} in a new window.`);

    const left = await workers();
    left.report(undefined);
    await takesAnother(left);
    expect(await givenBy(dispatch(left.pool, 1), 1)).toMatch(/^Task #1 has a new conversation: /);
  });

  // task-conversation::US-002/AC-03, task-conversation::US-002/AC-04: the slot was cleared before the board recorded conversations.
  it("is refused where the board does not say which conversation reported it and the slot's session is in an empty one", async () => {
    const w = await workers();
    w.report(undefined);
    w.leave();
    w.look(OTHER_SESSION, false);
    const before = w.state();

    expect(await dispatch(w.pool, 1)).toEqual({
      ok: false,
      text: `The conversation in which "w1" reported task #1 is not known: the board does not record it, and the slot's session is in an empty one, session ${OTHER_SESSION}. The task gets a new conversation once task_status has set it to ready, or when it is dispatched to another slot. ${undispatched(1)}`,
    });
    expect(w.state()).toEqual(before);

    w.pool.board.setStatus({ task: 1, status: "ready" });
    expect(await givenBy(dispatch(w.pool, 1), 1)).toBe(`Task #1 has a new conversation: session ${OTHER_SESSION}, which "w1" is in already.`);
  });

  // task-conversation::US-002/AC-04
  it.each<{ reason: string; arrange: (w: Workers) => void; why: string }>([
    { reason: "its transcript cannot be found", arrange: withoutTranscript, why: "whose transcript cannot be found" },
    { reason: "its transcript holds no prompt or response", arrange: withoutPrompt, why: "whose transcript holds no prompt or response" },
    { reason: "another live session holds it", arrange: (w) => void w.mac.addSession({ name: "other", cwd: "/elsewhere", pid: 7000, sessionId: w.given }), why: 'which is already held by a live session (pid 7000, named "other", in /elsewhere)' },
  ])("is refused, with the ways out, which work, when $reason", async ({ arrange, why }) => {
    for (const gone of [true, false]) for (const wayOut of ["ready", "another slot"]) {
      const w = await reported();
      if (gone) w.end();
      else w.leave();
      arrange(w);
      const before = w.state();

      expect(await dispatch(w.pool, 1)).toEqual({
        ok: false,
        text: `The conversation in which "w1" reported task #1 is session ${w.given}, ${why}. The task gets a new conversation once task_status has set it to ready, or when it is dispatched to another slot. ${undispatched(1)}`,
      });
      expect(w.state()).toEqual(before);
      if (wayOut === "ready") w.pool.board.setStatus({ task: 1, status: "ready" });
      expect(await givenBy(w.pool.dispatch({ task: 1, slot: wayOut === "ready" ? "w1" : "w2" }), 1)).toMatch(/^Task #1 has a new conversation: /);
    }
  });
});

/** Has the desktop app's restore start a session for w1 `secondsAgo` seconds ago, beside the pool. */
const startedBeside = (w: Workers, secondsAgo: number) => w.mac.startBeside({ directory: w.directory, argv: ["claude", "-n", "w1"], slot: "w1" }, secondsAgo);

// task-conversation::REQ-004
describe("a dispatch that is refused", () => {
  const slots = (w: Workers) => new RosterStore(w.root, w.directory);
  // task-conversation::REQ-004/AC-01, task-conversation::REQ-002/AC-03, task-board::US-002/AC-02
  it.each<{ what: string; task?: number; arrange: (w: Workers) => void; says: (w: Workers) => string }>([
    { what: "the slot is not in the roster", arrange: (w) => slots(w).write(slots(w).read().filter(({ name }) => name !== "w1")), says: () => '"w1" is not a slot in this pool\'s roster. Nothing was changed.' },
    { what: "the task is not on the board", task: 7, arrange: () => undefined, says: () => "#7 is not on the board. Nothing was changed." },
    { what: "the task waits for a decision", arrange: ({ pool }) => void pool.board.putGate({ task: 2, question: "Ship on Friday?" }), says: () => "Task #2 has an unanswered gate. Nothing was changed." },
    { what: "the slot holds a task", arrange: ({ pool, given }) => (pool.board.create({ title: "Third" }), void pool.board.dispatch(3, "w1", given)), says: () => "Slot w1 already holds task #3. Nothing was changed." },
    { what: "the board cannot be used", arrange: ({ pool }) => writeFileSync(pool.board.path, "not a board"), says: ({ pool }) => `The task board ${pool.board.path} ` },
    { what: "the sessions cannot be listed", arrange: ({ mac }) => void (mac.listingFailure = "claude exited with code 1"), says: () => `The sessions could not be listed: claude exited with code 1 ${undispatched(2)}` },
    { what: "two sessions answer to the slot", arrange: (w) => void w.mac.addSession({ name: "w1", cwd: w.directory }), says: () => `2 sessions answer to the slot "w1". ${undispatched(2)}` },
    {
      what: "the dispatcher session answers to it",
      arrange: (w) => {
        w.end();
        w.mac.appendTurnRecord(w.mac.addSession({ name: "w1", cwd: w.directory, pid: DISPATCHER_PID }).sessionId!, modelTurn(THIRD_SESSION));
      },
      says: () => 'The slot "w1" is answered by the dispatcher session itself; nothing was ended, and task #2 was not dispatched.',
    },
    // The failure row "A live session in another directory answers to the slot's name, and none of the slot runs".
    {
      what: "none of its sessions runs and one in another directory has its name",
      arrange: (w) => (w.end(), void w.mac.addSession({ name: "w1", cwd: "/elsewhere", pid: 7000 })),
      says: () => `A live session already answers to "w1" (pid 7000, in /elsewhere); nothing was opened. ${undispatched(2)}`,
    },
    // task-conversation::REQ-005/AC-01
    { what: "one was started for it a moment ago", arrange: (w) => (w.end(), void startedBeside(w, 12)), says: () => `A session was started for the slot "w1" 12 seconds ago, and Claude Code does not list it yet. ${undispatched(2)}` },
    ...([
      { also: "the conversation that reported the task cannot be resumed", task: 1, arrange: withoutTranscript },
      { also: "a live session in another directory has its name", task: 2, arrange: (w: Workers) => void w.mac.addSession({ name: "w1", cwd: "/elsewhere", pid: 7000 }) },
    ]).map(({ also, task, arrange }) => ({
      what: `one was started for it a moment ago and ${also}`,
      task,
      arrange: (w: Workers) => (w.end(), arrange(w), void startedBeside(w, 12)),
      says: () => `A session was started for the slot "w1" 12 seconds ago, and Claude Code does not list it yet. ${undispatched(task)}`,
    })),
    {
      what: "one that was started for it earlier waits at a question of its start",
      arrange: (w) => (w.end(), (w.mac.asksAtStart = true), void startedBeside(w, 3600)),
      says: () => `A session was started for the slot "w1" 60 minutes ago, and Claude Code does not list it: it waits for an answer in its Terminal window, or is about to end. ${undispatched(2)} Once it is answered there, the slot has its session again; close or recycle with force ends it. The window shows:\n> Trust this folder?`,
    },
    // task-conversation::US-001/AC-03
    ...([["model", "two words"], ["effort", "utmost"], ["permissionMode", "bypassPermissions"]] as const).map(([value, given]) => ({
      what: `the roster records a ${value} for it that may not be passed`,
      arrange: (w: Workers) => slots(w).write(slots(w).read().map((slot) => (slot.name === "w1" ? { ...slot, [value]: given } : slot))),
      says: () => `The roster records for "w1" a value that may not be passed: "${given}" is not `,
    })),
  ])("ends and starts nothing when $what", async ({ task, arrange, says }) => {
    const w = await reported();
    arrange(w);
    const board = readFileSync(w.pool.board.path);
    const state = () => ({ started: w.mac.launches.length, windows: w.mac.windows.length, ended: [...w.mac.terminated], live: w.mac.sessions.map(({ pid }) => pid), typed: w.mac.typed.length, roster: slots(w).read() });
    const before = state();

    const outcome = await dispatch(w.pool, task);

    expect([outcome.ok, outcome.text.slice(0, says(w).length)]).toEqual([false, says(w)]);
    expect(state()).toEqual(before);
    expect(readFileSync(w.pool.board.path)).toEqual(board);
  });

  // task-conversation::REQ-002/AC-03: Terminal can take long to say which window the session is in, and the slot is judged once more after that.
  it.each<{ what: string; task: number; arrange?: (w: Workers) => void; meanwhile: (w: Workers) => void; ok: boolean; says: (w: Workers) => string; ended: number }>([
    { what: "ends nothing when a turn starts in it", task: 2, meanwhile: (w) => void (w.worker().status = "busy"), ok: false, says: (w) => `The slot "w1" is busy, session ${w.given}, which would be ended to give task #2 a new conversation. `, ended: 0 },
    { what: "goes on in the session that has come to a new conversation", task: 2, meanwhile: (w) => void w.leave(), ok: true, says: () => `Task #2 has a new conversation: session ${OTHER_SESSION}, which "w1" is in already.`, ended: 0 },
    { what: "goes on in the session that has gone back to the task's conversation", task: 1, arrange: (w) => void w.leave(), meanwhile: (w) => void (w.worker().sessionId = w.given), ok: true, says: (w) => `Task #1 goes on in the conversation that reported it: session ${w.given}, which "w1" is in already.`, ended: 0 },
    { what: "starts one in a new window when it ends", task: 2, meanwhile: (w) => w.end(), ok: true, says: (w) => `Task #2 has a new conversation: session ${w.worker().sessionId} in a new window.`, ended: 0 },
    {
      what: "ends no other session that has come in its place",
      task: 2,
      meanwhile: (w) => {
        w.end();
        w.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
        w.mac.addSession({ name: "w1", cwd: w.directory, pid: 7000, sessionId: OTHER_SESSION });
      },
      ok: false,
      says: () => `The slot "w1" is now idle, session ${OTHER_SESSION}, in another process (pid 7000, not `,
      ended: 0,
    },
  ])("$what while Terminal is asked for its window", async ({ task, arrange, meanwhile, ok, says, ended }) => {
    const w = await reported();
    arrange?.(w);
    w.mac.tabLookupMs = 5000;
    w.mac.at(2000, () => meanwhile(w));

    const outcome = await dispatch(w.pool, task);

    expect([outcome.ok, outcome.text.slice(0, says(w).length), w.mac.terminated.length]).toEqual([ok, says(w), ended]);
  });

  // task-conversation::REQ-004/AC-02, task-conversation::REQ-002/AC-04
  it("says what was done and how the slot is when the new session is not idle in time, and the next dispatch goes on in it once it is", async () => {
    const w = await reported({ app: APP });
    const last = w.worker();
    const { board, roster } = w.state();
    w.mac.startupMs = undefined;

    const outcome = await dispatch(w.pool);

    const next = w.worker();
    expect(outcome).toEqual({
      ok: false,
      text: [
        `Session ${w.given} of "w1" was ended and another started in its place, but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster. The window shows:`,
        "> Running SessionStart hooks…",
        `The slot "w1" is now busy, session ${next.sessionId}. ${undispatched(2)}`,
      ].join("\n"),
    });
    expect(w.state()).toMatchObject({ launched: [[...startsNew(`${APP}.w1`), ...APP_ARGUMENTS]], ended: [last.pid], board });
    // The slot's task name held for the conversation that was ended (session-workspace::REQ-002/AC-07); the slot holds the task still.
    expect(roster[0]).toHaveProperty("task", "#1 Ship");
    expect(w.state().roster[0]).toEqual({ name: "w1", origin: "opened", pid: next.pid, model: "sonnet", effort: "high", permissionMode: "plan", dispatch: roster[0]!.dispatch });

    next.status = "idle";
    expect(await givenBy(dispatch(w.pool))).toBe(`Task #2 has a new conversation: session ${next.sessionId}, which "w1" is in already.`);
  });

  // task-conversation::REQ-005; the failure row "The new session asks a question at its start, as whether to trust the folder".
  it.each([
    { how: "new", task: 2, says: (sessionId: string) => `Task #2 has a new conversation: session ${sessionId}, which "w1" is in already.` },
    { how: "sent back", task: 1, says: (sessionId: string) => `Task #1 goes on in the conversation that reported it: session ${sessionId}, which "w1" is in already.` },
  ])("starts no other session beside one that waits at a question of its start, however often a task that is $how is dispatched, and goes on in it once it is answered", async ({ task, says }) => {
    const w = await reported({ app: APP });
    if (task === 1) w.mac.appendTurnRecord(w.leave().sessionId!, modelTurn(OTHER_SESSION));
    const last = w.worker();
    const { board } = w.state();
    w.mac.asksAtStart = true;
    const SHOWN = "The window shows:\n> Trust this folder?\n> ❯ No, exit\n>   Yes, I trust this folder";

    expect(await dispatch(w.pool, task)).toEqual({
      ok: false,
      text: `Session ${last.sessionId} of "w1" was ended and another started in its place, but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster. Claude Code does not list it, so it may wait for an answer there, and no other session is started for the slot while it runs. ${SHOWN}\nThe slot "w1" is now gone. ${undispatched(task)}`,
    });
    for (const [wait, since] of [[8000, "68 seconds"], [600_000, "11 minutes"]] as const) {
      await w.mac.clock.sleep(wait);
      const asked = w.mac.now;
      expect([await dispatch(w.pool, task), w.mac.now]).toEqual([
        { ok: false, text: `A session was started for the slot "w1" ${since} ago, and Claude Code does not list it: it waits for an answer in its tmux session, or is about to end. ${undispatched(task)} Once it is answered there, the slot has its session again; close or recycle with force ends it. ${SHOWN}` },
        asked,
      ]);
    }
    expect(w.state()).toMatchObject({ ended: [last.pid], opened: 0, board });
    expect(w.state().launched).toHaveLength(1);

    const next = w.mac.answer("w1");
    expect(await givenBy(dispatch(w.pool, task), task)).toBe(says(next.sessionId!));
    expect(w.state().launched).toHaveLength(1);
  });

  // docs/specs/claude-session-pool.md, "While a call waits for the session that it started"
  it.each<{ what: string; app?: string; comes: (w: Workers) => unknown; recorded: (w: Workers) => object }>([
    // That call has recorded the session that it started.
    { what: "the desktop app's restore has brought the last conversation back", app: APP, comes: (w) => w.appRestores(), recorded: (w) => ({ pid: w.worker().pid, task: "#1 Ship" }) },
    { what: "the owner has resumed the last conversation by hand", comes: (w) => w.mac.addSession({ name: "w1", cwd: w.directory, sessionId: w.given }), recorded: (w) => ({ endedSessionId: w.given }) },
  ])("gives the task no conversation of another session, once the one it started has ended before it was idle and $what", async ({ app, comes, recorded }) => {
    const w = await reported({ app });
    const { dispatch: last } = w.state().roster[0]!;
    w.mac.asksAtStart = true;

    const dispatching = dispatch(w.pool);
    await w.mac.clock.sleep(10_000);
    const started = w.mac.unlistedSession("w1");
    // The owner answers "No, exit".
    w.mac.endSession(started.pid!);
    w.mac.asksAtStart = false;
    await comes(w);
    const outcome = await dispatching;

    expect(outcome).toEqual({
      ok: false,
      text: expect.stringContaining(`but its session was not idle after 60 seconds. Its window was left open. "w1" stays in the roster. Session ${w.given} answers to "w1", not session ${started.sessionId}, which was started. The window shows:`) as unknown,
    });
    expect(outcome.text.split("\n").at(-1)).toBe(`The slot "w1" is now idle, session ${w.given}. ${undispatched(2)}`);
    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 1, reported: true });
    expect(w.state().roster[0]).toEqual({ name: "w1", origin: "opened", model: "sonnet", effort: "high", permissionMode: "plan", dispatch: last, ...recorded(w) });

    // The conversation has the earlier task in it, so the next dispatch replaces that session.
    await givenBy(dispatch(w.pool));
    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 2, conversation: w.worker().sessionId });
    expect(w.worker().sessionId).not.toBe(w.given);
  });

  // task-conversation::REQ-004/AC-02, claude-session-pool::US-006/AC-05
  it("starts nothing when the session has not ended in time, and the next dispatch sets out from what is there then", async () => {
    const w = await reported();
    const last = w.worker();
    w.mac.endsWhenAsked = false;
    const before = w.state();

    expect(await dispatch(w.pool)).toEqual({
      ok: false,
      text: `The session of the slot "w1" (pid ${last.pid}) had not exited 15 seconds after it was asked to end. No other session was started.\nThe slot "w1" is now idle, session ${w.given}. ${undispatched(2)}`,
    });
    expect(w.state()).toEqual({ ...before, ended: [last.pid] });
    w.mac.endSession(last.pid!);

    expect(await givenBy(dispatch(w.pool))).toBe(`Task #2 has a new conversation: session ${w.worker().sessionId} in a new window.`);
  });

  // task-conversation::REQ-004/AC-02, task-conversation::REQ-002/AC-02; docs/specs/claude-session-pool.md, "Roster file": `restore` treats the conversation that was ended for a new one as one ended by `recycle`.
  it("says that the session was ended and none came when no window opens, and restore does not bring back the conversation it ended", async () => {
    const w = await reported();
    w.pool.board.setStatus({ task: 1, status: "completed" });
    const last = w.worker();
    w.mac.windowOf(last).startsNext = false;
    w.mac.openFailure = "AppleEvent timed out. (-1712)";
    const { board } = w.state();
    w.look(w.given);

    expect(await dispatch(w.pool)).toEqual({
      ok: false,
      text: [
        `Session ${w.given} (pid ${last.pid}) was ended for it. Its Terminal window was closed.`,
        "No new session was confirmed: AppleEvent timed out. (-1712)",
        'The slot "w1" stays in the roster and is now gone.',
        undispatched(2),
      ].join("\n"),
    });
    expect(w.state()).toMatchObject({ launched: [], board });
    expect(slots(w).read()[0]).toMatchObject({ name: "w1", endedSessionId: w.given });
    w.mac.openFailure = undefined;
    expect(await restore(w.pool)).toEqual({
      ok: false,
      text: `w1: not restored. Session ${w.given}, which the look record names for "w1", is the one that recycle or a dispatch ended for it; nothing was opened. open starts a new session under the name.`,
    });

    expect(await givenBy(dispatch(w.pool))).toBe(`Task #2 has a new conversation: session ${w.worker().sessionId} in a new window.`);
    expect(slots(w).read()[0]).not.toHaveProperty("endedSessionId");
  });

  // docs/specs/claude-session-pool.md, "The open step of `recycle` fails": a dispatch that ended no session leaves none for `restore` to refuse.
  it("leaves the last conversation of a gone slot that holds no task for restore to bring back when no window opens", async () => {
    const w = await reported();
    w.pool.board.setStatus({ task: 1, status: "completed" });
    w.look(w.given);
    w.end();
    w.mac.openFailure = "AppleEvent timed out. (-1712)";

    expect((await dispatch(w.pool)).ok).toBe(false);
    expect(slots(w).read()[0]).not.toHaveProperty("endedSessionId");
    w.mac.openFailure = undefined;

    expect(await restore(w.pool)).toEqual({ ok: true, text: `w1: restored. Session ${w.given} is idle in a new window; the look record last saw it idle at 2026-12-30T10:00:00.000Z. ${PASSED}` });
    expect(w.state().launched).toEqual([resumes("w1", w.given)]);
  });

  // task-conversation::REQ-004/AC-03
  it("leaves the session running and says so when the task went to another slot while it was started", async () => {
    const w = await reported();
    const other = w.mac.session("w2").sessionId;

    const dispatching = dispatch(w.pool);
    await w.mac.clock.sleep(1000);
    await givenBy(w.pool.dispatch({ task: 2, slot: "w2" }));

    const outcome = await dispatching;
    expect(outcome).toEqual({
      ok: false,
      text: `Task #2 has a new conversation: session ${w.worker().sessionId} in the same Terminal window as session ${w.given}, which was ended for it. That session keeps running, but the task was not dispatched: Task #2 is dispatched; dispatch requires ready, awaiting_acceptance or failed. Nothing was changed.`,
    });
    expect([w.worker().status, w.pool.board.held().get("w2")?.conversation, w.pool.board.held().get("w1")?.task]).toEqual(["idle", other, 1]);
  });

  // task-conversation::REQ-004/AC-03, task-conversation::REQ-004/AC-06
  it.each<{ what: string; meanwhile: (w: Workers) => void; says: string }>([
    { what: "task_status has set the task", meanwhile: ({ pool }) => void pool.board.setStatus({ task: 1, status: "ready" }), says: "The board has changed since this call began: task #1 no longer goes on in the conversation that reported it." },
    { what: "the sessions cannot be listed", meanwhile: ({ mac }) => void (mac.listingFailure = "claude exited with code 1"), says: "The sessions could not be listed: claude exited with code 1" },
  ])("leaves the session running and says so when $what once it was started", async ({ meanwhile, says }) => {
    const w = await reported();
    w.leave();
    const list = w.mac.lister.list.bind(w.mac.lister);
    w.mac.lister.list = async () => {
      const seen = await list();
      // From here on the call looks at the slot only to record the dispatch.
      if (seen.some(({ name, sessionId }) => name === "w1" && sessionId === w.given)) {
        w.mac.lister.list = list;
        meanwhile(w);
      }
      return seen;
    };

    expect(await dispatch(w.pool, 1)).toEqual({
      ok: false,
      text: `Task #1 goes on in the conversation that reported it: session ${w.given} in the same Terminal window as session ${OTHER_SESSION}, which was ended for it. That session keeps running, but the task was not dispatched: ${says}`,
    });
    expect(w.worker().status).toBe("idle");
    expect(w.pool.board.held().get("w1")?.reported).not.toBe(false);
  });

  // task-conversation::REQ-004/AC-06: another call's step can come between the last look at the slot and the record of the dispatch.
  it.each<{ what: string; task: number; late?: boolean; meanwhile: (w: Workers) => void; says: (w: Workers, before: string) => string }>([
    {
      what: "a session that goes on has gone to another conversation",
      task: 1,
      meanwhile: (w) => void w.leave(),
      says: (w) => `The slot "w1" has left session ${w.given} meanwhile, and is now idle, session ${OTHER_SESSION}. ${undispatched(1)}`,
    },
    { what: "a session that goes on has ended", task: 1, meanwhile: (w) => w.end(), says: (w) => `The slot "w1" has left session ${w.given} meanwhile, and is now gone. ${undispatched(1)}` },
    ...[false, true].map((late) => ({
      what: `task_status has set the task that goes on${late ? ", while the call looks at the session for the last time" : ""}`,
      task: 1,
      late,
      meanwhile: (w: Workers) => void w.pool.board.setStatus({ task: 1, status: "ready" }),
      says: () => `The board has changed since this call began: task #1 no longer goes on in the conversation that reported it. ${undispatched(1)}`,
    })),
    { what: "the sessions cannot be listed", task: 1, meanwhile: (w) => void (w.mac.listingFailure = "claude exited with code 1"), says: () => `The sessions could not be listed: claude exited with code 1 ${undispatched(1)}` },
    {
      what: "the session that was started has gone to another conversation",
      task: 2,
      meanwhile: (w) => void w.leave(),
      says: (w, started) => `Task #2 has a new conversation: session ${started} in the same Terminal window as session ${w.given}, which was ended for it. The slot "w1" has left session ${started} meanwhile, and is now idle, session ${OTHER_SESSION}. ${undispatched(2)}`,
    },
  ])("records no conversation that the slot has left, or that is no longer the task's, by the time it is recorded: $what", async ({ task, late = false, meanwhile, says }) => {
    const w = await reported();
    // What Claude Code lists is what the call goes by, so the step of another call is stood for by the moment at which the listing changes.
    const list = w.mac.lister.list.bind(w.mac.lister);
    let started: string | undefined;
    w.mac.lister.list = async () => {
      const seen = await list();
      const session = seen.find(({ name }) => name === "w1");
      const isGivenIt = task === 1 || (session?.sessionId !== undefined && session.sessionId !== w.given);
      // The call goes on in a session at its second look at it, and has a new one once it is listed as idle; its next look is its last.
      if (isGivenIt && started === undefined && ++looks === (task === 1 ? 2 : 1) + (late ? 1 : 0)) {
        started = session!.sessionId;
        meanwhile(w);
      }
      return seen;
    };
    let looks = 0;
    const board = () => w.pool.board.held().get("w1");

    const outcome = await dispatch(w.pool, task);

    expect(outcome).toEqual({ ok: false, text: says(w, started!) });
    expect(board()?.task).not.toBe(2);
    expect(board()?.reported).not.toBe(false);
  });

  // task-conversation::REQ-004/AC-06
  it("dispatches no new task to a session in which a turn has started while the call waited to record it", async () => {
    const w = await reported();
    w.pool.board.create({ title: "Third" });
    const unused = w.mac.session("w2");

    const dispatching = w.pool.dispatch({ task: 3, slot: "w2" });
    // Its step, in which it ends the session of w1, comes between the other call's last look and its record.
    const between = dispatch(w.pool);
    await w.mac.clock.sleep(1000);
    unused.status = "busy";
    w.mac.appendTurnRecord(unused.sessionId!, modelTurn(unused.sessionId!));

    expect(await dispatching).toEqual({
      ok: false,
      text: `Session ${unused.sessionId}, in which task #3 was to begin, is no longer idle in an empty conversation: the slot "w2" is now busy, session ${unused.sessionId}. ${undispatched(3)}`,
    });
    expect((await between).ok).toBe(true);
    expect(w.pool.board.held().get("w2")).toBeUndefined();
  });

  // task-conversation::REQ-004/AC-03
  it("leaves the session running and says so when the roster cannot record it", async () => {
    const w = await reported();
    const { board } = w.state();
    const folder = dirname(slots(w).path);
    w.mac.at(1000, () => chmodSync(folder, 0o555));
    try {
      const outcome = await dispatch(w.pool);

      const next = w.worker();
      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(new RegExp(`^Session ${w.given} of "w1" was ended and another started in its place, but the roster could not be updated: EACCES[^\\n]*\\nThe slot "w1" is now idle, session ${next.sessionId}\\. Task #2 was not dispatched, and nothing was changed on the board\\.$`));
      expect(w.state().board).toBe(board);
    } finally {
      chmodSync(folder, 0o755);
    }
  });
});

describe('the dispatch that the roster records for a slot (docs/specs/claude-session-pool.md, "Roster file")', () => {
  const VALUES = { model: "sonnet", effort: "high", permissionMode: "plan" };
  /** What the roster records as the latest dispatch of each slot, by the slot's name. */
  const recorded = (w: Workers) => Object.fromEntries(w.state().roster.map(({ name, dispatch }) => [name, dispatch]));

  it("is its latest one, and stays when the task is reported", async () => {
    const w = await workers();
    const first = dispatchOn(w);
    const onIt = recorded(w);
    w.report(w.given);
    const hasReported = recorded(w);
    await givenBy(dispatch(w.pool));

    expect(first).toMatchObject({ task: 1, sessionId: w.given });
    expect([onIt, hasReported]).toEqual([{ w1: first }, { w1: first }]);
    expect(dispatchOn(w)).toMatchObject({ task: 2, sessionId: w.worker().sessionId });
    expect(recorded(w)).toEqual({ w1: dispatchOn(w) });
  });

  // task-board::REQ-003/AC-02
  it.each<{ by: string; hasReported: boolean; act: (w: Workers) => unknown }>([
    ...[false, true].flatMap((hasReported) => [
      ...["completed", "failed", "ready"].map((status) => ({ by: `task_status, which sets the task to ${status}`, hasReported, act: ({ pool }: Workers) => pool.board.setStatus({ task: 1, status }) })),
      { by: "clear", hasReported, act: ({ pool }: Workers) => pool.clear({ name: "w1" }) },
      { by: "recycle", hasReported, act: ({ pool }: Workers) => pool.recycle({ name: "w1", ...VALUES }) },
      { by: "open, once its session has ended", hasReported, act: (w: Workers) => (w.end(), w.pool.open({ name: "w1", ...VALUES })) },
    ]),
    { by: "gate_put, which puts a gate on the task", hasReported: true, act: ({ pool }) => pool.board.putGate({ task: 1, question: "Ship on Friday?" }) },
    { by: "task_dispatch, which gives the task to another slot", hasReported: true, act: ({ pool }) => givenBy(pool.dispatch({ task: 1, slot: "w2" }), 1) },
  ])("goes with $by (the task reported: $hasReported)", async ({ hasReported, act }) => {
    const w = hasReported ? await reported() : await workers();
    const before = recorded(w);

    await act(w);

    expect(before.w1).toBeDefined();
    expect(w.state().roster[0]).toMatchObject({ name: "w1", origin: "opened" });
    expect(recorded(w).w1).toBeUndefined();
  });

  it.each<{ what: string; act: (w: Workers) => unknown }>([
    { what: "restore brings the slot back to its task's conversation", act: (w) => (w.leave(), restore(w.pool)) },
    { what: "restore brings the slot's session back", act: (w) => (w.end(), restore(w.pool)) },
    { what: "another task is dispatched to the slot, which is refused", act: ({ pool }) => dispatch(pool) },
    { what: "a clear types nothing, as the session stays busy", act: (w) => (Object.assign(w.worker(), { status: "busy" }), w.pool.clear({ name: "w1" })) },
    { what: "clear cannot end the dispatch on the board", act: ({ pool }) => (chmodSync(pool.board.path, 0o444), pool.clear({ name: "w1" })) },
    { what: "another slot's is dropped", act: async ({ pool }) => (await pool.dispatch({ task: 2, slot: "w2" }), pool.board.setStatus({ task: 2, status: "completed" })) },
  ])("stays when $what", async ({ act }) => {
    const w = await workers();
    const before = recorded(w);

    await act(w);

    expect(recorded(w)).toEqual(before);
    expect(before.w1).toEqual(dispatchOn(w));
  });

  it("stays when a tool changes a task that the slot reported before", async () => {
    const w = await reported();
    await givenBy(dispatch(w.pool));
    const before = recorded(w);

    w.pool.board.setStatus({ task: 1, status: "completed" });

    expect(before.w1).toMatchObject({ task: 2 });
    expect(recorded(w)).toEqual(before);
  });

  it.each([undefined, "a-session"])("is none, also not the one before, where the listing gives the slot's session the session ID %s", async (listed) => {
    const w = await workers();
    w.report(undefined);
    w.worker().sessionId = listed;

    await givenBy(dispatch(w.pool, 1), 1);

    expect(w.pool.board.held().get("w1")).toMatchObject({ task: 1, reported: false, conversation: null });
    expect(recorded(w)).toEqual({});
  });

  // docs/specs/task-board.md, "The roster cannot record a dispatch" and "The roster cannot drop a dispatch"
  it("is said to be wrong where the roster cannot be written, while what the tool has done stands", async () => {
    const w = await workers();
    const folder = dirname(new RosterStore(w.root, w.directory).path);
    const before = recorded(w);
    chmodSync(folder, 0o555);
    try {
      const dispatched = await w.pool.dispatch({ task: 2, slot: "w2" });
      const cleared = await w.pool.clear({ name: "w1" });
      const settled = await w.pool.writeBoard(() => w.pool.board.setStatus({ task: 1, status: "completed" }));

      const refused = "EACCES: permission denied[^\\n]*";
      expect([dispatched, cleared, settled].map(({ ok }) => ok)).toEqual([false, false, false]);
      expect(dispatched.text).toMatch(new RegExp(`\\nDispatch [0-9a-f]{12}\\. Pass this text to w2: #2 Another\\. [^\\n]*\\. The dispatch stands, but it could not be recorded in the roster: ${refused}$`));
      expect(cleared.text).toMatch(new RegExp(`^Cleared "w1": [^\\n]* The roster still records the last dispatch to w1: ${refused}$`));
      expect(settled.text).toMatch(new RegExp(`^Task #1 is now completed\\. The change stands, but the roster still records the task’s last dispatch for its slot: ${refused}$`));
      expect([...w.pool.board.held()]).toEqual([["w2", expect.objectContaining({ task: 2, reported: false })]]);
      expect(recorded(w)).toEqual(before);
    } finally {
      chmodSync(folder, 0o755);
    }
  });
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

  it.each(CALLS)("$name is refused at once, and changes nothing, while task_dispatch replaces or starts the slot's session, or waits for its turn to dispatch where the session is", async ({ app, call, before = "", nothing }) => {
    for (const does of ["replacing the slot's session", "starting the slot's session", "dispatching a task to the slot"]) {
      const w = await reported({ app });
      const last = w.worker();
      if (does.startsWith("starting")) w.end();
      const goesOn = does.startsWith("dispatching");
      const task = goesOn ? 1 : 2;
      const other = goesOn ? w.pool.close({ name: "w3" }) : undefined;
      if (other) await w.mac.clock.sleep(200);
      const refusal = { ok: false, text: `${before}Another call is at work on the slot "w1": it is ${does}. ${nothing}` };

      const running = dispatch(w.pool, task);
      for (const wait of goesOn ? [0, 1000] : [0, 1000, 2000]) {
        await w.mac.clock.sleep(wait);
        const asked = w.mac.now;
        expect([await call(w.pool), w.mac.now]).toEqual([refusal, asked]);
      }

      await givenBy(running, task);
      await other;
      const { launched, ended, typed } = w.state();
      const name = app === undefined ? "w1" : `${app}.w1`;
      expect({ launched, ended: ended.filter((pid) => pid === last.pid), typed }).toEqual({
        launched: goesOn ? [] : [[...startsNew(name), ...(app === undefined ? [] : APP_ARGUMENTS)]],
        ended: does.startsWith("replacing") ? [last.pid] : [],
        typed: [],
      });
      expect(w.pool.board.held().get("w1")).toMatchObject({ task, reported: false, conversation: w.worker().sessionId });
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
    await w.pool.dispatch({ task: 2, slot: "w2" });
    w.mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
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

  // task-conversation::REQ-004/AC-05: its step would take the task from the slot again, or have it recorded with the conversation that is about to go.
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
