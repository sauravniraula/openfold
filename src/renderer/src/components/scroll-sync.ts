import type { EditorView } from '@codemirror/view'
import MarkdownIt from 'markdown-it'

// Only block structure is needed, and it matches the preview's because both use the same parser.
const parser = new MarkdownIt({ html: true })
parser.core.ruler.enableOnly(['normalize', 'block'])

const TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'ul', 'ol', 'li', 'blockquote', 'table', 'tr', 'hr']
interface Anchor { line: number; y: number }

/** Pairs source lines with heights in the rendered preview, both ascending. */
function anchors(text: string, root: HTMLElement, top: number): Anchor[] {
  const els = [...root.querySelectorAll<HTMLElement>(TAGS.join())], points: Anchor[] = []
  let next = 0
  for (const t of parser.parse(text, {})) {
    const code = t.type === 'fence' || t.type === 'code_block', tag = code ? 'pre' : t.tag
    if (!t.map || t.nesting < 0 || t.hidden || !TAGS.includes(tag)) continue
    // Raw HTML can add elements the parser does not know about, so look a little ahead.
    let i = next
    while (i < els.length && i < next + 50 && els[i].localName !== tag) i++
    if (els[i]?.localName !== tag) continue
    next = i + 1
    const r = els[i].getBoundingClientRect()
    points.push({ line: t.map[0], y: r.top - top })
    if (code || tag === 'p') points.push({ line: t.map[1], y: r.bottom - top })
  }
  points.sort((a, b) => a.line - b.line)
  let y = 0
  return points.filter((p) => {
    if (p.y < y) return false
    y = p.y
    return true
  })
}

function interpolate(points: Anchor[], from: 'line' | 'y', value: number): number {
  const to = from === 'line' ? 'y' : 'line'
  let lo = 0, hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid][from] <= value) lo = mid
    else hi = mid
  }
  const a = points[lo], b = points[hi], span = b[from] - a[from]
  return span ? a[to] + (b[to] - a[to]) * Math.min(1, Math.max(0, (value - a[from]) / span)) : a[to]
}

// The compared height moves from the top edge to the bottom edge as a pane scrolls, so both ends line up too.
const reach = (el: HTMLElement) => el.scrollHeight - el.clientHeight
const read = (el: HTMLElement) => (el.scrollTop / reach(el)) * el.scrollHeight
const write = (el: HTMLElement, y: number) => { el.scrollTop = (y / el.scrollHeight) * reach(el) }

/** Keeps a Markdown editor and its preview on the same passage. The pane used last leads. */
export function syncScroll(view: EditorView, preview: HTMLElement, body: HTMLElement) {
  const source = view.scrollDOM
  let lead = source, line = 0, text = '', map: Anchor[] | null = null, frame = 0
  /** Where each pane was last put from here. */
  const placed = new Map<HTMLElement, number>()
  const points = () => (map ??= [
    { line: 0, y: 0 }, ...anchors(text, body, preview.getBoundingClientRect().top - preview.scrollTop),
    { line: Math.max(1, view.state.doc.lines), y: preview.scrollHeight }
  ])
  const measure = () => {
    if (!lead.clientHeight || reach(lead) <= 0) return
    if (lead === preview) { line = interpolate(points(), 'y', read(preview)); return }
    const y = read(source) - view.documentPadding.top, block = view.lineBlockAtHeight(y)
    line = view.state.doc.lineAt(block.from).number - 1 + Math.min(1, Math.max(0, (y - block.top) / block.height))
  }
  const place = (pane: HTMLElement) => {
    if (!pane.clientHeight || reach(pane) <= 0) return
    if (pane === preview) write(preview, interpolate(points(), 'line', line))
    else {
      const n = Math.min(view.state.doc.lines, Math.floor(line) + 1), block = view.lineBlockAt(view.state.doc.line(n).from)
      write(source, view.documentPadding.top + block.top + block.height * Math.min(1, line - n + 1))
    }
    placed.set(pane, pane.scrollTop)
  }
  const move = (...targets: HTMLElement[]) => {
    targets.forEach(place)
    // Heights of lines the editor has not drawn yet are estimates; settle once they are known.
    cancelAnimationFrame(frame)
    if (targets.includes(source)) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => targets.forEach(place)) })
  }
  const follow = () => {
    measure()
    move(lead === source ? preview : source)
  }
  const use = (e: Event) => { lead = preview.contains(e.target as Node) ? preview : source }
  const scrolled = (e: Event) => {
    // Skips our own moves, and positions the browser restores before a pane shown again has settled.
    if (e.target === lead && widths.get(lead) === lead.clientWidth && lead.scrollTop !== placed.get(lead)) follow()
  }
  // A new width wraps text differently, so then the leading pane also returns to its passage instead of being read.
  const widths = new Map([source, preview].map((el) => [el, el.clientWidth]))
  const refresh = () => {
    map = null
    if (widths.get(lead) === lead.clientWidth) follow()
    else move(source, preview)
    for (const el of [source, preview]) widths.set(el, el.clientWidth)
  }
  // Covers images loading, resizing, and a pane or tab being shown again.
  const ro = new ResizeObserver(refresh)
  const panes = preview.parentElement!, inputs = ['wheel', 'pointerdown', 'keydown']
  inputs.forEach((n) => panes.addEventListener(n, use, { capture: true, passive: true }))
  panes.addEventListener('scroll', scrolled, true)
  for (const el of [body, preview, source]) ro.observe(el)
  return {
    /** Call when the preview shows new text. */
    rendered(next: string) { text = next; refresh() },
    stop() {
      cancelAnimationFrame(frame)
      ro.disconnect()
      inputs.forEach((n) => panes.removeEventListener(n, use, true))
      panes.removeEventListener('scroll', scrolled, true)
    }
  }
}
