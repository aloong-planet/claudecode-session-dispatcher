/**
 * Session hibernation (docs/specs/session-workspace-idle-stop.md): the hibernation settings file and marks, and the
 * keeper's looks, with the conversations they note. The keeper is given a stand-in for the app's tmux server, Claude
 * Code's session listing, transcripts, processes and the clock; the settings file, the marks, the conversation records,
 * rosters and boards are real files in a temporary directory.
 *
 * The pool of a dispatcher session the desktop app started is driven through its public methods with `FakeMac` in place
 * of Claude Code's listing and the app's tmux server, its rosters, look records, boards and transcripts being real files;
 * the server's instructions through an MCP client; the pool monitor through the real mod, handed the fake engine of
 * support/dispatcher-mod.ts.
 *
 * Not covered here: the keeper's process (`src/keeper-command.ts`), which runs the looks every 60 seconds against the
 * real programs; it was run by hand against a scratch tmux server (see the delivery note of ticket 01). Nor the moment
 * between the keeper's last check and the end of a session, in which input the owner types is lost: the spec accepts it.
 * Two `task_dispatch` calls for one hibernated slot are interleaved only at the moment the worker's window is opened, which
 * the fake's Terminal offers; the moments before it, while the session listing and the board are read, are not driven.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { groupKey } from "../plugin/hooks/pool-rule.ts";
import { TaskBoard, boardPath } from "../src/board.ts";
import { type ConversationRecord, writeConversationRecord } from "../src/conversations.ts";
import { resolvedFolder } from "../src/folder.ts";
import {
  hibernationMarkPath,
  hibernationSettingsPath,
  readHibernationMark,
  readHibernationSettings,
  removeHibernationMark,
  writeHibernationMark,
  writeHibernationSettings,
} from "../src/hibernation.ts";
import { FileTranscripts } from "../src/adapters/transcripts.ts";
import { Keeper, type TmuxClientRow, type TmuxSessionRow } from "../src/keeper.ts";
import { LookRecordStore } from "../src/look-records.ts";
import { Pool } from "../src/pool.ts";
import type { SessionEntry } from "../src/ports.ts";
import { RosterStore } from "../src/roster.ts";
import { lastSeenAt } from "../src/seen-records.ts";
import { WakeState } from "../src/wake.ts";
import { dispatcher } from "./support/dispatcher-mod.ts";
import { NEW_SESSION } from "./support/new-session.ts";
import { OTHER_SESSION, modelTurn } from "./support/sessions.ts";
import { connect } from "./support/mcp-client.ts";
import conversationRecord from "./fixtures/conversation-record.json" with { type: "json" };
import folders from "./fixtures/folders.json" with { type: "json" };
import markForms from "./fixtures/hibernation-marks.json" with { type: "json" };
import settingsForms from "./fixtures/hibernation-settings.json" with { type: "json" };
import seenRecord from "./fixtures/seen-record.json" with { type: "json" };
import turnEnds from "./fixtures/turn-ends.json" with { type: "json" };
import { FakeMac } from "./support/fake-mac.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const fakes: FakeMac[] = [];
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.stop();
});
afterEach(cleanUpTemporaryDirectories);

const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = Date.parse("2026-12-13T12:00:00.000Z");

describe("the hibernation settings file", () => {
  it.each([1, 2, 4, 8, null])("reads back the timeout %s it was written with", (hours) => {
    const path = hibernationSettingsPath(temporaryDirectory());

    writeHibernationSettings(path, hours);

    expect(readHibernationSettings(path)).toEqual({ hours });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, hibernateAfterHours: hours });
  });

  // session-workspace-idle-stop::US-003/AC-02
  it("gives 1 hour without the file", () => {
    expect(readHibernationSettings(hibernationSettingsPath(temporaryDirectory()))).toEqual({ hours: 1 });
  });

  // session-workspace-idle-stop::US-003/AC-02, session-workspace-idle-stop::US-003/AC-03: the texts the app's reader is
  // tested against in desktop/src-tauri/tests/settings.rs.
  it.each(settingsForms.cases)("reads $what as the app reads it", ({ text, ...expected }) => {
    const path = hibernationSettingsPath(temporaryDirectory());
    writeFileSync(path, text);

    const read = readHibernationSettings(path);

    if ("problem" in expected) expect(read).toEqual({ hours: 1, problem: { reason: expected.problem } });
    else expect(read).toEqual({ hours: expected.hours });
  });

  // session-workspace-idle-stop::US-003/AC-03
  it("cannot be used, and gives 1 hour, when it cannot be read, naming the error", () => {
    const path = hibernationSettingsPath(temporaryDirectory());
    mkdirSync(path);

    const settings = readHibernationSettings(path);

    expect(settings.hours).toBe(1);
    expect(settings.problem?.reason).toBe("unreadable");
    expect(settings.problem?.reason === "unreadable" && settings.problem.text).toContain("EISDIR");
  });
});

// "Hibernation mark", the field `folder`: the cases the app's resolution is tested on in desktop/src-tauri/tests/folder.rs.
describe("the folder a mark is named after", () => {
  const root = () => {
    const root = realpathSync(temporaryDirectory());
    mkdirSync(join(root, folders.folder), { recursive: true });
    for (const { at, to } of folders.links) symlinkSync(to.startsWith("/") ? join(root, to) : to, join(root, at));
    return root;
  };

  it.each(folders.cases)("is, for $what, the one the app resolves it to, also once the folder is gone", ({ folder, there, gone }) => {
    const at = root();

    expect(resolvedFolder(join(at, folder))).toBe(join(at, there));
    rmdirSync(join(at, folders.folder));
    expect(resolvedFolder(join(at, folder))).toBe(join(at, gone));
  });
});

describe("hibernation marks", () => {
  const mark = { name: "atlas.d1.worker-01", folder: "/Users/someone/atlas", hibernatedAt: "2026-12-13T11:00:00.000Z", afterHours: 2 };

  it("reads back a mark from the file named after its folder and session name, as a dispatcher's roster is named", () => {
    const root = temporaryDirectory();

    writeHibernationMark(root, mark);

    const key = createHash("sha256").update(`${mark.folder}\n${mark.name}`).digest("hex").slice(0, 16);
    expect(hibernationMarkPath(root, mark.folder, mark.name)).toBe(join(root, "hibernated", `${key}.json`));
    expect(JSON.parse(readFileSync(join(root, "hibernated", `${key}.json`), "utf8"))).toEqual({ version: 1, ...mark });
    expect(readHibernationMark(root, mark.folder, mark.name)).toEqual(mark);
  });

  it("finds none for a session without one, and none once it is removed", () => {
    const root = temporaryDirectory();
    writeHibernationMark(root, mark);

    expect(readHibernationMark(root, mark.folder, "atlas.d1.worker-02")).toBeUndefined();
    removeHibernationMark(root, mark.folder, mark.name);
    expect(readHibernationMark(root, mark.folder, mark.name)).toBeUndefined();
    expect(() => removeHibernationMark(root, mark.folder, mark.name)).not.toThrow();
  });

  // The failure row "A hibernation mark cannot be read or is not in its form". The texts are shared with the desktop app's
  // reader (desktop/src-tauri/tests/hibernation.rs), so that both read the same marks.
  it.each(markForms.cases)("reads $what as the mark it holds, or as not in its form", ({ text, mark: held }) => {
    const root = temporaryDirectory();
    const path = hibernationMarkPath(root, markForms.folder, markForms.name);
    mkdirSync(join(root, "hibernated"));
    writeFileSync(path, text);

    expect(readHibernationMark(root, markForms.folder, markForms.name)).toEqual(
      held === null ? "unusable" : { name: markForms.name, folder: markForms.folder, ...held },
    );
  });

  it("cannot use a mark that cannot be read", () => {
    const root = temporaryDirectory();
    // A folder in the mark file's place: reading it fails with an error other than its absence.
    mkdirSync(hibernationMarkPath(root, mark.folder, mark.name), { recursive: true });

    expect(readHibernationMark(root, mark.folder, mark.name)).toBe("unusable");
  });
});

/**
 * The app's tmux server, Claude Code's listing, transcripts and processes, stood in for. `events` records, in order,
 * each process asked to end, with whether the session's mark was there then, and each tmux session ended, with whether
 * its process was still alive then.
 */
class World {
  readonly root = temporaryDirectory();
  /** A dispatcher's folder, its symbolic links resolved, and a link to it, which the app may have started it in. */
  readonly folder = temporaryDirectory();
  readonly link: string;
  now = NOW;
  tmux: TmuxSessionRow[] = [];
  clients: TmuxClientRow[] = [];
  listing: SessionEntry[] = [];
  /** The background session that Claude Code moved the session of a process to, by process ID. */
  moved = new Map<number, string>();
  /** The time of the last prompt or response by session ID; an Error is a transcript whose content and modification time cannot be read. */
  exchanges = new Map<string, number | Error>();
  /** When the last turn ended, by session ID; it has not in a conversation without one. */
  ends = new Map<string, number>();
  /** Runs after each listing, as a session changing state between two listings would. */
  afterListing: (() => void) | undefined;
  events: string[] = [];
  logged: string[] = [];
  /** How long before now the dispatches on the boards were made. */
  dispatchedAgo = 0;
  /** How many of the keeper's sleeps a process outlives SIGTERM by; "never": it does not end. */
  exitAfterSleeps: number | "never" = 0;
  private readonly alive = new Set<number>();
  /** The sleeps each process asked to end has left to live. */
  private readonly ending = new Map<number, number | "never">();
  private nextId = 1;
  readonly keeper: Keeper;

  constructor() {
    this.link = join(temporaryDirectory(), "atlas-link");
    symlinkSync(this.folder, this.link);
    this.keeper = new Keeper({
      root: this.root,
      server: {
        sessions: () => Promise.resolve(this.tmux.map((row) => ({ ...row }))),
        clients: () => Promise.resolve(this.clients.map((row) => ({ ...row }))),
        kill: (id, started) => {
          const row = this.tmux.find((candidate) => candidate.id === id && candidate.started === started);
          if (row !== undefined) this.events.push(`kill ${id} (process alive: ${row.panePid !== undefined && this.alive.has(row.panePid)})`);
          this.tmux = this.tmux.filter((candidate) => candidate !== row);
          return Promise.resolve();
        },
      },
      sessions: {
        list: () => {
          const listed = this.listing.map((entry) => ({ ...entry }));
          this.afterListing?.();
          return Promise.resolve(listed);
        },
      },
      transcripts: {
        exists: (sessionId) => this.exchange(sessionId) !== undefined,
        lastExchangeAt: (sessionId) => this.exchange(sessionId),
        turnEndedAt: (sessionId) => this.ends.get(sessionId),
      },
      movedTo: (pid) => this.moved.get(pid),
      dispatchedAt: (folder, dispatcher, slot) => {
        const at = new TaskBoard(boardPath(this.root, folder, dispatcher), folder, dispatcher).dispatchedAt(slot);
        // The board writes the real time; here it is as long before the world's.
        return at === undefined ? undefined : at - Date.now() + this.now - this.dispatchedAgo;
      },
      processes: {
        terminate: (pid) => {
          const row = this.tmux.find((candidate) => candidate.panePid === pid);
          const named = row === undefined ? undefined : this.markOf(row);
          this.events.push(`terminate ${pid} (marked: ${named !== undefined && readHibernationMark(this.root, named.folder, named.name) !== undefined})`);
          this.ending.set(pid, this.exitAfterSleeps);
          this.age();
        },
        isAlive: (pid) => this.alive.has(pid),
      },
      clock: {
        now: () => this.now,
        sleep: (ms) => {
          // A look that waits a minute would run into the next one: fail it, rather than let a wait without end hang the test.
          if (this.now + ms - NOW > MINUTE) return Promise.reject(new Error("the keeper waited for more than a minute"));
          this.now += ms;
          for (const [pid, left] of this.ending) if (left !== "never") this.ending.set(pid, left - 1);
          this.age();
          return Promise.resolve();
        },
      },
      log: (line) => this.logged.push(line),
    });
  }

  /**
   * A session of the given kind in the app's tmux server, created `createdAgo` before now, listed as `status` unless that
   * is "unlisted", its last prompt or response `exchangeAgo` before now; without `exchangeAgo` it has no transcript. Of a
   * command line of the app's, `{}`, only the project and the folder are among the options that the keeper reads.
   */
  add(
    session: { dispatcher: string } | { standalone: string } | { worker: string; of: string } | Record<string, never>,
    { createdAgo = 3 * HOUR, status = "idle", exchangeAgo = undefined as number | undefined } = {},
  ): { id: string; pid: number; sessionId: string } {
    const n = this.nextId++;
    const id = `$${n}`;
    const pid = 1000 + n;
    const sessionId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const empty = { project: "", dispatcher: "", standalone: "", folder: "", workerOf: "", workerFolder: "", slot: "" };
    const options =
      "worker" in session
        ? { ...empty, workerOf: `atlas.${session.of}`, workerFolder: this.folder, slot: session.worker }
        : { ...empty, project: "atlas", folder: this.link, ...session };
    this.tmux.push({ id, started: this.now - createdAgo, panePid: pid, ...options });
    this.alive.add(pid);
    if (status !== "unlisted") this.listing.push({ kind: "interactive", cwd: this.folder, pid, name: "x", sessionId, status });
    if (exchangeAgo !== undefined) this.exchanges.set(sessionId, this.now - exchangeAgo);
    return { id, pid, sessionId };
  }

  private exchange(sessionId: string): number | undefined {
    const found = this.exchanges.get(sessionId);
    if (found instanceof Error) throw found;
    return found;
  }

  /** Ends the processes asked to end whose time has come: their listing entries go with them. */
  private age(): void {
    for (const [pid, left] of this.ending) {
      if (left === "never" || left > 0) continue;
      this.ending.delete(pid);
      this.alive.delete(pid);
      this.listing = this.listing.filter((entry) => entry.pid !== pid);
    }
  }

  /** Notes that the owner saw the session named `name`, `ago` before now, as the app does. */
  see(name: string, ago: number): void {
    const path = join(this.root, "seen", `${groupKey(this.folder, name)}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, name, folder: this.folder, seenAt: new Date(this.now - ago).toISOString() }));
  }

  setTimeout(hours: number | null): void {
    writeHibernationSettings(hibernationSettingsPath(this.root), hours);
  }

  /** What the conversation records say, by session name. */
  conversations(): Record<string, Omit<ConversationRecord, "name">> {
    const folder = join(this.root, "conversations");
    const files = existsSync(folder) ? readdirSync(folder) : [];
    const records = files.map((file) => JSON.parse(readFileSync(join(folder, file), "utf8")) as ConversationRecord);
    return Object.fromEntries(records.map(({ name, folder, sessionId, seenAt }) => [name, { folder, sessionId, seenAt }]));
  }

  /** The ids of the tmux sessions still running. */
  running(): string[] {
    return this.tmux.map((row) => row.id);
  }

  markOf(row: TmuxSessionRow): { name: string; folder: string } {
    if (row.workerOf !== "") return { name: `${row.workerOf}.${row.slot}`, folder: this.folder };
    return { name: `${row.project}.${row.dispatcher || row.standalone}`, folder: this.folder };
  }
}

describe("a keeper's look", () => {
  // session-workspace-idle-stop::US-001/AC-01; the failure row "A session auto-compacts while idle": it is listed busy while it compacts.
  it("hibernates only a session listed as idle for at least the timeout, and none that is busy, waiting, not listed, or only listed", async () => {
    const world = new World();
    const due = world.add({ standalone: "s-idle" }, { exchangeAgo: HOUR });
    world.add({ standalone: "s-short" }, { exchangeAgo: HOUR - MINUTE });
    world.add({ standalone: "s-busy" }, { exchangeAgo: 2 * HOUR, status: "busy" });
    world.add({ standalone: "s-waiting" }, { exchangeAgo: 2 * HOUR, status: "waiting" });
    world.add({ standalone: "s-unlisted" }, { exchangeAgo: 2 * HOUR, status: "unlisted" });
    // A session of the Terminal.app pool: Claude Code lists it as idle, and the app's tmux server does not have it.
    world.listing.push({ kind: "interactive", cwd: world.folder, pid: 4242, name: "terminal-worker", sessionId: "00000000-0000-4000-8000-000000004242", status: "idle" });

    await world.keeper.look();

    expect(world.events).toEqual([`terminate ${due.pid} (marked: true)`, `kill ${due.id} (process alive: false)`]);
    expect(world.running()).toEqual(["$2", "$3", "$4", "$5"]);
  });

  // session-workspace-command-line::US-002/AC-03
  it("leaves a command line alone, also one in which Claude Code has taken the shell's place and has been idle for long", async () => {
    const world = new World();
    const line = world.add({}, { exchangeAgo: 5 * HOUR });

    await world.keeper.look();

    expect(world.events).toEqual([]);
    expect(world.running()).toEqual([line.id]);
    expect(world.conversations()).toEqual({});
  });

  // session-workspace-idle-stop::US-001/AC-02
  it.each(["there", "gone"])("hibernates a dispatcher started through a symbolic link, its folder %s, only once no worker of its pool runs", async (folder) => {
    const world = new World();
    const dispatcher = world.add({ dispatcher: "d1" }, { exchangeAgo: 2 * HOUR });
    const worker = world.add({ worker: "w1", of: "d1" }, { exchangeAgo: 2 * HOUR, status: "busy" });
    // A busy worker of another dispatcher of the same folder does not keep d1 running.
    world.add({ worker: "w1", of: "d2" }, { exchangeAgo: 2 * HOUR, status: "busy" });
    if (folder === "gone") rmdirSync(world.folder);

    await world.keeper.look();
    expect(world.events).toEqual([]);

    world.tmux = world.tmux.filter((row) => row.id !== worker.id);
    await world.keeper.look();
    expect(world.events).toEqual([`terminate ${dispatcher.pid} (marked: true)`, `kill ${dispatcher.id} (process alive: false)`]);
    expect(readHibernationMark(world.root, world.folder, "atlas.d1")).toEqual({ name: "atlas.d1", folder: world.folder, hibernatedAt: "2026-12-13T12:00:00.000Z", afterHours: 1 });
  });

  // session-workspace-idle-stop::US-001/AC-03
  it("hibernates a whole idle group at one look: the workers first, each marked before its process ends and its tmux session after", async () => {
    const world = new World();
    world.setTimeout(2);
    const dispatcher = world.add({ dispatcher: "d1" }, { exchangeAgo: 3 * HOUR });
    const first = world.add({ worker: "w1", of: "d1" }, { exchangeAgo: 2 * HOUR });
    const second = world.add({ worker: "w2", of: "d1" }, {});

    await world.keeper.look();

    expect(world.events).toEqual([
      `terminate ${first.pid} (marked: true)`,
      `kill ${first.id} (process alive: false)`,
      `terminate ${second.pid} (marked: true)`,
      `kill ${second.id} (process alive: false)`,
      `terminate ${dispatcher.pid} (marked: true)`,
      `kill ${dispatcher.id} (process alive: false)`,
    ]);
    expect(world.running()).toEqual([]);
    expect(readHibernationMark(world.root, world.folder, "atlas.d1.w1")).toEqual({ name: "atlas.d1.w1", folder: world.folder, hibernatedAt: "2026-12-13T12:00:00.000Z", afterHours: 2 });
  });

  // session-workspace-idle-stop::US-001/AC-03
  it("ends a session's tmux session only once its Claude Code process has exited", async () => {
    const world = new World();
    world.exitAfterSleeps = 3;
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });

    await world.keeper.look();

    expect(world.events).toEqual([`terminate ${session.pid} (marked: true)`, `kill ${session.id} (process alive: false)`]);
  });

  it("ends the tmux session of a Claude Code process that has not exited 10 seconds after it was asked to, and finishes the look", async () => {
    const world = new World();
    world.exitAfterSleeps = "never";
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });

    await world.keeper.look();

    expect(world.events).toEqual([`terminate ${session.pid} (marked: true)`, `kill ${session.id} (process alive: true)`]);
    expect(world.now - NOW).toBe(10_000);
  });

  // The failure row "A worker's pool replaces its session while the keeper hibernates it": the pool sets out to when both end the session.
  it("leaves the tmux session of a worker whose pool has set out to start another session in it, and unmarks it at the next look", async () => {
    const world = new World();
    world.exitAfterSleeps = 3;
    const worker = world.add({ worker: "w1", of: "d1" }, { exchangeAgo: 2 * HOUR });
    let listings = 0;
    world.afterListing = () => {
      listings += 1;
      if (listings === 2) world.tmux[0]!.started = world.now;
    };

    await world.keeper.look();
    const next = 2002;
    Object.assign(world.tmux[0]!, { panePid: next });
    world.listing.push({ kind: "interactive", cwd: world.folder, pid: next, name: "x", sessionId: worker.sessionId, status: "idle" });
    await world.keeper.look();

    expect(world.events).toEqual([`terminate ${worker.pid} (marked: true)`]);
    expect(world.running()).toEqual([worker.id]);
    expect(readHibernationMark(world.root, world.folder, "atlas.d1.w1")).toBeUndefined();
  });

  // session-workspace-idle-stop::US-001/AC-03; the failure row "A session's state changes from idle between the look that finds it due and the end of the session".
  it("leaves running, and unmarks, a session that is no longer idle when it is about to be ended", async () => {
    const world = new World();
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });
    world.afterListing = () => {
      world.listing = world.listing.map((entry) => (entry.pid === session.pid ? { ...entry, status: "busy" } : entry));
    };

    await world.keeper.look();

    expect(world.events).toEqual([]);
    expect(world.running()).toEqual([session.id]);
    expect(readHibernationMark(world.root, world.folder, "atlas.s1")).toBeUndefined();
  });

  // session-workspace-idle-stop::US-001/AC-01, session-workspace-idle-stop::REQ-001/AC-01; the failure row "A seen record cannot
  // be read or is not in its form, or the keeper finds none" of docs/specs/session-workspace-waiting.md.
  it("leaves running a dispatcher or standalone session whose turn has ended since the owner saw it, and a worker never for that", async () => {
    const world = new World();
    const add = (session: Parameters<World["add"]>[0]) => {
      const added = world.add(session, { exchangeAgo: 2 * HOUR });
      world.ends.set(added.sessionId, NOW - 2 * HOUR);
      return added.id;
    };
    const unseen = [add({ dispatcher: "d1" }), add({ standalone: "s1" }), add({ standalone: "never-seen" }), add({ standalone: "not-in-its-form" })];
    world.see("atlas.d1", 2 * HOUR + 1);
    world.see("atlas.s1", 2 * HOUR + 1);
    writeFileSync(join(world.root, "seen", `${groupKey(world.folder, "atlas.not-in-its-form")}.json`), "{");
    add({ standalone: "seen" });
    world.see("atlas.seen", HOUR);
    const recentlySeen = add({ standalone: "seen-recently" });
    world.see("atlas.seen-recently", HOUR - MINUTE);
    add({ worker: "w1", of: "d2" });

    await world.keeper.look();
    expect(world.running()).toEqual([...unseen, recentlySeen]);

    for (const name of ["d1", "s1", "never-seen", "not-in-its-form"]) world.see(`atlas.${name}`, 0);
    world.now += HOUR;
    await world.keeper.look();
    expect(world.running()).toEqual([]);
  });

  // session-workspace-idle-stop::US-001/AC-03
  it("leaves running, and unmarks, a session whose turn is found to have ended unseen when it is about to be ended", async () => {
    const world = new World();
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });
    world.see("atlas.s1", 2 * HOUR);
    world.afterListing = () => {
      if (readHibernationMark(world.root, world.folder, "atlas.s1") !== undefined) world.ends.set(session.sessionId, world.now);
    };

    await world.keeper.look();

    expect(world.events).toEqual([]);
    expect(world.running()).toEqual([session.id]);
    expect(readHibernationMark(world.root, world.folder, "atlas.s1")).toBeUndefined();
  });

  // session-workspace-idle-stop::US-001/AC-04
  it("leaves a hibernated worker's roster and board as they were", async () => {
    const world = new World();
    const roster = new RosterStore(world.root, world.folder, "atlas.d1");
    roster.write([{ name: "w1", origin: "opened", pid: 1002, model: "opus", task: "Ship the keeper" }]);
    const board = boardPath(world.root, world.folder, "atlas.d1");
    mkdirSync(join(board, ".."), { recursive: true });
    writeFileSync(board, '{"version":1,"tasks":[{"id":9,"status":"dispatched","slot":"w1"}]}\n');
    const before = [readFileSync(roster.path, "utf8"), readFileSync(board, "utf8")];
    world.add({ dispatcher: "d1" }, { exchangeAgo: 2 * HOUR, status: "busy" });
    const worker = world.add({ worker: "w1", of: "d1" }, { exchangeAgo: 2 * HOUR });

    await world.keeper.look();

    // This board is none that can be read, so it says of no dispatch.
    expect(world.running()).not.toContain(worker.id);
    expect(world.logged.join("\n")).toContain("atlas.d1.w1 was judged as on no task.");
    expect([readFileSync(roster.path, "utf8"), readFileSync(board, "utf8")]).toEqual(before);
  });

  // session-workspace-idle-stop::US-001/AC-05
  it("removes the mark of a session it finds running under that name and folder, and no other", async () => {
    const world = new World();
    const other = { name: "atlas.d1.w2", folder: world.folder, hibernatedAt: "2026-12-13T09:00:00.000Z", afterHours: 1 };
    writeHibernationMark(world.root, { ...other, name: "atlas.d1.w1" });
    writeHibernationMark(world.root, other);
    world.add({ worker: "w1", of: "d1" }, { status: "busy" });

    await world.keeper.look();

    expect(readHibernationMark(world.root, world.folder, "atlas.d1.w1")).toBeUndefined();
    expect(readHibernationMark(world.root, world.folder, "atlas.d1.w2")).toEqual(other);
  });

  // session-workspace-idle-stop::US-001/AC-06
  it("hibernates a session without a transcript once the timeout has passed since its tmux session was created", async () => {
    const world = new World();
    world.add({ standalone: "young" }, { createdAgo: HOUR - MINUTE });
    const old = world.add({ standalone: "old" }, { createdAgo: HOUR });

    await world.keeper.look();

    expect(world.events).toEqual([`terminate ${old.pid} (marked: true)`, `kill ${old.id} (process alive: false)`]);
  });

  // session-workspace-idle-stop::US-003/AC-02
  it.each([
    { what: "2 hours", settings: '{"version":1,"hibernateAfterHours":2}', ended: ["two"] },
    { what: "不自动停止", settings: '{"version":1,"hibernateAfterHours":null}', ended: [] },
    { what: "no file", settings: undefined, ended: ["one", "two"] },
    { what: "a file that cannot be used", settings: '{"version":1,"hibernateAfterHours":3}', ended: ["one", "two"] },
  ])("takes the timeout from the settings file at the look: $what", async ({ settings, ended }) => {
    const world = new World();
    if (settings !== undefined) writeFileSync(hibernationSettingsPath(world.root), settings);
    world.add({ standalone: "one" }, { exchangeAgo: 90 * MINUTE });
    world.add({ standalone: "two" }, { exchangeAgo: 2 * HOUR });

    await world.keeper.look();

    expect(world.tmux.map((row) => row.standalone)).toEqual(["one", "two"].filter((name) => !ended.includes(name)));
  });

  it("applies a change of the settings file at the next look", async () => {
    const world = new World();
    world.setTimeout(null);
    world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });

    await world.keeper.look();
    expect(world.running()).toEqual(["$1"]);

    world.setTimeout(2);
    await world.keeper.look();
    expect(world.running()).toEqual([]);
  });

  // session-workspace-idle-stop::REQ-001/AC-01; the failure row "A session auto-compacts while idle" (its compaction is no prompt or response).
  it("measures idle time from the latest of the tmux session's creation and the last prompt or response", async () => {
    const world = new World();
    // Its last prompt was 2 hours ago; a compaction a minute ago wrote no prompt or response, which the transcript reader leaves out.
    const compacted = world.add({ standalone: "compacted" }, { exchangeAgo: 2 * HOUR });
    // Resumed 10 minutes ago in a new tmux session, its last prompt 5 hours before.
    world.add({ standalone: "resumed" }, { createdAgo: 10 * MINUTE, exchangeAgo: 5 * HOUR });
    // Created long ago, its last response 59 minutes ago.
    world.add({ standalone: "recent" }, { createdAgo: 10 * HOUR, exchangeAgo: 59 * MINUTE });

    await world.keeper.look();

    expect(world.running()).toEqual(["$2", "$3"]);
    expect(compacted.id).toBe("$1");
  });

  // session-workspace-idle-stop::REQ-001/AC-01: the text that hands the task over reaches the worker only after the dispatch.
  it("measures a worker's idle time from the dispatch of the task it is on, also of one that is made as the worker is about to be ended", async () => {
    const world = new World();
    const board = new TaskBoard(boardPath(world.root, world.folder, "atlas.d1"), world.folder, "atlas.d1");
    for (const title of ["Ship", "Test", "Write"]) board.create({ title });
    const [given, reported, other, late] = ["w1", "w2", "w3", "w4"].map((worker) => world.add({ worker, of: "d1" }, { exchangeAgo: 2 * HOUR })) as [ReturnType<World["add"]>, ReturnType<World["add"]>, ReturnType<World["add"]>, ReturnType<World["add"]>];
    // A worker of another dispatcher, whose board has no task for it.
    const elsewhere = world.add({ worker: "w1", of: "d2" }, { exchangeAgo: 2 * HOUR });
    board.dispatch(1, "w1", given.sessionId);
    const id = /Dispatch ([0-9a-f]{12})/.exec(board.dispatch(2, "w2", reported.sessionId).text)![1]!;
    board.report({ dispatch: id, outcome: "succeeded", summary: "done" }, "w2", reported.sessionId);
    world.afterListing = () => {
      if (readHibernationMark(world.root, world.folder, "atlas.d1.w4") !== undefined && !board.held().has("w4")) board.dispatch(3, "w4", late.sessionId);
    };

    await world.keeper.look();
    expect(world.running()).toEqual([given.id, late.id]);
    expect(world.events).toEqual([reported, other, elsewhere].flatMap(({ id, pid }) => [`terminate ${pid} (marked: true)`, `kill ${id} (process alive: false)`]));
    expect(readHibernationMark(world.root, world.folder, "atlas.d1.w4")).toBeUndefined();

    world.dispatchedAgo = HOUR;
    await world.keeper.look();
    expect(world.running()).toEqual([]);
  });

  // session-workspace-idle-stop::REQ-001/AC-01, session-workspace-idle-stop::REQ-001/AC-02
  it("counts a keystroke for the session the client showed at the look that first found it", async () => {
    const world = new World();
    world.setTimeout(null);
    const typedInto = world.add({ standalone: "typed-into" }, { exchangeAgo: 3 * HOUR });
    const switchedTo = world.add({ standalone: "switched-to" }, { exchangeAgo: 3 * HOUR });
    world.clients = [{ name: "/dev/ttys013", activity: NOW - 30 * MINUTE, sessionId: typedInto.id }];
    await world.keeper.look();

    // The client shows another session now, with no keystroke since: that one is not credited with it.
    world.clients = [{ name: "/dev/ttys013", activity: NOW - 30 * MINUTE, sessionId: switchedTo.id }];
    world.setTimeout(1);
    await world.keeper.look();

    expect(world.running()).toEqual([typedInto.id]);
  });

  it("counts a keystroke first found at a later look for the session the client shows then", async () => {
    const world = new World();
    world.setTimeout(null);
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 3 * HOUR });
    world.clients = [{ name: "/dev/ttys013", activity: NOW - 3 * HOUR, sessionId: "$9" }];
    await world.keeper.look();

    world.clients = [{ name: "/dev/ttys013", activity: NOW - 20 * MINUTE, sessionId: session.id }];
    world.setTimeout(1);
    await world.keeper.look();

    expect(world.running()).toEqual([session.id]);
  });

  // The failure row "The keeper cannot write a session's hibernation mark".
  it("keeps a session running at a look at which its mark cannot be written", async () => {
    const world = new World();
    mkdirSync(join(world.root, "hibernated"));
    chmodSync(join(world.root, "hibernated"), 0o555);
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });
    try {
      await world.keeper.look();
    } finally {
      chmodSync(join(world.root, "hibernated"), 0o755);
    }

    expect(world.events).toEqual([]);
    expect(world.running()).toEqual([session.id]);
    expect(world.logged.join("\n")).toContain("Could not write the mark of atlas.s1, so it was not ended");
  });

  // session-workspace-idle-stop::REQ-001/AC-03
  it("does not judge a session whose transcript's content and modification time cannot be read", async () => {
    const world = new World();
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });
    world.exchanges.set(session.sessionId, new Error("EACCES: permission denied"));

    await world.keeper.look();

    expect(world.running()).toEqual([session.id]);
  });
});

// docs/specs/session-workspace-waiting.md, "The end of a turn", "A turn that was cut off", "Seen record"
describe("what the keeper knows of an unseen session", () => {
  const sessionId = "00000000-0000-4000-8000-000000000001";

  it.each(turnEnds.cases)("finds the end of a turn as the app does: $name", ({ started, records, end }) => {
    const root = temporaryDirectory();
    mkdirSync(join(root, "-work-atlas"));
    writeFileSync(join(root, "-work-atlas", `${sessionId}.jsonl`), records.map((record) => `${JSON.stringify(record)}\n`).join(""));

    expect(new FileTranscripts(root).turnEndedAt(sessionId, Date.parse(started))).toBe(end === null ? undefined : Date.parse(end.at));
  });

  it("knows of no end of a turn without a transcript that can be read", () => {
    const root = temporaryDirectory();
    const transcripts = new FileTranscripts(root);
    expect(transcripts.turnEndedAt(sessionId, NOW)).toBeUndefined();
    mkdirSync(join(root, "-work-atlas", `${sessionId}.jsonl`), { recursive: true });
    expect(transcripts.turnEndedAt(sessionId, NOW)).toBeUndefined();
  });

  it("reads when the owner saw a session as the app writes it, and never for a record of another session or form", () => {
    const root = temporaryDirectory();
    const { name, folder, file, text } = seenRecord;
    const path = join(root, file);
    mkdirSync(dirname(path));
    writeFileSync(path, text);
    expect(lastSeenAt(root, folder, name)).toBe(Date.parse(seenRecord.seenAt));
    expect(lastSeenAt(root, folder, "atlas.d2")).toBeUndefined();

    for (const change of [{ version: 2 }, { name: "atlas.d2" }, { folder: "/Users/someone/other" }, { seenAt: null }, { seenAt: "2027-01-02T02:00:12Z" }]) {
      writeFileSync(path, JSON.stringify({ ...(JSON.parse(text) as object), ...change }));
      expect(lastSeenAt(root, folder, name), JSON.stringify(change)).toBeUndefined();
    }
  });
});

// docs/specs/session-workspace-idle-stop.md, "Conversation record"
describe("the conversations a keeper's look notes", () => {
  it("writes a conversation record as the app reads it", () => {
    const root = temporaryDirectory();
    const { name, folder, sessionId, seenAt, file, text } = conversationRecord;

    writeConversationRecord(root, { name, folder, sessionId, seenAt });

    expect(readFileSync(join(root, file), "utf8")).toBe(text);
  });

  it.each([1, null])("notes each dispatcher's and standalone session's conversation that has a transcript, and no worker's, with the timeout %s", async (hours) => {
    const world = new World();
    world.setTimeout(hours);
    const dispatcher = world.add({ dispatcher: "d1" }, { exchangeAgo: MINUTE, status: "busy" });
    const session = world.add({ standalone: "s1" }, { exchangeAgo: MINUTE });
    world.add({ worker: "w1", of: "d1" }, { exchangeAgo: MINUTE });
    world.add({ standalone: "nothing-said" });
    world.add({ standalone: "unlisted" }, { exchangeAgo: MINUTE, status: "unlisted" });

    await world.keeper.look();

    const seen = { folder: world.folder, seenAt: "2026-12-13T12:00:00.000Z" };
    expect(world.conversations()).toEqual({
      "atlas.d1": { ...seen, sessionId: dispatcher.sessionId },
      "atlas.s1": { ...seen, sessionId: session.sessionId },
    });
  });

  // The app takes the later of what it saw itself and what the keeper saw, so a conversation is noted anew while it stays.
  it("notes at each look the conversation a session is in then, with the time before the sessions were listed, and keeps the last one while it is in one without a transcript", async () => {
    const world = new World();
    world.setTimeout(null);
    const { sessionId: first } = world.add({ standalone: "s1" }, { exchangeAgo: MINUTE });
    const [next, fresh] = ["00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b"];
    world.exchanges.set(next, NOW);
    world.afterListing = () => (world.now += 400);

    const noted: string[] = [];
    for (const [minute, sessionId] of [first, next, first, first, fresh].entries()) {
      world.now = NOW + minute * MINUTE;
      world.listing = world.listing.map((entry) => ({ ...entry, sessionId }));
      await world.keeper.look();
      const { sessionId: conversation, seenAt } = world.conversations()["atlas.s1"]!;
      noted.push(`${conversation} ${seenAt}`);
    }

    expect(noted).toEqual([
      `${first} 2026-12-13T12:00:00.000Z`,
      `${next} 2026-12-13T12:01:00.000Z`,
      `${first} 2026-12-13T12:02:00.000Z`,
      `${first} 2026-12-13T12:03:00.000Z`,
      `${first} 2026-12-13T12:03:00.000Z`,
    ]);
  });

  it("notes of a session it hibernates the conversation in which it ends it", async () => {
    const world = new World();
    world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR });
    const next = "00000000-0000-4000-8000-00000000000a";
    world.exchanges.set(next, NOW - 2 * HOUR);
    world.afterListing = () => {
      world.now += 400;
      world.listing = world.listing.map((entry) => ({ ...entry, sessionId: next }));
    };

    await world.keeper.look();

    expect(world.running()).toEqual([]);
    expect(world.conversations()).toEqual({ "atlas.s1": { folder: world.folder, sessionId: next, seenAt: "2026-12-13T12:00:00.400Z" } });
  });

  // docs/specs/session-workspace.md, "A session moved to the background"
  it("notes the conversation that a session moved to the background is in there, once it has a transcript, and does not hibernate the session", async () => {
    const world = new World();
    const session = world.add({ standalone: "s1" }, { exchangeAgo: 2 * HOUR, status: "unlisted" });
    world.moved.set(session.pid, "00000000");
    const [other, first, next] = ["99999999-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b", "00000000-0000-4000-8000-00000000000c"];
    for (const conversation of [other, next]) world.exchanges.set(conversation, NOW - 2 * HOUR);
    const noted: (string | undefined)[] = [];
    // As it is moved, after `/clear` there, and once the process in the background has ended, when Claude Code can still
    // list it with the conversation it began with.
    for (const entry of [{ sessionId: first, pid: 5001 }, { sessionId: next, pid: 5001 }, { sessionId: other }]) {
      const background = { kind: "background", cwd: world.folder, name: "atlas.s1", status: "idle" };
      world.listing = [
        { ...background, id: "99999999", sessionId: other, pid: 5000 },
        { ...background, id: "00000000", ...entry },
      ];
      await world.keeper.look();
      noted.push(world.conversations()["atlas.s1"]?.sessionId);
      world.now += MINUTE;
    }

    expect(noted).toEqual([undefined, next, next]);
    expect(world.running()).toEqual([session.id]);
    expect(world.events).toEqual([]);
  });

  // The failure row "The keeper cannot tell whether a conversation has a transcript, or cannot write a conversation record"
  // of docs/specs/session-workspace-idle-stop.md.
  it.each([
    { what: "its transcript cannot be looked for", fail: (world: World, sessionId: string) => void world.exchanges.set(sessionId, new Error("EACCES: permission denied")) },
    { what: "its record cannot be written", fail: (world: World) => writeFileSync(join(world.root, "conversations"), "") },
  ])("goes on with the look, and says so, when $what", async ({ fail }) => {
    const world = new World();
    const session = world.add({ standalone: "s1" }, { exchangeAgo: MINUTE });
    const due = world.add({ standalone: "s2" }, { exchangeAgo: 2 * HOUR });
    fail(world, session.sessionId);

    await world.keeper.look();

    expect(world.logged.join("\n")).toContain("Could not note the conversation of atlas.s1");
    expect(world.running()).toEqual([session.id]);
    expect(world.events[0]).toBe(`terminate ${due.pid} (marked: true)`);
  });
});

const WORKER_ARGUMENTS = ["--plugin-dir", "/Applications/Session Workspace.app/Contents/Resources/plugin"];
const HIBERNATED_AT = "2026-12-13T11:00:00.000Z";
const SEEN_AT = "2026-12-13T10:00:00.000Z";

type SlotSetup = { name: string; worked: boolean; hibernated?: boolean; recordedWorked?: boolean };

/**
 * The pool of the dispatcher session atlas.d1 the desktop app started, whose slots were opened in order and have ended:
 * a slot that `worked` has a prompt and a response in its transcript, which one that did not has no transcript; its look
 * record names each slot's last conversation, with work as `recordedWorked` says, or else as `worked`; a `hibernated` slot
 * has its mark. The board has the ready task #1.
 * `markAtOpen` gives, for each session opened after that, whether its slot's mark was there as it was opened.
 */
async function hibernatedGroup(slots: SlotSetup[]) {
  const home = temporaryDirectory();
  const root = join(home, "state");
  const transcriptRoot = join(home, "transcripts");
  mkdirSync(transcriptRoot);
  const directory = realpathSync(temporaryDirectory());
  const mac = new FakeMac();
  fakes.push(mac);
  mac.transcriptRoot = transcriptRoot;
  const pool = new Pool({
    app: { sessionName: "atlas.d1", workerArguments: () => WORKER_ARGUMENTS },
    directory,
    dispatcherPid: 4242,
    rosterRoot: root,
    sessions: mac.lister,
    terminal: mac.terminal,
    processes: mac.processes,
    transcripts: new FileTranscripts(transcriptRoot),
    clock: mac.clock,
    wake: new WakeState(root),
  });
  const ids: Record<string, string> = {};
  for (const { name, worked } of slots) {
    await pool.open({ name });
    ids[name] = mac.session(`atlas.d1.${name}`).sessionId!;
    if (worked) mac.appendTurnRecord(ids[name], modelTurn(ids[name]));
  }
  for (const { name } of slots) mac.endSession(mac.session(`atlas.d1.${name}`).pid!);
  const entries = slots.map(({ name, worked, recordedWorked }) => ({ name, sessionId: ids[name], state: "idle", seenAt: SEEN_AT, worked: recordedWorked ?? worked }));
  const lookRecord = new LookRecordStore(root, directory, "atlas.d1").path;
  mkdirSync(dirname(lookRecord), { recursive: true });
  writeFileSync(lookRecord, JSON.stringify({ version: 1, directory, dispatcher: "atlas.d1", slots: entries }));
  const markOf = (name: string) => readHibernationMark(root, directory, `atlas.d1.${name}`);
  for (const { name, hibernated } of slots) {
    if (hibernated) writeHibernationMark(root, { name: `atlas.d1.${name}`, folder: directory, hibernatedAt: HIBERNATED_AT, afterHours: 1 });
  }
  pool.board.create({ title: "Ship it" });
  const markAtOpen: boolean[] = [];
  const open = mac.terminal.open.bind(mac.terminal);
  mac.terminal.open = (launch) => {
    markAtOpen.push(markOf(launch.slot) !== undefined);
    return open(launch);
  };
  const opened = mac.launches.length;
  /** What was started since the slots ended. */
  const launched = () => mac.launches.slice(opened).map(({ argv }) => argv);
  const transcriptOf = (name: string) => join(transcriptRoot, "-Users-someone-project", `${ids[name]}.jsonl`);
  return { mac, pool, root, directory, ids, markOf, markAtOpen, launched, transcriptOf };
}

describe("a dispatch to a hibernated worker", () => {
  // session-workspace-idle-stop::US-004/AC-01, session-workspace-idle-stop::US-001/AC-05 (the server's part), task-conversation::US-001/AC-02, task-conversation::US-001/AC-03
  it.each([
    { what: "it has a conversation", worked: true, recordedWorked: true, transcript: undefined },
    { what: "its look record says it had no work, and it has no transcript", worked: false, recordedWorked: false, transcript: undefined },
    { what: "its look record says it had no work, though its transcript has a prompt and a response", worked: true, recordedWorked: false, transcript: undefined },
    {
      what: "its transcript holds no prompt or response, though its look record says it had work",
      worked: false,
      recordedWorked: true,
      transcript: [
        { type: "custom-title", customTitle: "atlas.d1.w1" },
        { type: "mode", mode: "normal" },
        { type: "permission-mode", permissionMode: "auto" },
      ],
    },
    { what: "its transcript does not exist, though its look record says it had work", worked: false, recordedWorked: true, transcript: undefined },
  ])("starts the worker with a new conversation and the values its slot was opened with, and then dispatches the task: $what", async ({ worked, recordedWorked, transcript }) => {
    const group = await hibernatedGroup([{ name: "w1", worked, recordedWorked, hibernated: true }]);
    if (transcript !== undefined) group.mac.appendTurnRecord(group.ids.w1!, transcript.map((record) => `${JSON.stringify({ ...record, sessionId: group.ids.w1 })}\n`).join(""));
    // The slot was opened before the owner chose others.
    writeFileSync(join(group.root, "worker-settings.json"), JSON.stringify({ version: 1, model: "sonnet", effort: "max", permissionMode: "acceptEdits" }));

    const outcome = await group.pool.dispatch({ task: 1, slot: "w1" });

    expect(outcome.ok).toBe(true);
    const started = group.mac.session("atlas.d1.w1").sessionId!;
    expect(started).not.toBe(group.ids.w1);
    expect(outcome.text).toMatch(new RegExp(`^Task #1 has a new conversation: session ${started} in a new window as "atlas\\.d1\\.w1"\\.\nDispatch [0-9a-f]{12}\\. Pass this text to w1: #1 Ship it\\.`));
    expect(group.launched()).toEqual([["claude", "-n", "atlas.d1.w1", "--session-id", NEW_SESSION, "--model", "opus", "--permission-mode", "auto", ...WORKER_ARGUMENTS]]);
    expect(group.markAtOpen).toEqual([false]);
    expect(group.markOf("w1")).toBeUndefined();
    expect(group.pool.board.list()).toBe("#1 Ship it\n  status: dispatched\n  slot: w1 (on it)");
    expect(group.pool.board.held().get("w1")).toMatchObject({ reported: false, conversation: started });
    expect(new RosterStore(group.root, group.directory, "atlas.d1").read().map(({ name, task }) => ({ name, task }))).toEqual([{ name: "w1", task: "#1 Ship it" }]);
  });

  // task-conversation::US-002/AC-02, session-workspace-idle-stop::US-004/AC-01
  it("brings a worker that has reported a task back to the conversation that reported it, whatever its look record says", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    group.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
    const { id } = group.pool.board.dispatch(1, "w1", group.ids.w1);
    group.pool.board.report({ dispatch: id, outcome: "failed", summary: "Not finished" }, "w1", OTHER_SESSION);

    const outcome = await group.pool.dispatch({ task: 1, slot: "w1" });

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toMatch(new RegExp(`^Task #1 goes on in the conversation that reported it: session ${OTHER_SESSION} in a new window as "atlas\\.d1\\.w1"\\.\nDispatch [0-9a-f]{12}\\. `));
    expect(group.launched()).toEqual([["claude", "-n", "atlas.d1.w1", "--resume", OTHER_SESSION, "--model", "opus", "--permission-mode", "auto", ...WORKER_ARGUMENTS]]);
    expect(group.markAtOpen).toEqual([false]);
    expect(group.pool.board.held().get("w1")).toMatchObject({ reported: false, conversation: OTHER_SESSION });
  });

  // task-conversation::REQ-004/AC-02, task-conversation::US-002/AC-04; the failure row "The app or the plugin's server cannot remove a session's hibernation mark before it starts the session" (the server's part).
  it.each([
    {
      what: "whether the transcript of the conversation that reported the task exists cannot be told",
      reported: true,
      arrange: (group: Awaited<ReturnType<typeof hibernatedGroup>>) => {
        // A project directory that may hold the transcript cannot be searched.
        const blocked = join(dirname(dirname(group.transcriptOf("w1"))), "-Users-someone-blocked");
        mkdirSync(blocked, { recursive: true });
        chmodSync(blocked, 0o000);
        return () => chmodSync(blocked, 0o755);
      },
      reason: /^The conversation in which "w1" reported task #1 is session [-0-9a-f]{36}, whose transcript cannot be found\. /,
      started: 0,
      marked: true,
    },
    {
      what: "its session is not idle in time",
      reported: false,
      arrange: (group: Awaited<ReturnType<typeof hibernatedGroup>>) => void (group.mac.startupMs = undefined),
      reason: /^A window was opened for "w1", but its session was not idle after 60 seconds\. [^\n]*(\n[^\n]*)*\nThe slot "w1" is now busy, session [-0-9a-f]{36}\. /,
      started: 1,
      marked: false,
    },
    {
      what: "its hibernation mark cannot be removed",
      reported: false,
      arrange: (group: Awaited<ReturnType<typeof hibernatedGroup>>) => {
        const folder = join(group.root, "hibernated");
        chmodSync(folder, 0o555);
        return () => chmodSync(folder, 0o755);
      },
      reason: /^The hibernation mark of "w1" could not be removed, so nothing was opened: [^\n]*\nThe slot "w1" is now gone\. /,
      started: 0,
      marked: true,
    },
  ])("refuses, changing nothing on the board, when the worker does not get the task's conversation: $what", async ({ reported, arrange, reason, started, marked }) => {
    const group = await hibernatedGroup([{ name: "w1", worked: false, hibernated: true }]);
    if (reported) group.pool.board.report({ dispatch: group.pool.board.dispatch(1, "w1", group.ids.w1).id, outcome: "failed", summary: "Not finished" }, "w1", group.ids.w1);
    const undo = arrange(group);
    const board = group.pool.board.list();

    let outcome: { ok: boolean; text: string };
    try {
      outcome = await group.pool.dispatch({ task: 1, slot: "w1" });
    } finally {
      if (typeof undo === "function") undo();
    }

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(reason);
    expect(outcome.text).toMatch(/Task #1 was not dispatched, and nothing was changed on the board\.$/);
    expect(group.pool.board.list()).toBe(board);
    expect(group.launched()).toHaveLength(started);
    expect(group.markOf("w1") !== undefined).toBe(marked);
  });

  // task-conversation::REQ-004/AC-06; the failure row "A task is dispatched to a worker while the keeper hibernates it".
  it.each([
    { what: "whose conversation is unused", reported: false },
    { what: "that reported the task", reported: true },
  ])("refuses, changing nothing on the board, while the keeper ends the session of a worker $what, and starts the worker once that has ended", async ({ reported }) => {
    const group = await hibernatedGroup([{ name: "w1", worked: false }]);
    const { pid, sessionId } = group.mac.addSession({ name: "atlas.d1.w1", cwd: group.directory });
    if (reported) {
      group.mac.appendTurnRecord(sessionId!, modelTurn(sessionId!));
      group.pool.board.report({ dispatch: group.pool.board.dispatch(1, "w1", sessionId).id, outcome: "failed", summary: "Not finished" }, "w1", sessionId);
    }
    const board = group.pool.board.list();
    // Claude Code lists the session as before until its process has exited.
    const hibernatedAt = new Date(group.mac.now).toISOString();
    writeHibernationMark(group.root, { name: "atlas.d1.w1", folder: group.directory, hibernatedAt, afterHours: 1 });

    expect(await group.pool.dispatch({ task: 1, slot: "w1" })).toEqual({
      ok: false,
      text: `The slot "w1" is being hibernated, since ${hibernatedAt}, and its session is about to end. Dispatch the task again in a few seconds. Task #1 was not dispatched, and nothing was changed on the board.`,
    });
    expect([group.pool.board.list(), group.launched()]).toEqual([board, []]);

    group.mac.endSession(pid!);
    expect((await group.pool.dispatch({ task: 1, slot: "w1" })).ok).toBe(true);
    const started = group.mac.session("atlas.d1.w1").sessionId;
    expect(started === sessionId).toBe(reported);
    expect(group.pool.board.held().get("w1")).toMatchObject({ reported: false, conversation: started });
    expect(group.markOf("w1")).toBeUndefined();
  });

  // task-conversation::REQ-004/AC-04
  it("refuses a second dispatch to the slot while the first starts the worker, starting nothing for it", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    group.pool.board.create({ title: "Ship more" });
    let second: Promise<{ ok: boolean; text: string }> | undefined;
    const open = group.mac.terminal.open.bind(group.mac.terminal);
    group.mac.terminal.open = (launch) => {
      // The first dispatch has removed the mark and is starting the worker.
      second ??= group.pool.dispatch({ task: 2, slot: "w1" });
      return open(launch);
    };

    const first = await group.pool.dispatch({ task: 1, slot: "w1" });

    expect(await second).toEqual({
      ok: false,
      text: 'Another call is at work on the slot "w1": it is starting the slot\'s session. Task #2 was not dispatched, and nothing was changed on the board.',
    });
    expect(first.ok).toBe(true);
    expect(group.launched()).toHaveLength(1);
    expect(group.pool.board.list()).toBe("#1 Ship it\n  status: dispatched\n  slot: w1 (on it)\n\n#2 Ship more\n  status: ready");
    // Once the first has returned, a dispatch to the slot is the board's to judge again.
    expect(await group.pool.dispatch({ task: 2, slot: "w1" })).toEqual({ ok: false, text: "Slot w1 already holds task #1. Nothing was changed." });
  });

  // task-conversation::REQ-004/AC-03; the task-board failure row "Two writers change the board at the same moment".
  it("says that the worker was started and keeps running when the board, changed meanwhile, refuses the dispatch", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    const open = group.mac.terminal.open.bind(group.mac.terminal);
    group.mac.terminal.open = (launch) => {
      // Another writer of the board dispatches the task while the worker is being started.
      group.pool.board.dispatch(1, "w1");
      return open(launch);
    };

    const outcome = await group.pool.dispatch({ task: 1, slot: "w1" });

    const started = group.mac.session("atlas.d1.w1").sessionId!;
    expect(outcome).toEqual({
      ok: false,
      text: `Task #1 has a new conversation: session ${started} in a new window as "atlas.d1.w1". That session keeps running, but the task was not dispatched: Slot w1 already holds task #1. Nothing was changed.`,
    });
    expect(group.launched()).toHaveLength(1);
  });

  // task-conversation::REQ-004/AC-01: a dispatch the board refuses starts nothing.
  it("starts nothing, and keeps the mark, when the board refuses the dispatch", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    // w1 holds #1, as a worker hibernated with its dispatch in force does (session-workspace-idle-stop::US-001/AC-04).
    group.pool.board.dispatch(1, "w1", group.ids.w1);
    group.pool.board.create({ title: "Ship more" });

    const outcome = await group.pool.dispatch({ task: 2, slot: "w1" });

    expect(outcome).toEqual({ ok: false, text: "Slot w1 already holds task #1. Nothing was changed." });
    expect(group.launched()).toEqual([]);
    expect(group.markOf("w1")).not.toBeUndefined();
  });

  // The failure rows "A hibernation mark cannot be read or is not in its form" and "A session is started under the name and folder of a hibernated one".
  it.each([
    { what: "an ended worker whose mark is not in its form", afterHours: 3, live: false, started: 1 },
    { what: "a worker running under the name of a hibernated one", afterHours: 1, live: true, started: 0 },
  ])("dispatches to $what as to any slot, starting $started", async ({ afterHours, live, started }) => {
    const group = await hibernatedGroup([{ name: "w1", worked: true }]);
    if (live) group.mac.addSession({ name: "atlas.d1.w1", cwd: group.directory });
    writeHibernationMark(group.root, { name: "atlas.d1.w1", folder: group.directory, hibernatedAt: HIBERNATED_AT, afterHours });

    const outcome = await group.pool.dispatch({ task: 1, slot: "w1" });

    expect(outcome.ok).toBe(true);
    expect(group.launched()).toHaveLength(started);
    expect(group.pool.board.held().get("w1")).toMatchObject({ reported: false, conversation: group.mac.session("atlas.d1.w1").sessionId });
  });
});

// docs/specs/task-board.md, "A pool tool acts on a slot that holds a task"
describe("open of a hibernated slot that holds a task", () => {
  it("does nothing, and keeps the mark, while another writer has the board, and then takes the task off the slot", { timeout: 12_000 }, async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    group.pool.board.dispatch(1, "w1", group.ids.w1);
    const other = new DatabaseSync(group.pool.board.path);
    other.exec("BEGIN IMMEDIATE");

    const refused = await group.pool.open({ name: "w1" });
    other.close();

    expect(refused.ok).toBe(false);
    expect(refused.text).toContain("was locked by another writer for 5 seconds. Nothing was changed.");
    expect(group.launched()).toEqual([]);
    expect(group.markOf("w1")).not.toBeUndefined();
    expect(group.pool.board.list()).toBe("#1 Ship it\n  status: dispatched\n  slot: w1 (on it)");

    expect((await group.pool.open({ name: "w1" })).ok).toBe(true);
    expect(group.markOf("w1")).toBeUndefined();
    expect(group.pool.board.list()).toBe("#1 Ship it\n  status: ready");
  });
});

// session-workspace-idle-stop::REQ-003/AC-02; the failure rows "A hibernation mark cannot be read or is not in its form" and "A session is started under the name and folder of a hibernated one".
describe("status of a hibernated slot", () => {
  it("states that it is hibernated and when, besides what the look record last saw, and not for a mark out of form or a running worker", async () => {
    const group = await hibernatedGroup([
      { name: "w1", worked: true, hibernated: true },
      { name: "w2", worked: false },
      { name: "w3", worked: true },
    ]);
    writeHibernationMark(group.root, { name: "atlas.d1.w2", folder: group.directory, hibernatedAt: "2026-12-13T11:00:00+08:00", afterHours: 1 });
    const w3 = group.mac.addSession({ name: "atlas.d1.w3", cwd: group.directory });
    writeHibernationMark(group.root, { name: "atlas.d1.w3", folder: group.directory, hibernatedAt: HIBERNATED_AT, afterHours: 1 });

    const outcome = await group.pool.status();

    expect(outcome.text).toBe(
      [
        `w1: gone, hibernated at ${HIBERNATED_AT}, last seen idle at ${SEEN_AT}, session ${group.ids.w1}, whose conversation had work in it; holds no task`,
        `w2: gone, last seen idle at ${SEEN_AT}, session ${group.ids.w2}, whose conversation had no work in it; holds no task`,
        `w3: idle, session ${w3.sessionId}; holds no task`,
      ].join("\n"),
    );
  });
});

// session-workspace-idle-stop::REQ-002/AC-03
describe("restore of a pool with a hibernated slot", () => {
  it("leaves the hibernated slot alone without names, naming it as hibernated, and brings it back when named", async () => {
    const group = await hibernatedGroup([
      { name: "w1", worked: true, hibernated: true },
      { name: "w2", worked: true },
    ]);

    const unnamed = await group.pool.restore({});
    const startedUnnamed = group.launched();
    const named = await group.pool.restore({ names: ["w1"] });

    expect(unnamed.ok).toBe(true);
    expect(unnamed.text.split("\n")).toEqual([
      `w1: not restored. The slot "w1" is hibernated, since ${HIBERNATED_AT}; restore without names leaves it alone. Name it to bring it back; task_dispatch to it starts its session too.`,
      expect.stringMatching(new RegExp(`^w2: restored\\. Session ${group.ids.w2} is idle`)) as unknown,
    ]);
    expect(startedUnnamed.map((argv) => argv[2])).toEqual(["atlas.d1.w2"]);
    expect(named.ok).toBe(true);
    expect(named.text).toMatch(new RegExp(`^w1: restored\\. Session ${group.ids.w1} is idle`));
    expect(group.markAtOpen).toEqual([false, false]);
    expect(group.markOf("w1")).toBeUndefined();
  });

  // task-conversation::US-003/AC-01
  it("does so for a hibernated slot that holds a task, with the task's conversation", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    group.mac.appendTurnRecord(OTHER_SESSION, modelTurn(OTHER_SESSION));
    group.pool.board.dispatch(1, "w1", OTHER_SESSION);

    const unnamed = await group.pool.restore({});

    expect(unnamed).toEqual({ ok: true, text: `w1: not restored. The slot "w1" is hibernated, since ${HIBERNATED_AT}; restore without names leaves it alone. Name it to bring it back; task_dispatch to it starts its session too.` });
    expect([group.launched(), group.markOf("w1") === undefined]).toEqual([[], false]);

    const named = await group.pool.restore({ names: ["w1"] });

    expect(named.text).toMatch(new RegExp(`^w1: restored\\. Session ${OTHER_SESSION}, the conversation of task #1, is idle in a new window as "atlas\\.d1\\.w1"\\. `));
    expect(group.markOf("w1")).toBeUndefined();
  });

  // The failure row "The app or the plugin's server cannot remove a session's hibernation mark before it starts the session" (the server's part).
  it("ends no session of a slot that has left its task's conversation while the slot's mark cannot be removed", async () => {
    const group = await hibernatedGroup([{ name: "w1", worked: true, hibernated: true }]);
    group.pool.board.dispatch(1, "w1", group.ids.w1);
    // The owner has started a session under the name of the hibernated one.
    const live = group.mac.addSession({ name: "atlas.d1.w1", cwd: group.directory });
    const folder = join(group.root, "hibernated");
    chmodSync(folder, 0o555);
    try {
      const outcome = await group.pool.restore({ names: ["w1"] });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(/^w1: not restored\. The hibernation mark of "w1" could not be removed, so nothing was ended: /);
      expect(group.mac.terminated).toEqual([]);
    } finally {
      chmodSync(folder, 0o755);
    }

    expect((await group.pool.restore({ names: ["w1"] })).ok).toBe(true);
    expect([group.mac.terminated, group.markOf("w1"), group.mac.session("atlas.d1.w1").sessionId]).toEqual([[live.pid], undefined, group.ids.w1]);
  });
});

// session-workspace-idle-stop::US-004/AC-03
describe("the server's instructions", () => {
  it("tell a dispatcher session the app started to restore a hibernated worker before sending it any message but a dispatch's text", async () => {
    const app = (await connect({ dispatcher: true, app: "atlas.d1" })).instructions;
    const terminal = (await connect({ dispatcher: true })).instructions;

    expect(app).toContain("task_dispatch to a hibernated worker starts its session. Before you send a hibernated worker any other message than a dispatch's text, bring it back with restore naming its slot.");
    expect(terminal).not.toMatch(/hibernat/);
  });
});

// session-workspace-idle-stop::REQ-003/AC-01
describe("the pool monitor of a dispatcher session the app started", () => {
  const W1 = "0b6f4c1e-3d2a-4f5b-9c8d-7e6f5a4b3c21";
  const GONE = "- wa: gone. No live session in the pool directory answers to this name any more.";

  it.each([
    { what: "with a mark, also once the mark is removed to bring it back", marked: true, reported: false },
    { what: "without a mark", marked: false, reported: true },
  ])("reports a worker that was live and has ended $what: $reported", async ({ marked, reported }) => {
    const pool = await dispatcher(["wa"], { app: "atlas.d1" });
    await (await pool.worker(W1)).loads();
    pool.mod.listing.text = JSON.stringify([pool.entry(501, "atlas.d1.wa", W1, "idle")]);
    await pool.looks();
    pool.mod.listing.text = "[]";
    if (marked) writeHibernationMark(pool.stateDirectory, { name: "atlas.d1.wa", folder: pool.real, hibernatedAt: HIBERNATED_AT, afterHours: 1 });
    await pool.looks(2);
    removeHibernationMark(pool.stateDirectory, pool.real, "atlas.d1.wa");
    await pool.looks(2);

    expect(pool.mod.prompts.filter((prompt) => prompt.includes(GONE))).toHaveLength(reported ? 1 : 0);
    expect(pool.mod.prompts.filter((prompt) => prompt.includes("- wa: "))).toHaveLength(reported ? 1 : 0);
  });

  it("does not report a worker that a dispatch brings back before any look found it hibernated", async () => {
    const pool = await dispatcher(["wa"], { app: "atlas.d1" });
    await (await pool.worker(W1)).loads();
    pool.mod.listing.text = JSON.stringify([pool.entry(501, "atlas.d1.wa", W1, "idle")]);
    await pool.looks();
    // Between two looks the keeper marks and ends the worker, and a dispatch starts bringing it back.
    pool.mod.listing.text = "[]";
    writeHibernationMark(pool.stateDirectory, { name: "atlas.d1.wa", folder: pool.real, hibernatedAt: HIBERNATED_AT, afterHours: 1 });
    const dispatch = await pool.mod.startsCall("mcp__plugin_cc-session-pool_pool__task_dispatch", undefined, { task: 1, slot: "wa" });
    removeHibernationMark(pool.stateDirectory, pool.real, "atlas.d1.wa");
    await pool.looks(2);
    pool.mod.listing.text = JSON.stringify([pool.entry(601, "atlas.d1.wa", W1, "busy")]);
    await dispatch.returns();
    // claude-session-pool-monitor::REQ-004/AC-03: its entry is written anew once the dispatch has returned.
    expect(pool.lookRecord()).toMatchObject({ slots: [{ name: "wa", sessionId: W1, state: "busy", seenAt: new Date(pool.mod.time.now).toISOString() }] });
    await pool.looks(2);

    expect(pool.mod.prompts.filter((prompt) => prompt.includes("- wa: "))).toEqual([]);
  });

  // claude-session-pool-monitor::US-001/AC-03
  it("leaves a hibernated slot out of the line of the first look, and keeps one whose mark is not in its form", async () => {
    const pool = await dispatcher(["wa", "wb", "wc"], { app: "atlas.d1" });
    writeHibernationMark(pool.stateDirectory, { name: "atlas.d1.wa", folder: pool.real, hibernatedAt: HIBERNATED_AT, afterHours: 1 });
    writeHibernationMark(pool.stateDirectory, { name: "atlas.d1.wb", folder: pool.real, hibernatedAt: HIBERNATED_AT, afterHours: 3 });
    pool.mod.listing.text = "[]";

    await pool.looks(3);

    expect(pool.mod.prompts).toHaveLength(1);
    expect(pool.mod.prompts[0]).toContain("- No live session in the pool directory answers to these slots of the roster: wb, wc.\n");
  });
});
