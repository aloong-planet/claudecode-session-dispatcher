import { describe, expect, test } from "vitest";
import type { HibernationFile, HibernationHours, HibernationProblem, SaveFailure, SettingsFile, SettingsProblem, WorkerSettings } from "../src/backend.ts";
import {
  efforts,
  hibernationChoices,
  hibernationUnusableText,
  modelAllowed,
  permissionModes,
  saveFailureText,
  shownHours,
  unusableText,
  worthSaving,
} from "../src/workerSettings.ts";

describe("the worker settings", () => {
  // worker-settings::US-004/AC-04, AC-05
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

  // worker-settings::US-004/AC-06
  const opus: WorkerSettings = { model: "opus", effort: "auto", permissionMode: "auto" };
  const sonnetPlan: WorkerSettings = { model: "sonnet", effort: "xhigh", permissionMode: "plan" };
  const unusable: SettingsFile = { state: "unusable", problem: { kind: "notJson" } };
  const twoHours: HibernationFile = { state: "usable", hours: 2 };
  test.each<{ file: SettingsFile; typed: WorkerSettings; worth: boolean }>([
    { file: { state: "missing" }, typed: opus, worth: false },
    { file: { state: "missing" }, typed: { ...opus, model: "sonnet" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: sonnetPlan, worth: false },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, model: "haiku" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, effort: "max" }, worth: true },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, permissionMode: "default" }, worth: true },
    { file: unusable, typed: opus, worth: true },
    { file: unusable, typed: { ...opus, model: "bad model" }, worth: false },
    { file: { state: "usable", values: sonnetPlan }, typed: { ...sonnetPlan, model: "magpie/claude-haiku-4.5" }, worth: true },
  ])(
    "offer Save while the model is allowed and a value differs from the file's, or the file cannot be used: $file.state, $typed",
    ({ file, typed, worth }) => {
      expect(worthSaving(file, typed, twoHours, 2)).toBe(worth);
    },
  );

  // worker-settings::US-004/AC-06, session-workspace-idle-stop::US-003/AC-01
  const unusableHours: HibernationFile = { state: "unusable", problem: { kind: "hours" } };
  test.each<{ hibernation: HibernationFile; hours: HibernationHours; worth: boolean }>([
    { hibernation: { state: "missing" }, hours: 1, worth: false },
    { hibernation: { state: "missing" }, hours: 2, worth: true },
    { hibernation: { state: "missing" }, hours: null, worth: true },
    { hibernation: twoHours, hours: 2, worth: false },
    { hibernation: twoHours, hours: 8, worth: true },
    { hibernation: twoHours, hours: null, worth: true },
    { hibernation: { state: "usable", hours: null }, hours: null, worth: false },
    { hibernation: { state: "usable", hours: null }, hours: 1, worth: true },
    { hibernation: unusableHours, hours: 1, worth: true },
  ])("offer Save while the timeout differs from the hibernation file's, or 1 小时 without it, or the file cannot be used: $hibernation.state, $hours", ({ hibernation, hours, worth }) => {
    expect(worthSaving({ state: "usable", values: sonnetPlan }, sonnetPlan, hibernation, hours)).toBe(worth);
  });

  // worker-settings::US-004/AC-06: a model not allowed is not saved, whatever the hibernation file holds.
  test("do not offer Save for a model not allowed while the hibernation file cannot be used", () => {
    expect(worthSaving({ state: "missing" }, { ...opus, model: "bad model" }, unusableHours, 1)).toBe(false);
  });

  // session-workspace-idle-stop::US-003/AC-01
  test("offer the hibernation timeouts in their order, 不自动停止 last", () => {
    expect(hibernationChoices.map(({ label, hours }) => [label, hours])).toEqual([
      ["1 小时", 1],
      ["2 小时", 2],
      ["4 小时", 4],
      ["8 小时", 8],
      ["不自动停止", null],
    ]);
  });

  // session-workspace-idle-stop::US-003/AC-01, AC-03
  test.each<{ hibernation: HibernationFile; shown: HibernationHours }>([
    { hibernation: { state: "missing" }, shown: 1 },
    { hibernation: { state: "usable", hours: 4 }, shown: 4 },
    { hibernation: { state: "usable", hours: null }, shown: null },
    { hibernation: { state: "unusable", problem: { kind: "version" } }, shown: 1 },
  ])("show the hibernation file's timeout, or 1 小时 without a usable file: $hibernation.state", ({ hibernation, shown }) => {
    expect(shownHours(hibernation)).toBe(shown);
  });

  // claude-session-pool::CON-003/AC-02, as worker-settings::US-004/AC-09 offers a choice only when it is allowed
  test.each([
    { model: "sonnet", allowed: true },
    { model: "claude-sonnet-4-5[1m]", allowed: true },
    { model: "magpie/claude-sonnet-4.5:beta@2+x", allowed: true },
    { model: "a".repeat(128), allowed: true },
    { model: "a".repeat(129), allowed: false },
    { model: "", allowed: false },
    { model: " sonnet", allowed: false },
    { model: "bad model", allowed: false },
    { model: "opus;x", allowed: false },
    { model: "opus$(id)", allowed: false },
    { model: "opus\nx", allowed: false },
  ])("tell whether a model is allowed: %j", ({ model, allowed }) => {
    expect(modelAllowed(model)).toBe(allowed);
  });

  // worker-settings::US-004/AC-07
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

  // session-workspace-idle-stop::US-003/AC-03
  test.each<{ problem: HibernationProblem; reason: string }>([
    { problem: { kind: "unreadable", text: "Is a directory (os error 21)" }, reason: "无法读取（Is a directory (os error 21)）" },
    { problem: { kind: "notJson" }, reason: "不是有效的 JSON" },
    { problem: { kind: "notObject" }, reason: "不是 JSON 对象" },
    { problem: { kind: "version" }, reason: "version 不是 1" },
    { problem: { kind: "hours" }, reason: "hibernateAfterHours 缺失或不是允许的取值" },
  ])("name why the hibernation file cannot be used: $reason", ({ problem, reason }) => {
    expect(hibernationUnusableText(problem)).toBe(
      `休眠设置文件 ~/.claude-session-pool/session-settings.json 无法使用：${reason}。会话按 1 小时休眠，直到在这里保存。保存时原文件会改名留在原处。`,
    );
  });

  // worker-settings::US-004/AC-08
  test.each<{ failure: SaveFailure; text: string }>([
    { failure: { kind: "worker", text: "Permission denied (os error 13)" }, text: "保存失败：无法写入工作者设置文件（Permission denied (os error 13)）。设置没有改变。" },
    { failure: { kind: "hibernation", text: "Is a directory (os error 21)" }, text: "保存失败：无法写入休眠设置文件（Is a directory (os error 21)）。设置没有改变。" },
    {
      failure: { kind: "hibernationAfterWorker", text: "File exists (os error 17)" },
      text: "休眠设置没有保存：无法写入休眠设置文件（File exists (os error 17)）。工作者设置已保存。",
    },
  ])("say why a save failed: $failure.kind", ({ failure, text }) => {
    expect(saveFailureText(failure)).toBe(text);
  });
});
