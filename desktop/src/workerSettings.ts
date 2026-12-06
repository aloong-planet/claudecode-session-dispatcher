// The worker settings card's rules: the values it offers, how it takes the model the owner types, and what it says of
// the worker settings file.

import type { Effort, PermissionMode, SettingsFile, SettingsProblem, WorkerSettings } from "./backend.ts";

/** The worker settings without a worker settings file (claude-session-pool::REQ-009/AC-01). */
export const defaultWorkerSettings: WorkerSettings = { model: "opus", effort: "auto", permissionMode: "auto" };

/** The efforts the card offers, in its order (session-workspace::US-004/AC-04). */
export const efforts: readonly { value: Effort; label: string }[] = [
  { value: "auto", label: "自动" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "超高" },
  { value: "max", label: "最高" },
];

/** The permission modes the card offers, in its order, each with what it does (session-workspace::US-004/AC-05). */
export const permissionModes: readonly { value: PermissionMode; label: string; description: string }[] = [
  { value: "auto", label: "自动", description: "执行前由一个单独的模型检查，拦下它判为有风险的操作，其余不再询问。" },
  { value: "acceptEdits", label: "免确认编辑", description: "读文件、改文件和常见的文件命令不再询问，其余照常询问。" },
  { value: "default", label: "逐项确认", description: "改文件、运行命令或联网之前，大多会先停下来问你。" },
  { value: "plan", label: "只做计划", description: "只调研并写出计划，不改源码。" },
  { value: "dontAsk", label: "仅限已允许", description: "需要询问的操作一律拒绝，只用事先允许的工具。" },
];

/** claude-session-pool::CON-003/AC-02. */
const MODEL = /^[A-Za-z0-9._[\]-]{1,64}$/;

/**
 * What the owner typed, as the model (session-workspace::US-004/AC-03): the text without the spaces around it, or the
 * reason it is refused.
 */
export function checkModel(typed: string): { model: string; refusal?: never } | { model?: never; refusal: string } {
  const model = typed.trim();
  if (model === "") return { refusal: "请输入模型。" };
  if (!MODEL.test(model)) return { refusal: "模型名只能用字母、数字和 . _ - [ ]，最多 64 个字符。" };
  return { model };
}

/**
 * Whether **Save** has something to write (session-workspace::US-004/AC-06): the typed model is allowed, and a value
 * differs from what the file holds, or from the defaults without a usable file, or the file cannot be used.
 */
export function worthSaving(file: SettingsFile, typed: WorkerSettings): boolean {
  const { model } = checkModel(typed.model);
  if (model === undefined) return false;
  if (file.state === "unusable") return true;
  const held = file.state === "usable" ? file.values : defaultWorkerSettings;
  return model !== held.model || typed.effort !== held.effort || typed.permissionMode !== held.permissionMode;
}

/** What the card says of a worker settings file the plugin's server refuses (session-workspace::US-004/AC-07). */
export function unusableText(problem: SettingsProblem): string {
  return `工作者设置文件 ~/.claude-session-pool/worker-settings.json 无法使用：${reason(problem)}。主会话新开 worker 会被拒绝，直到在这里保存。保存时原文件会改名留在原处。`;
}

function reason(problem: SettingsProblem): string {
  switch (problem.kind) {
    case "unreadable":
      return `无法读取（${problem.text}）`;
    case "notJson":
      return "不是有效的 JSON";
    case "notObject":
      return "不是 JSON 对象";
    case "version":
      return "version 不是 1";
    case "notText":
      return `${problem.key} 缺失或不是文本`;
    case "notAllowed":
      return `${problem.key} 的值 ${problem.value} 不是允许的取值`;
  }
}

/**
 * The note after a save (session-workspace::US-004/AC-06), naming the file an unusable one was renamed to
 * (session-workspace::US-004/AC-07).
 */
export function savedNote(renamedTo: string | null): string {
  return renamedTo === null ? "已保存。之后新开的 worker 按此启动。" : `已保存。原文件已改名为 ${renamedTo}，留在原处。`;
}

/** The message after a save that failed with the error text `text` (session-workspace::US-004/AC-08). */
export function saveFailureText(text: string): string {
  return `保存失败：无法写入工作者设置文件（${text}）。设置没有改变。`;
}
