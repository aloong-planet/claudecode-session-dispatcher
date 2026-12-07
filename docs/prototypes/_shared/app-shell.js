// The app window's shell as the app draws it: the navigation rail, the roster and the area beside them, for every
// prototype page that embeds the window. Needs tokens.css, ui-kit.css and app-shell.css; the page then draws inside the
// area (#detail) and adds no rules for the shell's classes.
//
//   <div class="swdesk-app" data-shared-block="app-shell"></div>
//   <script src="../_shared/app-shell.js"></script>
//   <script>AppShell.mount(document.querySelector('.swdesk-app'), { links: { board: { goto, href } } })</script>
//
// mount() builds the rail (#rail-workspace, #rail-board, #rail-settings), the roster header (#create, #summary), the
// roster's list (#projects) and the area (#detail). A rail entry or the new-dispatcher button given a link in `links`
// carries data-goto and data-goto-href, so the page must also carry the cross-prototype navigation helper; one without
// a link is left to the page's own click handler. The page marks the current destination with setCurrent() and fills
// the roster with renderSummary() and renderRoster(). After a change of the shell, run
// `node docs/prototypes/_shared/check-app-shell.mjs`.
window.AppShell = (() => {
  const svg = (box, size, width, body) => `<svg viewBox="${box}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  const lucide = (body, size = 17) => svg('0 0 24 24', size, 2, body)
  const icons = {
    // The app's own drawing: a terminal window with a prompt
    workspace: svg('0 0 20 20', 20, 1.6, '<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/>'),
    // Lucide square-kanban
    board: lucide('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7"/><path d="M12 7v4"/><path d="M16 7v9"/>'),
    // Lucide folder
    projects: lucide('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    // Lucide search
    search: lucide('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>'),
    // Lucide settings
    settings: lucide('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>'),
    // Lucide plus
    plus: lucide('<path d="M5 12h14"/><path d="M12 5v14"/>', 14),
  }
  // The shell's interface text
  const text = {
    rail: '主导航', workspace: '会话工作区', board: '任务板', projects: '项目', projectsTip: '项目（占位）', search: '搜索', searchTip: '搜索（占位）', settings: '设置',
    roster: '会话', title: '会话工作区', meta: '本机会话', create: '新建主会话', online: ' 在线', waiting: ' 等待处理',
    dispatchers: n => `${n} 个主会话`, noTmux: '找不到 tmux', noTmuxHint: '无法列出会话。', noProjects: '还没有项目', noProjectsHint: '新建的主会话会按项目列在这里。',
  }
  const stateLabels = { idle: '空闲', busy: '工作中', waiting: '等你处理' }
  const offlineLabels = { offline: '已离线', skipped: '已跳过', failed: '恢复失败' }
  const DESTS = ['workspace', 'board', 'settings']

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
    nav.append(mark, entry('workspace', text.workspace), entry('board', text.board), entry('projects', text.projects, text.projectsTip), entry('search', text.search, text.searchTip), el('span', 'swdesk-railgap'), entry('settings', text.settings))
    return nav
  }
  // Marks `dest` (workspace, board or settings) as the current destination of every rail in `scope`
  function setCurrent(dest, scope = document) {
    for (const b of scope.querySelectorAll('.swdesk-railbtn')) if (b.dataset.dest === dest) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current')
  }

  function mount(app, { links = {} } = {}) {
    const nav = el('nav', 'swdesk-nav'), top = el('header', 'swdesk-top'), brand = el('div', 'swdesk-brandrow'), add = el('button', 'kit-btn swdesk-add')
    nav.setAttribute('aria-label', text.roster)
    add.type = 'button'; add.dataset.v = 'ghost'; add.dataset.s = 'icon-sm'; add.id = 'create'; add.setAttribute('aria-label', text.create); add.title = text.create; add.setAttribute('aria-expanded', 'false'); add.innerHTML = icons.plus; link(add, links.create)
    brand.append(el('h1', '', text.title), el('span', 'swdesk-meta', text.meta), add)
    const summary = el('span', 'swdesk-summary'); summary.id = 'summary'
    top.append(brand, summary)
    const projects = el('div', 'swdesk-projects'); projects.id = 'projects'
    nav.append(top, projects)
    const main = el('main', 'swdesk-content'); main.id = 'detail'
    app.prepend(rail({ links }), nav, main)
  }

  // The roster header's counts; a count left out is not shown
  function renderSummary(box, { online, waiting } = {}) {
    box.replaceChildren()
    if (online != null) { const s = el('span'); s.dataset.alert = 'false'; s.append(el('b', '', online), text.online); box.append(s) }
    if (waiting != null) { const s = el('span'); s.dataset.alert = String(waiting > 0); s.append(el('b', '', waiting), text.waiting); box.append(s) }
  }

  // The roster's list. `listable` false: tmux is missing and nothing is listed. Otherwise `projects` is
  // [{ name, open, onToggle(open), dispatchers: [[dispatcher row, ...worker rows]] }], a row being
  // { path: [project, dispatcher, worker?], name, task, shown: state or 'offline' or null, label, pressed, onSelect }.
  function renderRoster(tree, { listable = true, projects }) {
    tree.replaceChildren()
    const empty = (title, hint) => { const e = el('div', 'swdesk-emptyroster'); e.append(el('strong', '', title), el('span', '', hint)); tree.append(e) }
    if (!listable) return empty(text.noTmux, text.noTmuxHint)
    if (!projects.length) return empty(text.noProjects, text.noProjectsHint)
    for (const p of projects) {
      const section = el('details', 'swdesk-project'); section.open = p.open; section.ontoggle = () => { if (section.isConnected) p.onToggle(section.open) }
      const head = el('summary', '', p.name); head.append(el('small', '', text.dispatchers(p.dispatchers.length))); section.append(head)
      for (const rows of p.dispatchers) {
        const branch = el('div', 'swdesk-branch'), children = el('div', 'swdesk-rows swdesk-children')
        rows.forEach((r, i) => (i === 0 ? branch : children).append(row(r)))
        if (children.childElementCount) branch.append(children)
        section.append(branch)
      }
      tree.append(section)
    }
  }
  function row(r) {
    const b = el('button', 'swdesk-row'); b.type = 'button'; if (r.shown) b.dataset.s = r.shown; b.title = `${r.name} · ${r.task}`
    b.setAttribute('aria-pressed', String(r.pressed)); b.setAttribute('aria-label', [r.path.join(' / '), r.task, ...(r.label ? [r.label] : [])].join(' · '))
    // Without a state the dot's column stays, so that the names line up with those of rows that have one
    if (r.shown) { const dot = el('span', 'swdesk-dot'); dot.dataset.s = r.shown; b.append(dot) } else { const gap = el('span'); gap.setAttribute('aria-hidden', 'true'); b.append(gap) }
    const t = el('span', 'swdesk-rowtext'); t.append(el('strong', '', r.name), el('small', '', r.task)); b.append(t)
    if (r.shown) { const pill = el('span', 'swdesk-pill', r.label); pill.dataset.s = r.shown; b.append(pill) }
    b.onclick = r.onSelect
    return b
  }

  return { mount, rail, setCurrent, renderSummary, renderRoster, stateLabels, offlineLabels, icons, lucide }
})()
