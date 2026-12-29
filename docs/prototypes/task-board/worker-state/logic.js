// A worker's state: the logic of the prototype "A worker's state" (task-board/worker-state), filled in from the
// prototype skill's logic template. Conventions in STATE-MACHINE.md: zero I/O, zero DOM, the panel depends on this one
// way; JSDoc keeps the types. Under file://, ES module imports are blocked by CORS, so the module hangs off window.
//
// Every task is worked on in a conversation of its own: a dispatch opens it, and an earlier conversation is kept, not
// cleared. The worker's state is not stored. The board keeps the dispatches, with the conversation each was given in and
// the one that reported, and whether a reported task has left the worker; `derive` reads the state from these.

/** @typedef {'available'|'on_task'|'reported'|'removed'} Status */
/**
 * The slot's latest ended dispatch, as the board keeps it.
 * @typedef {Object} Ended
 * @property {number} task
 * @property {'report'|'status'|'clear'|'recycle'|'close'|'release'} endedBy
 * @property {number|null} reportConv the conversation that reported, for a dispatch ended by its report (null: recorded
 *   before the board kept it)
 * @property {boolean} left whether its task has left the worker: at once, except after a report
 */
/**
 * The facts about one slot. Conversations are numbered; `convs` says of each whether it has had work (it holds an answer,
 * or a turn runs in it) and which task it was opened for, if any. None is ever deleted.
 * @typedef {Object} Facts
 * @property {boolean} inRoster
 * @property {boolean} live whether a session of the slot runs; one that hibernated or ended otherwise does not
 * @property {boolean} busy whether a turn runs in it, or it waits on a prompt
 * @property {number|null} conv the live session's conversation
 * @property {number|null} seenConv the conversation the slot was last seen with, kept while it is not live
 * @property {Record<number, {worked: boolean, task: number|null}>} convs
 * @property {{task: number, conv: number|null}|null} inForce the dispatch in force and the conversation it was given in
 * @property {Ended|null} last
 * @property {boolean} gated whether the task of `last` has an unanswered gate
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
  reported: '待验收 reported',
  removed: 'removed',
};

// ---------- Reading the state from the facts ----------

/** The conversation the slot has now, or had when last seen @param {Facts} f */
const current = (f) => (f.live ? f.conv : f.seenConv);
/** @param {Facts} f @param {number|null} c */
const worked = (f, c) => c !== null && !!f.convs[c]?.worked;
/** Whether the slot's latest dispatch ended with its report and its task has not left the worker @param {Facts} f */
const awaiting = (f) => !!f.last && f.last.endedBy === 'report' && !f.last.left;

/**
 * The worker's state, read from the facts. `foreign`: its conversation is not the one its task belongs to.
 * @param {Facts} f
 * @returns {{status: Status, foreign: boolean, taskConv: number|null}}
 */
function derive(f) {
  if (!f.inRoster) return { status: 'removed', foreign: false, taskConv: null };
  const c = current(f), other = (/** @type {number|null} */ tc) => tc !== null && c !== null && c !== tc;
  if (f.inForce) return { status: 'on_task', foreign: other(f.inForce.conv), taskConv: f.inForce.conv };
  if (awaiting(f)) { const rc = /** @type {Ended} */ (f.last).reportConv; return { status: 'reported', foreign: other(rc), taskConv: rc }; }
  return { status: 'available', foreign: false, taskConv: null };
}

// ---------- Entry ----------

/** @returns {Facts} */
const base = () => ({ inRoster: true, live: true, busy: false, conv: 1, seenConv: 1, convs: { 1: { worked: false, task: null } },
  inForce: null, last: null, gated: false, nextConv: 2, next: 1, effect: null, illegal: null });

/**
 * How the slot comes to have a worker: open, adopt, or, when the plugin that opens a conversation for every task is first
 * used, an existing worker whose dispatches and reports an older plugin recorded without their conversations.
 * @param {string} kind open | adopt | rollout_on_task | rollout_reported | rollout_other
 * @returns {Facts}
 */
function initial(kind) {
  const f = base(), used = { 1: { worked: true, task: null } };
  switch (kind) {
    case 'adopt':
      return { ...f, convs: used, effect: 'adopt took over a session the owner opened, whose conversation has had work' };
    case 'rollout_on_task':
      return { ...f, convs: { 1: { worked: true, task: 1 } }, inForce: { task: 1, conv: null }, next: 2,
        effect: 'at rollout: a dispatch in force, recorded without its conversation, so a change of conversation cannot be told' };
    case 'rollout_reported':
      return { ...f, convs: { 1: { worked: true, task: 1 } }, next: 2, last: { task: 1, endedBy: 'report', reportConv: null, left: false },
        effect: "at rollout: the slot's latest dispatch ended with its report, and its task awaits acceptance, has failed or is gated, or became ready through a gate's answer given since" };
    case 'rollout_other':
      return { ...f, convs: used, next: 2, effect: 'at rollout: no task with it; what its conversation holds does not matter, as the next task opens one of its own' };
    default:
      return { ...f, effect: 'open started a new session with an empty conversation' };
  }
}

// ---------- The rules ----------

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

  const before = derive(f);
  const t = f.inForce ? `#${f.inForce.task}` : f.last ? `#${f.last.task}` : '';
  const offline = "the worker's session does not run";
  const turn = 'a turn runs in it, or it waits on a prompt';
  /** A copy of the facts to change @type {Facts} */
  const g = { ...f, convs: { ...f.convs }, last: f.last && { ...f.last }, illegal: null, effect: null };
  /** The slot's session, started anew on the conversation `c`, or on a new one @param {number} [c] @param {number|null} [task] */
  const start = (c, task = null) => {
    if (c === undefined) { c = g.nextConv++; g.convs[c] = { worked: false, task }; }
    g.live = true; g.busy = false; g.conv = c; g.seenConv = c;
    return c;
  };
  const stop = () => { g.live = false; g.busy = false; g.conv = null; };
  /** Ends the dispatch in force without a report: its task leaves the worker @param {Ended['endedBy']} by */
  const endDispatch = (by) => {
    if (!g.inForce) return null;
    g.last = { task: g.inForce.task, endedBy: by, reportConv: null, left: true };
    g.inForce = null;
    return by === 'status' ? 'its dispatch ends' : `its dispatch of ${t} ends (as \`${by}\`), and ${t} becomes ready or pending`;
  };
  /** The task whose acceptance the worker awaited leaves it */
  const release = () => {
    if (f.inForce || !awaiting(f) || !g.last) return null;
    g.last.left = true; g.gated = false;
    return `${t} no longer waits on this worker`;
  };
  /** The effect, with what the dispatcher is told when the change calls for it @param {string} what */
  const done = (what) => {
    const after = derive(g);
    g.effect = join([what, after.status === 'on_task' && after.foreign && !(before.status === 'on_task' && before.foreign)
      && `the dispatcher is told that the worker's conversation is no longer the one of ${t}; it brings that conversation back or ends the dispatch`]);
    return g;
  };

  switch (a.type) {
    // ---- The dispatcher's pool tools
    case 'open':
      if (f.live) return deny("a live session answers to the slot's name");
      start();
      return done(join(['open started a new session with an empty conversation', endDispatch('recycle'), release()]));
    case 'clear':
      if (!f.live) return deny(offline);
      if (f.busy) return deny(`${turn}: clear waits up to 60 seconds for it to end, then refuses`);
      start();
      return done(join(['the dispatcher cleared the worker: a new conversation', endDispatch('clear'), release()]));
    case 'recycle':
      start();
      return done(join([`recycle started a new process with an empty conversation${f.busy ? '; with force, it ended the running turn' : ''}`, endDispatch('recycle'), release()]));
    case 'recycle_fails':
      stop(); g.seenConv = null;
      return done(join(['recycle ended the old process, but the new session did not start', endDispatch('recycle'), release()]));
    case 'restore': {
      if (f.live) return deny("the slot's session runs");
      const target = before.taskConv ?? f.seenConv;
      if (!worked(f, target)) return deny('its conversation had no work in it; open starts a new session');
      start(/** @type {number} */ (target));
      return done(before.status === 'on_task' ? `restore resumed the conversation ${t} was dispatched in; the dispatch stays in force`
        : before.status === 'reported' ? `restore resumed the conversation that reported ${t}`
        : 'restore resumed its last conversation; the next task opens one of its own all the same');
    }
    case 'close':
      if (f.busy) return deny(`${turn}: close refuses it without force`);
      g.inRoster = false; stop();
      return done(join(['the slot left the roster and its session ended', endDispatch('close'), !f.inForce && awaiting(f) && `${t} stays on the board as it is`]));
    case 'release':
      g.inRoster = false;
      return done(join(['the slot left the roster; its session, if any, runs on untouched', endDispatch('release'), !f.inForce && awaiting(f) && `${t} stays on the board as it is`]));
    case 'compact':
      if (!f.live) return deny(offline);
      if (f.busy) return deny(`${turn}: compact waits up to 60 seconds for it to end, then refuses`);
      return done('compact kept the conversation; the state does not change');
    case 'assign':
      return done("assign changed the slot's task name; the state does not change");
    case 'resume_task':
      if (!before.foreign) return deny("its conversation is its task's, or it has no task");
      if (!f.live) return deny(`${offline}; restore brings back its task's conversation`);
      if (!worked(f, before.taskConv)) return deny(`the conversation of ${t} had no work in it, so there is nothing to resume; end the dispatch and dispatch ${t} again`);
      start(/** @type {number} */ (before.taskConv));
      return done(join([`restore, on a live slot, ended its session and resumed the conversation of ${t}`, f.busy && 'with force, it ended the turn that ran in the other conversation',
        'it is refused instead when that conversation is open in another live session']));

    // ---- The task board
    case 'dispatch_new':
    case 'dispatch_new_fails': {
      if (before.status !== 'available') return deny(before.status === 'on_task' ? `it holds the dispatch of ${t}` : `${t} has not left it; only ${t} can be sent back to it`);
      if (f.busy) return deny(`${turn}; the dispatcher waits, or takes another worker`);
      // An empty conversation is used as it is, unless it was opened for another task: that task's message can still be on its way to it
      const empty = f.live && !worked(f, f.conv) && f.convs[/** @type {number} */ (f.conv)].task === null;
      if (a.type === 'dispatch_new_fails') {
        if (empty) return deny('its conversation is empty and was opened for no task, so no session has to start');
        stop(); g.seenConv = null;
        return done(`its session${f.live ? ' ended, and the new one' : ''} did not start: #${f.next} is not dispatched and the board is unchanged; the next dispatch tries again`);
      }
      if (empty) g.convs[/** @type {number} */ (f.conv)] = { worked: false, task: f.next }; else start(undefined, f.next);
      g.inForce = { task: f.next, conv: g.conv }; g.next = f.next + 1;
      return done(`#${f.next} is dispatched to it, in ${empty ? 'its conversation, which is empty and was opened for no task' : `a new conversation${worked(f, current(f)) ? '; the earlier one is kept' : ''}`}; the board keeps which one`);
    }
    case 'dispatch_back': {
      if (before.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      const there = f.live && !before.foreign, target = before.taskConv ?? f.seenConv;
      if (!there) {
        if (f.busy) return deny(`${turn}, in another conversation than the one that reported ${t}`);
        if (target === null || !worked(f, target)) return deny(`the conversation that reported ${t} is not recorded, and the slot has none with work in it; open starts a new session`);
        start(target);
      }
      g.inForce = { task: /** @type {Ended} */ (f.last).task, conv: g.conv };
      return done(`${t} is sent back to it, in the conversation that reported it${there ? '' : ', which the dispatch resumed'}`);
    }
    case 'dispatch_elsewhere':
      if (before.status !== 'reported') return deny('it awaits the acceptance of no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_dispatch refuses it`);
      return done(join([`${t} is dispatched to another worker, in a new conversation there`, release()]));
    case 'report_succeeded':
    case 'report_failed':
      if (!f.inForce) return deny('it holds no dispatch');
      if (!f.live) return deny(offline);
      if (!f.busy) return deny('a report is given in a turn, and none runs');
      g.last = { task: f.inForce.task, endedBy: 'report', reportConv: f.conv, left: false };
      g.inForce = null;
      return done(`${t} ${a.type === 'report_succeeded' ? 'awaits acceptance' : 'failed'}; the board keeps the conversation that reported it`);
    case 'accept':
    case 'set_status':
      if (before.status === 'available') return deny('it has no task');
      if (f.gated) return deny(`${t} has an unanswered gate, and task_status refuses it`);
      return done(join([`${t} ${a.type === 'accept' ? 'is completed' : 'has its status set by hand'}`, before.status === 'on_task' ? endDispatch('status') : release(),
        'its conversation stays as it is until the next task opens another']));
    case 'gate_put':
      if (f.inForce) return deny(`${t} is dispatched, and gate_put refuses a dispatched task`);
      if (before.status !== 'reported') return deny('it has no task');
      if (f.gated) return deny(`${t} already has an unanswered gate`);
      g.gated = true;
      return done(`${t} waits for a decision; the worker keeps waiting with it`);
    case 'gate_answer':
      if (!f.gated) return deny('its task has no unanswered gate');
      g.gated = false;
      return done(`the gate is answered; ${t} becomes ready or pending, and still waits on this worker`);
    case 'task_update':
      if (before.status === 'available') return deny('it has no task');
      return done(`${t}'s content changed; the state does not change`);

    // ---- The worker's session
    case 'turn_starts':
      if (!f.live) return deny(offline);
      if (f.busy) return deny('a turn runs already');
      g.busy = true; g.convs[/** @type {number} */ (f.conv)] = { ...f.convs[/** @type {number} */ (f.conv)], worked: true };
      return done("a turn started, on the owner's prompt, another session's message or a background task's notice");
    case 'turn_ends':
      if (!f.live) return deny(offline);
      if (!f.busy) return deny('no turn runs');
      g.busy = false;
      return done(before.status === 'on_task' ? `the turn ended without a report: the worker has stopped with ${t}` : 'the turn ended');
    case 'session_ends':
      if (!f.live) return deny(offline);
      stop();
      return done(join(['the session ended, or hibernated', f.inForce && `the dispatch of ${t} stays in force`]));
    case 'owner_starts':
      if (f.live) return deny("a live session answers to the slot's name");
      start();
      return done("the owner started a session by hand under the slot's name: a new conversation");
    case 'owner_clear':
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      start();
      return done('the owner typed /clear in it: a new conversation');
    case 'owner_resume_other': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      const n = g.nextConv++; g.convs[n] = { worked: true, task: null }; start(n);
      return done('the owner resumed another conversation in it, one that has had work');
    }
    case 'owner_resume_task': {
      if (!f.live) return deny(offline);
      if (f.busy) return deny("a turn runs: the owner's command runs when it ends");
      if (!before.foreign || !worked(f, before.taskConv)) return deny("it has no task's conversation to resume other than its present one");
      start(/** @type {number} */ (before.taskConv));
      return done("the owner resumed the task's own conversation in it");
    }

    default:
      return deny('unknown event');
  }
}

/** One sample per event type, for the reachability query @type {Action[]} */
const ALL_ACTIONS = [
  'open', 'clear', 'recycle', 'recycle_fails', 'restore', 'close', 'release', 'compact', 'assign', 'resume_task',
  'dispatch_new', 'dispatch_new_fails', 'dispatch_back', 'dispatch_elsewhere', 'report_succeeded', 'report_failed', 'accept', 'set_status',
  'gate_put', 'gate_answer', 'task_update',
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
