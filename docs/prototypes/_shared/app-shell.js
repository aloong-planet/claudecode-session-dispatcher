// The app window's shell: the sidebar and the area beside it, for every prototype page that embeds the window. Needs
// tokens.css, ui-kit.css and app-shell.css; the page then draws inside the area (#detail) and adds no rules for the
// shell's classes.
//
//   <div class="swdesk-app" data-shared-block="app-shell"></div>
//   <script src="../_shared/app-shell.js"></script>
//   <script>AppShell.mount(document.querySelector('.swdesk-app'), { links: { settings: { goto, href } } })</script>
//
// mount() builds the sidebar (#sidebar) and the area (#detail). The sidebar has, from top to bottom, its header with the
// button that collapses every project and the new-dispatcher button (#create), what waits for the owner, the list of
// projects, and its foot with the settings button (#open-settings) and the count of online sessions. The new-dispatcher
// button or the settings button given a link in `links` carries data-goto and data-goto-href, so the page must also carry
// the cross-prototype navigation helper; one without a link is left to the page's own click handler. The page fills the
// sidebar with renderSidebar(), and the area with renderArea(), which takes what the area holds, as a session() view, and
// the drawer() over it. After a change of the shell, run `node docs/prototypes/_shared/check-app-shell.mjs`.
window.AppShell = (() => {
  const svg = (box, size, width, body) => `<svg viewBox="${box}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  const lucide = (body, size = 14) => svg('0 0 24 24', size, 2, body)
  const icons = {
    // Lucide square-kanban, for the task-board button of a dispatcher's row
    board: lucide('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7"/><path d="M12 7v4"/><path d="M16 7v9"/>', 13),
    // Lucide settings
    settings: lucide('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>'),
    // Lucide chevrons-down-up and chevrons-up-down
    fold: lucide('<path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/>'),
    unfold: lucide('<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>'),
    // Lucide folder, for a project
    project: lucide('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    // Lucide chevron-right, after a project's name; turned down while the project is open
    chevron: lucide('<path d="m9 18 6-6-6-6"/>', 12),
    // Lucide network, for a dispatcher's row
    dispatcher: lucide('<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>'),
    // Lucide message-square, for a standalone session's row
    session: lucide('<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>'),
    // Lucide waypoints, for the topology button of a project
    topology: lucide('<circle cx="12" cy="4.5" r="2.5"/><path d="m10.2 6.3-3.9 3.9"/><circle cx="4.5" cy="12" r="2.5"/><path d="M7 12h10"/><circle cx="19.5" cy="12" r="2.5"/><path d="m13.8 17.7 3.9-3.9"/><circle cx="12" cy="19.5" r="2.5"/>'),
    // Lucide square-terminal, for the command-line button of a project
    commandLine: lucide('<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>'),
    // Lucide plus
    plus: lucide('<path d="M5 12h14"/><path d="M12 5v14"/>'),
    // Lucide rotate-ccw, for a restore button; x while its restore waits
    restore: lucide('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'),
    close: lucide('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
    // Lucide loader-circle, for a session that is starting, in an icon's place or in a worker's dot's, and a restore that runs
    loader: lucide('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>'),
    loaderDot: lucide('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>', 10),
  }
  // The shell's interface text
  const text = {
    sidebar: '会话', title: '会话工作区', create: '新建会话池', fold: '折叠所有项目', unfold: '展开所有项目',
    asks: '等你处理', askNext: '跳到下一件', askMore: (n, finished) => `还有 ${n} 件${finished ? '做完的' : ''}`, askFewer: '收起', prompt: '终端', gate: num => `闸门 #${num}`,
    done: '做完了', doneHint: '做完了，你还没看过', broke: '出错停下', brokeHint: '因为出错停下了，你还没看过', stillBusy: n => `${n} 个 worker 还在跑`,
    sum: (asks, broke, done, busy) => [asks && `${asks} 件等你批准或回答`, broke && `${broke} 个出错停下`, done && `${done} 个做完了`, busy && `${busy} 个工作中`].filter(Boolean).join('，'),
    topology: '拓扑', commandLine: '命令行', commandLineKey: '⌃`', commandsRun: names => `${names.join('、')} 正在运行`, createAny: '新建会话', createIn: name => `在 ${name} 新建会话`, board: '任务板', completed: (done, total) => `${done}/${total} 已完成`,
    restoreProject: '恢复项目', restorePool: '恢复会话池', restoreSession: '恢复会话', restoreRuns: '正在恢复', restoreWaits: '取消等待',
    starting: '启动中', unread: '任务板读不出来', settings: '设置', online: n => `${n} 在线`,
    noSessions: '没有会话，命令行还开着', here: '当前会话位置', offlineView: '离线会话', terminalView: '终端',
    noTmux: '找不到 tmux', noTmuxHint: '无法列出会话。', noProjects: '还没有项目', noProjectsHint: '新建的会话会按项目列在这里。',
  }
  // What a prompt in a session's terminal asks of the owner, as far as Claude Code says it
  const askTexts = { permission: '要你批准一个操作', question: '有一个问题要你回答' }, askOther = '终端里有提示等你'
  const stateLabels = { idle: '空闲', busy: '工作中', waiting: '等你处理' }
  const offlineLabels = { offline: '已离线', hibernated: '已休眠', restoring: '恢复中', queued: '等待恢复', skipped: '已跳过', failed: '恢复失败' }
  // What a worker that runs no turn shows of the task it holds: it has stopped on it without a report, or it waits with it
  const taskLabels = { task: '已停下', review: '待验收', failed: '失败', gate: '闸门', back: '待派工' }
  // How many of the things that wait for the owner are listed before the owner asks for all
  const ASKS_SHOWN = 3

  // ---------- What is shown of a session ----------
  // A view is { s, t, label, hint, asleep }. `s` is the session's own state: idle, busy, waiting, starting or offline. `t` is
  // there when something else than that state is to be said: for a worker, what its task adds (a key of taskLabels); for a
  // dispatcher, `gates`; for a dispatcher or a standalone session, `done` or `broke`. A starting session has no label. `hint` says the label in a sentence. `asleep` says how the
  // session ended where the label does not.
  // A session is given as a key of stateLabels or offlineLabels, or as 'starting'.
  //
  // A worker shows one label, by what matters most. A prompt that waits for the owner comes first, then a turn that runs.
  // A worker that runs none shows its task's status once it has reported it, also while its session is hibernated or
  // offline, which its dot tells; and that it has stopped, or how its session ended, while it is still on the task. One
  // without a task is 空闲, or shows how its session ended. `held` is the status of the task the worker holds, on it or
  // awaiting its acceptance: dispatched, review, failed, gate, ready or pending; null when the board cannot be read, and
  // an idle worker then has no label, as nothing says whether it is free
  function workerView(session, held) {
    const off = offlineLabels[session], s = off ? 'offline' : session
    if (!off && session !== 'idle') return { s, label: stateLabels[session] }
    const t = { dispatched: 'task', review: 'review', failed: 'failed', gate: 'gate', ready: 'back', pending: 'back' }[held], asleep = off ? `，会话${off}` : ''
    if (t === 'task') return { s, t, label: off || taskLabels.task, hint: off ? `${off}，任务还没有交报告` : '没有在运行，任务还没有交报告' }
    if (t) return { s, t, label: taskLabels[t], asleep: off, hint: { review: '已交报告，等验收', failed: '报告没能做完，等处理', gate: '任务有一个闸门没有答复', back: '闸门已答复，等任务派回来' }[t] + asleep }
    if (held === null && !off) return { s, hint: '任务板读不出来，不知道它手上有没有任务' }
    return { s, label: off || stateLabels.idle }
  }
  // A running dispatcher whose board has unanswered gates says so, unless a prompt waits for the owner in its terminal. A
  // dispatcher or a standalone session that has ended its turn says so until the owner has seen it: `ended` is `done`, or
  // `broke` where an error ended it. The view has it as `ended` also where the gates have the label
  function dispatcherView(session, gates = 0, ended = null) {
    const off = offlineLabels[session]
    if (!off && gates && session !== 'waiting' && session !== 'starting') return { s: session, t: 'gates', label: `闸门 ${gates}`, hint: `任务板上有 ${gates} 个闸门等你决定`, ended: session === 'idle' ? ended : null }
    if (ended && session === 'idle') return { s: session, t: ended, label: text[ended], hint: text[ended + 'Hint'], ended }
    return { s: off ? 'offline' : session, label: off || stateLabels[session] }
  }
  // A view's dot, or, for a dispatcher or a standalone session (`kind` dispatcher or session), its icon, either with a
  // turning loader in its place while the session starts; and a view's label as a row shows it, or, with `small` false, as
  // a header does. Rows, the task board's cards and the topology's nodes all draw them with these
  function icon(v, kind) { const n = el('span', 'swdesk-rowicon'); n.setAttribute('aria-hidden', 'true'); n.innerHTML = v?.s === 'starting' ? icons.loader : icons[kind]; if (v) mark(n, v); return n }
  function dot(v) {
    const n = el('span', v.s === 'starting' ? 'swdesk-starting' : 'swdesk-dot')
    if (v.s === 'starting') { n.innerHTML = icons.loaderDot; n.setAttribute('aria-hidden', 'true') } else mark(n, v)
    return n
  }
  function label(v, small = true) { const n = el('span', small ? 'swdesk-pill swdesk-small' : 'swdesk-pill', v.label); mark(n, v); return n }
  function mark(n, v) { n.dataset.s = v.s; if (v.t) n.dataset.t = v.t }

  function el(tag, cls, content) { const n = document.createElement(tag); if (cls) n.className = cls; if (content != null) n.textContent = content; return n }
  function button(cls, onclick) { const b = el('button', cls); b.type = 'button'; if (onclick) b.onclick = onclick; return b }
  function named(b, title, path) { b.title = title; b.setAttribute('aria-label', path ? `${title} · ${path}` : title); return b }
  function iconButton(cls, picture, onclick) { const b = button(`swdesk-iconbtn ${cls}`, onclick); b.innerHTML = picture; return b }
  function link(node, to) { if (to) { node.dataset.goto = to.goto; node.dataset.gotoHref = to.href } }

  // ---------- The sidebar's frame ----------
  // `ids: false` leaves the ids out, for a page that draws more than one sidebar (a candidates page's cells)
  function sidebar({ links = {}, ids = true } = {}) {
    const nav = el('nav', 'swdesk-nav'), top = el('header', 'swdesk-top'), logo = el('span', 'swdesk-mark'), foot = el('footer', 'swdesk-foot')
    const fold = iconButton('swdesk-foldall', '', () => foldAll(nav)), add = named(iconButton('swdesk-add', icons.plus), text.create), settings = button('swdesk-settingsbtn')
    nav.setAttribute('aria-label', text.sidebar); logo.title = 'Session Dispatcher'; logo.setAttribute('aria-hidden', 'true')
    settings.innerHTML = icons.settings; settings.append(el('span', '', text.settings))
    link(add, links.create); link(settings, links.settings)
    if (ids) { nav.id = 'sidebar'; add.id = 'create'; settings.id = 'open-settings' }
    top.append(logo, el('h1', '', text.title), fold, add); foot.append(settings, el('span', 'swdesk-online'))
    nav.append(top, el('section', 'swdesk-asks'), el('div', 'swdesk-projects'), foot)
    return nav
  }
  function mount(app, { links = {} } = {}) {
    const main = el('main', 'swdesk-content'); main.id = 'detail'
    app.prepend(sidebar({ links }), main)
  }

  // ---------- What the sidebar holds ----------
  // Between two renderings a sidebar keeps its projects with the functions that open them, the path of the chosen session,
  // whether all that waits for the owner is listed, and where among it the last item of the chosen session stands or stood
  const kept = new WeakMap(), of = nav => kept.get(nav) ?? kept.set(nav, { sections: [], shown: null, allAsks: false, at: null }).get(nav)
  const part = (nav, name) => nav.querySelector('.swdesk-' + name)

  // Fills the sidebar. `listable` false: tmux is missing and nothing is listed. `online` is the count in the foot; left out,
  // none is shown. `creating` marks the new-dispatcher button while the creation card is shown, `settings` the settings
  // button while the settings are. `projects` is
  // [{ name, open, onToggle(open), restore, onRestore, topology, commandLine, onCreate(button), dispatchers: [[row, ...worker rows]], sessions: [row] }],
  // `sessions` being the project's standalone sessions, listed after its dispatchers; a project with neither says so. A
  // project given `topology: { pressed, onOpen(button), link }` has the topology button, pressed while the drawer shows
  // that project's topology; `link` makes it a cross-prototype link instead of calling onOpen. One given `commandLine`, the
  // same with `runs`, the commands that run in the project's command lines, and `key`, whether the shortcut opens this
  // project's, has the command-line button, with a dot while something runs. One given onCreate has the create button,
  // which calls it with the button.
  //
  // A row is { path: [project, dispatcher, worker?], name, view, pressed, onSelect, ask } and, for a dispatcher or a
  // standalone session, `task`, its latest prompt, which its tooltip gives, `restore` and `onRestore`. A dispatcher's may
  // have `gates`, its board's unanswered ones, each { num, question }, and `board: { pressed, onOpen, link, done, total }`,
  // which gives it the task-board button: pressed while the drawer shows its board, with the completion when the board has
  // tasks; `link` as the topology button's. A worker's has `num` and `title`, the task it holds, or `title` alone, the
  // latest prompt of one at work without a task. `view` is null while nothing is known of the session's state. `ask` says
  // what a waiting session asks, a key of askTexts. `restore` is true while there is something to restore, 'running' or
  // 'waiting' while that restore runs or waits
  function renderSidebar(nav, { listable = true, online = null, creating = false, settings = false, projects }) {
    const keep = of(nav), list = part(nav, 'projects'), at = list.scrollTop, above = list.getBoundingClientRect().top, listed = listable ? projects : []
    part(nav, 'add').setAttribute('aria-expanded', String(creating))
    if (settings) part(nav, 'settingsbtn').setAttribute('aria-current', 'page'); else part(nav, 'settingsbtn').removeAttribute('aria-current')
    part(nav, 'online').textContent = online == null || !listed.length ? '' : text.online(online)
    const refocus = renderAsks(nav, listed)
    keep.sections = listed.map(p => projectSection(nav, p))
    list.replaceChildren(...keep.sections.map(s => s.section))
    if (!listed.length) list.append(emptyNote(...listable ? [text.noProjects, text.noProjectsHint] : [text.noTmux, text.noTmuxHint]))
    syncFold(nav)
    // Once the owner has scrolled, the rows stay where they are when what waits for the owner takes more or less room
    list.scrollTop = at && at + list.getBoundingClientRect().top - above
    // A session chosen anywhere, also from what waits for the owner, has its row in view
    const chosen = rowsOf(listed).find(r => r.pressed)?.path.join('/') ?? null
    if (chosen !== keep.shown) { keep.shown = chosen; reveal(nav) }
    refocus()
  }
  // How many items 等你处理 has, which is the number on the app's icon in the Dock
  const askCount = projects => asksIn(projects).length
  const rowsOf = projects => projects.flatMap(p => [...p.dispatchers.flat(), ...p.sessions || []])
  const chosenRow = nav => part(nav, 'projects').querySelector(':is(.swdesk-row,.swdesk-worker,.swdesk-freeworker)[aria-pressed=true]')
  function reveal(nav) { chosenRow(nav)?.scrollIntoView({ block: 'nearest' }) }
  // For a page that has drawn the sidebar again after a session was chosen: the focus goes to the session's row
  function focusChosen(nav) { chosenRow(nav)?.focus({ preventScroll: true }) }
  function emptyNote(title, hint) { const e = el('div', 'swdesk-emptysidebar'); e.append(el('strong', '', title), el('span', '', hint)); return e }

  // The header's button collapses every project while one is open and expands them all while none is; without a
  // project it is not shown
  function syncFold(nav) {
    const b = part(nav, 'foldall'), all = of(nav).sections, open = all.some(s => s.project.open)
    b.hidden = !all.length; b.innerHTML = icons[open ? 'fold' : 'unfold']; named(b, text[open ? 'fold' : 'unfold'])
  }
  function foldAll(nav) { const all = of(nav).sections, open = !all.some(s => s.project.open); for (const s of all) if (s.project.open !== open) s.setOpen(open); syncFold(nav) }

  // ---------- What waits for the owner ----------
  // In the order of the list: a session with a prompt in its terminal, then each unanswered gate of a dispatcher that runs
  function asksOf(p) {
    return rowsOf([p]).flatMap(row => [
      ...row.view?.s === 'waiting' ? [{ project: p, row, question: askTexts[row.ask] ?? askOther, kind: text.prompt }] : [],
      ...row.view?.s === 'offline' ? [] : (row.gates || []).map(g => ({ project: p, row, question: g.question, kind: text.gate(g.num) }))])
  }
  // The sessions whose turn has ended and that the owner has not seen since, named on the first line: what was last asked of
  // one is often no more than "go on". One with a gate is here too, as it may have stopped again since it put the gate
  function endedOf(p, ended) {
    return rowsOf([p]).filter(row => row.view?.ended === ended).map(row => {
      const busy = (p.dispatchers.find(([d]) => d === row) || []).slice(1).filter(w => w.view?.s === 'busy').length
      return { project: p, row, question: row.name, where: [p.name, busy && text.stillBusy(busy), row.task], kind: text[ended], ended, hint: [row.path.join(' / '), text[ended + 'Hint'], busy && text.stillBusy(busy), row.task] }
    })
  }
  // What the sidebar lists under 等你处理: what waits for an answer, what an error stopped, what is done
  const asksIn = projects => [...projects.flatMap(asksOf), ...projects.flatMap(p => endedOf(p, 'broke')), ...projects.flatMap(p => endedOf(p, 'done'))]
  // The first few; the last line lists them all. The heading steps from the chosen session's item to the next, or, when
  // that has gone as the session was seen, to the one that followed it. Choosing either shows the session and leaves the
  // focus; from an item that goes, the focus moves to the heading, or to the session's row when the block goes
  function renderAsks(nav, projects) {
    const box = part(nav, 'asks'), keep = of(nav), asks = asksIn(projects), few = asks.length <= ASKS_SHOWN, path = ask => `${ask.row.path.join('/')} ${ask.kind}`
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key ?? 'head' : null
    const shown = rowsOf(projects).find(r => r.pressed)?.path.join('/'), last = asks.findLastIndex(a => a.row.pressed)
    // `next`: the place of the item after the chosen session's last one. When that one goes, the item moves up by one place
    if (last >= 0) keep.at = { shown, next: last + 1, there: true }
    else if (!keep.at || keep.at.shown !== shown) keep.at = null
    else if (keep.at.there) keep.at = { shown, next: keep.at.next - 1, there: false }
    box.hidden = !asks.length; box.setAttribute('aria-label', text.asks); box.replaceChildren(); if (few) keep.allAsks = false
    const refocus = () => { if (focused) ([...box.querySelectorAll('[data-key]')].find(n => n.dataset.key === focused) ?? part(nav, 'askhead') ?? chosenRow(nav))?.focus({ preventScroll: true }) }
    if (!asks.length) return refocus
    box.dataset.only = asks.every(a => a.ended === 'done') ? 'done' : ''
    const choose = (ask, key) => {
      if (!ask.project.open) ask.project.onToggle(true); ask.row.onSelect(); reveal(nav)
      ;[...box.querySelectorAll('[data-key]')].find(n => n.dataset.key === key)?.focus({ preventScroll: true })
    }
    const head = button('swdesk-askhead', () => choose(asks[(keep.at?.next ?? 0) % asks.length], 'head')), body = el('div', 'swdesk-asklist')
    head.dataset.key = 'head'; head.title = text.askNext; head.append(dot(asks[0].ended ? { s: 'idle', t: asks[0].ended } : { s: 'waiting' }), text.asks, el('span', 'swdesk-askcount', asks.length))
    asks.slice(0, keep.allAsks ? undefined : ASKS_SHOWN).forEach(ask => {
      const b = button('swdesk-ask', () => choose(ask, path(ask))), line = el('span', 'swdesk-askline'), { row } = ask
      line.append(el('span', 'swdesk-askwhere', (ask.where ?? [ask.project.name, row.name, row.title]).filter(Boolean).join(' · ')), el('span', 'swdesk-askkind', ask.kind)); if (ask.ended) b.dataset.ended = ask.ended
      b.dataset.key = path(ask); b.title = (ask.hint ?? [ask.question, row.path.join(' / '), taskOf(row)]).filter(Boolean).join(' · '); b.append(el('span', 'swdesk-asktext', ask.question), line); body.append(b)
    })
    if (!few) { const more = button('swdesk-asksmore', () => { keep.allAsks = !keep.allAsks; renderAsks(nav, projects); part(nav, 'asksmore').focus({ preventScroll: true }) }); more.textContent = keep.allAsks ? text.askFewer : text.askMore(asks.length - ASKS_SHOWN, asks.slice(ASKS_SHOWN).every(a => a.ended === 'done')); body.append(more) }
    body.dataset.all = String(keep.allAsks); box.append(head, body)
    return refocus
  }

  // ---------- A project ----------
  function projectSection(nav, p) {
    const section = el('section', 'swdesk-project'), head = el('div', 'swdesk-projecthead'), toggle = button('swdesk-projecttoggle'), body = el('div', 'swdesk-projectbody'), sum = el('span', 'swdesk-projectsum')
    const folder = el('span', 'swdesk-projecticon'), chevron = el('span', 'swdesk-chevron'), asks = asksOf(p).length, broke = endedOf(p, 'broke').length, done = endedOf(p, 'done').length, busy = rowsOf([p]).filter(r => r.view?.s === 'busy').length
    section.setAttribute('aria-label', p.name); folder.innerHTML = icons.project; chevron.innerHTML = icons.chevron; toggle.title = p.name
    toggle.append(folder, el('span', 'swdesk-projectname', p.name), chevron)
    const told = text.sum(asks, broke, done, busy); sum.title = told; sum.setAttribute('aria-hidden', 'true')
    for (const [n, v] of [[asks, { s: 'waiting' }], [broke, { s: 'idle', t: 'broke' }], [done, { s: 'idle', t: 'done' }], [busy, { s: 'busy' }]]) if (n) { const count = el('span'); count.append(dot(v), String(n)); sum.append(count) }
    const draw = () => {
      section.dataset.open = String(p.open); body.hidden = !p.open; sum.hidden = p.open || !told
      toggle.setAttribute('aria-expanded', String(p.open)); toggle.setAttribute('aria-label', [p.name, !p.open && told].filter(Boolean).join(' · '))
    }
    const setOpen = open => { p.open = open; draw(); p.onToggle(open) }
    toggle.onclick = () => {
      setOpen(!p.open); syncFold(nav)
      // A project collapsed by its name at the list's top stays there, under the pointer
      const list = part(nav, 'projects'), off = section.getBoundingClientRect().top - list.getBoundingClientRect().top
      if (off < 0) list.scrollTop += off
    }
    head.append(toggle, sum); if (p.restore) head.append(restoreButton(p, text.restoreProject, p.name))
    if (p.topology) { const { pressed, onOpen, link: to } = p.topology, b = named(iconButton('swdesk-projecttopo', icons.topology, to ? null : () => onOpen(b)), text.topology); b.setAttribute('aria-label', `${p.name} · ${text.topology}`); b.setAttribute('aria-pressed', String(!!pressed)); link(b, to); head.append(b) }
    if (p.commandLine) {
      const { pressed, onOpen, link: to, runs = [], key } = p.commandLine, b = iconButton('swdesk-projectcli', icons.commandLine, to ? null : () => onOpen(b)), now = runs.length ? text.commandsRun(runs) : null
      b.title = [key ? `${text.commandLine}（${text.commandLineKey}）` : text.commandLine, now].filter(Boolean).join(' · '); b.setAttribute('aria-label', [p.name, text.commandLine, now].filter(Boolean).join(' · '))
      b.setAttribute('aria-pressed', String(!!pressed)); b.dataset.runs = String(runs.length > 0); link(b, to); head.append(b)
    }
    if (p.onCreate) { const b = named(iconButton('swdesk-projectadd', icons.plus, () => p.onCreate(b)), text.createAny); b.setAttribute('aria-label', text.createIn(p.name)); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); head.append(b) }
    for (const [d, ...workers] of p.dispatchers) body.append(pool(d, workers))
    for (const s of p.sessions || []) { const box = el('div', 'swdesk-pool'); box.append(sessionRow(s, 'session')); body.append(box) }
    if (!body.childElementCount) body.append(el('p', 'swdesk-norows', text.noSessions))
    section.append(head, body); draw()
    return { section, project: p, setOpen }
  }
  function restoreButton(x, name, path) {
    const b = iconButton('swdesk-restorebtn', icons[{ running: 'loader', waiting: 'close' }[x.restore] ?? 'restore'], x.onRestore)
    if (x.restore !== true) b.dataset.restore = x.restore; b.disabled = x.restore === 'running'
    return named(b, { running: text.restoreRuns, waiting: text.restoreWaits }[x.restore] ?? name, path)
  }

  // ---------- A pool's rows ----------
  const taskOf = r => r.num ? `#${r.num} ${r.title}` : r.title || r.task
  // What a row's button says of its session, in its tooltip and to a screen reader
  function describe(b, r) {
    b.title = [r.name, taskOf(r), r.view?.hint].filter(Boolean).join(' · ')
    b.setAttribute('aria-pressed', String(r.pressed)); b.setAttribute('aria-label', [r.path.join(' / '), taskOf(r), r.view?.label].filter(Boolean).join(' · '))
    if (r.view) mark(b, r.view)
    return b
  }
  // A worker has a row of its own while it holds a task, works or waits for the owner; the others are free and share a line
  const isFree = r => !r.num && !['busy', 'waiting'].includes(r.view?.s)
  function pool(d, workers) {
    const box = el('div', 'swdesk-pool'), line = sessionRow(d, 'dispatcher'), free = workers.filter(isFree)
    line.dataset.led = String(workers.length > 0)
    box.append(line, ...workers.filter(r => !isFree(r)).map(workerRow)); if (free.length) box.append(freeLine(free))
    return box
  }
  function sessionRow(r, kind) {
    const line = el('div', 'swdesk-rowline'), row = describe(button('swdesk-row', r.onSelect), r), path = r.path.join(' / ')
    row.append(icon(r.view, kind), el('span', 'swdesk-rowname', r.name)); if (r.view?.label) row.append(label(r.view))
    // The buttons are the row's siblings on its line, between the name and the label
    line.append(row); if (r.restore) line.append(restoreButton(r, kind === 'session' ? text.restoreSession : text.restorePool, path))
    if (r.board) {
      const { pressed, onOpen, link: to, done, total } = r.board, b = button('swdesk-boardbtn', to ? null : onOpen), share = total ? text.completed(done, total) : null
      b.innerHTML = icons.board; if (total) b.append(el('span', 'swdesk-boardcount', `${done}/${total}`)); link(b, to)
      b.title = [text.board, share].filter(Boolean).join(' · '); b.setAttribute('aria-label', [text.board, path, share].filter(Boolean).join(' · ')); b.setAttribute('aria-pressed', String(!!pressed))
      line.append(b)
    }
    return line
  }
  // Two lines: the task, or the latest prompt of a worker at work without one; then the worker's name, the task's number
  // and, where the label does not say it, how the session ended. A worker with neither has its name alone on the first
  function workerRow(r) {
    const b = describe(button('swdesk-worker', r.onSelect), r), box = el('span', 'swdesk-workertext'), line = el('span', 'swdesk-workerline'), who = el('span', 'swdesk-workerwho')
    if (r.title) who.append(el('span', 'swdesk-workername', r.name), el('span', 'swdesk-workermore', [r.num && ` · #${r.num}`, r.view?.asleep && ` · ${r.view.asleep}`].filter(Boolean).join('')))
    line.append(who); if (r.view?.label) line.append(label(r.view))
    box.append(el('span', 'swdesk-workertitle', r.title || r.name), line); b.append(lead(r.view), box)
    return b
  }
  // The column with a worker's dot, which stays without one where nothing is known of the session's state
  function lead(v) { const n = el('span', 'swdesk-lead'); if (v) n.append(dot(v)); return n }
  // The free workers' names under the word of their state, the idle ones first; one dot for them all
  function freeLine(rows) {
    const line = el('div', 'swdesk-free'), box = el('div', 'swdesk-freegroups'), groups = new Map(), first = rows.find(r => r.view?.s === 'idle') ?? rows.find(r => r.view?.s === 'starting') ?? rows[0]
    for (const r of [...rows].sort((a, b) => (b.view?.s === 'idle') - (a.view?.s === 'idle'))) { const word = r.view ? r.view.label ?? (r.view.s === 'starting' ? text.starting : text.unread) : ''; groups.set(word, [...groups.get(word) ?? [], r]) }
    for (const [word, members] of groups) {
      const group = el('span', 'swdesk-freegroup'); if (word) group.append(el('span', 'swdesk-freeword', word))
      group.append(...members.map(r => { const b = describe(button('swdesk-freeworker', r.onSelect), r); b.textContent = r.name; return b })); box.append(group)
    }
    line.append(lead(first.view && { s: first.view.s }), box)
    return line
  }

  // ---------- The area beside the sidebar ----------
  // Shows `parts` in the area and, when there is one, the drawer over them, under which they take no input
  function renderArea(main, parts, drawer = null) {
    const under = el('div', 'swdesk-under'); under.inert = !!drawer; under.append(...parts)
    main.replaceChildren(under, ...drawer ? [drawer] : [])
  }
  // A session's header and its terminal. `path` names what the session belongs to, `about` says what it is about, `lines`
  // is the still picture of its screen, as [kind, text] with the kind note, input, prompt, error, empty, the line that
  // waits for input, or text; `offline`, how its session ended, is given in place of them, and its view is without the
  // buttons the app has there
  function session({ path, name, about, view, lines = [], offline }) {
    const head = el('header', 'swdesk-head'), left = el('div'), kicker = el('div', 'swdesk-kicker', path.join(' / ') + ' /'), title = el('div', 'swdesk-titleline'), term = el('section', 'swdesk-terminal')
    kicker.setAttribute('aria-label', text.here); title.append(el('h2', '', name)); if (about) title.append(el('span', 'swdesk-task', about))
    left.append(kicker, title); head.append(left); if (view.label) { const pill = label(view, false); pill.prepend(dot(view)); head.append(pill) }
    term.setAttribute('aria-label', offline ? text.offlineView : text.terminalView)
    if (offline) { const box = el('div', 'swdesk-offline'); box.append(el('strong', '', offline)); term.append(box) }
    else { const screen = el('div', 'swdesk-screen'); for (const [kind, words] of lines) { const p = el('p', 'swdesk-line', words); p.dataset.kind = kind; screen.append(p) } term.append(screen) }
    return [head, term]
  }
  // The drawer with `parts`, which have a header whose first line is a .swdesk-kicker and whose title is an h2. `label`
  // names the drawer, `close` its close button
  function drawer({ label, close, onClose }, ...parts) {
    const box = el('aside', 'swdesk-drawer'), b = named(iconButton('swdesk-drawerclose', icons.close, onClose), close)
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', label); box.append(b, ...parts)
    return box
  }

  return { mount, sidebar, renderSidebar, focusChosen, askCount, renderArea, session, drawer, workerView, dispatcherView, dot, icon, label, stateLabels, offlineLabels, icons, lucide }
})()
