import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { HookRecord } from "../plugin/hooks/pool-rule.ts";
import { ClaudeCli } from "./adapters/claude-cli.ts";
import { run } from "./adapters/exec.ts";
import { FileTranscripts, type NameState } from "./adapters/transcripts.ts";
import { canonical } from "./pool-directory.ts";
import type { PluginLister, SessionEntry, SessionLister } from "./ports.ts";
import { messageOf } from "./report.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";
import { Refusal } from "./validate.ts";
import { WakeState } from "./wake.ts";

export type StartupDeps = {
  /** The directory the start-up command is run in. */
  directory: string;
  /** The absolute path of the plugin's directory. */
  pluginDirectory: string;
  sessions: SessionLister;
  /** The hook record of a session's process, if it has one. */
  hookRecord: (pid: number) => HookRecord | undefined;
  /** The installed plugins, as seen from `directory`. */
  plugins: PluginLister;
  /** A path with its symbolic links resolved, or the path as given when it cannot be resolved. */
  realPath: (path: string) => string;
  /** Whether the transcript of a session shows a name that was given to it. */
  nameState: (sessionId: string) => NameState;
  /** Prints one line for the person who ran the command. */
  notice: (line: string) => void;
};

/** The plugin's ID in Claude Code: the plugin and the marketplace in the repository, both named `cc-session-pool`. */
const PLUGIN_ID = "cc-session-pool@cc-session-pool";

/**
 * Options with which the session may not load the plugin from its installation although the listing says it is
 * enabled: they leave out the user's settings or add settings of their own.
 */
const CHANGES_THE_SETTINGS = new Set(["--restricted", "--setting-sources", "--settings"]);

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Options with which no interactive session starts in this terminal. */
const STARTS_NONE_HERE = new Set(["-p", "--print", "--bg", "--background", "--cloud", "--environment", "--desktop", "-h", "--help", "-v", "--version"]);

/** Options with which the session starts in a worktree, which is then its pool directory in place of the one the command is run in. */
const STARTS_IN_A_WORKTREE = new Set(["-w", "--worktree"]);

/** Options with which the command adds no name. */
const LEAVES_THE_NAME_ALONE = new Set([
  // A name is given.
  ...["-n", "--name"],
  // A session is resumed whose transcript the command cannot look up from the arguments, or a resumed session is copied.
  ...["-c", "--continue", "--from-pr", "--teleport", "--fork-session"],
  ...STARTS_NONE_HERE,
]);

/**
 * The arguments the start-up command adds after the ones it was given: a name where the dispatcher session would
 * otherwise get a generated one, then the plugin, loaded for this session only, unless the session gets this
 * repository's plugin from an installation. Refuses to start a second dispatcher session in the directory.
 */
export async function startupArguments(given: string[], deps: StartupDeps): Promise<string[]> {
  // The path travels to `claude` on a line of its own, so a line break in it would turn into further arguments.
  if (/\p{Cc}/u.test(deps.pluginDirectory)) {
    throw new Refusal(
      `The path of the plugin's directory, ${JSON.stringify(deps.pluginDirectory)}, contains a control character, so it could not be passed to claude. Nothing was started.`,
    );
  }
  const sharesTheDirectory = !hasOption(given, STARTS_NONE_HERE) && !hasOption(given, STARTS_IN_A_WORKTREE);
  const sessions = sharesTheDirectory ? await sessionsWithNoDispatcherHere(deps) : undefined;
  const plugin = (await isInstalledHere(given, deps)) ? [] : ["--plugin-dir", deps.pluginDirectory];
  // One word, so that a name that starts with a hyphen is not read as an option.
  return callsForDefaultName(given, deps) ? [`--name=${await defaultName(deps, sessions)}`, ...plugin] : plugin;
}

/**
 * The sessions on this Mac, once none of them is a dispatcher session of the start-up command whose pool directory is this
 * directory (claude-session-pool-startup::REQ-003): the two would share the pool. Such a session is known by its hook
 * record. One that names another session ID than the listing was left by an ended process whose ID another now has.
 */
async function sessionsWithNoDispatcherHere(deps: StartupDeps): Promise<SessionEntry[]> {
  let sessions: SessionEntry[];
  try {
    sessions = await deps.sessions.list();
  } catch (error) {
    throw new Refusal(
      `The sessions on this Mac could not be listed (${messageOf(error)}), so it could not be checked whether a dispatcher session already runs in this directory. Nothing was started.`,
    );
  }
  const here = deps.realPath(deps.directory);
  for (const { pid, sessionId, name } of sessions) {
    const record = pid === undefined ? undefined : deps.hookRecord(pid);
    if (record === undefined || record.sessionId !== sessionId || record.poolDirectory !== here) continue;
    throw new Refusal(
      `A dispatcher session already runs in ${here}: pid ${pid}, ${name === undefined ? "without a name" : `named "${name}"`}. Nothing was started. Go on in that session, or end it first.`,
    );
  }
  return sessions;
}

/**
 * Whether the session gets the plugin from an installation: one enabled in the directory and read from this
 * repository's plugin directory, with no option given that changes which settings the session reads.
 */
async function isInstalledHere(given: string[], deps: StartupDeps): Promise<boolean> {
  if (hasOption(given, CHANGES_THE_SETTINGS)) return false;
  try {
    const entries = (await deps.plugins.installed()).filter((entry) => entry.id === PLUGIN_ID);
    const unreadable = entries.find((entry) => typeof entry.enabled !== "boolean");
    if (unreadable) throw new Error(`\`claude plugin list --json\` printed ${JSON.stringify(unreadable.enabled)} for whether ${PLUGIN_ID} is enabled`);
    const here = deps.realPath(deps.pluginDirectory);
    return entries.some((entry) => entry.enabled === true && entry.readFromFolder !== undefined && deps.realPath(entry.readFromFolder) === here);
  } catch (error) {
    deps.notice(`claude-dispatcher: it could not be found out whether the ${PLUGIN_ID} plugin is installed (${messageOf(error)}), so it is loaded for this session with --plugin-dir.`);
    return false;
  }
}

function callsForDefaultName(given: string[], deps: StartupDeps): boolean {
  if (hasOption(given, LEAVES_THE_NAME_ALONE)) return false;
  const resume = resumeOption(given);
  if (!resume) return true;
  if (resume.value === undefined || !SESSION_ID.test(resume.value)) return false;
  const state = deps.nameState(resume.value);
  if (state === "unknown") {
    deps.notice(`claude-dispatcher: the transcript of session ${resume.value} could not be found or read, so no name was added.`);
  }
  return state === "unnamed";
}

function hasOption(given: string[], options: ReadonlySet<string>): boolean {
  return given.some((argument) => options.has(optionIn(argument)));
}

/** The option an argument gives, without a value that is attached to it with `=`. */
function optionIn(argument: string): string {
  const attached = argument.startsWith("--") ? argument.indexOf("=") : -1;
  return attached === -1 ? argument : argument.slice(0, attached);
}

/** The resume option among the arguments, with the value it was given, if any. */
function resumeOption(given: string[]): { value?: string } | undefined {
  for (const [index, argument] of given.entries()) {
    if (argument.startsWith("--resume=")) return { value: argument.slice("--resume=".length) };
    if (argument === "--resume" || argument === "-r") {
      const next = given[index + 1];
      return next === undefined || next.startsWith("-") ? {} : { value: next };
    }
  }
  return undefined;
}

/** The default name, checked against the live sessions: against `sessions` where they have been listed already. */
async function defaultName(deps: StartupDeps, sessions?: SessionEntry[]): Promise<string> {
  const directoryName = basename(deps.directory);
  if (directoryName === "") {
    throw new Refusal(`The directory ${deps.directory} has no name, so no session name was built from it. Nothing was started. Pass -n <name>.`);
  }
  // The name travels to `claude` on a line of its own, so a line break in it would turn into further arguments.
  if (/\p{Cc}/u.test(directoryName)) {
    throw new Refusal("The name of this directory contains a control character, so no session name was built from it. Nothing was started. Pass -n <name>.");
  }
  const name = `${directoryName}-dispatcher`;
  try {
    sessions ??= await deps.sessions.list();
  } catch (error) {
    throw new Refusal(
      `The sessions on this Mac could not be listed (${messageOf(error)}), so it could not be checked whether a live session already answers to "${name}". Nothing was started. Pass -n <name> to choose the name yourself.`,
    );
  }
  const taken = sessions.find((session) => session.pid !== undefined && session.name === name);
  if (taken) {
    throw new Refusal(
      `A live session already answers to "${name}" (pid ${taken.pid}, in ${taken.cwd}). Nothing was started. Pass -n <name> to start under another name.`,
    );
  }
  return name;
}

/** Prints the added arguments, one to a line, for the start-up command to read; on a refusal prints the reason and fails. */
export async function main(given: string[]): Promise<void> {
  try {
    const transcripts = new FileTranscripts(join(homedir(), ".claude", "projects"));
    const wake = new WakeState(STATE_DIRECTORY);
    const added = await startupArguments(given, {
      directory: process.cwd(),
      pluginDirectory: join(dirname(import.meta.dirname), "plugin"),
      sessions: new ClaudeCli(run),
      hookRecord: (pid) => wake.hookRecord(pid),
      plugins: new ClaudeCli(run),
      realPath: canonical,
      nameState: (sessionId) => transcripts.nameState(sessionId),
      notice: (line) => console.error(line),
    });
    process.stdout.write(added.map((argument) => `${argument}\n`).join(""));
  } catch (error) {
    console.error(`claude-dispatcher: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
