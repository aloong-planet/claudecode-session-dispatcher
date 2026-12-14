// A worker's state: the logic of the prototype "A worker's state" (task-board/worker-state), filled in from the
// prototype skill's logic template. Conventions in STATE-MACHINE.md: zero I/O, zero DOM, the panel depends on this one
// way; JSDoc keeps the types. Under file://, ES module imports are blocked by CORS, so the module hangs off window.
//
// The worker's state is not stored. The board keeps only what nothing else can tell later (the conversation each
// dispatch was given in, the conversation that reported, the moment its task left the worker); the session listing
// and the activity records tell the rest (whether a session runs, its conversation, whether a turn runs, whether a
// conversation has had work and when). `derive` reads the state from these facts, whenever it is asked.

/** @typedef {'available'|'on_task'|'reported'|'clearing'|'uncleared'|'removed'} Status */
/**
 * The slot's latest ended dispatch, as the board keeps it.
 * @typedef {Object} Ended
 * @property {number} task
 * @property {number|null} conv the conversation it was given in (null: recorded before the board kept it)
 * @property {'report'|'status'|'clear'|'recycle'|'close'|'release'} endedBy
 * @property {number|null} reportConv the conversation that reported, for a dispatch ended by its report
 * @property {boolean} released whether its task has left the worker after its report
 * @property {number|null} leftAt the moment its task left the worker (logical clock), for a clear owed then
 * @property {number|null} leftConv the conversation that clear is owed for: the task's own conversation, or, where the
 *   board does not have it (recorded before it kept conversations), the one the slot had when the task left
 */
/**
 * The facts about one slot. Conversations are numbered; `convs` says of each whether it has had work and when its
 * latest turn started.
 * @typedef {Object} Facts
 * @property {boolean} inRoster
 * @property {boolean} live whether a session of the slot runs
 * @property {boolean} busy whether a turn runs in it (by the activity record; background work does not count)
 * @property {number|null} conv the live session's conversation
 * @property {number|null} seenConv the conversation the slot was last seen with, kept while it is not live
 * @property {Record<number, {worked: boolean, lastTurn: number}>} convs
 * @property {{task: number, conv: number|null}|null} inForce the dispatch in force and the conversation it was given in
 * @property {Ended|null} last
 * @property {boolean} gated whether the task of `inForce` or `last` has an unanswered gate
 * @property {boolean} dispatcherLive whether the dispatcher's session, which runs the plugin's clears and calls the
 *   pool's and the board's tools, runs
 * @property {boolean} stuck whether a clear owed for 10 minutes has been reported
 * @property {number} tick the logical clock
 * @property {number} nextConv
 * @property {number} next the number the next new task gets
 * @property {string|null} effect what the last event did, and what the dispatcher is told
 * @property {string|null} illegal the last illegal event that was rejected (silently ignored in reality)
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

// ---------- Reading the state from the facts ----------

/** The conversation the slot has now, or had when last seen @param {Facts} f */
const current = (f) => (f.live ? f.conv : f.seenConv);
/** @param {Facts} f @param {number|null} c */
const worked = (f, c) => c !== null && !!f.convs[c]?.worked;
/** Whether the slot's latest dispatch ended with its report and its task has not left the worker @param {Facts} f */
const awaiting = (f) => !!f.last && f.last.endedBy === 'report' && !f.last.released;
/**
 * The conversation a clear is owed for: the one the task left, when its dispatch was ended by `task_status`, or its
 * report was followed by the task leaving. Null when no clear is owed.
 * @param {Facts} f
 */
const owedConv = (f) => {
  const l = f.last;
  if (!l || l.leftAt === null) return null;
  return l.endedBy === 'status' || (l.endedBy === 'report' && l.released) ? l.leftConv : null;
};

/**
 * The worker's state, read from the facts.
 * @param {Facts} f
 * @returns {{status: Status, foreign: boolean, taskConv: number|null}}
 */
function derive(f) {
  if (!f.inRoster) return { status: 'removed', foreign: false, taskConv: null };
  const c = current(f);
  if (f.inForce) {
    const tc = f.inForce.conv;
    return { status: 'on_task', foreign: tc !== null && c !== null && c !== tc, taskConv: tc };
  }
  const owed = owedConv(f);
  // A clear is owed while the slot still has that conversation, it has had work, and nobody has worked in it since
  // the task left; a conversation the task left without any work in it is clean already
  if (owed !== null && c === owed && worked(f, owed)) {
    const since = f.convs[owed]?.lastTurn ?? -1;
    return { status: since > /** @type {number} */ (f.last?.leftAt) ? 'uncleared' : 'clearing', foreign: false, taskConv: owed };
  }
  if (awaiting(f)) {
    const rc = /** @type {Ended} */ (f.last).reportConv;
    return { status: 'reported', foreign: rc !== null && c !== null && c !== rc, taskConv: rc };
  }
  return { status: worked(f, c) ? 'uncleared' : 'available', foreign: false, taskConv: null };
}

// ---------- Entry ----------

/** @returns {Facts} */
const base = () => ({ inRoster: true, live: true, busy: false, conv: 1, seenConv: 1, convs: { 1: { worked: false, lastTurn: -1 } },
  inForce: null, last: null, gated: false, dispatcherLive: true, stuck: false, tick: 0, nextConv: 2, next: 1, effect: null, illegal: null });

/**
 * How the slot comes to have a worker: open, adopt, or, when the plugin that reads these states is first used, an
 * existing worker whose dispatches and reports were recorded without their conversations.
 * @param {string} kind open | adopt | rollout_on_task | rollout_reported | rollout_other
 * @returns {Facts}
 */
function initial(kind) {
  const f = base();
  switch (kind) {
    case 'adopt':
      f.convs[1] = { worked: true, lastTurn: 0 };
      return { ...f, effect: 'adopt took over a session the owner opened, whose conversation has had work' };
    case 'rollout_on_task':
      return { ...f, convs: { 1: { worked: true, lastTurn: 0 } }, inForce: { task: 1, conv: null }, next: 2,
        effect: 'at rollout: a dispatch in force, recorded without its conversation, so a change of conversation cannot be told' };
    case 'rollout_reported':
      return { ...f, convs: { 1: { worked: true, lastTurn: 0 } }, next: 2,
        last: { task: 1, conv: null, endedBy: 'report', reportConv: null, released: false, leftAt: null, leftConv: null },
        effect: "at rollout: the task's latest dispatch was this slot's and ended with its report; recorded without its conversation" };
    case 'rollout_other':
      f.convs[1] = { worked: true, lastTurn: 0 };
      return { ...f, effect: 'at rollout: no task with it, and its conversation has had work' };
    default:
      return { ...f, effect: 'open started a new session with an empty conversation' };
  }
}

// ---------- The rules ----------

/** The events the dispatcher's session must run for: its tools, its decisions and the plugin's clear */
const DISPATCHER_EVENTS = new Set([
  'open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore', 'close', 'release', 'compact', 'assign',
  'resume_task', 'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'accept', 'set_status', 'gate_put', 'gate_answer',
  'task_update', 'clear_confirmed', 'clear_retry',
]);

/**
 * The single source of the rules. An illegal event does not throw: it returns the unchanged facts with a reason.
 * @param {Facts} f
 * @param {Action} a
 * @returns {Facts}
 */
function reduce(f, a) {
  /** @param {string} why */
  const deny = (why) => ({ ...f, illegal: `${a.type} ignored: ${why}` });
  /** @param {(string|null|false|undefined)[]} parts */
  const join = (parts) => parts.filter(Boolean).join('; ');

  if (!f.inRoster) return deny('the slot has left the roster');
  if (!f.dispatcherLive && DISPATCHER_EVENTS.has(a.type)) return deny("the dispatcher's session is not live");

  const before = derive(f);
  const t = f.inForce ? `#${f.inForce.task}` : f.last ? `#${f.last.task}` : '';
  const offline = "the worker's session is not live";
  const tick = f.tick + 1;
  /** A copy of the facts to change, the clock advanced @type {Facts} */
  const g = { ...f, tick, convs: { ...f.convs }, last: f.last && { ...f.last }, illegal: null, effect: null };
  /** A new conversation with no work in it */
  const fresh = () => { const n = g.nextConv++; g.convs[n] = { worked: false, lastTurn: -1 }; return n; };
  /** A conversation the owner resumes: an old one, other than the task's, that has had work */
  const old = () => { const n = g.nextConv++; g.convs[n] = { worked: true, lastTurn: tick - 1 }; return n; };
  /** Ends the dispatch in force, its task becoming ready or pending @param {Ended['endedBy']} by */
  const endDispatch = (by) => {
    if (!g.inForce) return null;
    const status = by === 'status';
    g.last = { task: g.inForce.task, conv: g.inForce.conv, endedBy: by, reportConv: null, released: false,
      leftAt: status ? tick : null, leftConv: status ? g.inForce.conv ?? current(f) : null };
    g.inForce = null; g.gated = false;
    return by === 'status' ? 'its dispatch ends' : `its dispatch of ${t} ends (as \`${by}\`), and ${t} becomes ready or pending`;
  };
  /** The task whose acceptance the worker awaited leaves it */
  const release = () => {
    if (!awaiting(f) || !g.last) return null;
    g.last.released = true; g.last.leftAt = tick; g.last.leftConv = g.last.reportConv ?? current(f); g.gated = false;
    return `${t} no longer waits on this worker`;
  };
  /** The effect, with what the dispatcher is told when the change calls for it @param {string} what */
  const done = (what) => {
    const after = derive(g);
    const told = [];
    if (after.foreign && !before.foreign) told.push(`the plugin tells the dispatcher that the worker's conversation is no longer the one of ${t}; the dispatcher brings it back or lets the task go`);
    if (before.status === 'clearing' && after.status === 'available' && !OWN_TOOLS.has(a.type)) told.push('the dispatcher is told that the worker can take a task');
    if (before.status === 'clearing' && after.status === 'uncleared') told.push('the clear owed for it is cancelled: the owner worked in the conversation, which is kept, and the worker waits for the dispatcher to clear or recycle it');
    g.effect = join([what, ...told]);
    return g;
  };

  switch (a.type) {
    // ---- The dispatcher's pool tools
    case 'open': {
      if (f.live) return deny("a live session answers to the slot's name");
      const n = fresh(); g.live = true; g.busy = false; g.conv = n; g.seenConv = n;
      return done(join(['open started a new session with an empty conversation', endDispatch('recycle'), release()]));
    }
    case 'clear': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs: clear waits up to 60 seconds for it to end, then refuses');
      const n = fresh(); g.conv = n; g.seenConv = n;
      return done(join(["the dispatcher cleared the worker: a new conversation; the slot's task name is dropped", endDispatch('clear'), release()]));
    }
    case 'clear_unconfirmed':
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs: clear waits up to 60 seconds for it to end, then refuses');
      return done(join(["the dispatcher's clear was delivered but not confirmed in 30 seconds; the conversation is unchanged", endDispatch('clear'), release()]));
    case 'recycle': {
      const n = fresh(); g.live = true; g.busy = false; g.conv = n; g.seenConv = n;
      return done(join([`recycle started a new process with an empty conversation${f.busy ? '; with force, it ended the running turn' : ''}`, endDispatch('recycle'), release()]));
    }
    case 'recycle_fails':
      g.live = false; g.busy = false; g.conv = null; g.seenConv = null;
      return done(join(['recycle ended the old process, but the new session did not start; open starts one', endDispatch('recycle'), release()]));
    case 'restore': {
      if (f.live) return deny("the slot's session is live");
      const d = derive(f);
      if (d.status === 'clearing') return deny('its task has left it, so its conversation is not brought back; open starts a new session');
      const target = (d.status === 'on_task' || d.status === 'reported') && d.taskConv !== null ? d.taskConv : f.seenConv;
      if (!worked(f, target)) return deny('its conversation had no work in it; open starts a new session');
      g.live = true; g.busy = false; g.conv = target; g.seenConv = target;
      return done(d.status === 'on_task' ? `restore resumed the conversation ${t} was dispatched in; the dispatch stays in force`
        : d.status === 'reported' ? `restore resumed the conversation that reported ${t}; it can still be sent back`
        : 'restore resumed its conversation, which has had work; it waits for a clear or recycle before a task');
    }
    case 'close':
      if (f.busy) return deny('a turn runs: close refuses a busy worker without force');
      g.inRoster = false; g.live = false; g.busy = false;
      return done(join(['the slot left the roster and its session ended', endDispatch('close'), awaiting(f) && `${t} stays on the board as it is`]));
    case 'release':
      g.inRoster = false;
      return done(join(['the slot left the roster; its session, if any, runs on untouched, and a clear owed for it is cancelled', endDispatch('release'), awaiting(f) && `${t} stays on the board as it is`]));
    case 'compact':
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs: compact waits up to 60 seconds for it to end, then refuses');
      return done('compact kept the conversation; the state does not change');
    case 'assign':
      return done("assign changed the slot's task name; the state does not change");

    // ---- The dispatcher's decision when the worker's conversation is no longer its task's
    case 'resume_task': {
      const d = derive(f);
      if (!d.foreign) return deny("its conversation is its task's, or it has no task");
      if (!f.live) return deny(`${offline}; restore brings back its task's conversation`);
      g.conv = d.taskConv; g.seenConv = d.taskConv; g.busy = false;
      return done(join([`the session restarted under the slot's name, resuming the conversation of ${t}`,
        f.busy && 'with force, it ended the turn that ran in the other conversation',
        'it is refused instead when that conversation is open in another live session']));
    }

    // ---- The task board
    case 'dispatch_new': {
      if (!f.live) return deny(offline);
      const d = derive(f);
      if (d.status !== 'available') return deny(
        d.status === 'on_task' ? `it holds the dispatch of ${t}`
        : d.status === 'reported' ? `${t} has not left it; only ${t} can be sent back to it`
        : d.status === 'clearing' ? 'the clear owed for it is not done yet'
        : 'its conversation has had work; clear or recycle it first');
      g.inForce = { task: f.next, conv: f.conv }; g.next = f.next + 1; g.gated = false;
      return done(`#${f.next} is dispatched to it; the board keeps the conversation it was given in, and the slot's task name becomes the task's`);
    }
    case 'dispatch_back': {
      const d = derive(f);
      if (d.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      if (!f.live) return deny(offline);
      if (d.foreign) return deny(`its conversation is not the one that reported ${t}: bring that back, or let ${t} go`);
      g.inForce = { task: /** @type {Ended} */ (f.last).task, conv: f.conv };
      return done(`${t} is sent back to it, in the conversation that reported it (task_dispatch's other conditions, such as completed dependencies, still apply)`);
    }
    case 'dispatch_elsewhere':
      if (derive(f).status !== 'reported') return deny('it awaits the acceptance of no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      return done(join([`${t} is dispatched to another worker`, release(), D_OWES(g) ? 'a clear is owed for the conversation it leaves' : 'no clear is owed']));
    case 'report_succeeded':
    case 'report_failed': {
      if (!f.inForce) return deny('it holds no dispatch');
      if (!f.live) return deny(offline);
      g.last = { task: f.inForce.task, conv: f.inForce.conv, endedBy: 'report', reportConv: f.conv, released: false, leftAt: null, leftConv: null };
      g.inForce = null;
      return done(`${t} ${a.type === 'report_succeeded' ? 'awaits acceptance' : 'failed'}; the board keeps the conversation that reported it, which the worker keeps`);
    }
    case 'accept':
    case 'set_status': {
      const d = derive(f);
      if (d.status !== 'on_task' && d.status !== 'reported') return deny('it has no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_status refuses it`);
      const how = a.type === 'accept' ? 'is completed' : 'has its status set by hand';
      const ended = d.status === 'on_task' ? endDispatch('status') : release();
      return done(join([`${t} ${how}`, ended, D_OWES(g) ? 'the call returns at once; a clear is owed for the conversation the task leaves' : 'the conversation it leaves has had no work, so no clear is owed']));
    }
    case 'gate_put':
      if (f.inForce) return deny(`${t} is dispatched, and gate_put refuses a dispatched task`);
      if (derive(f).status !== 'reported') return deny('it has no task');
      if (f.gated) return deny(`${t} already has an unanswered gate`);
      g.gated = true;
      return done(`${t} waits for a decision; the worker keeps waiting with it`);
    case 'gate_answer':
      if (!f.gated) return deny('its task has no unanswered gate');
      g.gated = false;
      return done(`the gate is answered; ${t} becomes ready or pending, and still waits on this worker`);
    case 'task_update': {
      const s = derive(f).status;
      if (s !== 'on_task' && s !== 'reported') return deny('it has no task');
      return done(`${t}'s content changed; the state does not change`);
    }

    // ---- The plugin's clear: delivered whenever a clear is owed, the worker is live and idle, and the dispatcher runs
    case 'clear_confirmed': {
      if (derive(f).status !== 'clearing') return deny('no clear is owed');
      if (!f.live) return deny(`${offline}; open starts a new session`);
      if (f.busy) return deny('a turn runs: the clear is delivered when it ends');
      const n = fresh(); g.conv = n; g.seenConv = n; g.stuck = false;
      return done("the plugin's clear is confirmed: a new conversation; the slot's task name is dropped");
    }
    case 'clear_retry':
      if (derive(f).status !== 'clearing') return deny('no clear is owed');
      if (!f.live || f.busy) return deny('the clear is not delivered: the worker is not live and idle');
      return done('the clear was not confirmed within 30 seconds; the plugin delivers it again when the worker is next idle');
    case 'ten_minutes':
      if (derive(f).status !== 'clearing') return deny('no clear is owed');
      if (f.stuck) return deny('it has been reported already');
      g.stuck = true;
      return done('the clear has been owed for 10 minutes; the dispatcher is told, once, and the plugin goes on trying');

    // ---- The dispatcher's session
    case 'dispatcher_ends':
      if (!f.dispatcherLive) return deny("the dispatcher's session is not live");
      g.dispatcherLive = false;
      return done("the dispatcher's session ended: its tools and the plugin's clears wait; what the board keeps stays");
    case 'dispatcher_starts':
      if (f.dispatcherLive) return deny("the dispatcher's session is live");
      g.dispatcherLive = true;
      return done(before.status === 'clearing'
        ? "the dispatcher's session started again; its plugin finds the clear still owed, as the facts show, and delivers it when the worker is idle"
        : "the dispatcher's session started again");

    // ---- The worker's session
    case 'turn_starts':
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs already');
      g.busy = true; g.convs[/** @type {number} */ (f.conv)] = { worked: true, lastTurn: tick };
      return done('a turn started, on a message or what the owner typed');
    case 'turn_ends':
      if (!f.live) return deny(offline);
      if (!f.busy) return deny('no turn runs');
      g.busy = false;
      return done('the turn ended');
    case 'session_ends':
      if (!f.live) return deny(offline);
      g.live = false; g.busy = false; g.conv = null;
      return done(join(['the session ended; the slot keeps the conversation it was last seen with', f.inForce && `the dispatch of ${t} stays in force`]));
    case 'owner_starts': {
      if (f.live) return deny("a live session answers to the slot's name");
      const n = fresh(); g.live = true; g.conv = n; g.seenConv = n;
      return done("the owner started a session by hand under the slot's name: a new conversation");
    }
    case 'owner_clear': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      const n = fresh(); g.conv = n; g.seenConv = n;
      return done("the owner cleared it by hand: a new conversation with no work in it; the slot's task name is kept");
    }
    case 'owner_resume_other': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      const n = old(); g.conv = n; g.seenConv = n;
      return done('the owner resumed another conversation in it, one that has had work');
    }
    case 'owner_resume_task': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      const tc = before.taskConv;
      if (tc === null || tc === f.conv) return deny("it has no task's conversation other than its present one");
      g.conv = tc; g.seenConv = tc;
      return done("the owner resumed the task's own conversation in it");
    }

    default:
      return deny('unknown event');
  }
}

/** The dispatcher's own pool tools, which it need not be told the outcome of */
const OWN_TOOLS = new Set(['open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore']);
/** Whether a clear is owed for the facts @param {Facts} f */
const D_OWES = (f) => derive(f).status === 'clearing';

/** One sample per event type, for the reachability query @type {Action[]} */
const ALL_ACTIONS = [
  'open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore', 'close', 'release', 'compact', 'assign',
  'resume_task',
  'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'report_succeeded', 'report_failed', 'accept', 'set_status',
  'gate_put', 'gate_answer', 'task_update',
  'clear_confirmed', 'clear_retry', 'ten_minutes',
  'dispatcher_ends', 'dispatcher_starts',
  'turn_starts', 'turn_ends', 'session_ends', 'owner_starts', 'owner_clear', 'owner_resume_other', 'owner_resume_task',
].map((type) => ({ type }));

/**
 * Admission query: which events are legal now, with a reason for each illegal one. The rules are not rewritten:
 * every event is tried through reduce.
 * @param {Facts|null} f null = no slot: every event is illegal; the only way out is entry
 * @returns {Record<string,{legal:boolean, why:string|null}>}
 */
function legal(f) {
  /** @type {Record<string,{legal:boolean, why:string|null}>} */
  const out = {};
  for (const a of ALL_ACTIONS) {
    if (f === null) { out[a.type] = { legal: false, why: 'no slot yet: choose an entry first' }; continue; }
    const next = reduce(f, a);
    out[a.type] = next.illegal ? { legal: false, why: next.illegal.replace(/^\S+ ignored: /, '') } : { legal: true, why: null };
  }
  return out;
}

window.StateMachine = { initial, reduce, legal, derive, ALL_ACTIONS, TERMINAL, LABELS };
