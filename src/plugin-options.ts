import { readFileSync } from "node:fs";

/** The entry under which Claude Code keeps the option values of the installed plugin. */
const INSTALLED = "cc-session-pool@cc-session-pool";
/** The entry from which Claude Code gives a plugin loaded with `--plugin-dir` its option values. */
const INLINE = "cc-session-pool@inline";

/**
 * The value of `--settings` for a worker that a dispatcher of the desktop app opens. It turns off Claude Code's agent
 * view (session-workspace-creation::US-001/AC-13), and gives the app's copy of the plugin the option values stored for
 * the installed plugin in the owner's user settings `userSettings` (the text of `~/.claude/settings.json`), unless that
 * entry holds none, or the text is missing or no JSON object (session-workspace::CON-004; docs/specs/session-workspace.md,
 * "Plugin options"). The app does the same for the dispatchers it starts.
 */
export function sessionSettings(userSettings: string | undefined): string {
  const options = storedOptions(userSettings);
  return JSON.stringify({ disableAgentView: true, ...(options === undefined ? {} : { pluginConfigs: { [INLINE]: { options } } }) });
}

function storedOptions(userSettings: string | undefined): object | undefined {
  if (userSettings === undefined) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(userSettings);
  } catch {
    return undefined;
  }
  const options = field(field(field(data, "pluginConfigs"), INSTALLED), "options");
  if (typeof options !== "object" || options === null || Array.isArray(options) || Object.keys(options).length === 0) return undefined;
  return options;
}

/** Read the owner's explicit choice for this launch, never a project or inline override. */
export function terminalWorkerBypassEnabled(userSettingsPath: string | undefined): boolean {
  if (!userSettingsPath) return false;
  try {
    const data: unknown = JSON.parse(readFileSync(userSettingsPath, "utf8"));
    const options = field(field(field(data, "pluginConfigs"), INSTALLED), "options");
    return field(options, "terminal_worker_bypass_permissions") === true;
  } catch {
    return false;
  }
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[name] : undefined;
}
