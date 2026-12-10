import { describe, expect, test } from "vitest";
import type { OfflineReason, RestoreScope, Session } from "../src/backend.ts";
import { covers, noRestores, restoreLabel, restoreShown, viewScope, type Restores } from "../src/restoring.ts";

const restorable: OfflineReason = { code: "restorable" };

function session(id: string, fields: Partial<Session> & Pick<Session, "kind" | "projectKey" | "name">): Session {
  return {
    id,
    dispatcherId: null,
    project: fields.projectKey.split("/").pop()!,
    folder: fields.projectKey,
    created: 0,
    state: null,
    title: fields.name,
    offline: restorable,
    ...fields,
  };
}

const atlas = "/work/atlas";
const harbor = "/work/harbor";
// atlas: an offline pool with a worker with work and an empty slot; a running pool with an ended worker; an offline
// standalone session. harbor: a pool and a standalone session named as atlas's.
const sessions: Session[] = [
  session("atlas-d", { kind: "dispatcher", projectKey: atlas, name: "dispatcher" }),
  session("atlas-d-w1", { kind: "worker", projectKey: atlas, name: "worker-01", dispatcherId: "atlas-d" }),
  session("atlas-d-w2", { kind: "worker", projectKey: atlas, name: "worker-02", dispatcherId: "atlas-d", offline: { code: "emptySlot" } }),
  session("$2", { kind: "dispatcher", projectKey: atlas, name: "qa", offline: null, state: "idle" }),
  session("atlas-qa-w1", { kind: "worker", projectKey: atlas, name: "worker-01", dispatcherId: "$2" }),
  session("atlas-scratch", { kind: "standalone", projectKey: atlas, name: "scratch" }),
  session("harbor-d", { kind: "dispatcher", projectKey: harbor, name: "dispatcher" }),
  session("harbor-scratch", { kind: "standalone", projectKey: harbor, name: "scratch" }),
];
const would = (each: Session) => each.offline?.code === "restorable";
const project = (key: string): RestoreScope => ({ kind: "project", key });
const pool = (key: string, name: string): RestoreScope => ({ kind: "pool", key, name });
const standalone = (key: string, name: string): RestoreScope => ({ kind: "standalone", key, name });

describe("what a restore covers", () => {
  // session-workspace::US-003/AC-11
  test.each<[string, RestoreScope, string[]]>([
    ["a project's: its pools, their workers and its standalone sessions", project(atlas), ["atlas-d", "atlas-d-w1", "atlas-d-w2", "$2", "atlas-qa-w1", "atlas-scratch"]],
    ["an offline dispatcher's pool: it and its workers", pool(atlas, "dispatcher"), ["atlas-d", "atlas-d-w1", "atlas-d-w2"]],
    ["a running dispatcher's pool: it and its workers", pool(atlas, "qa"), ["$2", "atlas-qa-w1"]],
    ["a pool named as another project's: that project's alone", pool(harbor, "dispatcher"), ["harbor-d"]],
    ["a standalone session's: it alone", standalone(atlas, "scratch"), ["atlas-scratch"]],
    ["a pool named as a standalone session: nothing", pool(atlas, "scratch"), []],
    ["a standalone session named as a pool: nothing", standalone(harbor, "dispatcher"), []],
  ])("%s", (_, scope, ids) => {
    expect(sessions.filter((each) => covers(scope, each, sessions)).map((each) => each.id)).toEqual(ids);
  });

  // session-workspace::US-003/AC-10
  test("an offline worker's view offers its pool's restore, a standalone session's its own", () => {
    expect(viewScope(sessions[1]!, sessions)).toEqual(pool(atlas, "dispatcher"));
    expect(viewScope(sessions[4]!, sessions)).toEqual(pool(atlas, "qa"));
    expect(viewScope(sessions[5]!, sessions)).toEqual(standalone(atlas, "scratch"));
  });
});

describe("whether a restore button is shown", () => {
  const running = (scope: RestoreScope, waiting: RestoreScope[] = []): Restores => ({ running: { scope, pending: [] }, waiting });

  // session-workspace::US-003/AC-10
  test.each<[string, RestoreScope, Restores, boolean]>([
    ["a pool with a session a restore would bring back", pool(atlas, "dispatcher"), noRestores, true],
    ["a running dispatcher's pool, for its ended worker", pool(atlas, "qa"), noRestores, true],
    ["a project, while a session of it is covered by no restore", project(atlas), running(pool(atlas, "dispatcher"), [pool(atlas, "qa")]), true],
    [
      "not a project while each of its sessions a restore would bring back is covered by one that runs or waits",
      project(atlas),
      running(pool(atlas, "dispatcher"), [pool(atlas, "qa"), standalone(atlas, "scratch")]),
      false,
    ],
    ["a pool, while another project's restore runs", pool(atlas, "dispatcher"), running(project(harbor)), true],
    ["a restore that runs, though it covers all that is left", pool(atlas, "dispatcher"), running(pool(atlas, "dispatcher")), true],
    ["a restore that waits, though another covers all it does", pool(atlas, "dispatcher"), running(project(atlas), [pool(atlas, "dispatcher")]), true],
  ])("%s: %s", (_, scope, restores, shown) => {
    expect(restoreShown(scope, sessions, restores, would)).toBe(shown);
  });

  // session-workspace::US-003/AC-10, session-workspace::US-003/AC-09
  test("not while no session it covers is one a restore would bring back", () => {
    const nothing = sessions.map((each) => (each.id === "atlas-scratch" ? { ...each, offline: { code: "noConversation" } as const } : each));
    const running = sessions.map((each) => (each.id === "atlas-scratch" ? { ...each, offline: null } : each));

    expect(restoreShown(standalone(atlas, "scratch"), nothing, noRestores, would)).toBe(false);
    expect(restoreShown(standalone(atlas, "scratch"), running, noRestores, would)).toBe(false);
    expect(restoreShown(standalone(atlas, "scratch"), sessions, noRestores, () => false)).toBe(false);
  });
});

describe("how a restore labels a session", () => {
  // session-workspace::US-003/AC-07
  test.each<[string, string, Restores, "restoring" | "waiting" | null]>([
    ["恢复中 while the running restore has still to finish with it", "atlas-d-w1", { running: { scope: pool(atlas, "dispatcher"), pending: ["atlas-d-w1"] }, waiting: [] }, "restoring"],
    ["nothing once the running restore has finished with it", "atlas-d-w1", { running: { scope: pool(atlas, "dispatcher"), pending: ["atlas-d"] }, waiting: [] }, null],
    ["等待恢复 while a waiting restore covers it", "atlas-scratch", { running: { scope: pool(atlas, "dispatcher"), pending: [] }, waiting: [project(atlas)] }, "waiting"],
    ["nothing while the running restore covers it too", "atlas-d-w1", { running: { scope: pool(atlas, "dispatcher"), pending: [] }, waiting: [project(atlas)] }, null],
    ["nothing while it is not one a restore would bring back", "atlas-d-w2", { running: null, waiting: [project(atlas)] }, null],
    ["nothing while no restore covers it", "harbor-d", { running: null, waiting: [project(atlas)] }, null],
  ])("%s", (_, id, restores, label) => {
    expect(restoreLabel(sessions.find((each) => each.id === id)!, sessions, restores, would)).toBe(label);
  });
});
