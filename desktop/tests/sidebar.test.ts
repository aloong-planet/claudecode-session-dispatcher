import { describe, expect, test } from "vitest";
import type { Session } from "../src/backend.ts";
import { sidebarProjects, selectionOf, sessionKey, shownState, workspaceCounts } from "../src/sidebar.ts";

function session(fields: Pick<Session, "id" | "project" | "projectKey" | "name" | "created"> & Partial<Session>): Session {
  return { kind: "dispatcher", dispatcherId: null, folder: fields.projectKey, state: "idle", board: null, task: null, title: "notes", turnEndedAt: null, offline: null, hibernated: null, ...fields };
}

/** A worker of the dispatcher `dispatcherId`, as the snapshot lists it after that dispatcher. */
function worker(fields: Pick<Session, "id" | "project" | "projectKey" | "name" | "dispatcherId"> & Partial<Session>): Session {
  return session({ kind: "worker", created: 900, ...fields });
}

describe("the sidebar", () => {
  // session-workspace::US-002/AC-01, session-workspace::REQ-001/AC-01
  test("groups dispatchers under their project in the snapshot's order, projects in the order of the snapshot's projects", () => {
    // The order the app first started or found them, which neither their start times nor their tmux ids give: an
    // offline dispatcher has neither, and one started again keeps its place.
    const sessions = [
      session({ id: "$9", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 900 }),
      session({ id: "$3", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 300, folder: "/wt/atlas/search-fix" }),
      session({ id: "offline:harbor-lead", project: "harbor", projectKey: "/work/harbor", name: "lead", created: 0, offline: { code: "restorable" } }),
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
    ];

    const projects = (order: string[]) =>
      sidebarProjects(sessions, order).map((project) => [project.name, project.dispatchers.map((d) => d.session.name)]);

    expect(projects(["/work/harbor", "/work/atlas"])).toEqual([
      ["harbor", ["dispatcher", "lead"]],
      ["atlas", ["dispatcher-qa", "dispatcher"]],
    ]);
    expect(projects(["/work/atlas", "/work/harbor"])).toEqual([
      ["atlas", ["dispatcher-qa", "dispatcher"]],
      ["harbor", ["dispatcher", "lead"]],
    ]);
  });

  // session-workspace::US-002/AC-01
  test("lists a project that began with a standalone session where the snapshot's projects have it, before a project whose dispatcher started later", () => {
    // As the snapshot lists them: the dispatchers, then the standalone sessions.
    const sessions = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
      session({ id: "$3", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 300 }),
      session({ id: "$2", project: "notes", projectKey: "/work/notes", name: "session", created: 200, kind: "standalone" }),
    ];

    const names = (order: string[]) => sidebarProjects(sessions, order).map((project) => project.name);

    expect(names(["/work/atlas", "/work/notes", "/work/harbor"])).toEqual(["atlas", "notes", "harbor"]);
    // A project the order does not name follows those it names, in the order of its first session.
    expect(names(["/work/notes"])).toEqual(["notes", "atlas", "harbor"]);
  });

  // session-workspace::US-006/AC-06
  test("lists a project's standalone sessions after its dispatchers, and a project that has only standalone sessions", () => {
    const atlas = { project: "atlas", projectKey: "/work/atlas" };
    const notes = { project: "notes", projectKey: "/work/notes" };
    // As the snapshot lists them: the dispatchers with their workers, then the standalone sessions.
    const sessions = [
      session({ id: "$1", ...atlas, name: "dispatcher", created: 100 }),
      worker({ id: "$5", ...atlas, name: "worker-01", dispatcherId: "$1" }),
      session({ id: "$3", ...atlas, name: "dispatcher-qa", created: 300 }),
      session({ id: "$4", ...notes, name: "session", created: 50, kind: "standalone" }),
      session({ id: "$2", ...atlas, name: "session", created: 200, kind: "standalone" }),
      session({ id: "offline:atlas-scratch", ...atlas, name: "scratch", created: 0, kind: "standalone", offline: { code: "restorable" } }),
    ];

    const projects = sidebarProjects(sessions, ["/work/atlas", "/work/notes"]).map((project) => [
      project.name,
      project.dispatchers.map((d) => [d.session.id, d.workers.map((w) => w.id)]),
      project.sessions.map((each) => each.id),
    ]);

    expect(projects).toEqual([
      ["atlas", [["$1", ["$5"]], ["$3", []]], ["$2", "offline:atlas-scratch"]],
      ["notes", [], ["$4"]],
    ]);
  });

  // session-workspace::US-002/AC-05 through session-workspace::US-006/AC-06
  test("knows a standalone session by its project and name whatever its id, and apart from a worker of that name", () => {
    const atlas = { project: "atlas", projectKey: "/work/atlas" };
    const running = [
      session({ id: "$1", ...atlas, name: "dispatcher", created: 100 }),
      worker({ id: "$5", ...atlas, name: "session", dispatcherId: "$1" }),
      session({ id: "$2", ...atlas, name: "session", created: 200, kind: "standalone" }),
    ];
    const ended = [running[0]!, running[1]!, session({ id: "offline\u001f/work/atlas\u001fsession", ...atlas, name: "session", created: 0, kind: "standalone", state: null, offline: { code: "restorable" } })];
    const keys = (sessions: Session[]) => sessions.map((each) => sessionKey(each, sessions));

    expect(keys(ended)).toEqual(keys(running));
    expect(keys(running)[2]).toBe("standalone\u001f/work/atlas\u001f\u001fsession");
    expect(new Set(keys(running)).size).toBe(3);
  });

  // session-workspace::US-002/AC-01, session-workspace::REQ-002/AC-01
  test("puts each worker under the dispatcher that owns it, same-named workers of two dispatchers apart, in roster order", () => {
    const sessions = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
      worker({ id: "$6", project: "atlas", projectKey: "/work/atlas", name: "worker-02", dispatcherId: "$1" }),
      worker({ id: "$5", project: "atlas", projectKey: "/work/atlas", name: "worker-01", dispatcherId: "$1" }),
      session({ id: "$3", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 300 }),
      worker({ id: "$7", project: "atlas", projectKey: "/work/atlas", name: "worker-01", dispatcherId: "$3" }),
    ];

    const dispatchers = sidebarProjects(sessions, ["/work/atlas"])[0]?.dispatchers.map((d) => [d.session.id, d.workers.map((w) => w.id)]);

    expect(dispatchers).toEqual([
      ["$1", ["$6", "$5"]],
      ["$3", ["$7"]],
    ]);
  });

  // session-workspace::US-002/AC-02
  test.each([
    { case: "unlisted 14 s after its creation", state: null, now: 1014, shown: "starting" },
    { case: "unlisted 15 s after its creation", state: null, now: 1015, shown: "waiting" },
    { case: "listed idle as it is created", state: "idle", now: 1000, shown: "idle" },
  ] as const)("shows a session $case as $shown", ({ state, now, shown }) => {
    const created = session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 1000, state });

    expect(shownState(created, now)).toBe(shown);
  });

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02
  test("counts the workspace's online sessions and those waiting for the owner, unlisted ones among them and offline ones not, starting ones online but not waiting", () => {
    const sessions = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 1, state: "idle" }),
      session({ id: "$2", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 2, state: "waiting" }),
      session({ id: "$3", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 3, state: "busy" }),
      // Claude Code has not listed it since long ago.
      session({ id: "$4", project: "harbor", projectKey: "/work/harbor", name: "dispatcher-2", created: 4, state: null }),
      // Created 5 s ago and not listed yet: starting.
      session({ id: "$8", project: "harbor", projectKey: "/work/harbor", name: "dispatcher-3", created: 1000, state: null }),
      worker({ id: "$5", project: "atlas", projectKey: "/work/atlas", name: "worker-01", dispatcherId: "$1", state: "waiting" }),
      worker({ id: "$6", project: "atlas", projectKey: "/work/atlas", name: "worker-02", dispatcherId: "$1", state: "busy" }),
      // Offline, with no state, which would otherwise count as waiting.
      worker({ id: "$1/worker-03", project: "atlas", projectKey: "/work/atlas", name: "worker-03", dispatcherId: "$1", state: null, offline: { code: "restorable" } }),
      session({ id: "offline:harbor-lead", project: "harbor", projectKey: "/work/harbor", name: "lead", created: 0, state: null, offline: { code: "noConversation" } }),
    ];

    expect(workspaceCounts(sessions, 1005)).toEqual({ online: 7, waiting: 3 });
  });

  // session-workspace::US-002/AC-05
  test("knows a dispatcher by its project and name and a worker by its dispatcher and slot, whatever their ids", () => {
    const atlas = { project: "atlas", projectKey: "/work/atlas" };
    const harbor = { project: "harbor", projectKey: "/work/harbor" };
    const ended = { created: 0, state: null, offline: { code: "restorable" } } as const;
    // Running, a session has its tmux session's id; offline, one that names its project, dispatcher and slot. Each of
    // atlas's two dispatchers has a worker-01, and harbor's dispatcher has atlas's first dispatcher's name.
    const running = [
      session({ id: "$8", ...atlas, name: "dispatcher", created: 800 }),
      worker({ id: "$9", ...atlas, name: "worker-01", dispatcherId: "$8" }),
      session({ id: "$3", ...atlas, name: "dispatcher-qa", created: 300 }),
      worker({ id: "$7", ...atlas, name: "worker-01", dispatcherId: "$3" }),
      session({ id: "$2", ...harbor, name: "dispatcher", created: 200 }),
    ];
    const offlineAtlas = "offline\u001f/work/atlas\u001fdispatcher";
    const offline = [
      session({ id: offlineAtlas, ...atlas, name: "dispatcher", ...ended }),
      worker({ id: `${offlineAtlas}\u001fworker-01`, ...atlas, name: "worker-01", dispatcherId: offlineAtlas, ...ended }),
      running[2]!,
      worker({ id: "offline\u001f/work/atlas\u001fdispatcher-qa\u001fworker-01", ...atlas, name: "worker-01", dispatcherId: "$3", ...ended }),
      running[4]!,
    ];
    const keys = (sessions: Session[]) => sessions.map((each) => sessionKey(each, sessions));

    expect(keys(offline)).toEqual(keys(running));
    expect(new Set(keys(running)).size).toBe(5);
  });
});

describe("the selected session", () => {
  // A worker listed first, then two dispatchers; the worker's dispatcher came back with a new id.
  const sessions = [
    worker({ id: "$7", project: "atlas", projectKey: "/work/atlas", name: "worker-01", dispatcherId: "$4" }),
    session({ id: "$4", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
    session({ id: "$5", project: "harbor", projectKey: "/work/harbor", name: "lead", created: 200 }),
  ];
  const workerKey = ["worker", "/work/atlas", "dispatcher", "worker-01"].join("\u001f");

  // session-workspace::US-002/AC-05, session-workspace::US-002/AC-01
  test.each([
    ["the selected one, by its id", "$5", workerKey, "$5", false, "dispatcher\u001f/work/harbor\u001f\u001flead"],
    ["the one shown before, by what it is known by, when the selected id is gone", "offline:atlas-worker-01", workerKey, "$7", true, workerKey],
    ["the sidebar's first dispatcher when none is selected", null, undefined, "$4", false, "dispatcher\u001f/work/atlas\u001f\u001fdispatcher"],
    ["the sidebar's first dispatcher when neither id nor key is found", "$9", "dispatcher\u001f/gone\u001f\u001fx", "$4", false, "dispatcher\u001f/work/atlas\u001f\u001fdispatcher"],
  ])("is %s", (_, selected, shownKey, id, followed, key) => {
    const selection = selectionOf(sessions, ["/work/atlas", "/work/harbor"], selected, shownKey);
    expect(selection.active?.id).toBe(id);
    expect(selection.followed !== undefined).toBe(followed);
    expect(selection.activeKey).toBe(key);
  });

  // session-workspace::US-006/AC-06
  test("is the first standalone session when none is selected and the workspace has no dispatcher, and the first dispatcher when it has one", () => {
    const standalone = [
      session({ id: "$2", project: "notes", projectKey: "/work/notes", name: "session", created: 200, kind: "standalone" }),
      session({ id: "$3", project: "atlas", projectKey: "/work/atlas", name: "session", created: 300, kind: "standalone" }),
    ];

    const order = ["/work/notes", "/work/atlas"];
    expect(selectionOf(standalone, order, null, undefined).active?.id).toBe("$2");
    // The snapshot lists the dispatchers first; here one follows, to tell the fallback from the first session.
    expect(selectionOf([...standalone, sessions[1]!], order, null, undefined).active?.id).toBe("$4");
  });

  // session-workspace::US-002/AC-01, session-workspace-creation::US-001/AC-05
  test("is the first dispatcher or standalone session of the sidebar, whose projects are in the snapshot's order of projects, not the snapshot's first", () => {
    const listed = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
      session({ id: "$3", project: "notes", projectKey: "/work/notes", name: "dispatcher", created: 300 }),
      session({ id: "$5", project: "atlas", projectKey: "/work/atlas", name: "session", created: 500, kind: "standalone" }),
      session({ id: "$2", project: "notes", projectKey: "/work/notes", name: "session", created: 200, kind: "standalone" }),
    ];
    const order = ["/work/notes", "/work/atlas"];

    expect(selectionOf(listed, order, null, undefined).active?.id).toBe("$3");
    expect(selectionOf([listed[2]!, listed[3]!], order, null, undefined).active?.id).toBe("$2");
  });

  test("is none in an empty workspace", () => {
    expect(selectionOf([], [], "$1", undefined)).toEqual({ active: null, activeKey: undefined, followed: undefined });
  });
});
