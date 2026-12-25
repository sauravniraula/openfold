import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type ChangeSpec, type EditorState, type Range, type StateCommand } from '@codemirror/state'
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type KeyBinding, type ViewUpdate } from '@codemirror/view'
import hljs from 'highlight.js/lib/common'

/** List, quote and heading markers at the start of a line. Formatting goes after them. */
const MARKERS = /^\s*(?:(?:>|#{1,6}|[-*+](?: \[[ xX]\])?|\d+[.)])\s+)*/

/** The formattable text in a range, one piece per line, without surrounding spaces or asterisks. */
function pieces(state: EditorState, from: number, to: number) {
  const out: { from: number; to: number; stars: number }[] = []
  for (let line = state.doc.lineAt(from); ; line = state.doc.line(line.number + 1)) {
    let a = Math.max(from, line.from + MARKERS.exec(line.text)![0].length), b = Math.min(to, line.to)
    const at = (i: number) => line.text[i - line.from]
    while (a < b && /[\s*]/.test(at(a))) a++
    while (a < b && /[\s*]/.test(at(b - 1))) b--
    if (a < b) {
      let stars = 0
      while (stars < 3 && at(a - stars - 1) === '*' && at(b + stars) === '*') stars++
      out.push({ from: a, to: b, stars })
    }
    if (line.to >= to) return out
  }
}

/** Toggles bold (2 asterisks) or italic (1) on the selection, or on the word at the cursor. */
const toggle = (size: 1 | 2): StateCommand => ({ state, dispatch }) => {
  const mark = '*'.repeat(size)
  const has = (p: { stars: number }) => (size === 2 ? p.stars >= 2 : p.stars % 2 === 1)
  dispatch(state.update(state.changeByRange((range) => {
    const target = range.empty ? state.wordAt(range.head) : range
    const parts = target ? pieces(state, target.from, target.to) : []
    if (!parts.length) {
      const { head } = range
      // Pressing the shortcut again right away takes the empty pair back out.
      if (range.empty && state.sliceDoc(head - size, head) === mark && state.sliceDoc(head, head + size) === mark) {
        return { changes: { from: head - size, to: head + size }, range: EditorSelection.cursor(head - size) }
      }
      return { changes: [{ from: range.from, insert: mark }, { from: range.to, insert: mark }], range: EditorSelection.range(range.anchor + size, range.head + size) }
    }
    const on = parts.every(has), changes: ChangeSpec[] = []
    for (const p of parts) {
      if (on) changes.push({ from: p.from - size, to: p.from }, { from: p.to, to: p.to + size })
      else if (!has(p)) changes.push({ from: p.from, insert: mark }, { from: p.to, insert: mark })
    }
    const set = state.changes(changes)
    if (range.empty) return { changes: set, range: EditorSelection.cursor(set.mapPos(range.head, range.head === parts[0].to ? -1 : 1)) }
    const from = set.mapPos(parts[0].from, 1), to = set.mapPos(parts.at(-1)!.to, -1)
    return { changes: set, range: range.anchor > range.head ? EditorSelection.range(to, from) : EditorSelection.range(from, to) }
  }), { scrollIntoView: true, userEvent: 'input.format' }))
  return true
}

/** Turns the selection or word into a link, or selects the address of the link at the cursor. */
const link: StateCommand = ({ state, dispatch }) => {
  let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(state.selection.main.head, -1)
  for (; node; node = node.parent) {
    const url = node.name === 'Link' ? node.getChild('URL') : null
    if (url) {
      dispatch(state.update({ selection: { anchor: url.from, head: url.to }, scrollIntoView: true }))
      return true
    }
  }
  dispatch(state.update(state.changeByRange((range) => {
    const { from, to } = (range.empty && state.wordAt(range.head)) || range, text = state.sliceDoc(from, to)
    const isUrl = /^(https?:\/\/|mailto:)\S+$/i.test(text)
    return { changes: { from, to, insert: isUrl ? `[](${text})` : `[${text}]()` }, range: EditorSelection.cursor(isUrl || !text ? from + 1 : from + text.length + 3) }
  }), { scrollIntoView: true, userEvent: 'input.format' }))
  return true
}

export const markdownKeys: KeyBinding[] = [
  { key: 'Mod-b', run: toggle(2) },
  { key: 'Mod-i', run: toggle(1) },
  { key: 'Mod-k', run: link },
  // Enter on an empty item leaves the list at once instead of first adding a blank line.
  { key: 'Enter', run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) }
]

const box = document.createElement('template')
const cache = new Map<string, [number, number, string][]>()
/** Colored pieces of a code block, as offsets into it. */
function tokens(lang: string, code: string) {
  const key = `${lang}\n${code}`, known = cache.get(key)
  if (known) return known
  const out: [number, number, string][] = []
  let at = 0
  const walk = (node: Node, cls: string) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const { length } = node.textContent!
      if (cls) out.push([at, at + length, cls])
      at += length
    } else for (const c of node.childNodes) walk(c, c instanceof Element ? c.className : cls)
  }
  box.innerHTML = hljs.highlight(code, { language: lang }).value
  walk(box.content, '')
  if (cache.size > 100) cache.clear()
  cache.set(key, out)
  return out
}

function highlightFences(view: EditorView): DecorationSet {
  const { doc } = view.state, marks: Range<Decoration>[] = [], seen = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from, to,
      enter(n) {
        if (n.name !== 'FencedCode' || seen.has(n.from)) return
        seen.add(n.from)
        const info = n.node.getChild('CodeInfo'), lang = info && /^[^\s{]*/.exec(doc.sliceString(info.from, info.to))![0]
        // Very long blocks would be highlighted again on every key.
        if (!lang || !hljs.getLanguage(lang) || n.to - n.from > 30_000) return false
        // Code nested in lists and quotes comes in pieces, with the indentation left out.
        const parts = n.node.getChildren('CodeText')
        const found = tokens(lang, parts.map((p) => doc.sliceString(p.from, p.to)).join(''))
        let start = 0, i = 0
        for (const p of parts) {
          const end = start + p.to - p.from
          while (i < found.length && found[i][1] <= start) i++
          for (let j = i; j < found.length && found[j][0] < end; j++) {
            const [a, b, cls] = found[j]
            marks.push(Decoration.mark({ class: cls }).range(p.from + Math.max(a, start) - start, p.from + Math.min(b, end) - start))
          }
          start = end
        }
        return false
      }
    })
  }
  return Decoration.set(marks, true)
}

/** Colors fenced code with the highlighter the preview uses, so both agree on every language. */
export const fencedCode = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = highlightFences(view) }
  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = highlightFences(u.view)
  }
}, { decorations: (p) => p.decorations })
