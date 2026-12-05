import { describe, expect, test } from "vitest";
import type { Session } from "../src/backend.ts";
import { rosterProjects, workspaceCounts } from "../src/roster.ts";

function session(fields: Pick<Session, "id" | "project" | "projectKey" | "name" | "created"> & Partial<Session>): Session {
  return { kind: "dispatcher", dispatcherId: null, folder: fields.projectKey, state: "idle", title: "notes", offline: null, ...fields };
}

/** A worker of the dispatcher `dispatcherId`, as the snapshot lists it after that dispatcher. */
function worker(fields: Pick<Session, "id" | "project" | "projectKey" | "name" | "dispatcherId"> & Partial<Session>): Session {
  return session({ kind: "worker", created: 900, ...fields });
}

describe("the roster", () => {
  // session-workspace::US-002/AC-01, session-workspace::REQ-001/AC-01
  test("groups dispatchers under their project in the snapshot's order, projects in the order of their first dispatcher", () => {
    // The order the app first started or found them, which neither their start times nor their tmux ids give: an
    // offline dispatcher has neither, and one started again keeps its place.
    const sessions = [
      session({ id: "$9", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 900 }),
      session({ id: "$3", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 300, folder: "/wt/atlas/search-fix" }),
      session({ id: "offline:harbor-lead", project: "harbor", projectKey: "/work/harbor", name: "lead", created: 0, offline: { code: "restorable" } }),
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
    ];

    const projects = rosterProjects(sessions).map((project) => [project.name, project.dispatchers.map((d) => d.session.name)]);

    expect(projects).toEqual([
      ["harbor", ["dispatcher", "lead"]],
      ["atlas", ["dispatcher-qa", "dispatcher"]],
    ]);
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

    const dispatchers = rosterProjects(sessions)[0]?.dispatchers.map((d) => [d.session.id, d.workers.map((w) => w.id)]);

    expect(dispatchers).toEqual([
      ["$1", ["$6", "$5"]],
      ["$3", ["$7"]],
    ]);
  });

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02
  test("counts the workspace's online sessions and those waiting for the owner, unlisted ones among them and offline ones not", () => {
    const sessions = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 1, state: "idle" }),
      session({ id: "$2", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 2, state: "waiting" }),
      session({ id: "$3", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 3, state: "busy" }),
      // Claude Code does not list it yet.
      session({ id: "$4", project: "harbor", projectKey: "/work/harbor", name: "dispatcher-2", created: 4, state: null }),
      worker({ id: "$5", project: "atlas", projectKey: "/work/atlas", name: "worker-01", dispatcherId: "$1", state: "waiting" }),
      worker({ id: "$6", project: "atlas", projectKey: "/work/atlas", name: "worker-02", dispatcherId: "$1", state: "busy" }),
      // Offline, with no state, which would otherwise count as waiting.
      worker({ id: "$1/worker-03", project: "atlas", projectKey: "/work/atlas", name: "worker-03", dispatcherId: "$1", state: null, offline: { code: "restorable" } }),
      session({ id: "offline:harbor-lead", project: "harbor", projectKey: "/work/harbor", name: "lead", created: 0, state: null, offline: { code: "noConversation" } }),
    ];

    expect(workspaceCounts(sessions)).toEqual({ online: 6, waiting: 3 });
  });
});
