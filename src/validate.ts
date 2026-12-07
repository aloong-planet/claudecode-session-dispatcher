import { SLOT_NAME } from "../plugin/hooks/pool-rule.ts";

/** A condition under which a tool declines to act, or a step it could not confirm. Its message is the tool's error text. */
export class Refusal extends Error {}

const MODEL = /^[A-Za-z0-9._[\]/:@+-]{1,128}$/;
const PERMISSION_MODES = ["auto", "acceptEdits", "default", "plan", "dontAsk"];
const EFFORTS = ["auto", "low", "medium", "high", "xhigh", "max"];

export function checkSlotName(name: string): void {
  if (!SLOT_NAME.test(name)) {
    throw new Refusal(
      `"${name}" is not a valid slot name: use 1 to 64 letters, digits, ".", "_" or "-", starting with a letter or digit.`,
    );
  }
}

export function checkModel(model: string): void {
  if (!MODEL.test(model)) {
    throw new Refusal(`"${model}" is not a valid model: use 1 to 128 letters, digits, ".", "_", "-", "[", "]", "/", ":", "@" or "+".`);
  }
}

export function checkPermissionMode(mode: string): void {
  if (!PERMISSION_MODES.includes(mode)) {
    throw new Refusal(`"${mode}" is not an allowed permission mode: use one of ${PERMISSION_MODES.join(", ")}.`);
  }
}

/** claude-session-pool::CON-003/AC-07. */
export function checkEffort(effort: string): void {
  if (!EFFORTS.includes(effort)) {
    throw new Refusal(`"${effort}" is not an allowed effort: use one of ${EFFORTS.join(", ")}.`);
  }
}

/** The task name `task` without the white space around it, which `assign` records (session-workspace::REQ-002/AC-06). */
export function checkTaskName(task: string, slot: string): string {
  const trimmed = task.trim();
  const nothing = `nothing was recorded for "${slot}"`;
  if (trimmed === "") throw new Refusal(`The task name is empty; ${nothing}.`);
  if (/[\p{Cc}\u2028\u2029]/u.test(trimmed)) throw new Refusal(`The task name holds a line break or another control character; ${nothing}.`);
  if ([...trimmed].length > TASK_NAME_MAX) throw new Refusal(`The task name is longer than ${TASK_NAME_MAX} characters; ${nothing}.`);
  return trimmed;
}

const TASK_NAME_MAX = 100;

export function checkTimeoutMinutes(minutes: number): void {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Refusal(`timeoutMinutes must be a positive number, got ${minutes}.`);
  }
}
