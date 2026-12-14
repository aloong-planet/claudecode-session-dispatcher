// A worker's state: the logic of the prototype "A worker's state" (task-board/worker-state), filled in from the
// prototype skill's logic template. Conventions in STATE-MACHINE.md: zero I/O, zero DOM, the panel depends on this one
// way; JSDoc keeps the types. Under file://, ES module imports are blocked by CORS, so the module hangs off window.

/** @typedef {'available'|'on_task'|'reported'|'clearing'|'uncleared'|'removed'} Status */
/**
 * One slot's worker. Its state is its own, apart from its session's state and its task's status.
 * @typedef {Object} Worker
 * @property {Status} status
 * @property {boolean} live whether a session of the slot runs
 * @property {boolean} busy whether a turn runs in the worker's session
 * @property {number|null} task the task the worker holds, or whose acceptance it awaits
 * @property {boolean} gated whether that task has an unanswered gate
 * @property {boolean} foreign whether the worker's conversation is no longer the one its dispatch was given in
 * @property {boolean} delivered whether the plugin's clear has been delivered (it waits for the worker to be idle)
 * @property {boolean} dispatcherLive whether the dispatcher's session, whose plugin runs the clears and whose tools
 *   are the pool's and the board's, runs
 * @property {number} next the number the next new task dispatched to it gets
 * @property {string|null} effect what else the last event did, on the board or to the session
 * @property {string|null} illegal the last illegal event that was rejected (silently ignored in reality; surfaced in
 *   the prototype so the driver sees "the wrong path was blocked")
 */
/** @typedef {{type: string}} Action */

/** The set of terminal states: defined only here @type {ReadonlySet<Status>} */
const TERMINAL = new Set(['removed']);

/** Each state's name as the diagram's node shows it @type {Record<Status, string>} */
const LABELS = {
  available: '可接任务 available',
  on_task: '做任务 on_task',
  reported: '等验收 reported',
  clearing: '清理中 clearing',
  uncleared: '待清理 uncleared',
  removed: 'removed',
};

/** @type {Omit<Worker, 'status'|'effect'>} */
const BASE = { live: true, busy: false, task: null, gated: false, foreign: false, delivered: false, dispatcherLive: true, next: 1, illegal: null };

/**
 * Entry: how the slot comes to have a worker. The empty state (no slot) is null in the panel and never enters here.
 * @param {string} kind open, adopt, or the state an existing worker gets when the plugin that knows these states
 *   is first used: rollout_on_task, rollout_reported, rollout_other
 * @returns {Worker}
 */
function initial(kind) {
  switch (kind) {
    case 'adopt':
      return { ...BASE, status: 'uncleared', effect: "adopt took over a session the owner opened; its conversation is not known to be clean" };
    case 'rollout_on_task':
      return { ...BASE, status: 'on_task', task: 1, next: 2, effect: 'at rollout: an existing worker with a dispatch in force' };
    case 'rollout_reported':
      return { ...BASE, status: 'reported', task: 1, next: 2,
        effect: 'at rollout: its latest dispatch ended with its report, and #1 still awaits acceptance or has failed' };
    case 'rollout_other':
      return { ...BASE, status: 'uncleared', effect: "at rollout: any other live worker; its conversation is not known to be clean" };
    default:
      return { ...BASE, status: 'available', effect: 'open started a new session with an empty conversation' };
  }
}

/**
 * The single source of the rules. An illegal event does not throw: it returns the unchanged state with a reason.
 * @param {Worker} s
 * @param {Action} a
 * @returns {Worker}
 */
function reduce(s, a) {
  /** @param {string} why */
  const deny = (why) => ({ ...s, illegal: `${a.type} ignored: ${why}` });
  /** @param {Partial<Worker>} patch */
  const ok = (patch) => ({ ...s, illegal: null, effect: null, ...patch });
  /** @param {(string|null|false)[]} parts */
  const join = (parts) => parts.filter(Boolean).join('; ');

  if (TERMINAL.has(s.status)) return deny('the slot has left the roster');

  // The pool's and the board's tools the dispatcher calls, the dispatcher's decision, and the plugin's clear, which runs
  // in the dispatcher's plugin, all need the dispatcher's session
  if (!s.dispatcherLive && DISPATCHER_EVENTS.has(a.type)) return deny("the dispatcher's session is not live");

  const t = s.task === null ? '' : `#${s.task}`;
  const offline = "the worker's session is not live";
  const hasTask = s.status === 'on_task' || s.status === 'reported';
  // A worker with nothing: no task, no gate, its conversation its own, no clear pending
  const fresh = { task: null, gated: false, foreign: false, delivered: false };
  // What a reset of the worker does to its task
  const dropped = s.status === 'on_task' ? `its dispatch of ${t} ends, and ${t} becomes ready or pending`
    : s.status === 'reported' ? `${t} stays on the board as it is and no longer waits on a worker`
    : null;
  // The task leaves the worker. The call that made it leave returns at once; the plugin clears the worker in the
  // background, as soon as it is idle. A worker whose session is not live is left uncleared, and is not restored.
  /** @param {string} what */
  const leaves = (what) => s.live
    ? ok({ status: 'clearing', ...fresh, delivered: !s.busy && s.dispatcherLive,
      effect: `${what}; the call returns at once, and the plugin clears the worker ${s.busy ? 'as soon as its turn ends' : 'now'}` })
    : ok({ status: 'uncleared', ...fresh,
      effect: `${what}; the worker's session is not live, so nothing is cleared, and restore will not bring its conversation back` });

  switch (a.type) {
    // ---- The dispatcher's pool tools
    case 'open':
      if (s.live) return deny("a live session answers to the slot's name");
      return ok({ status: 'available', live: true, busy: false, ...fresh,
        effect: join(['open started a new session with an empty conversation, as recycle does', dropped]) });
    case 'clear':
      if (!s.live) return deny(offline);
      if (s.busy) return deny('a turn runs: clear waits up to 60 seconds for the worker to be idle, then refuses');
      return ok({ status: 'available', ...fresh,
        effect: join(['the dispatcher cleared the worker: a new conversation', s.status === 'clearing' && "the plugin's clear is no longer needed", dropped]) });
    case 'recycle':
      return ok({ status: 'available', live: true, busy: false, ...fresh,
        effect: join(['recycle started a new process with an empty conversation', s.busy && 'with force, it ended the running turn', dropped]) });
    case 'recycle_fails':
      return ok({ status: 'available', live: false, busy: false, ...fresh,
        effect: join(["recycle ended the old process, but the new session did not start; there is no conversation, and open starts one", dropped]) });
    case 'restore':
      if (s.live) return deny("the slot's session is live");
      if (s.status === 'available') return deny('its conversation had no work in it; open starts a new session');
      if (s.status === 'uncleared') return deny('its task has left it, so there is nothing to bring back; open starts a new session');
      return ok({ live: true, busy: false, foreign: false,
        effect: s.status === 'on_task' ? `restore resumed the conversation ${t} was dispatched in; the dispatch stays in force`
          : `restore resumed the conversation that reported ${t}; ${t} can still be sent back to it` });
    case 'close':
      return ok({ status: 'removed', live: false, busy: false, ...fresh,
        effect: join(['the slot left the roster', s.status === 'on_task' && `its dispatch of ${t} ends, and ${t} becomes ready or pending`,
          s.status === 'reported' && `${t} stays on the board as it is and no longer waits on a worker`]) });
    case 'compact':
      if (!s.live) return deny(offline);
      if (s.busy) return deny('a turn runs: compact waits up to 60 seconds for the worker to be idle, then refuses');
      return ok({ effect: 'compact kept the conversation and its session ID; the state does not change' });
    case 'assign':
      return ok({ effect: "assign changed the slot's task name; the state does not change" });

    // ---- The dispatcher's decision when a worker's conversation is no longer its dispatch's
    case 'resume_dispatch':
      if (s.status !== 'on_task' || !s.foreign) return deny("its conversation is the one its dispatch was given in");
      if (!s.live) return deny(`${offline}; restore brings back the conversation ${t} was dispatched in`);
      return ok({ foreign: false, busy: false,
        effect: join([`the session restarted under the slot's name, resuming the conversation ${t} was dispatched in; the dispatch stays in force`,
          s.busy && 'the turn that ran in the other conversation ended with the old process']) });

    // ---- The task board
    case 'dispatch_new':
      if (!s.live) return deny(offline);
      if (s.status === 'on_task') return deny(`it holds the dispatch of ${t}`);
      if (s.status === 'reported') return deny(`${t} has not left it; only ${t} can be sent back to it`);
      if (s.status === 'clearing') return deny("the plugin's clear is not done yet");
      if (s.status === 'uncleared') return deny('its conversation is not clean; clear or recycle it first');
      return ok({ status: 'on_task', task: s.next, next: s.next + 1,
        effect: `#${s.next} is dispatched to it; the dispatch records the conversation it was given in` });
    case 'dispatch_back':
      if (s.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (s.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      if (!s.live) return deny(offline);
      return ok({ status: 'on_task', effect: `${t} is sent back to it, in the same conversation` });
    case 'dispatch_elsewhere':
      if (s.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (s.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      return leaves(`${t} is dispatched to another worker`);
    case 'report_succeeded':
    case 'report_failed':
      if (s.status !== 'on_task') return deny('it holds no dispatch');
      if (!s.live) return deny(offline);
      return ok({ status: 'reported', foreign: false,
        effect: `${t} ${a.type === 'report_succeeded' ? 'awaits acceptance' : 'failed'}; the worker keeps the conversation that reported it` });
    case 'accept':
      if (!hasTask) return deny('it has no task');
      if (s.gated) return deny(`${t} has an unanswered gate, and task_status refuses it`);
      return leaves(`${t} is completed${s.status === 'on_task' ? ' and its dispatch ends' : ''}`);
    case 'set_status':
      if (!hasTask) return deny('it has no task');
      if (s.gated) return deny(`${t} has an unanswered gate, and task_status refuses it`);
      return leaves(`${t}'s status is set by hand${s.status === 'on_task' ? ' and its dispatch ends' : ''}`);
    case 'gate_put':
      if (s.status === 'on_task') return deny(`${t} is dispatched, and gate_put refuses a dispatched task`);
      if (s.status !== 'reported') return deny('it has no task');
      if (s.gated) return deny(`${t} already has an unanswered gate`);
      return ok({ gated: true, effect: `${t} waits for a decision; the worker keeps waiting with it` });
    case 'gate_answer':
      if (!s.gated) return deny('its task has no unanswered gate');
      return ok({ gated: false, effect: `the gate is answered; ${t} becomes ready or pending and still waits on this worker` });
    case 'task_update':
      if (!hasTask) return deny('it has no task');
      return ok({ effect: `${t}'s title, description, dependencies or tier changed; the state does not change` });

    // ---- The plugin's clear
    case 'clear_confirmed':
      if (s.status !== 'clearing') return deny("no clear of the plugin's is under way");
      if (!s.delivered) return deny('the clear waits for the worker to be idle and is not delivered yet');
      if (s.busy) return deny('a turn runs: the clear runs when the turn ends');
      return ok({ status: 'available', ...fresh, effect: "the plugin's clear is confirmed: a new conversation" });
    case 'clear_timeout':
      if (s.status !== 'clearing') return deny("no clear of the plugin's is under way");
      if (!s.delivered) return deny('the clear waits for the worker to be idle and is not delivered yet');
      return ok({ status: 'uncleared', delivered: false,
        effect: "the clear was delivered but not confirmed within 30 seconds; the plugin reports it to the dispatcher, which clears or recycles the worker by hand" });

    // ---- The dispatcher's session
    case 'dispatcher_ends':
      if (!s.dispatcherLive) return deny("the dispatcher's session is not live");
      return ok({ dispatcherLive: false, delivered: false,
        effect: s.status === 'clearing' ? "the dispatcher's session ended; the worker stays clearing, its clear kept on the board until the dispatcher's plugin starts again"
          : "the dispatcher's session ended; the worker's state is kept on the board" });
    case 'dispatcher_starts':
      if (s.dispatcherLive) return deny("the dispatcher's session is live");
      if (s.status === 'clearing') return ok({ dispatcherLive: true, delivered: !s.busy,
        effect: `the dispatcher's plugin started and took up the worker's pending clear${s.busy ? ', which waits for the turn to end' : ''}; a conversation already new and clean counts as cleared` });
      return ok({ dispatcherLive: true, effect: "the dispatcher's session started again" });

    // ---- The worker's session
    case 'turn_starts':
      if (!s.live) return deny(offline);
      if (s.busy) return deny('a turn runs already');
      if (s.status === 'available') return ok({ status: 'uncleared', busy: true,
        effect: 'a turn started in its clean conversation, on a message or what the owner typed, so the conversation has had work: it is not clean, and a task waits for a clear or recycle' });
      return ok({ busy: true, effect: 'a turn started, on a message or what the owner typed; the state does not change' });
    case 'turn_ends':
      if (!s.live) return deny(offline);
      if (!s.busy) return deny('no turn runs');
      if (s.status === 'clearing' && !s.delivered && s.dispatcherLive) return ok({ busy: false, delivered: true, effect: "the turn ended; the plugin delivers its clear now" });
      if (s.status === 'clearing' && !s.delivered) return ok({ busy: false, effect: "the turn ended; the clear waits for the dispatcher's session to start again" });
      return ok({ busy: false, effect: 'the turn ended' });
    case 'session_ends':
      if (!s.live) return deny(offline);
      if (s.status === 'clearing') return ok({ status: 'uncleared', live: false, busy: false, delivered: false,
        effect: `the session ended before the plugin's clear was done; the plugin reports it to the dispatcher${s.dispatcherLive ? '' : " once the dispatcher's session starts again"}` });
      return ok({ live: false, busy: false,
        effect: s.status === 'on_task' ? `the session ended; the dispatch of ${t} stays in force` : 'the session ended' });
    case 'owner_clear':
      if (!s.live) return deny(offline);
      if (s.busy) return deny("a turn runs: the owner's command runs when the turn ends");
      if (s.status === 'on_task') return ok({ foreign: true,
        effect: `the owner cleared it by hand: its conversation is no longer the one ${t} was dispatched in; the plugin reports it, and the dispatcher brings that conversation back or ends the dispatch` });
      return ok({ status: 'available', ...fresh,
        effect: join(['the owner cleared it by hand: a new conversation with no work in it',
          s.status === 'reported' && `${t} no longer waits on it`, s.status === 'clearing' && "this counts as the plugin's clear"]) });
    case 'owner_resume':
      if (!s.live) return deny(offline);
      if (s.busy) return deny("a turn runs: the owner's command runs when the turn ends");
      if (s.status === 'on_task') return ok({ foreign: true,
        effect: `the owner resumed another conversation in it: no longer the one ${t} was dispatched in; the plugin reports it, and the dispatcher brings that conversation back or ends the dispatch` });
      if (s.status === 'clearing') return ok({ delivered: s.dispatcherLive,
        effect: s.dispatcherLive ? "the owner resumed another conversation in it; the plugin's clear goes on, for that conversation"
          : "the owner resumed another conversation in it; the clear, for that conversation, waits for the dispatcher's session" });
      return ok({ status: 'uncleared', ...fresh,
        effect: join(['the owner resumed another conversation in it, one that has had work, so it is not clean',
          s.status === 'reported' && `${t} no longer waits on it`]) });

    default:
      return deny('unknown event');
  }
}

/** The events that need the dispatcher's session: its tools, its decision and the plugin's clear @type {ReadonlySet<string>} */
const DISPATCHER_EVENTS = new Set([
  'open', 'clear', 'recycle', 'recycle_fails', 'restore', 'close', 'compact', 'assign', 'resume_dispatch',
  'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'accept', 'set_status', 'gate_put', 'gate_answer', 'task_update',
  'clear_confirmed', 'clear_timeout',
]);

/** One sample per event type, for the reachability query @type {Action[]} */
const ALL_ACTIONS = [
  'open', 'clear', 'recycle', 'recycle_fails', 'restore', 'close', 'compact', 'assign', 'resume_dispatch',
  'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'report_succeeded', 'report_failed', 'accept', 'set_status',
  'gate_put', 'gate_answer', 'task_update',
  'clear_confirmed', 'clear_timeout',
  'dispatcher_ends', 'dispatcher_starts',
  'turn_starts', 'turn_ends', 'session_ends', 'owner_clear', 'owner_resume',
].map((type) => ({ type }));

/**
 * Admission query: which events are legal now, with a reason for each illegal one. The rules are not rewritten:
 * every event is tried through reduce.
 * @param {Worker|null} s null = no slot: every event is illegal; the only way out is entry
 * @returns {Record<string,{legal:boolean, why:string|null}>}
 */
function legal(s) {
  /** @type {Record<string,{legal:boolean, why:string|null}>} */
  const out = {};
  for (const a of ALL_ACTIONS) {
    if (s === null) { out[a.type] = { legal: false, why: 'no slot yet: choose an entry first' }; continue; }
    const next = reduce(s, a);
    out[a.type] = next.illegal ? { legal: false, why: next.illegal.replace(/^\S+ ignored: /, '') } : { legal: true, why: null };
  }
  return out;
}

window.StateMachine = { initial, reduce, legal, ALL_ACTIONS, TERMINAL, LABELS };
