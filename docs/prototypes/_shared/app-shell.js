// The app window's shell as the app draws it: the navigation rail, the sidebar and the area beside them, for every
// prototype page that embeds the window. Needs tokens.css, ui-kit.css and app-shell.css; the page then draws inside the
// area (#detail) and adds no rules for the shell's classes.
//
//   <div class="swdesk-app" data-shared-block="app-shell"></div>
//   <script src="../_shared/app-shell.js"></script>
//   <script>AppShell.mount(document.querySelector('.swdesk-app'), { links: { settings: { goto, href } } })</script>
//
// mount() builds the rail (#rail-workspace, #rail-settings), the sidebar header (#create, #summary), the
// sidebar's list (#projects) and the area (#detail). A rail entry or the new-dispatcher button given a link in `links`
// carries data-goto and data-goto-href, so the page must also carry the cross-prototype navigation helper; one without
// a link is left to the page's own click handler; so is the create button of a project's band (onCreate). The page marks the current destination with setCurrent() and fills
// the sidebar with renderSummary() and renderSidebar(). After a change of the shell, run
// `node docs/prototypes/_shared/check-app-shell.mjs`.
window.AppShell = (() => {
  const svg = (box, size, width, body) => `<svg viewBox="${box}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  const lucide = (body, size = 17) => svg('0 0 24 24', size, 2, body)
  const icons = {
    // The app's own drawing: a terminal window with a prompt
    workspace: svg('0 0 20 20', 20, 1.6, '<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/>'),
    // Lucide square-kanban, for the task-board button of a dispatcher's row
    board: lucide('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7"/><path d="M12 7v4"/><path d="M16 7v9"/>', 14),
    // Lucide folder
    projects: lucide('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    // Lucide search
    search: lucide('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>'),
    // Lucide settings
    settings: lucide('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>'),
    // Lucide chevrons-down-up and chevrons-up-down
    fold: lucide('<path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/>', 14),
    unfold: lucide('<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>', 14),
    // Lucide folder, for a project's band
    project: lucide('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>', 14),
    // Lucide network, for a dispatcher's row
    dispatcher: lucide('<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>', 14),
    // Lucide message-square, for a standalone session's row
    session: lucide('<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>', 14),
    // Lucide waypoints, for the topology button of a project's band
    topology: lucide('<circle cx="12" cy="4.5" r="2.5"/><path d="m10.2 6.3-3.9 3.9"/><circle cx="4.5" cy="12" r="2.5"/><path d="M7 12h10"/><circle cx="19.5" cy="12" r="2.5"/><path d="m13.8 17.7 3.9-3.9"/><circle cx="12" cy="19.5" r="2.5"/>', 14),
    // Lucide plus
    plus: lucide('<path d="M5 12h14"/><path d="M12 5v14"/>', 14),
  }
  // The shell's interface text
  const text = {
    rail: '主导航', workspace: '会话工作区', board: '任务板', projects: '项目', projectsTip: '项目（占位）', search: '搜索', searchTip: '搜索（占位）', settings: '设置',
    sidebar: '会话', title: '会话工作区', topology: '拓扑', create: '新建会话池', createAny: '新建会话', createIn: name => `在 ${name} 新建会话`, fold: '折叠所有项目', unfold: '展开所有项目', online: ' 在线', waiting: ' 等待处理',
    noTmux: '找不到 tmux', noTmuxHint: '无法列出会话。', noProjects: '还没有项目', noProjectsHint: '新建的会话会按项目列在这里。',
  }
  const stateLabels = { idle: '空闲', busy: '工作中', waiting: '等你处理' }
  const offlineLabels = { offline: '已离线', skipped: '已跳过', failed: '恢复失败' }
  const DESTS = ['workspace', 'settings']

  function el(tag, cls, content) { const n = document.createElement(tag); if (cls) n.className = cls; if (content != null) n.textContent = content; return n }
  function link(node, to) { if (to) { node.dataset.goto = to.goto; node.dataset.gotoHref = to.href } }

  // The rail. `ids: false` leaves the ids out, for a page that draws more than one rail (a candidates page's cells);
  // `icons` replaces a rail entry's icon there.
  function rail({ links = {}, ids = true, icons: own = {} } = {}) {
    const nav = el('nav', 'swdesk-rail'), entry = (key, label, tip) => {
      const b = el('button', 'swdesk-railbtn'); b.type = 'button'; if (ids && DESTS.includes(key)) b.id = 'rail-' + key
      b.dataset.dest = key; b.setAttribute('aria-label', label); b.title = tip || label; b.innerHTML = own[key] || icons[key]; link(b, links[key]); return b
    }
    const mark = el('span', 'swdesk-mark'); mark.title = 'Session Dispatcher'; mark.setAttribute('aria-hidden', 'true')
    nav.setAttribute('aria-label', text.rail)
    nav.append(mark, entry('workspace', text.workspace), entry('projects', text.projects, text.projectsTip), entry('search', text.search, text.searchTip), el('span', 'swdesk-railgap'), entry('settings', text.settings))
    return nav
  }
  // Marks `dest` (workspace or settings) as the current destination of every rail in `scope`
  function setCurrent(dest, scope = document) {
    for (const b of scope.querySelectorAll('.swdesk-railbtn')) if (b.dataset.dest === dest) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current')
  }

  // The sidebar column: its header and its list. `ids: false` leaves the ids out, for a page that draws more than one
  // sidebar (a candidates page's cells); the page then takes the summary and the list from what this returns.
  function sidebar({ links = {}, ids = true } = {}) {
    const nav = el('nav', 'swdesk-nav'), top = el('header', 'swdesk-top'), brand = el('div', 'swdesk-brandrow'), add = el('button', 'kit-btn swdesk-add')
    nav.setAttribute('aria-label', text.sidebar)
    add.type = 'button'; add.dataset.v = 'ghost'; add.dataset.s = 'icon-sm'; add.setAttribute('aria-label', text.create); add.title = text.create; add.setAttribute('aria-expanded', 'false'); add.innerHTML = icons.plus; link(add, links.create)
    const fold = el('button', 'kit-btn swdesk-foldall'); fold.type = 'button'; fold.dataset.v = 'ghost'; fold.dataset.s = 'icon-sm'; fold.hidden = true
    fold.onclick = () => { const all = [...projects.querySelectorAll('details')], open = !all.some(d => d.open); for (const d of all) d.open = open; syncFold(projects) }
    brand.append(el('h1', '', text.title), fold, add)
    const summary = el('span', 'swdesk-summary'), projects = el('div', 'swdesk-projects')
    if (ids) { add.id = 'create'; summary.id = 'summary'; projects.id = 'projects' }
    top.append(brand, summary)
    nav.append(top, projects)
    return { nav, summary, projects }
  }
  function mount(app, { links = {} } = {}) {
    const main = el('main', 'swdesk-content'); main.id = 'detail'
    app.prepend(rail({ links }), sidebar({ links }).nav, main)
  }

  // The header's button collapses every project while one is open and expands them all while none is; without a
  // project it is not shown
  function syncFold(tree) {
    const nav = tree.closest('.swdesk-nav'), b = nav.querySelector('.swdesk-foldall'), all = [...tree.querySelectorAll('details')], open = all.some(d => d.open)
    b.hidden = !all.length; b.innerHTML = icons[open ? 'fold' : 'unfold']; b.title = text[open ? 'fold' : 'unfold']; b.setAttribute('aria-label', b.title)
  }

  // The sidebar header's counts; a count left out is not shown
  function renderSummary(box, { online, waiting } = {}) {
    box.replaceChildren()
    if (online != null) { const s = el('span'); s.dataset.alert = 'false'; s.append(el('b', '', online), text.online); box.append(s) }
    if (waiting != null) { const s = el('span'); s.dataset.alert = String(waiting > 0); s.append(el('b', '', waiting), text.waiting); box.append(s) }
  }

  // The sidebar's list. `listable` false: tmux is missing and nothing is listed. Otherwise `projects` is
  // [{ name, open, onToggle(open), onCreate(button), dispatchers: [[dispatcher row, ...worker rows]], sessions: [row] }],
  // `sessions` being the project's standalone sessions, listed after its dispatchers, and a row being
  // { path: [project, dispatcher, worker?], name, task, shown: state or 'offline' or null, label, pressed, onSelect }.
  // A dispatcher's row given `board: { pressed, onOpen, link }` has the task-board button: pressed while the drawer shows
  // that dispatcher's board; `link` makes it a cross-prototype link instead of calling onOpen. A project given onCreate
  // has the create button on its band, which calls it with the button. A project given
  // `topology: { pressed, onOpen, icon }` has the topology button on its band, before the create button: pressed while
  // the drawer shows that project's topology; `icon` replaces its icon, for a candidates page's cells.
  function renderSidebar(tree, { listable = true, projects }) {
    tree.replaceChildren(); syncFold(tree)
    const empty = (title, hint) => { const e = el('div', 'swdesk-emptysidebar'); e.append(el('strong', '', title), el('span', '', hint)); tree.append(e) }
    if (!listable) return empty(text.noTmux, text.noTmuxHint)
    if (!projects.length) return empty(text.noProjects, text.noProjectsHint)
    for (const p of projects) {
      const section = el('details', 'swdesk-project'); section.open = p.open; section.ontoggle = () => { if (section.isConnected) { p.onToggle(section.open); syncFold(tree) } }
      const head = el('summary'), mark = el('span', 'swdesk-projecticon'); head.title = p.name; mark.setAttribute('aria-hidden', 'true'); mark.innerHTML = icons.project; head.append(mark, el('span', 'swdesk-projectname', p.name))
      if (p.topology) {
        const open = el('button', 'swdesk-projecttopo'); open.type = 'button'; open.innerHTML = p.topology.icon || icons.topology; open.title = text.topology; open.setAttribute('aria-label', `${p.name} · ${text.topology}`); open.setAttribute('aria-pressed', String(!!p.topology.pressed))
        // As the create button: it does not collapse the project
        open.onclick = e => { e.preventDefault(); e.stopPropagation(); p.topology.onOpen?.(open) }
        head.append(open)
      }
      if (p.onCreate) {
        const add = el('button', 'swdesk-projectadd'); add.type = 'button'; add.innerHTML = icons.plus; add.title = text.createAny; add.setAttribute('aria-label', text.createIn(p.name)); add.setAttribute('aria-haspopup', 'menu'); add.setAttribute('aria-expanded', 'false')
        // The band is the project's collapse control; its create button does not collapse it
        add.onclick = e => { e.preventDefault(); e.stopPropagation(); p.onCreate(add) }
        head.append(add)
      }
      section.append(head)
      for (const rows of p.dispatchers) {
        const branch = el('div', 'swdesk-branch'), children = el('div', 'swdesk-rows swdesk-children')
        rows.forEach((r, i) => (i === 0 ? branch : children).append(row(r, i > 0)))
        if (children.childElementCount) branch.append(children)
        section.append(branch)
      }
      for (const r of p.sessions || []) { const branch = el('div', 'swdesk-branch'); branch.append(row(r, false, icons.session)); section.append(branch) }
      tree.append(section)
    }
    syncFold(tree)
  }
  // A row is one line: a dispatcher's or a standalone session's icon or a worker's dot, in the state's colour, the
  // name, for a worker its task name, and the state's label
  function row(r, worker, icon = icons.dispatcher) {
    const host = !worker && r.board ? el('div', 'swdesk-row swdesk-rowhost') : null
    const b = el('button', host ? 'swdesk-rowmain' : 'swdesk-row'), box = host || b; b.type = 'button'; if (r.shown) box.dataset.s = r.shown; b.title = `${r.name} · ${r.task}`
    b.setAttribute('aria-pressed', String(r.pressed)); b.setAttribute('aria-label', [r.path.join(' / '), r.task, ...(r.label ? [r.label] : [])].join(' · '))
    // Without a state a dispatcher's icon is grey; a worker's dot is left out and its column stays, so that the names
    // line up with those of rows that have one
    if (!worker) { const i = el('span', 'swdesk-rowicon'); i.innerHTML = icon; if (r.shown) i.dataset.s = r.shown; box.append(i) }
    else if (r.shown) { const dot = el('span', 'swdesk-dot'); dot.dataset.s = r.shown; b.append(dot) } else { const gap = el('span'); gap.setAttribute('aria-hidden', 'true'); b.append(gap) }
    b.append(el('strong', '', r.name)); if (worker) b.append(el('small', '', r.task))
    // With the task-board button the row's own button is the name, stretched over the row by the stylesheet; the
    // board button stands above it, before the state's label
    if (host) {
      const open = el('button', 'swdesk-boardbtn'); open.type = 'button'; open.innerHTML = icons.board; open.title = text.board
      open.setAttribute('aria-label', `${r.path.join(' / ')} · ${text.board}`); open.setAttribute('aria-pressed', String(!!r.board.pressed))
      if (r.board.link) link(open, r.board.link); else open.onclick = r.board.onOpen
      host.append(b, open)
    }
    if (r.shown) { const pill = el('span', 'swdesk-pill', r.label); pill.dataset.s = r.shown; box.append(pill) }
    b.onclick = r.onSelect
    return box
  }

  return { mount, rail, sidebar, setCurrent, renderSummary, renderSidebar, stateLabels, offlineLabels, icons, lucide }
})()
