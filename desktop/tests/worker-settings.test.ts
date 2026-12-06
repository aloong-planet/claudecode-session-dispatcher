import { describe, expect, test } from "vitest";
import type { SettingsFile, SettingsProblem, WorkerSettings } from "../src/backend.ts";
import {
  checkModel,
  efforts,
  permissionModes,
  saveFailureText,
  savedNote,
  unusableText,
  worthSaving,
} from "../src/workerSettings.ts";

describe("the worker settings", () => {
  // session-workspace::US-004/AC-04, AC-05
  test("offer the efforts and the permission modes in their order, each named, and each mode described", () => {
    expect(efforts).toEqual([
      { value: "auto", label: "自动" },
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
      { value: "xhigh", label: "超高" },
      { value: "max", label: "最高" },
    ]);
    expect(permissionModes).toEqual([
      { value: "auto", label: "自动", description: "执行前由一个单独的模型检查，拦下它判为有风险的操作，其余不再询问。" },
      { value: "acceptEdits", label: "免确认编辑", description: "读文件、改文件和常见的文件命令不再询问，其余照常询问。" },
      { value: "default", label: "逐项确认", description: "改文件、运行命令或联网之前，大多会先停下来问你。" },
      { value: "plan", label: "只做计划", description: "只调研并写出计划，不改源码。" },
      { value: "dontAsk", label: "仅限已允许", description: "需要询问的操作一律拒绝，只用事先允许的工具。" },
    ]);
  });

  // session-workspace::US-004/AC-06
  const opus: WorkerSettings = { model: "opus", effort: "auto", permissionMode: "auto" };
  const sonnetPlan: WorkerSettings = { model: "sonnet", effort: "xhigh", permissionMode: "plan" };
  const unusable: SettingsFile = { state: "unusable", problem: { kind: "notJson" } };
  test.each<{ file: SettingsFile; typed: WorkerSettings; worth: boolean }>([
    { file: { state: "missing" }, typed: opus, worth: false },
    { file: { state: "missing" }, typed: { ...opus, model: "sonnet" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: sonnetPlan, worth: false },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, model: " sonnet  " }, worth: false },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, model: "haiku" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, effort: "max" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, permissionMode: "default" }, worth: true },
    { file: unusable, typed: opus, worth: true },
    { file: unusable, typed: { ...opus, model: "bad model" }, worth: false },
  ])(
    "offer Save while the model is allowed and a value differs from the file's, or the file cannot be used: $file.state, $typed",
    ({ file, typed, worth }) => {
      expect(worthSaving(file, typed)).toBe(worth);
    },
  );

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
