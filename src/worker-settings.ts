import { readFileSync } from "node:fs";
import { join } from "node:path";
import { messageOf } from "./report.ts";
import { Refusal, checkEffort, checkModel, checkPermissionMode } from "./validate.ts";

/** What a worker session starts with where no argument gives a value (claude-session-pool::REQ-009). */
export type WorkerSettings = { model: string; effort: string; permissionMode: string };

/** The worker settings without a worker settings file (claude-session-pool::REQ-009/AC-01). */
export const DEFAULT_WORKER_SETTINGS: WorkerSettings = { model: "opus", effort: "auto", permissionMode: "auto" };

const VERSION = 1;

/** The worker settings file in the state directory `root` (docs/specs/claude-session-pool.md, "Worker settings file"). */
export function workerSettingsPath(root: string): string {
  return join(root, "worker-settings.json");
}

/** The worker settings the file at `path` holds, or the defaults when there is no such file. */
export function readWorkerSettings(path: string): WorkerSettings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_WORKER_SETTINGS };
    throw unusable(path, `it cannot be read (${messageOf(error)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw unusable(path, "it is not valid JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw unusable(path, "it is not a JSON object");
  const { version, model, effort, permissionMode } = data as Record<string, unknown>;
  if (version !== VERSION) throw unusable(path, `its version is ${JSON.stringify(version)}, and this server reads version ${VERSION}`);
  const missing = Object.entries({ model, effort, permissionMode }).find(([, value]) => typeof value !== "string");
  if (missing) throw unusable(path, `its ${missing[0]} is not a text`);
  const settings = { model, effort, permissionMode } as WorkerSettings;
  try {
    checkModel(settings.model);
    checkEffort(settings.effort);
    checkPermissionMode(settings.permissionMode);
  } catch (error) {
    throw unusable(path, messageOf(error));
  }
  return settings;
}

function unusable(path: string, reason: string): Refusal {
  return new Refusal(
    `The worker settings file ${path} cannot be used: ${reason.replace(/\.$/, "")}. Nothing was opened; pass model, effort and permissionMode to start a session without it.`,
  );
}
