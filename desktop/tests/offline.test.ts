import { describe, expect, test } from "vitest";
import type { OfflineReason, RestoreFailure } from "../src/backend.ts";
import { failureText, hibernationReason, missingToolsReason, offlineReason } from "../src/offline.ts";

describe("what the window says of an offline session", () => {
  // session-workspace::US-003/AC-09
  test.each<[OfflineReason, string]>([
    [{ code: "emptySlot" }, "没有需要恢复的对话，工位保留。"],
    [{ code: "noConversation" }, "还没有对话，无需恢复。"],
    [{ code: "nameTaken", sessionName: "atlas.dispatcher.worker-01" }, "已有会话使用名称 atlas.dispatcher.worker-01，无法恢复。"],
    [{ code: "conversationHeld" }, "原对话已在另一个会话中打开，无法恢复。"],
    [{ code: "noTranscript" }, "找不到原对话记录，无法恢复。"],
    [{ code: "dispatcherNotRestorable" }, "主会话未能恢复，这个 worker 暂不恢复。"],
    [{ code: "restorable" }, "进程已结束，可恢复上次对话。"],
  ])("gives the reason %j as %s", (reason, text) => {
    expect(offlineReason(reason)).toBe(text);
  });

  // session-workspace::US-003/AC-09, session-workspace-creation::US-001/AC-08
  test.each([
    [["Claude Code"], "找不到 Claude Code，暂时无法恢复。"],
    [["Claude Code", "Node"], "找不到 Claude Code、Node，暂时无法恢复。"],
  ])("names the missing tools %j", (tools, text) => {
    expect(missingToolsReason(tools)).toBe(text);
  });

  // session-workspace::US-003/AC-09
  test.each<[RestoreFailure, string]>([
    [{ code: "deferred" }, "主会话未能恢复，这个 worker 暂不恢复。"],
    [{ code: "refused", reason: { code: "nameTaken", sessionName: "atlas.dispatcher" } }, "恢复失败：已有会话使用名称 atlas.dispatcher。"],
    [{ code: "refused", reason: { code: "conversationHeld" } }, "恢复失败：原对话已在另一个会话中打开。"],
    [{ code: "refused", reason: { code: "noTranscript" } }, "恢复失败：找不到原对话记录。"],
    [{ code: "refused", reason: { code: "emptySlot" } }, "恢复失败：没有需要恢复的对话。"],
    [{ code: "notReady" }, "恢复失败：60 秒内没有就绪。"],
    [{ code: "error", text: "tmux could not run: No such file or directory (os error 2)" }, "恢复失败：tmux could not run: No such file or directory (os error 2)"],
  ])("says why a restore did not bring one back: %j", (failure, text) => {
    expect(failureText(failure)).toBe(text);
  });

  // session-workspace-idle-stop::US-002/AC-02
  test.each<[Parameters<typeof hibernationReason>[0], number, string]>([
    ["dispatcher", 2, "空闲超过 2 小时，已自动休眠，对话已保留。"],
    ["standalone", 8, "空闲超过 8 小时，已自动休眠，对话已保留。"],
    ["worker", 1, "空闲超过 1 小时，已自动休眠。主会话给它派活时会自动接回。"],
  ])("gives a hibernated %s's reason under %d hours", (kind, hours, text) => {
    expect(hibernationReason(kind, hours)).toBe(text);
  });
});
