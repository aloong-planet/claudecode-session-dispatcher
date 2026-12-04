import { describe, expect, test } from "vitest";
import { checkName } from "../src/dispatcherName.ts";

describe("the dispatcher name", () => {
  // session-workspace::US-001/AC-03
  test.each([
    { typed: "", checked: { refusal: "请输入名称。" } },
    { typed: "   ", checked: { refusal: "请输入名称。" } },
    { typed: "  lead ", checked: { name: "lead" } },
  ])("is the typed text without the spaces around it, and refused when nothing is left: %j", ({ typed, checked }) => {
    expect(checkName(typed)).toEqual(checked);
  });
});
