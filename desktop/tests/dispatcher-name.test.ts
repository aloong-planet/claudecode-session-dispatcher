import { describe, expect, test } from "vitest";
import { checkName, prefilledName, type TakenName } from "../src/dispatcherName.ts";

/** The sessions of atlas: two dispatchers and a standalone session. */
const TAKEN: TakenName[] = [
  { name: "dispatcher", kind: "dispatcher" },
  { name: "dispatcher-qa", kind: "dispatcher" },
  { name: "notes", kind: "standalone" },
];

describe("the dispatcher name", () => {
  // session-workspace-creation::US-001/AC-03, session-workspace-creation::US-006/AC-04
  test.each([
    { typed: "", checked: { refusal: "请输入名称。" } },
    { typed: "   ", checked: { refusal: "请输入名称。" } },
    { typed: "  lead ", checked: { name: "lead" } },
    { typed: "dispatcher", checked: { refusal: "atlas 已有名为 dispatcher 的主会话。" } },
    { typed: " dispatcher ", checked: { refusal: "atlas 已有名为 dispatcher 的主会话。" } },
    { typed: "notes", checked: { refusal: "atlas 已有名为 notes 的普通会话。" } },
  ])(
    "is the typed text without the spaces around it, refused when nothing is left or a session of the project has it, with that session's kind: %j",
    ({ typed, checked }) => {
      expect(checkName(typed, "atlas", TAKEN)).toEqual(checked);
    },
  );

  // session-workspace-creation::US-001/AC-01
  test.each([
    { taken: [], offered: "dispatcher" },
    { taken: ["dispatcher"], offered: "dispatcher-2" },
    { taken: ["dispatcher", "dispatcher-3"], offered: "dispatcher-2" },
    { taken: ["dispatcher", "dispatcher-2"], offered: "dispatcher-3" },
    { taken: ["dispatcher-2", "lead"], offered: "dispatcher" },
  ])("offered for a project whose dispatchers are $taken is $offered", ({ taken, offered }) => {
    expect(prefilledName(taken)).toBe(offered);
  });

  // session-workspace-creation::US-006/AC-03, session-workspace-creation::US-006/AC-04
  test.each([
    { taken: [], offered: "session" },
    { taken: ["dispatcher"], offered: "session" },
    // A dispatcher has the name.
    { taken: ["session", "dispatcher"], offered: "session-2" },
    { taken: ["session", "session-3"], offered: "session-2" },
    { taken: ["session", "session-2"], offered: "session-3" },
  ])("offered for a standalone session of a project whose sessions are $taken is $offered", ({ taken, offered }) => {
    expect(prefilledName(taken, "standalone")).toBe(offered);
  });
});
