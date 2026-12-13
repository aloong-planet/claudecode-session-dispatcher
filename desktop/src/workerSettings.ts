// The settings card's rules: the values it offers, which model IDs it accepts, and what it says of the worker
// settings file and the hibernation settings file.

import type {
  Effort,
  HibernationFile,
  HibernationHours,
  HibernationProblem,
  PermissionMode,
  SaveFailure,
  SettingsFile,
  SettingsProblem,
  WorkerSettings,
} from "./backend.ts";

/** The worker settings without a worker settings file (claude-session-pool::REQ-009/AC-01). */
export const defaultWorkerSettings: WorkerSettings = { model: "opus", effort: "auto", permissionMode: "auto" };

/** The efforts the card offers, in its order (worker-settings::US-004/AC-04). */
export const efforts: readonly { value: Effort; label: string }[] = [
  { value: "auto", label: "自动" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "超高" },
  { value: "max", label: "最高" },
];

/** The permission modes the card offers, in its order, each with what it does (worker-settings::US-004/AC-05). */
export const permissionModes: readonly { value: PermissionMode; label: string; description: string }[] = [
  { value: "auto", label: "自动", description: "执行前由一个单独的模型检查，拦下它判为有风险的操作，其余不再询问。" },
  { value: "acceptEdits", label: "免确认编辑", description: "读文件、改文件和常见的文件命令不再询问，其余照常询问。" },
  { value: "default", label: "逐项确认", description: "改文件、运行命令或联网之前，大多会先停下来问你。" },
  { value: "plan", label: "只做计划", description: "只调研并写出计划，不改源码。" },
  { value: "dontAsk", label: "仅限已允许", description: "需要询问的操作一律拒绝，只用事先允许的工具。" },
];

/** claude-session-pool::CON-003/AC-02. */
const MODEL = /^[A-Za-z0-9._[\]/:@+-]{1,128}$/;

/** Whether `model` is one claude-session-pool::CON-003/AC-02 allows. */
export function modelAllowed(model: string): boolean {
  return MODEL.test(model);
}

/** The hibernation timeout without a usable hibernation settings file (session-workspace-idle-stop::US-003/AC-01). */
export const defaultHibernationHours: HibernationHours = 1;

/**
 * The hibernation timeouts the card offers, in its order (session-workspace-idle-stop::US-003/AC-01); the drop-down's
 * values are texts, `off` standing for 不自动停止.
 */
export const hibernationChoices: readonly { value: string; label: string; hours: HibernationHours }[] = [
  { value: "1", label: "1 小时", hours: 1 },
  { value: "2", label: "2 小时", hours: 2 },
  { value: "4", label: "4 小时", hours: 4 },
  { value: "8", label: "8 小时", hours: 8 },
  { value: "off", label: "不自动停止", hours: null },
];

/** The timeout the card shows for the hibernation settings file as read (session-workspace-idle-stop::US-003/AC-01, AC-03). */
export function shownHours(file: HibernationFile): HibernationHours {
  return file.state === "usable" ? file.hours : defaultHibernationHours;
}

/**
 * Whether **Save** has something to write (worker-settings::US-004/AC-06): the chosen model is allowed, and a value
 * differs from what its file holds, or from the defaults without a file, or either file cannot be used.
 */
export function worthSaving(
  file: SettingsFile,
  chosen: WorkerSettings,
  hibernation: HibernationFile,
  hours: HibernationHours,
): boolean {
  if (!modelAllowed(chosen.model)) return false;
  if (file.state === "unusable" || hibernation.state === "unusable") return true;
  const held = file.state === "usable" ? file.values : defaultWorkerSettings;
  return (
    chosen.model !== held.model ||
    chosen.effort !== held.effort ||
    chosen.permissionMode !== held.permissionMode ||
    hours !== shownHours(hibernation)
  );
}

/** What the card says of a worker settings file the plugin's server refuses (worker-settings::US-004/AC-07). */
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

/** What the card says of a hibernation settings file the keeper cannot use (session-workspace-idle-stop::US-003/AC-03). */
export function hibernationUnusableText(problem: HibernationProblem): string {
  return `休眠设置文件 ~/.claude-session-pool/session-settings.json 无法使用：${hibernationReason(problem)}。会话按 1 小时休眠，直到在这里保存。保存时原文件会改名留在原处。`;
}

function hibernationReason(problem: HibernationProblem): string {
  switch (problem.kind) {
    case "unreadable":
      return `无法读取（${problem.text}）`;
    case "notJson":
      return "不是有效的 JSON";
    case "notObject":
      return "不是 JSON 对象";
    case "version":
      return "version 不是 1";
    case "hours":
      return "hibernateAfterHours 缺失或不是允许的取值";
  }
}

/** The message after a save that failed (worker-settings::US-004/AC-08). */
export function saveFailureText(failure: SaveFailure): string {
  switch (failure.kind) {
    case "worker":
      return `保存失败：无法写入工作者设置文件（${failure.text}）。设置没有改变。`;
    case "hibernation":
      return `保存失败：无法写入休眠设置文件（${failure.text}）。设置没有改变。`;
    case "hibernationAfterWorker":
      return `休眠设置没有保存：无法写入休眠设置文件（${failure.text}）。工作者设置已保存。`;
  }
}
