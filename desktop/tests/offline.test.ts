import { describe, expect, test } from "vitest";
import type { OfflineReason, RestoreFailure, RestoreResult } from "../src/backend.ts";
import { failureText, missingToolsReason, noticeText, offlineReason, progressText, resultText } from "../src/offline.ts";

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
  ])("says why Restore all did not bring one back: %j", (failure, text) => {
    expect(failureText(failure)).toBe(text);
  });
});

describe("what the workspace notice says", () => {
  // session-workspace::US-003/AC-10
  test.each([
    [true, 3, "会话进程已全部结束（如电脑重启）。可恢复主会话、普通会话和有记录的 worker。"],
    [false, 3, "有 3 个会话已结束。可恢复主会话、普通会话和有记录的 worker。"],
  ])("explains the notice that arose without the server: %s, for %i sessions", (aroseWithoutServer, count, text) => {
    expect(noticeText(aroseWithoutServer, count)).toBe(text);
  });

  // session-workspace::US-003/AC-07
  test.each([
    [{ done: 0, total: 4 }, "正在恢复 1 / 4…"],
    [{ done: 3, total: 4 }, "正在恢复 4 / 4…"],
    [{ done: 4, total: 4 }, "正在恢复 4 / 4…"],
  ])("counts the session Restore all works on, %j", (progress, text) => {
    expect(progressText(progress)).toBe(text);
  });

  // session-workspace::US-003/AC-07
  test.each([
    [0, 0, "已恢复 1 个主会话和 2 个 worker · 3 个空工位跳过 · 4 个缺少记录。"],
    [5, 0, "已恢复 1 个主会话和 2 个 worker · 3 个空工位跳过 · 4 个缺少记录 · 5 个恢复失败。"],
    [0, 6, "已恢复 1 个主会话、6 个普通会话和 2 个 worker · 3 个空工位跳过 · 4 个缺少记录。"],
    [5, 6, "已恢复 1 个主会话、6 个普通会话和 2 个 worker · 3 个空工位跳过 · 4 个缺少记录 · 5 个恢复失败。"],
  ])("gives the result with %i failures and %i standalone sessions brought back", (failed, standaloneRestored, text) => {
    const result: RestoreResult = { dispatchersRestored: 1, standaloneRestored, workersRestored: 2, skipped: 3, missing: 4, failed, left: [] };

    expect(resultText(result)).toBe(text);
  });
});
