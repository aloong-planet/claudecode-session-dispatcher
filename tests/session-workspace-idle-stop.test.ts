/**
 * Session hibernation (docs/specs/session-workspace-idle-stop.md): the hibernation settings file and marks, and the
 * keeper's looks. The keeper is given a stand-in for the app's tmux server, Claude Code's session listing, transcripts,
 * processes and the clock; the settings file, the marks, rosters and boards are real files in a temporary directory.
 *
 * Not covered here: the keeper's process (`src/keeper-command.ts`), which runs the looks every 60 seconds against the
 * real programs; it was run by hand against a scratch tmux server (see the delivery note of ticket 01). Nor the moment
 * between the keeper's last check and the end of a session, in which input the owner types is lost: the spec accepts it.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { boardPath } from "../src/board.ts";
import {
  hibernationMarkPath,
  hibernationSettingsPath,
  readHibernationMark,
  readHibernationSettings,
  removeHibernationMark,
  writeHibernationMark,
  writeHibernationSettings,
} from "../src/hibernation.ts";
import { Keeper, type TmuxClientRow, type TmuxSessionRow } from "../src/keeper.ts";
import type { SessionEntry } from "../src/ports.ts";
import { RosterStore } from "../src/roster.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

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

  // session-workspace-idle-stop::US-003/AC-03
  it.each([
    { what: "is not JSON", text: "{", reason: "not json" },
    { what: "is a list", text: "[1]", reason: "not an object" },
    { what: "is null", text: "null", reason: "not an object" },
    { what: "has version 2", text: '{"version":2,"hibernateAfterHours":2}', reason: "version" },
    { what: "has no version, nor a timeout", text: "{}", reason: "version" },
    { what: "has no timeout", text: '{"version":1}', reason: "hours" },
    { what: "has 3 hours", text: '{"version":1,"hibernateAfterHours":3}', reason: "hours" },
    { what: "has the timeout as a text", text: '{"version":1,"hibernateAfterHours":"2"}', reason: "hours" },
  ])("cannot be used, and gives 1 hour, when it $what", ({ text, reason }) => {
    const path = hibernationSettingsPath(temporaryDirectory());
    writeFileSync(path, text);

    expect(readHibernationSettings(path)).toEqual({ hours: 1, problem: { reason } });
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

  it("keeps other fields out of what it reads", () => {
    const path = hibernationSettingsPath(temporaryDirectory());
    writeFileSync(path, '{"version":1,"hibernateAfterHours":4,"other":true}');

    expect(readHibernationSettings(path)).toEqual({ hours: 4 });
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

  // The failure row "A hibernation mark cannot be read or is not in its form".
  it.each([
    { what: "is not JSON", content: "{" },
    { what: "is a list", content: [] },
    { what: "has version 2", content: { ...mark, version: 2 } },
    { what: "names another session", content: { version: 1, ...mark, name: "atlas.d1.worker-02" } },
    { what: "names another folder", content: { version: 1, ...mark, folder: "/Users/someone/other" } },
    { what: "has a timeout that is not allowed", content: { version: 1, ...mark, afterHours: 3 } },
    { what: "has a time that is not in UTC", content: { version: 1, ...mark, hibernatedAt: "2026-12-13T11:00:00+08:00" } },
    { what: "has no time", content: { version: 1, ...mark, hibernatedAt: undefined } },
  ])("cannot be used when it $what", ({ content }) => {
    const root = temporaryDirectory();
    const path = hibernationMarkPath(root, mark.folder, mark.name);
    mkdirSync(join(root, "hibernated"));
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));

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
  /** The time of the last prompt or response by session ID; an Error is a transcript whose content and modification time cannot be read. */
  exchanges = new Map<string, number | Error>();
  /** Runs after each listing, as a session changing state between two listings would. */
  afterListing: (() => void) | undefined;
  events: string[] = [];
  logged: string[] = [];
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
        kill: (id) => {
          const row = this.tmux.find((candidate) => candidate.id === id);
          this.events.push(`kill ${id} (process alive: ${row?.panePid !== undefined && this.alive.has(row.panePid)})`);
          this.tmux = this.tmux.filter((candidate) => candidate.id !== id);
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
        lastExchangeAt: (sessionId) => {
          const found = this.exchanges.get(sessionId);
          if (found instanceof Error) throw found;
          return found;
        },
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
      canonical: (path) => realpathSync(path),
      log: (line) => this.logged.push(line),
    });
  }

  /**
   * A session of the given kind in the app's tmux server, created `createdAgo` before now, listed as `status` unless that
   * is "unlisted", its last prompt or response `exchangeAgo` before now; without `exchangeAgo` it has no transcript.
   */
  add(
    session: { dispatcher: string } | { standalone: string } | { worker: string; of: string },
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
    this.tmux.push({ id, created: this.now - createdAgo, panePid: pid, ...options });
    this.alive.add(pid);
    if (status !== "unlisted") this.listing.push({ kind: "interactive", cwd: this.folder, pid, name: "x", sessionId, status });
    if (exchangeAgo !== undefined) this.exchanges.set(sessionId, this.now - exchangeAgo);
    return { id, pid, sessionId };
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

  setTimeout(hours: number | null): void {
    writeHibernationSettings(hibernationSettingsPath(this.root), hours);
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

  // session-workspace-idle-stop::US-001/AC-02
  it("hibernates a dispatcher started through a symbolic link only once no worker of its pool runs", async () => {
    const world = new World();
    const dispatcher = world.add({ dispatcher: "d1" }, { exchangeAgo: 2 * HOUR });
    const worker = world.add({ worker: "w1", of: "d1" }, { exchangeAgo: 2 * HOUR, status: "busy" });
    // A busy worker of another dispatcher of the same folder does not keep d1 running.
    world.add({ worker: "w1", of: "d2" }, { exchangeAgo: 2 * HOUR, status: "busy" });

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

    expect(world.running()).not.toContain(worker.id);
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
