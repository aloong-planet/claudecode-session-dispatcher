import { chmodSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { settle } from "./support/mod-engine.ts";
import { afterEach, expect, it } from "vitest";
import { dispatcher } from "./support/dispatcher-mod.ts";
import { cleanUpTemporaryDirectories } from "./support/temporary.ts";

afterEach(cleanUpTemporaryDirectories);

it.each([undefined, "desk"])("watches its pool on each start, batches arrivals, and remembers accepted prompts across reload (%s)", async app => {
  const pool = await dispatcher([], { app });
  const { mod, noticeDirectory, leaveNotice } = pool;
  for (const source of ["startup", "clear"]) expect(await mod.classicStart(source)).toHaveProperty("watchPaths", [`${mod.home}/.claude-session-pool/clear-orders`, noticeDirectory]);
  await mod.fileChanged(leaveNotice("111111111111", { summary: "First" }));
  mod.time.now += 29_999;
  await mod.fileChanged(leaveNotice("222222222222", { summary: "Second", sessionId: null }));
  expect(mod.prompts).toEqual([]);
  mod.time.now++;
  await mod.runTimers(30_000);
  expect(mod.prompts).toHaveLength(1);
  expect(mod.prompts[0]).toMatch(/reported it done: First\n- #2 Verify: wa reported it done: Second/);
  await mod.reload();
  leaveNotice("333333333333", { summary: "After reload" });
  await pool.looks();
  mod.time.now += 30_000;
  await mod.runTimers(30_000);
  expect(mod.prompts).toHaveLength(2);
  expect(mod.prompts[1]).toContain("After reload");
  expect(mod.prompts[1]).not.toMatch(/First|Second/);
});

it.each(["drop", "reject", "hold"] as const)("keeps due notices when the host answers a prompt with %s", async answer => {
  const { mod, leaveNotice, looks } = await dispatcher([]);
  mod.promptAnswer.kind = answer;
  await mod.fileChanged(leaveNotice("aaaaaaaaaaaa"));
  mod.time.now += 30_000;
  await mod.runTimers(30_000);
  expect(mod.prompts).toHaveLength(1);
  mod.promptAnswer.kind = "take";
  await looks();
  if (answer === "hold") {
    expect(mod.prompts).toHaveLength(1);
    await mod.promptAnswer.takeHeld();
    await looks();
    expect(mod.prompts).toHaveLength(1);
  } else expect(mod.prompts).toEqual([mod.prompts[0], mod.prompts[0]]);
});

it.each([false, true])("rechecks a batch after a slow look crosses its deadline (notice removed: %s)", async removed => {
  const { mod, leaveNotice } = await dispatcher([]);
  mod.time.now += 40_000;
  const path = leaveNotice("aaaaaaaaaaaa");
  await mod.fileChanged(path);
  mod.time.now += 20_000;
  mod.listing.held = true;
  await mod.look();
  mod.time.now += 10_000;
  if (removed) unlinkSync(path);
  await mod.runTimers(30_000);
  mod.listing.held = false;
  mod.listing.release();
  await settle();
  expect(mod.prompts).toHaveLength(removed ? 0 : 1);
});

it.each([true, false])("reports new notices with an unwritable ledger; retry before reload: %s", async retry => {
  const { mod, noticeDirectory, leaveNotice, looks } = await dispatcher([]);
  await mod.fileChanged(leaveNotice("aaaaaaaaaaaa", { summary: "First" }));
  chmodSync(noticeDirectory, 0o500);
  try {
    mod.time.now += 30_000;
    await mod.runTimers(30_000);
    expect(mod.prompts).toHaveLength(1);
    chmodSync(noticeDirectory, 0o700);
    const path = leaveNotice("bbbbbbbbbbbb", { summary: "Second" });
    chmodSync(noticeDirectory, 0o500);
    await mod.fileChanged(path);
    await looks();
    expect(mod.prompts).toHaveLength(2);
    expect(mod.prompts[1]).toContain("Second");
    expect(mod.prompts[1]).not.toContain("First");
  } finally { chmodSync(noticeDirectory, 0o700); }
  if (retry) await looks();
  await mod.reload();
  await looks(3);
  expect(mod.prompts).toHaveLength(retry ? 2 : 3);
  if (!retry) expect(mod.prompts[2]).toMatch(/First[\s\S]*Second/);
});

it("a second dispatcher skips a notice already reported into their shared directory", async () => {
  const first = await dispatcher([]);
  const second = await dispatcher([]);
  await first.mod.fileChanged(first.leaveNotice("aaaaaaaaaaaa"));
  mkdirSync(dirname(second.noticeDirectory), { recursive: true });
  symlinkSync(first.noticeDirectory, second.noticeDirectory);
  first.mod.time.now += 30_000;
  await first.mod.runTimers(30_000);
  expect(first.mod.prompts).toHaveLength(1);
  await second.looks(2);
  expect(second.mod.prompts).toEqual([]);
  await second.mod.fileChanged(second.leaveNotice("bbbbbbbbbbbb"));
  second.mod.time.now += 30_000;
  await second.mod.runTimers(30_000);
  expect(second.mod.prompts).toHaveLength(1);
});
