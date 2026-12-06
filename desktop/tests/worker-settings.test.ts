import { describe, expect, test } from "vitest";
import type { SettingsProblem } from "../src/backend.ts";
import { checkModel, saveFailureText, savedNote, unusableText } from "../src/workerSettings.ts";

describe("the worker settings", () => {
  // session-workspace::US-004/AC-03
  test.each([
    { typed: "", checked: { refusal: "请输入模型。" } },
    { typed: "   ", checked: { refusal: "请输入模型。" } },
    { typed: "  sonnet ", checked: { model: "sonnet" } },
    { typed: "claude-sonnet-4-5[1m]", checked: { model: "claude-sonnet-4-5[1m]" } },
    { typed: "a".repeat(64), checked: { model: "a".repeat(64) } },
    { typed: "a".repeat(65), checked: { refusal: "模型名只能用字母、数字和 . _ - [ ]，最多 64 个字符。" } },
    { typed: "bad model", checked: { refusal: "模型名只能用字母、数字和 . _ - [ ]，最多 64 个字符。" } },
    { typed: "opus/4", checked: { refusal: "模型名只能用字母、数字和 . _ - [ ]，最多 64 个字符。" } },
  ])("take the typed model without the spaces around it, refused when it is empty or not allowed: %j", ({ typed, checked }) => {
    expect(checkModel(typed)).toEqual(checked);
  });

  // session-workspace::US-004/AC-07
  test.each<{ problem: SettingsProblem; reason: string }>([
    { problem: { kind: "unreadable", text: "Is a directory (os error 21)" }, reason: "无法读取（Is a directory (os error 21)）" },
    { problem: { kind: "notJson" }, reason: "不是有效的 JSON" },
    { problem: { kind: "notObject" }, reason: "不是 JSON 对象" },
    { problem: { kind: "version" }, reason: "version 不是 1" },
    { problem: { kind: "notText", key: "permissionMode" }, reason: "permissionMode 缺失或不是文本" },
    { problem: { kind: "notAllowed", key: "effort", value: "huge" }, reason: "effort 的值 huge 不是允许的取值" },
  ])("name why a file the server refuses cannot be used: $reason", ({ problem, reason }) => {
    expect(unusableText(problem)).toBe(
      `工作者设置文件 ~/.claude-session-pool/worker-settings.json 无法使用：${reason}。主会话新开 worker 会被拒绝，直到在这里保存。保存时原文件会改名留在原处。`,
    );
  });

  // session-workspace::US-004/AC-06, AC-07, AC-08
  test("say what a save did, naming the file an unusable one was renamed to", () => {
    expect(savedNote(null)).toBe("已保存。之后新开的 worker 按此启动。");
    expect(savedNote("worker-settings.json.unreadable-20261205T081530Z")).toBe(
      "已保存。原文件已改名为 worker-settings.json.unreadable-20261205T081530Z，留在原处。",
    );
    expect(saveFailureText("Permission denied (os error 13)")).toBe(
      "保存失败：无法写入工作者设置文件（Permission denied (os error 13)）。设置没有改变。",
    );
  });
});
