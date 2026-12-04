import { describe, expect, test } from "vitest";
import type { Session } from "../src/backend.ts";
import { rosterProjects, workspaceCounts } from "../src/roster.ts";

function session(fields: Pick<Session, "id" | "project" | "projectKey" | "name" | "created"> & Partial<Session>): Session {
  return { folder: fields.projectKey, state: "idle", title: "notes", ...fields };
}

describe("the roster", () => {
  // session-workspace::US-002/AC-01, session-workspace::REQ-001/AC-01
  test("groups dispatchers under their project, projects and dispatchers in the order they started", () => {
    const sessions = [
      session({ id: "$2", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 200 }),
      session({ id: "$3", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 300, folder: "/wt/atlas/search-fix" }),
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 100 }),
    ];

    const projects = rosterProjects(sessions).map((project) => [project.name, project.dispatchers.map((d) => d.name)]);

    expect(projects).toEqual([
      ["atlas", ["dispatcher", "dispatcher-qa"]],
      ["harbor", ["dispatcher"]],
    ]);
  });

  test("orders dispatchers started in the same second by tmux's creation order", () => {
    const sessions = [
      session({ id: "$10", project: "atlas", projectKey: "/work/atlas", name: "later", created: 500 }),
      session({ id: "$9", project: "atlas", projectKey: "/work/atlas", name: "earlier", created: 500 }),
    ];

    expect(rosterProjects(sessions)[0]?.dispatchers.map((d) => d.name)).toEqual(["earlier", "later"]);
  });

  // session-workspace::US-002/AC-01, session-workspace::US-002/AC-02
  test("counts the workspace's online sessions and those waiting for the owner, unlisted ones among them", () => {
    const sessions = [
      session({ id: "$1", project: "atlas", projectKey: "/work/atlas", name: "dispatcher", created: 1, state: "idle" }),
      session({ id: "$2", project: "atlas", projectKey: "/work/atlas", name: "dispatcher-qa", created: 2, state: "waiting" }),
      session({ id: "$3", project: "harbor", projectKey: "/work/harbor", name: "dispatcher", created: 3, state: "busy" }),
      // Claude Code does not list it yet.
      session({ id: "$4", project: "harbor", projectKey: "/work/harbor", name: "dispatcher-2", created: 4, state: null }),
    ];

    expect(workspaceCounts(sessions)).toEqual({ online: 4, waiting: 2 });
  });
});
