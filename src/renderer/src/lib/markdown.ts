import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import MarkdownIt, { type Token } from 'markdown-it'

// Colouring a longer block costs more than it helps: the preview renders again on every keystroke.
const HIGHLIGHT_MAX = 100_000

const md = new MarkdownIt({
  html: true, linkify: true, typographer: false,
  highlight: (code: string, lang: string) => (lang && code.length <= HIGHLIGHT_MAX && hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang }).value : '')
})

// GitHub links a bare "www." address, but not names such as "README.md".
md.linkify.add('www.', {
  validate: (text, pos, self) => Math.max(0, self.testSchemaAt(`http://www.${text.slice(pos, pos + 2048)}`, 'http:', 5) - '//www.'.length),
  normalize: (m) => { m.url = `http://${m.url}` }
})

const html = (state: { Token: typeof Token }, content: string) => {
  const t = new state.Token('html_inline', '', 0)
  t.content = content
  return t
}

// Footnotes: definitions are set aside while blocks are read, then listed at the end in the order they are cited.
interface Note { tokens: Token[]; number: number; refs: number }
type Env = { notes?: Map<string, Note>; used?: Note[]; inNote?: boolean }
const NOTE = /^\[\^([^\][\s]+)\]:[ \t]*/
const BLOCK_START = /^(#{1,6}\s|>|```|~~~|[-*+]\s|\d+[.)]\s|\|)/

md.block.ruler.before('reference', 'footnote', (state, start, end, silent) => {
  const env = state.env as Env
  const line = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
  const m = state.sCount[start] - state.blkIndent < 4 && !env.inNote && NOTE.exec(line(start))
  if (!m) return false
  if (silent) return true
  // A note owns indented lines, blank lines before them, and unindented lines that continue its first paragraph.
  let next = start + 1
  for (let n = next; n < end; n++) {
    if (state.isEmpty(n)) continue
    const continues = n === next && state.sCount[n] >= state.blkIndent && !NOTE.test(line(n)) && !BLOCK_START.test(line(n))
    if (state.sCount[n] - state.blkIndent < 4 && !continues) break
    next = n + 1
  }
  const label = m[1].toLowerCase()
  env.notes ??= new Map()
  if (!env.notes.has(label)) {
    const tokens: Token[] = []
    env.inNote = true
    state.md.block.parse(`${line(start).slice(m[0].length)}\n${state.getLines(start + 1, next, state.blkIndent + 4, false)}`, state.md, env, tokens)
    env.inNote = false
    env.notes.set(label, { tokens, number: 0, refs: 0 })
  }
  state.line = next
  return true
}, { alt: ['paragraph', 'reference'] })

md.inline.ruler.before('link', 'footnote-ref', (state, silent) => {
  const env = state.env as Env
  if (!env.notes || state.linkLevel > 0 || !state.src.startsWith('[^', state.pos)) return false
  const ref = /\[\^([^\][\s]+)\]/y
  ref.lastIndex = state.pos
  const note = env.notes.get(ref.exec(state.src)?.[1].toLowerCase() ?? '')
  if (!note) return false
  if (!silent) {
    note.number ||= (env.used ??= []).push(note)
    const id = `fnref-${note.number}${note.refs++ ? `-${note.refs}` : ''}`
    state.push('html_inline', '', 0).content = `<sup><a href="#fn-${note.number}" id="${id}">${note.number}</a></sup>`
  }
  state.pos = ref.lastIndex
  return true
})

md.core.ruler.after('inline', 'footnote-list', (state) => {
  const used = (state.env as Env).used
  if (!used) return
  const block = (content: string) => {
    const t = new state.Token('html_block', '', 0)
    t.content = content
    state.tokens.push(t)
  }
  block('<section class="footnotes"><ol>')
  // Notes can cite further notes, which extends the list while it is walked.
  for (const { tokens, number } of used) {
    for (const t of tokens) if (t.type === 'inline') state.md.inline.parse(t.content, state.md, state.env, (t.children = []))
    const back = html(state, ` <a href="#fnref-${number}" aria-label="Back to text">↩</a>`)
    if (tokens.at(-1)?.type === 'paragraph_close') tokens.at(-2)!.children!.push(back)
    else tokens.push(back)
    block(`<li id="fn-${number}">`)
    for (const t of tokens) state.tokens.push(t)
    block('</li>')
  }
  block('</ol></section>')
})

md.core.ruler.push('task-lists', (state) => {
  const t = state.tokens
  for (let i = 2; i < t.length; i++) {
    const m = t[i].type === 'inline' && t[i - 2].type === 'list_item_open' ? /^\[([ xX])\]\s/.exec(t[i].content) : null
    const first = t[i].children?.[0]
    if (!m || first?.type !== 'text') continue
    first.content = first.content.slice(m[0].length)
    t[i - 2].attrJoin('class', 'task')
    const done = m[1] !== ' '
    t[i].children!.unshift(html(state, `<span class="checkbox${done ? ' checked' : ''}" role="checkbox" aria-checked="${done}" aria-disabled="true">${done ? '✓' : ''}</span>`))
  }
})

// Heading ids follow GitHub, so links written for a README also work here.
md.core.ruler.push('heading-ids', (state) => {
  const seen = new Map<string, number>()
  state.tokens.forEach((t, i) => {
    if (t.type !== 'heading_open') return
    const text = state.tokens[i + 1].children!.map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : c.type === 'softbreak' ? ' ' : '')).join('')
    const slug = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
    if (!slug) return
    let id = slug, n = seen.get(slug) ?? 0
    while (seen.has(id)) id = `${slug}-${++n}`
    seen.set(slug, n)
    if (id !== slug) seen.set(id, 0)
    t.attrSet('id', id)
  })
})

// Marks what the stylesheet needs to fit a table into a narrow card or an export.
md.core.ruler.push('table-fit', (state) => {
  const t = state.tokens
  let open = 0, columns = 0
  for (let i = 0; i < t.length; i++) {
    if (t[i].type === 'table_open') { open = i; columns = 0 }
    if (t[i].type === 'th_open' && ++columns === 8) t[open].attrJoin('class', 'wide')
    if ((t[i].type === 'th_open' || t[i].type === 'td_open') && /\S{16}/.test(t[i + 1].content)) t[i].attrJoin('class', 'long')
  }
})

let base: string | null = null
// How the app serves local files: by scheme on macOS and Linux, by host on Windows. Images only.
const PREVIEW = /^(preview:\/\/localhost|http:\/\/preview\.localhost)\//i

/** The address an image may load from, or null when it has none. */
function imageUrl(src: string): string | null {
  // URL parsing ignores these characters, so they must not hide a scheme or a leading "//".
  const url = src.replace(/[\t\n\r]/g, '').replace(/^[\0- ]+/, '')
  // The app is not served over https, so "//host/x" needs a scheme. On file:// it would reach for a network share.
  if (/^[\\/]{2}/.test(url)) return `https://${url.replace(/^[\\/]+/, '')}`
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^(https?|data):/i.test(url) || PREVIEW.test(url) ? url : null
  if (!base) return null
  const [, path, tail] = /^([^?#]*)(.*)$/s.exec(url)!
  const parts: string[] = []
  let up = ''
  for (const part of path.split(/[\\/]/)) {
    const name = part.replace(/%2e/gi, '.')
    if (name === '..') { if (parts.pop() === undefined) up += '..%2F' }
    else if (part && name !== '.') parts.push(part)
  }
  // A plain ".." would climb out of this document's part of the preview address and reach the wrong file. Escaped, it
  // stays intact for the preview server, which decides whether to serve it.
  return new URL(`./${up}${parts.join('/').replace(/%(?![0-9a-f]{2})/gi, '%25')}${tail}`, base).href
}

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

// Classes written here and by the highlighter. Any other could pick up the app's own styles, such as full-window overlays.
const CLASS = /^(language-\S+|hljs-\S+|task|checkbox|checked|footnotes|long|wide)$/
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'class') {
    data.attrValue = data.attrValue.split(/\s+/).filter((c) => CLASS.test(c)).join(' ')
    data.keepAttr = !!data.attrValue
  } else if (data.attrName === 'style') {
    // Only what aligned columns need; anything more could place content over the app.
    data.keepAttr = /^\s*text-align:\s*(left|right|center)\s*;?\s*$/i.test(data.attrValue)
  } else if (/^src(set)?$/.test(data.attrName) && (node.nodeName === 'IMG' || node.nodeName === 'SOURCE') && PREVIEW.test(data.attrValue)) {
    data.forceKeepAttr = true
  }
})
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const set = (name: string, value: string | null) => (value === null ? node.removeAttribute(name) : node.setAttribute(name, value))
  if (node.nodeName === 'IMG' || node.nodeName === 'SOURCE') {
    const src = node.getAttribute('src'), srcset = node.getAttribute('srcset')
    if (src !== null) set('src', imageUrl(src))
    if (srcset !== null) {
      const list = [...srcset.matchAll(/(\S*[^\s,])(\s+[\d.]+[wx])?\s*(?:,|$)/g)].map(([, url, size = '']) => {
        const to = imageUrl(url)
        return to && to + size
      })
      set('srcset', list.every(Boolean) ? list.join(', ') : null)
    }
  } else if (node.nodeName === 'A' || node.nodeName === 'AREA') {
    const href = node.getAttribute('href')?.trim() ?? ''
    // Sanitizing prefixes ids so they cannot shadow app globals. Links have to match.
    if (/^#./.test(href)) set('href', `#user-content-${encodeURIComponent(decode(href.slice(1).replace(/^user-content-/, '')))}`)
    else if (/^[\\/]{2}/.test(href)) set('href', `https://${href.replace(/^[\\/]+/, '')}`)
    else if (/^http:\/\/preview\.localhost\b/i.test(href)) set('href', null)
  }
})

// The app cancels link clicks, so #links scroll here. Open documents can share ids: look only in the link's own.
document.addEventListener('click', (e) => {
  const link = e.target instanceof Element && e.target.closest('.markdown-body a[href^="#"]')
  if (!link) return
  e.preventDefault()
  const root = link.closest('.markdown-body')!, id = CSS.escape(decode(link.getAttribute('href')!.slice(1)))
  const found = id && root.querySelector(`[id="${id}"], [name="${id}"]`)
  const target = found || (/^(user-content-top)?$/.test(id) ? root : null)
  // scrollIntoView would also scroll the board and the window, so move only the pane that holds the document.
  let pane = root.parentElement
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
  if (!target || !pane) return
  const box = pane.getBoundingClientRect()
  // On a zoomed board, screen distances differ from scroll distances.
  pane.scrollTop += (target.getBoundingClientRect().top - box.top) / (box.height / pane.offsetHeight || 1)
})

/**
 * Markdown to sanitized HTML. Relative images resolve against `baseUrl`, the document's folder;
 * without one they have no address and show their alternative text.
 */
export function renderMarkdown(text: string, baseUrl: string | null = null): string {
  base = baseUrl
  try {
    return DOMPurify.sanitize(md.render(text, {}), {
      USE_PROFILES: { html: true }, SANITIZE_NAMED_PROPS: true, ALLOW_DATA_ATTR: false,
      // The app's stylesheet lays out `header` and `main`; their content is kept.
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'dialog', 'header', 'main'],
      FORBID_ATTR: ['background', 'autoplay', 'popover', 'tabindex']
    })
  } finally { base = null }
}
