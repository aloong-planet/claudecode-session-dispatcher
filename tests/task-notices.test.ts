import { describe, expect, it } from "vitest";
import { markReported, newNotices, scanNotices, taskReportText } from "../plugin/hooks/task-notices.ts";

const directory = "/board/pool.notices";
const first = "000000000001";
const second = "000000000002";
const sessionId = "12345678-9abc-def0-1234-56789abcdef0";
function notice(fields = {}) {
  return JSON.stringify({ version: 1, task: 2, title: "Check build", slot: "slot-1", sessionId,
    outcome: "succeeded", summary: "Built\r\nand\nchecked", reportedAt: "2026-12-08T10:00:00.000Z", ...fields });
}

function fixture() {
  const files = new Map<string, string>();
  const faults = new Set<string>();
  const path = (name: string) => `${directory}/${name}.json`;
  const $ = { fs: {
    list(dir: string) {
      if (faults.has(dir)) return Promise.reject(new Error("cannot list"));
      return Promise.resolve([...files.keys()].filter(key => key.startsWith(dir + "/")).map(key => ({ name: key.slice(dir.length + 1) })));
    },
    read(key: string) {
      const text = files.get(key);
      if (text === undefined || faults.has(key)) return Promise.reject(new Error("cannot read"));
      return Promise.resolve(text);
    },
    write(key: string, text: string) {
      if (faults.has("writes")) return Promise.reject(new Error("cannot write"));
      files.set(key, text);
      return Promise.resolve();
    },
  } };
  const state = newNotices();
  return { $, files, faults, path, state, scan: (now: number) => scanNotices($, state, directory, now) };
}

describe("task notices", () => {
  it("batches from first discovery and prints both outcomes in report time order", async () => {
    const { files, path, scan } = fixture();
    files.set(path(first), notice());
    await scan(1000);
    files.set(path(second), notice({ task: 1, title: "Package", slot: "slot-2", sessionId: null,
      outcome: "failed", summary: "Missing file", reportedAt: "2026-12-08T09:00:00Z" }));
    const { pending, notices, dueAt } = await scan(32000);
    expect(dueAt).toBe(31000);
    expect(notices).toEqual(expect.arrayContaining([expect.objectContaining({ slot: "slot-1", sessionId, reportedAt: "2026-12-08T10:00:00.000Z" }), expect.objectContaining({ slot: "slot-2", sessionId: null })]));
    expect(pending.map(n => n.task)).toEqual([1, 2]);
    expect(taskReportText(pending)).toBe([
      "Report of the task board, written by the cc-session-pool plugin. It is not a message from the user. Task reports received:",
      "- #1 Package: slot-2 reported it failed: Missing file",
      "- #2 Check build: slot-1 reported it done: Built and checked",
      "Each of these is reported once. Accept, send back or settle the tasks with the task tools.",
    ].join("\n"));
  });

  it("forgets a vanished notice's discovery time even when it reappears", async () => {
    const { files, path, scan } = fixture();
    files.set(path(first), notice());
    await scan(0);
    files.set(path(second), notice());
    await scan(5000);
    files.delete(path(first));
    expect((await scan(8000)).dueAt).toBe(35000);
    files.set(path(first), notice());
    files.delete(path(second));
    expect((await scan(12000)).dueAt).toBe(42000);
  });

  it("persists accepted IDs across reloads and drops only IDs whose files disappeared", async () => {
    const { $, files, state, faults, path, scan } = fixture();
    files.set(path(first), notice());
    files.set(path(second), notice());
    faults.add("writes");
    const batch = await scan(0);
    expect(batch.pending).toHaveLength(2);
    faults.delete("writes");
    await markReported($, state, directory, batch.pending);
    faults.add("writes");
    const reloaded = await scanNotices($, newNotices(), directory, 1000);
    expect(reloaded.notices).toHaveLength(2);
    expect(reloaded.pending).toEqual([]);
    expect(reloaded.dueAt).toBeUndefined();
    files.delete(path(first));
    faults.delete("writes");
    await scan(2000);
    files.set(path(first), notice());
    const restarted = await scanNotices($, newNotices(), directory, 3000);
    expect(restarted.pending.map(n => n.dispatch)).toEqual([first]);
  });

  it.each([
    "{", "null", notice({ version: "1" }), notice({ task: 0 }), notice({ task: 0.5 }),
    notice({ title: "  " }), notice({ slot: "bad/slot" }), notice({ sessionId: undefined }),
    notice({ sessionId: "bad" }), notice({ outcome: "done" }), notice({ summary: "" }),
    notice({ summary: "a".repeat(2001) }), notice({ reportedAt: "2026-02-30T00:00:00Z" }),
    notice({ reportedAt: "2026-01-01T00:00:00-05:00" }), notice({ summary: "\ud800" }),
  ].map((contents, index) => ({ contents, index })))("skips malformed notice $index while reporting its valid sibling", async ({ contents }) => {
    const { files, path, scan } = fixture();
    files.set(path(first), contents);
    files.set(path(second), notice());
    files.set(path("foreign"), notice());
    const batch = await scan(0);
    expect(batch.notices.map(n => n.dispatch)).toEqual([second]);
    expect(batch.pending.map(n => n.dispatch)).toEqual([second]);
  });

  it.each(["{", JSON.stringify({ version: 2, dispatches: [first] }), JSON.stringify({ version: 1, dispatches: [first, "bad"] })])("treats a malformed ledger as empty (%s)", async contents => {
    const { files, path, scan } = fixture();
    files.set(path(first), notice());
    files.set(path("reported"), contents);
    expect((await scan(0)).pending.map(n => n.dispatch)).toEqual([first]);
  });

  it.each(["directory", second, "reported"])("withholds the entire batch while %s is unreadable", async target => {
    const { files, path, faults, scan } = fixture();
    files.set(path(first), notice());
    files.set(path(second), notice());
    files.set(path("reported"), JSON.stringify({ version: 1, dispatches: [second] }));
    await scan(0);
    faults.add(target === "directory" ? directory : path(target));
    expect(await scan(4000)).toEqual({ notices: [], pending: [], dueAt: undefined });
    faults.clear();
    expect((await scan(6000)).dueAt).toBe(30000);
  });

  it("retries recording an accepted batch after a write failure without reporting it again", async () => {
    const { $, state, files, path, faults, scan } = fixture();
    files.set(path(first), notice());
    const batch = await scan(100);
    faults.add("writes");
    await expect(markReported($, state, directory, batch.pending)).rejects.toThrow("cannot write");
    faults.clear();
    expect((await scan(40000)).pending).toEqual([]);
    expect((await scanNotices($, newNotices(), directory, 45000)).pending).toEqual([]);
  });
});
