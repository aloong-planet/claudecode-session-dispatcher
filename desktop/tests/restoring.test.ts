import { describe, expect, test } from "vitest";
import type { OfflineReason, RestoreScope, Session } from "../src/backend.ts";
import { covers, noRestores, onlyOf, restoreLabel, restoreShown, setsOutFor, startScope, viewScope, type Restores } from "../src/restoring.ts";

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
    hibernated: null,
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

describe("restores and hibernated sessions", () => {
  const asleep = { afterHours: 2 };
  // atlas: the hibernated dispatcher lead, without a conversation, with a hibernated worker and one that ended otherwise;
  // the hibernated dispatcher rest, whose only worker is hibernated; the hibernated standalone session notes, and held,
  // whose conversation another session holds.
  const hibernated: Session[] = [
    session("lead", { kind: "dispatcher", projectKey: atlas, name: "lead", offline: { code: "noConversation" }, hibernated: asleep }),
    session("lead-w1", { kind: "worker", projectKey: atlas, name: "w1", dispatcherId: "lead", hibernated: asleep }),
    session("lead-w2", { kind: "worker", projectKey: atlas, name: "w2", dispatcherId: "lead" }),
    session("rest", { kind: "dispatcher", projectKey: atlas, name: "rest", hibernated: asleep }),
    session("rest-w1", { kind: "worker", projectKey: atlas, name: "w1", dispatcherId: "rest", hibernated: asleep }),
    session("notes", { kind: "standalone", projectKey: atlas, name: "notes", hibernated: asleep }),
    session("held", { kind: "standalone", projectKey: atlas, name: "held", offline: { code: "conversationHeld" }, hibernated: asleep }),
  ];
  // As the window judges: no hibernated session is one a restore would bring back.
  const wouldBringBack = (each: Session) => each.hibernated === null && each.offline?.code === "restorable";
  const start = (key: string, name: string): RestoreScope => ({ kind: "start", key, name });

  // session-workspace-idle-stop::US-005/AC-01, session-workspace-idle-stop::US-005/AC-02
  test("启动 covers its dispatcher or standalone session alone, and a worker has none", () => {
    expect(hibernated.filter((each) => covers(start(atlas, "lead"), each, hibernated)).map((each) => each.id)).toEqual(["lead"]);
    expect(hibernated.filter((each) => covers(start(atlas, "notes"), each, hibernated)).map((each) => each.id)).toEqual(["notes"]);
    expect(startScope(hibernated[0]!)).toEqual(start(atlas, "lead"));
    expect(startScope(hibernated[1]!)).toBeNull();
  });

  // session-workspace-idle-stop::REQ-002/AC-01, session-workspace-idle-stop::REQ-002/AC-02,
  // session-workspace-idle-stop::US-005/AC-01, session-workspace-idle-stop::US-001/AC-06
  test.each<[string, RestoreScope, string[]]>([
    ["a project's: a hibernated dispatcher only before a worker that ended otherwise", project(atlas), ["lead", "lead-w2"]],
    ["a pool's: none of its hibernated sessions while each is hibernated", pool(atlas, "rest"), []],
    ["启动 of a dispatcher without a conversation: it alone, with a new one", start(atlas, "lead"), ["lead"]],
    ["启动 of a standalone session: it alone", start(atlas, "notes"), ["notes"]],
    ["启动 of one whose conversation another session holds: it, which the restore then says it cannot bring back", start(atlas, "held"), ["held"]],
  ])("what a restore sets out for: %s", (_, scope, ids) => {
    expect(setsOutFor(scope, hibernated, wouldBringBack)).toEqual(ids);
  });

  // session-workspace-idle-stop::REQ-002/AC-01
  test.each<[RestoreScope, boolean]>([
    [pool(atlas, "lead"), true],
    [pool(atlas, "rest"), false],
    [standalone(atlas, "notes"), false],
  ])("the restore button of %j is shown: %s", (scope, shown) => {
    expect(restoreShown(scope, hibernated, noRestores, wouldBringBack)).toBe(shown);
  });

  // session-workspace::US-003/AC-07, session-workspace-idle-stop::US-002/AC-01, session-workspace-idle-stop::US-005/AC-01
  test.each<[string, string, Restores, "restoring" | "waiting" | null]>([
    ["等待恢复 while its 启动 waits", "notes", { running: { scope: project(harbor), pending: [] }, waiting: [start(atlas, "notes")] }, "waiting"],
    ["nothing for a hibernated worker a waiting restore covers", "lead-w1", { running: null, waiting: [project(atlas)] }, null],
    ["nothing for a hibernated standalone session a waiting restore covers", "notes", { running: null, waiting: [project(atlas)] }, null],
    ["恢复中 while its 启动 has still to finish with it", "notes", { running: { scope: start(atlas, "notes"), pending: ["notes"] }, waiting: [] }, "restoring"],
  ])("%s", (_, id, restores, label) => {
    expect(restoreLabel(hibernated.find((each) => each.id === id)!, hibernated, restores, wouldBringBack)).toBe(label);
  });

  // session-workspace-idle-stop::US-002/AC-01: a hibernated session is labelled only by its own 启动.
  test("of the restores, only those of one 启动 are kept", () => {
    const restores: Restores = {
      running: { scope: project(atlas), pending: ["lead", "lead-w2"] },
      waiting: [pool(atlas, "lead"), start(atlas, "lead"), start(atlas, "notes")],
    };
    expect(onlyOf(start(atlas, "lead"), restores)).toEqual({ running: null, waiting: [start(atlas, "lead")] });
    expect(onlyOf(start(atlas, "lead"), { running: { scope: start(atlas, "lead"), pending: ["lead"] }, waiting: [] })).toEqual({
      running: { scope: start(atlas, "lead"), pending: ["lead"] },
      waiting: [],
    });
  });
});
