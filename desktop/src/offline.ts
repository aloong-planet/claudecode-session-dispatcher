// What the window says of offline sessions and of restoring them (session-workspace::US-003/AC-07, AC-09).

import type { OfflineReason, RestoreFailure } from "./backend.ts";

/**
 * The label of an offline session: while a restore runs or waits to bring it back; after a restore, of one it skipped or
 * did not bring back (session-workspace::US-003/AC-07).
 */
export const offlineLabels = {
  offline: "已离线",
  restoring: "恢复中",
  waiting: "等待恢复",
  skipped: "已跳过",
  failed: "恢复失败",
} as const;

/** Why a session is offline, in the window's words. */
export function offlineReason(reason: OfflineReason): string {
  switch (reason.code) {
    case "emptySlot":
      return "没有需要恢复的对话，工位保留。";
    case "noConversation":
      return "还没有对话，无需恢复。";
    case "nameTaken":
      return `已有会话使用名称 ${reason.sessionName}，无法恢复。`;
    case "conversationHeld":
      return "原对话已在另一个会话中打开，无法恢复。";
    case "noTranscript":
      return "找不到原对话记录，无法恢复。";
    case "dispatcherNotRestorable":
      return "主会话未能恢复，这个 worker 暂不恢复。";
    case "restorable":
      return "进程已结束，可恢复上次对话。";
  }
}

/** The reason of an offline session while a tool that restoring it needs, named in `tools`, is missing. */
export function missingToolsReason(tools: readonly string[]): string {
  return `找不到 ${tools.join("、")}，暂时无法恢复。`;
}

/** What a refusal says after 恢复失败：. */
function refused(reason: OfflineReason): string {
  switch (reason.code) {
    case "emptySlot":
      return "没有需要恢复的对话";
    case "noConversation":
      return "还没有对话";
    case "nameTaken":
      return `已有会话使用名称 ${reason.sessionName}`;
    case "conversationHeld":
      return "原对话已在另一个会话中打开";
    case "noTranscript":
      return "找不到原对话记录";
    case "dispatcherNotRestorable":
    case "restorable":
      return offlineReason(reason);
  }
}

/** Why a restore did not bring back a session it set out to: in Chinese where the app knows why, else the error's text. */
export function failureText(failure: RestoreFailure): string {
  switch (failure.code) {
    case "deferred":
      return offlineReason({ code: "dispatcherNotRestorable" });
    case "refused":
      return `恢复失败：${refused(failure.reason)}。`;
    case "notReady":
      return "恢复失败：60 秒内没有就绪。";
    case "error":
      return `恢复失败：${failure.text}`;
  }
}
