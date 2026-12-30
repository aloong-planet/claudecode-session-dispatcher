// Checks every prototype page against the contract of the app-shell block: node docs/prototypes/_shared/check-app-shell.mjs
// A page that draws the window declares data-shared-block="app-shell"; a candidates page draws parts of it in
// .proto-cell cells. Either must link the block's three stylesheets and its script; a page that links any of them must
// be one of the two; the selector check examines the last component of each matched selector. On the first
// AppShell.mount line, adjacent single-quoted pairs spelled goto:'…',href:'…' are checked against the registry and filesystem, and a line containing goto triggers a page-wide search for the literal type: 'proto-nav'.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const RESOURCES = ['../_shared/tokens.css', '../_shared/ui-kit.css', '../_shared/app-shell.css', '../_shared/app-shell.js']
// Every class that app-shell.css styles is the shell's own; a page may fit the state's label and dot to a header of its own
const css = fs.readFileSync(path.join(root, '_shared/app-shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SHELL = new Set(css.match(/\.swdesk-[\w-]+/g).filter(c => c !== '.swdesk-pill' && c !== '.swdesk-dot'))
const manifest = fs.readFileSync(path.join(root, 'manifest.js'), 'utf8')
const keys = new Set([...manifest.matchAll(/module:\s*'([^']+)'[^}]*?id:\s*'([^']+)'/g)].map(m => `${m[1]}/${m[2]}`))

const pages = []
const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.html') && p !== path.join(root, 'index.html')) pages.push(p) } }
walk(root)

const errors = []
let checked = 0
for (const file of pages) {
  const rel = path.relative(root, file), html = fs.readFileSync(file, 'utf8')
  const drawsWindow = html.includes('data-shared-block="app-shell"'), cells = /class="[^"]*\bproto-cell\b|className='[^']*\bproto-cell\b|'proto-cell\b/.test(html)
  const uses = RESOURCES.some(r => html.includes(r))
  if (!drawsWindow && !cells) { if (uses) errors.push(`${rel}: links the app shell but declares neither data-shared-block="app-shell" nor .proto-cell cells`); continue }
  checked++
  for (const r of RESOURCES) if (!html.includes(`"${r}"`)) errors.push(`${rel}: does not link ${r}`)
  if (drawsWindow && !/AppShell\.mount\(/.test(html)) errors.push(`${rel}: declares the app shell but never calls AppShell.mount`)
  if (cells && html.includes('data-goto')) errors.push(`${rel}: a candidates page carries data-goto`)
  for (const style of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    const own = style[1].replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of own.matchAll(/([^{}]+)\{/g)) {
      const selectors = rule[1].trim()
      if (selectors.startsWith('@') || selectors === '') continue
      for (const sel of selectors.split(',')) {
        const subject = sel.trim().split(/[\s>+~]+/).pop()
        if ((subject.match(/\.swdesk-[\w-]+/g) || []).some(c => SHELL.has(c))) errors.push(`${rel}: its own style targets the shell: ${sel.trim()}`)
      }
    }
  }
  const mount = html.match(/AppShell\.mount\(.*$/m)
  if (mount && mount[0].includes('goto')) {
    if (!html.includes("type: 'proto-nav'")) errors.push(`${rel}: passes links to the shell without the navigation helper`)
    for (const m of mount[0].matchAll(/goto:'([^']+)',href:'([^']+)'/g)) {
      if (!keys.has(m[1])) errors.push(`${rel}: link to ${m[1]}, which manifest.js does not register`)
      if (!fs.existsSync(path.resolve(path.dirname(file), m[2]))) errors.push(`${rel}: link to ${m[2]}, which does not exist`)
    }
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1) }
console.log(`app-shell: ${checked} page(s) checked, no errors`)
