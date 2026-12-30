import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { compactSelfDescription } from "../plugin/hooks/compaction-limit.ts";
import { LIMITS, type Pool } from "./pool.ts";
import { type Outcome, attempt, messageOf } from "./report.ts";
import type { taskReporter } from "./task-reporter.ts";
import type { SelfCompaction } from "./self-compaction.ts";

const name = z
  .string()
  .describe("The slot's name, for example w1: 1 to 64 letters, digits, '.', '_' or '-', starting with a letter or digit.");
const model = z.string().optional().describe("Model for the new session. Default: the worker settings' model, else opus.");
const effort = z
  .string()
  .optional()
  .describe(
    "Effort for the new session: auto, low, medium, high, xhigh or max; auto gives it the effort the user chose for Claude Code. Default: the worker settings' effort, else auto.",
  );
const permissionMode = z
  .string()
  .optional()
  .describe("Permission mode for the new session: auto, acceptEdits, default, plan or dontAsk. Defaults to the worker settings (auto without a file). For fresh Terminal workers with provider/model IDs, the owner's plugin option may substitute bypassPermissions for an omitted auto mode. Pass auto explicitly to retain it.");
const force = z.boolean().optional().describe("Close the session even when it is busy or waiting, also one that waits for an answer at its start. Default: false.");

const REPORTING = "A refusal or an unconfirmed step is returned as an error whose text gives the reason.";

// claude-session-pool::REQ-008
const RESPONSIBILITIES =
  "You are the dispatcher session. Your part in a run: " +
  "1. Define the goal. Make clear the user's goal, scope and acceptance criteria. Where a ticket or spec already states " +
  "them, use them as they are. An ambiguity that would change what is delivered, decide under the user's authorization " +
  "or confirm with the user. " +
  "2. Dispatch the implementation. Hand each implementation task that can be accepted on its own, whole, to one worker " +
  "session, even when there is only one ticket. Give it the scope and the acceptance criteria; that worker session " +
  "implements, tests, fixes what review finds and delivers. " +
  "3. Handle exceptions. Worker sessions carry the routine work forward. When a worker session reports a problem, or " +
  "finds that a premise no longer holds, that the scope must change or that other tickets are affected, check the " +
  "grounds and decide how to continue within your authorization. What needs new authorization, the user decides. " +
  "4. Accept the result. Check the delivered evidence against the acceptance criteria, and trace each key judgment to " +
  "its original source. For a defect within the ticket, dispatch its task again to the worker that reported it, then send " +
  "that worker the exact failing condition to fix; when it delivers again, check the change and the acceptance criteria it " +
  "affects. Merge under the authorization rules already in place. ";

// task-board::REQ-004/AC-03, task-board::REQ-004/AC-04
const CONVERSATIONS =
  "A dispatch gives the task a conversation of its own, so clear no worker between two tasks, and send a worker what a " +
  "task needs after the task's dispatch, not before it. To have a reported task corrected, dispatch it again to the " +
  "worker that reported it: it goes on in the conversation that reported it, unless task_status has set the task since. " +
  "A worker that has reported a task can take another before that task is settled, but choose a worker that holds no task " +
  "over such a one: what that one left running for the acceptance ends with its next task. ";

const STATUS_ONLY =
  "For pool status, call only the exact function mcp__plugin_cc-session-pool_pool__status. If that exact function is missing from your callable tools, report that pool status is unavailable and stop the lookup. Never substitute compact_self or another tool. ";

/** The instructions to a dispatcher session: for one the desktop app started, also its workers' session names and `assign` (claude-session-pool::REQ-010/AC-04). */
function poolInstructions(pool: Pool): string {
  const sessionName = pool.appSessionName;
  const pooled =
    sessionName === undefined
      ? "Manages the pool of worker sessions of the dispatcher session this server is attached to: interactive Claude Code " +
        "sessions in Terminal windows, started in the dispatcher session's directory. "
      : "Manages the pool of worker sessions of the dispatcher session this server is attached to: interactive Claude Code " +
        "sessions in tmux sessions of the desktop app, started in the dispatcher session's directory. The tools name a " +
        `worker by its slot name; for a cross-session message, the worker of slot <slot> answers to the session name "${sessionName}.<slot>", ` +
        "which init, open, recycle and restore give. Name the work you give a worker with assign before you send the worker that work. " +
        // session-workspace-idle-stop::US-004/AC-03
        "The desktop app hibernates a worker that stays idle too long: its session ends, and its slot, its conversation and its dispatch are kept; status says which slots are hibernated. " +
        "task_dispatch to a hibernated worker starts its session. Before you send a hibernated worker any other message than a dispatch's text, bring it back with restore naming its slot. ";
  return (
    RESPONSIBILITIES +
    "Keep the run's tasks on the board. Dispatch with task_dispatch and pass its returned text in the message handing over the work. " +
    CONVERSATIONS +
    "Once work is merged under the authorization rules in place, accept it with task_status. Answer a gate only with the owner's decision or under the owner's authorization. " +
    STATUS_ONLY +
    pooled +
    "A pool tool acts only on slots in the pool's roster. compact_self compacts the conversation of this session itself. " +
    REPORTING
  );
}

const SELF_INSTRUCTIONS =
  "Offers task_report to settle the dispatch held by this session, and compact_self to compact its own conversation. It " +
  "reaches no other session. " +
  REPORTING;

/** What a server offers: the self-compaction of the attached session, and a pool's operations when that session is a dispatcher session. */
export type Offer = { selfCompaction: SelfCompaction; report: ReturnType<typeof taskReporter>; pool?: Pool };

/** The MCP server that offers these operations as tools. */
export function createServer({ selfCompaction, pool, report }: Offer): McpServer {
  const server = new McpServer(
    { name: "claude-session-pool", version: "0.1.0" },
    { instructions: pool ? poolInstructions(pool) : SELF_INSTRUCTIONS },
  );

  server.registerTool(
    "compact_self",
    {
      description: compactSelfDescription(selfCompaction.floor),
      inputSchema: {},
    },
    async () => reply(await selfCompaction.request()),
  );
  if (pool) registerPoolTools(server, pool);
  else server.registerTool("task_report", {
    description: "Report failed only when you could not finish the task. Report finished work whose checks found problems as succeeded, with the problems in the summary.",
    inputSchema: { dispatch: z.string(), outcome: z.string(), summary: z.string() },
  }, async (args) => reply(await attempt(() => report(args))));

  return server;
}

function registerPoolTools(server: McpServer, pool: Pool): void {
  // Declared deferred, so that the plugin's mod, which has Claude Code send them at once, changes Claude Code's own placement:
  // Claude Code takes a mod's placement only as such a change (2.1.327).
  const placement = { "anthropic/alwaysLoad": false };
  // What hosts a worker session: a Terminal window and its tab, or for a dispatcher session the desktop app started, a
  // tmux session of the app's (claude-session-pool::REQ-010/AC-01).
  const { window, tab } = pool.startedByApp
    ? { window: "tmux session of the desktop app", tab: "tmux pane" }
    : { window: "Terminal window", tab: "Terminal tab" };
  server.registerTool(
    "init",
    {
      description: `Open several worker sessions, one per name, each in its own ${window}. Continues past a name that fails and reports every outcome.`,
      _meta: placement,
      inputSchema: { names: z.array(z.string()).describe("Slot names to open, in order."), model, effort, permissionMode },
    },
    async (args) => reply(await pool.init(args)),
  );
  server.registerTool(
    "open",
    {
      description: `Open one worker session in a new ${window} under this name, wait until it is idle and add it to the roster.`,
      _meta: placement,
      inputSchema: { name, model, effort, permissionMode },
    },
    async (args) => reply(await pool.open(args)),
  );
  // session-workspace::REQ-002/AC-02
  if (!pool.startedByApp) {
    server.registerTool(
      "adopt",
      {
        description: "Add a session the owner opened by hand, in this directory and in a Terminal window, to the roster.",
        _meta: placement,
        inputSchema: { name },
      },
      async (args) => reply(await pool.adopt(args)),
    );
  }
  server.registerTool(
    "status",
    {
      description: `List every slot with its state: idle, busy, waiting (and for what), gone${pool.startedByApp ? " (and whether hibernated)" : ""} or ambiguous; and with the task of the task board it is on or has reported, if it holds one, and whether its session has gone to another conversation than that task's.`,
      _meta: placement,
      inputSchema: {},
    },
    async () => reply(await pool.status()),
  );
  server.registerTool(
    "clear",
    {
      description:
        `Reset a slot's conversation with /clear, for work that is no task of the task board: task_dispatch gives each task a conversation of its own. Where the plugin's hooks run in the slot's session, leaves an order that the plugin's mod runs and types nothing; otherwise types /clear into its ${tab}. Returns once the slot's session ID has changed, and says which way it was delivered.`,
      _meta: placement,
      inputSchema: { name },
    },
    async (args) => reply(await pool.clear(args)),
  );
  server.registerTool(
    "compact",
    {
      description: `Compact a slot's conversation by typing /compact into its ${tab}. Returns once its transcript records the compaction, or 'unconfirmed' with the reason.`,
      _meta: placement,
      inputSchema: { name, timeoutMinutes: z.number().optional().describe(`How long to wait for the compaction. Default: ${LIMITS.compactDefaultMinutes}.`) },
    },
    async (args) => reply(await pool.compact(args)),
  );
  server.registerTool(
    "close",
    {
      description: `End a slot's session and remove the slot from the roster. Closes the ${window} only when this server opened it for the session being ended, it has no other tab, and no process is left in its tab within ${LIMITS.windowEmptyMs / 1000} seconds of the session ending; otherwise leaves it open and says so, naming any processes left.`,
      _meta: placement,
      inputSchema: { name, force },
    },
    async (args) => reply(await pool.close(args)),
  );
  server.registerTool(
    "recycle",
    {
      description: "Close a slot's session and open a new one under the same name: a new process and an empty conversation.",
      _meta: placement,
      inputSchema: { name, force, model, effort, permissionMode },
    },
    async (args) => reply(await pool.recycle(args)),
  );
  server.registerTool(
    "restore",
    {
      description:
        `Bring back the conversations of slots whose sessions are gone: each in a new ${window} under the slot's name, resuming the conversation of the task the slot holds or, when it holds none, the one the pool's look record names, when that conversation had work in it. Without names, acts on every such slot${pool.startedByApp ? " that is not hibernated" : ""} and names the other gone slots as not restored. With names, also ends the session of a live slot that has gone to another conversation than its task's, and resumes the task's where that session ran. A restored session starts idle and is sent nothing.`,
      _meta: placement,
      inputSchema: {
        names: z.array(z.string()).optional().describe("Slot names to restore, in order. Default: every gone slot whose conversation had work in it."),
        force: z.boolean().optional().describe("End a named slot's session for its task's conversation even while a turn runs in it. Default: false."),
        model: z.string().optional().describe("Model for the restored sessions. Default: the one the roster records for the slot, else none is passed."),
        effort: z
          .string()
          .optional()
          .describe("Effort for the restored sessions: auto, low, medium, high, xhigh or max. Default: the one the roster records for the slot, else none is passed."),
        permissionMode: z
          .string()
          .optional()
          .describe("Permission mode for the restored sessions: auto, acceptEdits, default, plan or dontAsk. Default: the one the roster records for the slot, else none is passed."),
      },
    },
    async (args) => reply(await pool.restore(args)),
  );
  // session-workspace::REQ-002/AC-04
  if (pool.startedByApp) {
    server.registerTool(
      "assign",
      {
        description:
          "Record the task name of the work you give a slot's worker, which the desktop app shows as the worker's title while it works without a task of the board. Call it before you send the worker that work; it sends the worker nothing. open, clear, recycle and close drop the task name.",
        _meta: placement,
        inputSchema: { name, task: z.string().describe("A short name of the work, shown beside the worker in the desktop app.") },
      },
      async (args) => reply(await pool.assign(args)),
    );
  }
  server.registerTool(
    "release",
    {
      description: "Remove a slot from the roster without touching its session, for example to undo an adopt.",
      _meta: placement,
      inputSchema: { name },
    },
    async (args) => reply(await pool.release(args)),
  );
  registerBoardTools(server, pool, placement);
}

const taskNumber = z.number().int().positive().describe("The task's number on the board.");

/** task-board::REQ-004/AC-01: the tools with which a dispatcher session keeps its run's tasks on the pool's task board. */
function registerBoardTools(server: McpServer, pool: Pool, placement: Record<string, unknown>): void {
  const { board } = pool;
  const noneRuns = pool.startedByApp ? "none runs, as for a hibernated worker" : "none runs";
  server.registerTool("task_dispatch", {
    description:
      "Dispatch a task to a registered slot, in a conversation of the task's own: a new one or, when that slot gave the task's latest report and task_status has not set the task since, the one that reported it. " +
      "Where the slot's session is not in that conversation, ends the session, with what it still runs in the background, and starts another in its place under the same name; refuses while a turn or a compaction runs there. " +
      `Starts one where ${noneRuns}. Returns in which conversation the task is, the dispatch ID and the text for you to send; sends the worker nothing.`,
    _meta: placement, inputSchema: { task: taskNumber, slot: name },
  }, async (args) => reply(await pool.dispatch(args)));
  server.registerTool(
    "task_create",
    {
      description:
        "Add a task to the pool's task board and return its number. The new task starts pending if any dependency is not completed, and ready otherwise. A refusal adds nothing.",
      _meta: placement,
      inputSchema: {
        title: z.string().describe("The task's title; not empty."),
        description: z.string().optional().describe("What the task is."),
        dependsOn: z.array(z.number().int().positive()).optional().describe("The numbers of the tasks this task depends on; each must be on the board."),
        tier: z.string().optional().describe("The task's risk tier: light, standard or core."),
      },
    },
    async (args) => reply(await pool.writeBoard(() => board.create(args))),
  );
  server.registerTool(
    "task_update",
    {
      description:
        "Change a task's title, description, dependencies or tier; give at least one. An empty description removes the description, and the tier none removes the tier. A change of dependencies that names a task not on the board, or makes the task depend on itself directly or through other tasks, is refused and changes nothing. After a change of dependencies a pending or ready task is pending or ready as task_create decides; a task in another status keeps its status.",
      _meta: placement,
      inputSchema: {
        task: taskNumber,
        title: z.string().optional().describe("The new title; not empty."),
        description: z.string().optional().describe("The new description; empty text removes it."),
        dependsOn: z.array(z.number().int().positive()).optional().describe("The numbers of the tasks this task depends on from now on, in place of its present ones."),
        tier: z.string().optional().describe("The new risk tier: light, standard or core; none removes it."),
      },
    },
    async (args) => reply(await pool.writeBoard(() => board.update(args))),
  );
  server.registerTool(
    "task_status",
    {
      description:
        "Set a task to completed, failed or ready unless it is gated. Ready gives pending instead while one of the task's dependencies is not completed. Completing a task makes the pending tasks that depend on it and have all their dependencies completed ready; reopening a completed task sends its ready dependents back to pending.",
      _meta: placement,
      inputSchema: { task: taskNumber, status: z.string().describe("completed, failed or ready.") },
    },
    async (args) => reply(await pool.writeBoard(() => board.setStatus(args))),
  );
  server.registerTool(
    "gate_put",
    {
      description: "Hold a pending, ready, awaiting_acceptance or failed task for a decision. Give a question and optionally at least two options.",
      _meta: placement,
      inputSchema: { task: taskNumber, question: z.string(), options: z.array(z.string()).min(2).optional() },
    },
    async (args) => reply(await pool.writeBoard(() => board.putGate(args))),
  );
  server.registerTool(
    "gate_answer",
    {
      description: "Record the answer to a task's unanswered decision gate. If it has options, use one of them. The task becomes pending or ready by its dependencies.",
      _meta: placement,
      inputSchema: { task: taskNumber, answer: z.string() },
    },
    async (args) => reply(await pool.writeBoard(() => board.answerGate(args))),
  );
  server.registerTool(
    "board",
    {
      description: "List every task on the pool's task board in number order, with its status, tier, dependencies, description, the slot that holds it and whether that slot is on it or has reported it, latest task report and decision gates.",
      _meta: placement,
      inputSchema: {},
    },
    () => settle(() => board.list()),
  );
}

/** The outcome of a board operation, which returns its text or throws the reason it refused. */
function settle(operation: () => string) {
  try {
    return reply({ ok: true, text: operation() });
  } catch (error) {
    return reply({ ok: false, text: messageOf(error) });
  }
}

function reply(outcome: Outcome) {
  return { content: [{ type: "text" as const, text: outcome.text }], isError: !outcome.ok };
}
