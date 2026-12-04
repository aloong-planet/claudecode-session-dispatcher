import { describe, expect, test } from "vitest";
import { checkName, prefilledName } from "../src/dispatcherName.ts";

describe("the dispatcher name", () => {
  // session-workspace::US-001/AC-03
  test.each([
    { typed: "", checked: { refusal: "请输入名称。" } },
    { typed: "   ", checked: { refusal: "请输入名称。" } },
    { typed: "  lead ", checked: { name: "lead" } },
    { typed: "dispatcher", checked: { refusal: "atlas 已有名为 dispatcher 的主会话。" } },
    { typed: " dispatcher ", checked: { refusal: "atlas 已有名为 dispatcher 的主会话。" } },
  ])(
    "is the typed text without the spaces around it, refused when nothing is left or the project has it: %j",
    ({ typed, checked }) => {
      expect(checkName(typed, "atlas", ["dispatcher", "dispatcher-qa"])).toEqual(checked);
    },
  );

  // session-workspace::US-001/AC-01
  test.each([
    { taken: [], offered: "dispatcher" },
    { taken: ["dispatcher"], offered: "dispatcher-2" },
    { taken: ["dispatcher", "dispatcher-3"], offered: "dispatcher-2" },
    { taken: ["dispatcher", "dispatcher-2"], offered: "dispatcher-3" },
    { taken: ["dispatcher-2", "lead"], offered: "dispatcher" },
  ])("offered for a project whose dispatchers are $taken is $offered", ({ taken, offered }) => {
    expect(prefilledName(taken)).toBe(offered);
  });
});
