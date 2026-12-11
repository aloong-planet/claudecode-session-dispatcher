// A worker's state: the logic of the prototype "A worker's state" (task-board/worker-state), filled in from the
// prototype skill's logic template. Conventions in STATE-MACHINE.md: zero I/O, zero DOM, the panel depends on this one
// way; JSDoc keeps the types. Under file://, ES module imports are blocked by CORS, so the module hangs off window.

/** @typedef {'available'|'on_task'|'reported'|'clearing'|'uncleared'|'removed'} Status */
/**
 * One slot's worker.
 * @typedef {Object} Worker
 * @property {Status} status
 * @property {boolean} live whether a session of the slot runs
 * @property {number|null} task the task the worker holds, or whose acceptance it awaits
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

/**
 * Entry: the dispatcher opens a new worker. The empty state (no slot) is null in the panel and never enters here.
 * @returns {Worker}
 */
function initial() {
  return { status: 'available', live: true, task: null, next: 1, effect: 'open started a new session with an empty conversation', illegal: null };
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
  /** @param {(string|null)[]} parts */
  const join = (parts) => parts.filter(Boolean).join('; ');

  if (TERMINAL.has(s.status)) return deny('the slot has left the roster');

  const t = s.task === null ? '' : `#${s.task}`;
  const offline = "the worker's session is not live";
  // What a reset of the worker does to its task
  const dropped = s.status === 'on_task' ? `its dispatch of ${t} ends, and ${t} becomes ready or pending`
    : s.status === 'reported' ? `${t} stays on the board as it is and no longer waits on this worker`
    : null;
  // The task leaves the worker: the plugin clears it; a worker whose session is not live waits for open or recycle
  /** @param {string} what */
  const leaves = (what) => s.live
    ? ok({ status: 'clearing', task: null, effect: `${what}; the plugin clears the worker` })
    : ok({ status: 'uncleared', task: null, effect: `${what}; the worker's session is not live, so nothing is cleared` });

  switch (a.type) {
    // ---- The dispatcher's pool tools
    case 'open':
      if (s.live) return deny("a live session answers to the slot's name");
      return ok({ status: 'available', live: true, task: null, effect: join(['open started a new session with an empty conversation', dropped]) });
    case 'clear':
      if (!s.live) return deny(offline);
      return ok({ status: 'available', task: null, effect: join(['the dispatcher cleared the worker: a new conversation', dropped]) });
    case 'recycle':
      return ok({ status: 'available', live: true, task: null, effect: join(['recycle started a new process with an empty conversation', dropped]) });
    case 'restore':
      if (s.live) return deny("the slot's session is live");
      if (s.status === 'available') return deny('its conversation had no work in it; open starts a new session');
      return ok({ live: true, effect: 'restore resumed its conversation; the worker is in the state it had' });
    case 'close':
      return ok({ status: 'removed', live: false, task: null,
        effect: join(['the slot left the roster', s.status === 'on_task' ? `its dispatch of ${t} ends, and ${t} becomes ready or pending` : null]) });

    // ---- The task board
    case 'dispatch_new':
      if (!s.live) return deny(offline);
      if (s.status === 'on_task') return deny(`it holds the dispatch of ${t}`);
      if (s.status === 'reported') return deny(`${t} has not left it; only ${t} can be sent back to it`);
      if (s.status === 'clearing') return deny('its clear is not confirmed yet');
      if (s.status === 'uncleared') return deny('its conversation was not cleared; clear or recycle it first');
      return ok({ status: 'on_task', task: s.next, next: s.next + 1, effect: `#${s.next} is dispatched to it` });
    case 'dispatch_back':
      if (s.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (!s.live) return deny(offline);
      return ok({ status: 'on_task', effect: `${t} is sent back to it, in the same conversation` });
    case 'dispatch_elsewhere':
      if (s.status !== 'reported') return deny('it awaits the acceptance of no task');
      return leaves(`${t} is dispatched to another worker`);
    case 'report_succeeded':
    case 'report_failed':
      if (s.status !== 'on_task') return deny('it holds no dispatch');
      if (!s.live) return deny(offline);
      return ok({ status: 'reported',
        effect: `${t} ${a.type === 'report_succeeded' ? 'awaits acceptance' : 'failed'}; the worker keeps its conversation` });
    case 'accept':
      if (s.status !== 'on_task' && s.status !== 'reported') return deny('it has no task');
      return leaves(`${t} is completed${s.status === 'on_task' ? ' and its dispatch ends' : ''}`);
    case 'set_status':
      if (s.status !== 'on_task' && s.status !== 'reported') return deny('it has no task');
      return leaves(`${t}'s status is set by hand${s.status === 'on_task' ? ' and its dispatch ends' : ''}`);
    case 'gate':
      if (s.status === 'on_task') return deny(`${t} is dispatched, and gate_put refuses a dispatched task`);
      if (s.status !== 'reported') return deny('it has no task');
      return ok({ effect: `${t} waits for a decision; the worker keeps waiting with it` });

    // ---- The plugin's clear
    case 'clear_confirmed':
      if (s.status !== 'clearing') return deny("no clear of the plugin's is under way");
      return ok({ status: 'available', task: null, effect: "the plugin's clear is confirmed: a new conversation" });
    case 'clear_timeout':
      if (s.status !== 'clearing') return deny("no clear of the plugin's is under way");
      return ok({ status: 'uncleared', effect: "the plugin's clear was not confirmed within 30 seconds; the dispatcher is told" });

    // ---- The worker's session
    case 'session_ends':
      if (!s.live) return deny(offline);
      return ok({ live: false, status: s.status === 'clearing' ? 'uncleared' : s.status,
        effect: s.status === 'on_task' ? `the session ended; the dispatch of ${t} stays in force`
          : s.status === 'clearing' ? "the session ended; the plugin's clear cannot finish" : 'the session ended' });
    case 'owner_clear':
      if (!s.live) return deny(offline);
      if (s.status === 'on_task') return ok({ effect: `the owner cleared it by hand; the dispatch of ${t} stays in force, without its conversation` });
      return ok({ status: 'available', task: null,
        effect: join(['the owner cleared it by hand: a new conversation', s.status === 'reported' ? `${t} no longer waits on it` : null]) });
    case 'owner_prompt':
      if (!s.live) return deny(offline);
      return ok({ effect: 'the owner typed into its conversation; only a dispatch changes its state' });

    default:
      return deny('unknown event');
  }
}

/** One sample per event type, for the reachability query @type {Action[]} */
const ALL_ACTIONS = [
  'open', 'clear', 'recycle', 'restore', 'close',
  'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'report_succeeded', 'report_failed', 'accept', 'set_status', 'gate',
  'clear_confirmed', 'clear_timeout',
  'session_ends', 'owner_clear', 'owner_prompt',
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
    if (s === null) { out[a.type] = { legal: false, why: 'no slot yet: open a worker first' }; continue; }
    const next = reduce(s, a);
    out[a.type] = next.illegal ? { legal: false, why: next.illegal.replace(/^\S+ ignored: /, '') } : { legal: true, why: null };
  }
  return out;
}

window.StateMachine = { initial, reduce, legal, ALL_ACTIONS, TERMINAL, LABELS };
