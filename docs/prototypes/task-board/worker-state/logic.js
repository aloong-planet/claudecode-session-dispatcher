// A worker's state: the logic of the prototype "A worker's state" (task-board/worker-state), filled in from the
// prototype skill's logic template. Conventions in STATE-MACHINE.md: zero I/O, zero DOM, the panel depends on this one
// way; JSDoc keeps the types. Under file://, ES module imports are blocked by CORS, so the module hangs off window.
//
// The worker's state is not stored. The board keeps only what nothing else can tell later (the conversation each
// dispatch was given in, the conversation that reported, the moment its task left the worker); the session listing
// and the conversations' own records tell the rest (whether a session runs, its conversation, whether a turn runs,
// whether a conversation has had work, whether the owner has worked in it and when). `derive` reads the state from
// these facts, whenever it is asked.

/** @typedef {'available'|'on_task'|'reported'|'clearing'|'uncleared'|'unknown'|'removed'} Status */
/**
 * The slot's latest ended dispatch, as the board keeps it.
 * @typedef {Object} Ended
 * @property {number} task
 * @property {number|null} conv the conversation it was given in (null: recorded before the board kept it)
 * @property {'report'|'status'|'clear'|'recycle'|'close'|'release'} endedBy
 * @property {number} since the moment the dispatch ended (logical clock)
 * @property {number|null} reportConv the conversation that reported, for a dispatch ended by its report
 * @property {number|null} leftAt the moment its task left the worker: at once, except after a report
 * @property {number|null} leftConv the conversation a clear is owed for then: the task's own, or, where the board does
 *   not have it (recorded before it kept conversations), the one the slot had when the task left; null when it had had
 *   no work
 */
/**
 * The facts about one slot. Conversations are numbered; `convs` says of each whether it has had work (it holds an
 * answer, or a turn runs in it) and when the owner last started a turn in it.
 * @typedef {Object} Facts
 * @property {boolean} inRoster
 * @property {boolean} live whether a session of the slot runs
 * @property {boolean} busy whether a turn runs in it (background work does not count)
 * @property {boolean} readable whether the session listing and the conversation's record can be read
 * @property {number|null} conv the live session's conversation
 * @property {number|null} seenConv the conversation the slot was last seen with, kept while it is not live
 * @property {Record<number, {worked: boolean, ownerTurn: number}>} convs
 * @property {{task: number, conv: number|null}|null} inForce the dispatch in force and the conversation it was given in
 * @property {Ended|null} last
 * @property {boolean} gated whether the task of `inForce` or `last` has an unanswered gate
 * @property {boolean} dispatcherLive whether the dispatcher's session, which calls the pool's and the board's tools and
 *   is told of the workers, runs
 * @property {boolean} taskWaits whether a task that can start is waiting for a worker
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
  unknown: '不确定 unknown',
  removed: 'removed',
};

// ---------- Reading the state from the facts ----------

/** The conversation the slot has now, or had when last seen @param {Facts} f */
const current = (f) => (f.live ? f.conv : f.seenConv);
/** @param {Facts} f @param {number|null} c */
const worked = (f, c) => c !== null && !!f.convs[c]?.worked;
/** Whether the slot's latest dispatch ended with its report and its task has not left the worker @param {Facts} f */
const awaiting = (f) => !!f.last && f.last.endedBy === 'report' && f.last.leftAt === null;
/** The conversation a clear is owed for: the one the slot's latest task left. Null when no task has left @param {Facts} f */
const owedConv = (f) => (f.last && f.last.leftAt !== null ? f.last.leftConv : null);

/**
 * The worker's state, read from the facts.
 * @param {Facts} f
 * @returns {{status: Status, foreign: boolean, taskConv: number|null}}
 */
function derive(f) {
  if (!f.inRoster) return { status: 'removed', foreign: false, taskConv: null };
  const c = current(f);
  // What the board says holds even when the rest cannot be read; only a change of conversation cannot be told then
  if (f.inForce) {
    const tc = f.inForce.conv;
    return { status: 'on_task', foreign: f.readable && tc !== null && c !== null && c !== tc, taskConv: tc };
  }
  if (!f.readable && !awaiting(f)) return { status: 'unknown', foreign: false, taskConv: null };
  const owed = owedConv(f);
  // A clear is owed while the slot still has the conversation its task left, that conversation has had work, and the
  // owner has not started a turn in it since the task was reported (or, without a report, since it left)
  if (owed !== null && c === owed && worked(f, owed)) {
    const theirs = (f.convs[owed]?.ownerTurn ?? -1) > /** @type {Ended} */ (f.last).since;
    return { status: theirs ? 'uncleared' : 'clearing', foreign: false, taskConv: owed };
  }
  if (awaiting(f)) {
    const rc = /** @type {Ended} */ (f.last).reportConv;
    return { status: 'reported', foreign: f.readable && rc !== null && c !== null && c !== rc, taskConv: rc };
  }
  return { status: worked(f, c) ? 'uncleared' : 'available', foreign: false, taskConv: null };
}

// ---------- Entry ----------

/** @returns {Facts} */
const base = () => ({ inRoster: true, live: true, busy: false, conv: 1, seenConv: 1, convs: { 1: { worked: false, ownerTurn: -1 } },
  inForce: null, last: null, gated: false, readable: true, dispatcherLive: true, taskWaits: true, stuck: false, tick: 0, nextConv: 2, next: 1, effect: null, illegal: null });

/**
 * How the slot comes to have a worker: open, adopt, or, when the plugin that reads these states is first used, an
 * existing worker whose dispatches and reports an older plugin recorded, without their conversations or the moment a
 * task left.
 * @param {string} kind open | adopt | rollout_on_task | rollout_reported | rollout_left | rollout_other
 * @returns {Facts}
 */
function initial(kind) {
  const f = base();
  switch (kind) {
    case 'adopt':
      f.convs[1] = { worked: true, ownerTurn: 0 };
      return { ...f, effect: 'adopt took over a session the owner opened, whose conversation has had work' };
    case 'rollout_on_task':
      return { ...f, convs: { 1: { worked: true, ownerTurn: 0 } }, inForce: { task: 1, conv: null }, next: 2,
        effect: 'at rollout: a dispatch in force, recorded without its conversation, so a change of conversation cannot be told' };
    case 'rollout_reported':
      return { ...f, convs: { 1: { worked: true, ownerTurn: 0 } }, next: 2,
        last: { task: 1, conv: null, endedBy: 'report', since: 0, reportConv: null, leftAt: null, leftConv: null },
        effect: "at rollout: the task's latest dispatch was this slot's and ended with its report, and the task awaits acceptance, has failed or is gated, or became ready through a gate's answer given since" };
    case 'rollout_left':
      return { ...f, convs: { 1: { worked: true, ownerTurn: 0 } }, next: 2,
        last: { task: 1, conv: null, endedBy: 'report', since: 0, reportConv: null, leftAt: 0, leftConv: null },
        effect: "at rollout: an older plugin's dispatcher accepted its task or set its status, or gave it to another worker, so it has left; the conversation is not recorded, so no clear is owed and the dispatcher clears it" };
    case 'rollout_other':
      f.convs[1] = { worked: true, ownerTurn: 0 };
      return { ...f, effect: 'at rollout: no task with it, and its conversation has had work' };
    default:
      return { ...f, effect: 'open started a new session with an empty conversation' };
  }
}

// ---------- The rules ----------

/** The dispatcher's own tools and decisions, which need its session. The plugin's clear does not: the worker's own
 *  plugin runs it, on an order the call that made the task leave has written */
const DISPATCHER_EVENTS = new Set([
  'open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore', 'close', 'release', 'compact', 'assign',
  'resume_task', 'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'accept', 'set_status', 'gate_put', 'gate_answer',
  'task_update',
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

  if (!f.readable && NEEDS_READING.has(a.type)) return deny("the session listing or the conversation's record cannot be read, or two sessions answer to the slot's name");

  const before = derive(f);
  const t = f.inForce ? `#${f.inForce.task}` : f.last ? `#${f.last.task}` : '';
  const offline = "the worker's session is not live";
  const tick = f.tick + 1;
  /** A copy of the facts to change, the clock advanced @type {Facts} */
  const g = { ...f, tick, convs: { ...f.convs }, last: f.last && { ...f.last }, illegal: null, effect: null };
  /** A new conversation with no work in it */
  const fresh = () => { const n = g.nextConv++; g.convs[n] = { worked: false, ownerTurn: -1 }; return n; };
  /** A conversation the owner resumes: an old one, other than the task's, that has had work */
  const old = () => { const n = g.nextConv++; g.convs[n] = { worked: true, ownerTurn: tick - 1 }; return n; };
  /** The conversation a clear is owed for when a task leaves: the task's, where it has had work; none otherwise @param {number|null} conv */
  const owing = (conv) => { const c = conv ?? current(f); return worked(f, c) ? c : null; };
  /** Ends the dispatch in force without a report: its task leaves the worker @param {Ended['endedBy']} by */
  const endDispatch = (by) => {
    if (!g.inForce) return null;
    g.last = { task: g.inForce.task, conv: g.inForce.conv, endedBy: by, since: tick, reportConv: null, leftAt: tick, leftConv: owing(g.inForce.conv) };
    g.inForce = null; g.gated = false;
    return by === 'status' ? 'its dispatch ends' : `its dispatch of ${t} ends (as \`${by}\`), and ${t} becomes ready or pending`;
  };
  /** The task whose acceptance the worker awaited leaves it */
  const release = () => {
    if (f.inForce || !awaiting(f) || !g.last) return null;
    g.last.leftAt = tick; g.last.leftConv = owing(g.last.reportConv); g.gated = false;
    return `${t} no longer waits on this worker`;
  };
  /** The effect, with what the dispatcher is told when the change calls for it @param {string} what */
  const done = (what) => {
    const after = derive(g);
    const told = [];
    const when = g.dispatcherLive ? '' : ', once its session runs again';
    if (after.foreign && !before.foreign) told.push(`the dispatcher is told${when} that the worker's conversation is no longer the one of ${t}; it brings that conversation back or lets the task go`);
    if (before.status === 'clearing' && after.status === 'available' && !OWN_TOOLS.has(a.type)) told.push(g.taskWaits ? `the dispatcher is told${when} that the worker can take a task` : 'the dispatcher is not woken: no task that can start is waiting');
    if (before.status === 'clearing' && after.status === 'uncleared') told.push(`the plugin does not clear it: the owner is working in it${g.taskWaits ? `; the dispatcher is told${when}` : ''}`);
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
      return done(join(["the dispatcher's clear was delivered but not confirmed in 30 seconds; the conversation is unchanged", endDispatch('clear'), release(), derive(g).status === 'clearing' && 'the plugin goes on trying']));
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
      return done(join(['the slot left the roster and its session ended', endDispatch('close'), !f.inForce && awaiting(f) && `${t} stays on the board as it is`]));
    case 'release':
      g.inRoster = false;
      return done(join(['the slot left the roster; its session, if any, runs on untouched, and a clear owed for it is cancelled', endDispatch('release'), !f.inForce && awaiting(f) && `${t} stays on the board as it is`]));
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
      return done(join([`restore, on a live slot, ended its session and resumed the conversation of ${t} under the slot's name; the task name stays`,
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
        : d.status === 'unknown' ? 'whether it can take a task cannot be read now'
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
      return done(join([`${t} is dispatched to another worker`, release(), afterLeaving(g)]));
    case 'report_succeeded':
    case 'report_failed': {
      if (!f.inForce) return deny('it holds no dispatch');
      if (!f.live) return deny(offline);
      g.last = { task: f.inForce.task, conv: f.inForce.conv, endedBy: 'report', since: tick, reportConv: f.conv, leftAt: null, leftConv: null };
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
      return done(join([`${t} ${how}`, ended, afterLeaving(g)]));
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

    // ---- The plugin's clear: the worker's own plugin runs it, whenever one is owed and no turn runs in the worker
    case 'clear_confirmed': {
      if (derive(f).status !== 'clearing') return deny('no clear is owed');
      if (!f.live) return deny(`${offline}; open starts a new session`);
      if (f.busy) return deny('a turn runs: the clear waits for it to end');
      const n = fresh(); g.conv = n; g.seenConv = n; g.stuck = false;
      return done("the worker's own plugin cleared it: a new conversation");
    }
    case 'clear_retry':
      if (derive(f).status !== 'clearing') return deny('no clear is owed');
      if (!f.live || f.busy) return deny('the clear has not been tried: the worker is not live and idle');
      return done('the clear did not take; the order stands, and the plugin tries again when the worker is next idle');
    case 'ten_minutes':
      if (derive(f).status !== 'clearing' || !f.live) return deny('no clear is owed for a live worker');
      if (f.stuck) return deny('it has been told already');
      g.stuck = true;
      return done(f.taskWaits ? 'the clear has been owed for 10 minutes; the dispatcher is told, once, and the plugin goes on trying'
        : 'the clear has been owed for 10 minutes; no task that can start is waiting, so the dispatcher is not woken, and the plugin goes on trying');

    // ---- The dispatcher's session
    case 'dispatcher_ends':
      if (!f.dispatcherLive) return deny("the dispatcher's session is not live");
      g.dispatcherLive = false;
      return done("the dispatcher's session ended: its tools wait; the plugin's clears go on, in the workers");
    case 'dispatcher_starts':
      if (f.dispatcherLive) return deny("the dispatcher's session is live");
      g.dispatcherLive = true;
      return done("the dispatcher's session started again, and is told what it missed");
    case 'task_waits':
      if (f.taskWaits) return deny('a task that can start is waiting already');
      g.taskWaits = true;
      return done('a task that can start is waiting for a worker');
    case 'no_task_waits':
      if (!f.taskWaits) return deny('none is waiting');
      g.taskWaits = false;
      return done('no task that can start is waiting');
    case 'unreadable':
      if (!f.readable) return deny('they cannot be read already');
      g.readable = false;
      return done("the session listing or the conversation's record cannot be read, or two sessions answer to the slot's name: a worker without a task takes none and is not cleared until it can be told");
    case 'readable_again':
      if (f.readable) return deny('they can be read');
      g.readable = true;
      return done('they can be read again');

    // ---- The worker's session
    case 'turn_starts':
    case 'owner_turn': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs already');
      const c = /** @type {number} */ (f.conv), owner = a.type === 'owner_turn';
      g.busy = true; g.convs[c] = { worked: true, ownerTurn: owner ? tick : f.convs[c]?.ownerTurn ?? -1 };
      return done(owner ? 'the owner typed a prompt: a turn started' : "a turn started, on another session's message or a background task's notice");
    }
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

/** What cannot be done while the worker cannot be read: the tools that act on its session, a dispatch, the plugin's clear */
const NEEDS_READING = new Set(['open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore', 'resume_task', 'compact',
  'dispatch_new', 'dispatch_back', 'clear_confirmed', 'clear_retry']);
/** The dispatcher's own pool tools, which it need not be told the outcome of */
const OWN_TOOLS = new Set(['open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore']);
/** What a task leaves behind, for the call that made it leave @param {Facts} f */
const afterLeaving = (f) => {
  switch (derive(f).status) {
    case 'clearing': return 'the call returns at once; a clear is owed for the conversation the task leaves, and the worker\'s own plugin runs it';
    case 'available': return 'the conversation it has holds no work, so no clear is owed';
    case 'unknown': return 'whether a clear is owed cannot be read now';
    default: return 'the plugin does not clear it by itself: the owner has worked in it since the report, or its conversation is not the task\'s; the call says so';
  }
};

/** One sample per event type, for the reachability query @type {Action[]} */
const ALL_ACTIONS = [
  'open', 'clear', 'clear_unconfirmed', 'recycle', 'recycle_fails', 'restore', 'close', 'release', 'compact', 'assign',
  'resume_task',
  'dispatch_new', 'dispatch_back', 'dispatch_elsewhere', 'report_succeeded', 'report_failed', 'accept', 'set_status',
  'gate_put', 'gate_answer', 'task_update',
  'clear_confirmed', 'clear_retry', 'ten_minutes',
  'dispatcher_ends', 'dispatcher_starts', 'task_waits', 'no_task_waits', 'unreadable', 'readable_again',
  'turn_starts', 'owner_turn', 'turn_ends', 'session_ends', 'owner_starts', 'owner_clear', 'owner_resume_other', 'owner_resume_task',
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
