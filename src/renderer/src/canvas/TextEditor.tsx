import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useFonts } from '../lib/fonts'
import { merged } from '../lib/merge'
import type { Board } from './board'
import { alike } from './links'
import { BOLD, REGULAR, type El, type TextStyle } from './model'
import { fitText, lookCss, restyle, textBox, textCss } from './svg'
import { looks, pieces, restyled, withText, type LookChange, type Range } from './text'

export type TextualEl = Extract<El, TextStyle>

/** The part of a text that is selected while it is edited. Null when there is none, and then changes are for all of it. */
export function rangeIn({ textRange: r, editing }: ReturnType<Board['get']>, id?: string): Range | null {
  return r && r.from < r.to && editing?.mode === 'text' && r.id === editing.id && r.id === (id ?? editing.id) ? r : null
}
/** Changes the look of the text of elements, or only of the part that is selected while editing. */
export function paintText(board: Board, change: LookChange, ids = board.editable(), key = '') {
  board.patch(ids, (e) => ('text' in e ? painted(e, rangeIn(board.get(), e.id), change) : e), key)
}
export function painted<E extends TextualEl>(e: E, range: Range | null, change: LookChange): E {
  const p = restyled(e, range, change)
  return change.weight === undefined ? { ...e, ...p } : e.type === 'text' ? (restyle(e, p) as E) : fitText(e, { ...e, ...p })
}
export function toggleText(board: Board, what: 'bold' | 'underline' | 'strike') {
  const texts = board.selected().filter((e): e is TextualEl => 'text' in e && !e.locked), now = texts.map((e) => looks(e, rangeIn(board.get(), e.id)))
  if (!texts.length) return
  if (what === 'bold') paintText(board, { weight: now.every((l) => (l.weight ?? 0) >= BOLD) ? REGULAR : BOLD })
  else paintText(board, { [what]: !now.every((l) => l[what]) })
}

/** Takes an empty text box off the board, along with the undo steps of a box that never held anything. */
function dropEmpty(board: Board, id: string, fresh: boolean) {
  const { elements, background } = board.get()
  const e = elements.find((x) => x.id === id)
  if (e?.type !== 'text' || e.text.trim()) return
  const rest = board.trial(elements.filter((x) => x.id !== id))
  if (fresh) {
    let steps = 0
    while (board.get().canUndo && board.get().elements.some((x) => x.id === id)) { board.undo(); steps++ }
    const now = board.get()
    if (now.background === background && now.elements.length === rest.length && now.elements.every((x, i) => alike(x, rest[i]))) return board.forgetRedo()
    // Something else changed in between, so those steps have to stay.
    while (steps--) board.redo()
  }
  board.update((els) => els.filter((x) => x.id !== id))
}

/** The text nodes and line breaks in the editor. The last line break only holds the last line open. */
function leaves(root: Node): (Text | HTMLBRElement)[] {
  const out: (Text | HTMLBRElement)[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n instanceof Text || n instanceof HTMLBRElement) out.push(n)
  if (out.at(-1) instanceof HTMLBRElement) out.pop()
  return out
}
const wordsOf = (all: (Text | HTMLBRElement)[]) => all.map((n) => (n instanceof Text ? n.data : '\n')).join('')

/** Where the selection is in the text, or null when it is elsewhere. */
function selectionIn(root: HTMLElement): Range | null {
  const s = getSelection()
  if (!s?.rangeCount || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return null
  const r = s.getRangeAt(0), all = leaves(root), count = (node: Node, at: number) => {
    let sum = 0
    for (const n of all) {
      if (n === node) return sum + at
      // A place between two nodes is after everything that comes before it.
      if (!(node instanceof Text) && node.childNodes[at] && (node.childNodes[at] === n || node.childNodes[at].contains(n) || (n.compareDocumentPosition(node.childNodes[at]) & Node.DOCUMENT_POSITION_PRECEDING))) return sum
      sum += n instanceof Text ? n.length : 1
    }
    return sum
  }
  return { from: count(r.startContainer, r.startOffset), to: count(r.endContainer, r.endOffset) }
}
function place(root: HTMLElement, { from, to }: Range) {
  const all = leaves(root), text = wordsOf(all)
  const spot = (at: number): [Node, number] => {
    let sum = 0
    for (const n of all) {
      const size = n instanceof Text ? n.length : 1, end = sum + size
      // What is typed goes on in the look before it, but after a line break the caret belongs to the next line.
      if (n instanceof Text && (at < end || (at === end && text[at - 1] !== '\n'))) return [n, at - sum]
      sum = end
    }
    return [root, Math.max(0, root.childNodes.length - 1)]
  }
  getSelection()?.setBaseAndExtent(...spot(from), ...spot(to))
}

/**
 * Edits the text of an element where it is, in the look it is drawn with. The browser does the typing. What it leaves in the
 * page is read back as plain text, and the page is only written again where that does not show the element as it is now.
 */
export function TextEditor({ e, board }: { e: TextualEl; board: Board }) {
  const { id } = e, ref = useRef<HTMLDivElement>(null)
  const fresh = useRef(e.type === 'text' && !e.text), minH = useRef(e.h)
  const composing = useRef(false), shown = useRef(e.text), caret = useRef<number | null>(null)
  /** The history when editing started and after the latest change made here. */
  const start = useRef(board.point()), latest = useRef(start.current), alone = useRef(true)
  const now = useCallback(() => board.get().elements.find((x): x is TextualEl => x.id === id && 'text' in x), [board, id])

  /** Makes the page show the element. */
  const show = useCallback(() => {
    const root = ref.current, el = now()
    if (!root || !el || composing.current) return
    const parts = pieces(el.text, el.spans).filter((p) => p.to > p.from).map((p) => ({ words: el.text.slice(p.from, p.to), look: JSON.stringify(p.look), css: lookCss(p.look) }))
    const nodes = [...root.childNodes] as HTMLElement[], same = nodes.length === parts.length + 1 && nodes.at(-1)!.nodeName === 'BR' &&
      parts.every((p, i) => nodes[i].dataset?.look === p.look && nodes[i].childNodes.length === 1 && nodes[i].firstChild instanceof Text && nodes[i].textContent === p.words)
    const was = shown.current, { textRange } = board.get()
    shown.current = el.text
    if (same) { caret.current = null; return }
    root.replaceChildren(...parts.map((p) => { const s = document.createElement('span'); s.dataset.look = p.look; Object.assign(s.style, p.css); s.append(p.words); return s }), document.createElement('br'))
    if (document.activeElement !== root) return
    // After undoing, the caret goes to where the text changed.
    let end = 0
    while (end < Math.min(was.length, el.text.length) && was[was.length - 1 - end] === el.text[el.text.length - 1 - end]) end++
    const at = caret.current ?? (was === el.text ? null : el.text.length - end)
    caret.current = null
    // What someone else writes in the same text leaves the selection where it was in the words.
    if (textRange?.moved) { const { id, from, to } = textRange; board.set({ textRange: { id, from, to } }); return place(root, textRange) }
    place(root, at === null ? (textRange ?? { from: 0, to: 0 }) : { from: at, to: at })
  }, [board, now])

  const change = useCallback((text: string, at: number) => {
    if (now()?.text === text) return show()
    if (board.point() !== latest.current) alone.current = false
    caret.current = at
    board.commit((els) => els.map((x) => (x.id === id && 'text' in x ? fitText(x, withText(x, text, at), minH.current) : x)), `text-${id}`)
    latest.current = board.point()
  }, [board, id, now, show])
  const insert = useCallback((words: string) => {
    const text = now()?.text ?? '', { from, to } = selectionIn(ref.current!) ?? { from: text.length, to: text.length }
    change(text.slice(0, from) + words + text.slice(to), from + words.length)
  }, [change, now])

  // Everything the element looks like can change while it is edited, for example from the properties panel.
  useLayoutEffect(show, [show, e.text, e.spans])
  useLayoutEffect(() => {
    const root = ref.current!
    root.focus({ preventScroll: true })
    place(root, { from: 0, to: now()?.text.length ?? 0 })
    // Runs as soon as editing ends rather than on unmount, which can come after the next element was added.
    const { page } = board.get()
    let ended = false
    const off = board.store.subscribe((s) => {
      // A command can work on another page for a moment, and leaves everything here as it was.
      if (s.page !== page) return
      if (s.editing?.id === id && s.editing.mode === 'text') return
      off()
      ended = true
      if (s.textRange) board.set({ textRange: null })
      // Placing a new text box and typing into it is one undo step.
      if (fresh.current && alone.current && board.point() === latest.current) board.squash(start.current)
      dropEmpty(board, id, fresh.current)
    })
    return () => {
      off()
      // Another page was opened over it.
      if (!ended && board.get().page !== page) board.onPage(page, () => dropEmpty(board, id, false))
    }
  }, [board, id, now])
  useEffect(() => {
    const root = ref.current!
    const read = () => {
      const words = wordsOf(leaves(root)), was = shown.current, text = now()?.text ?? was
      shown.current = words
      // While an input method is composing, the page does not show yet what someone else wrote.
      change(text === was ? words : merged(was, text, words), selectionIn(root)?.to ?? words.length)
    }
    const before = (ev: InputEvent) => {
      const { inputType: type } = ev
      if (type === 'insertParagraph' || type === 'insertLineBreak') { ev.preventDefault(); insert('\n') }
      else if (type === 'historyUndo' || type === 'historyRedo') { ev.preventDefault(); board[type === 'historyUndo' ? 'undo' : 'redo']() }
      else if (type.startsWith('format')) ev.preventDefault()
    }
    const composed = () => { composing.current = false; queueMicrotask(() => { read(); show() }) }
    const composes = () => { composing.current = true }
    const select = () => {
      const r = selectionIn(root), was = board.get().textRange
      if (r && board.get().editing?.id === id && (was?.id !== id || was.from !== r.from || was.to !== r.to)) board.set({ textRange: { id, ...r } })
    }
    select()
    const events: [string, (ev: never) => void][] = [['beforeinput', before], ['input', read], ['compositionstart', composes], ['compositionend', composed]]
    for (const [name, fn] of events) root.addEventListener(name, fn as EventListener)
    document.addEventListener('selectionchange', select)
    return () => {
      for (const [name, fn] of events) root.removeEventListener(name, fn as EventListener)
      document.removeEventListener('selectionchange', select)
    }
  }, [board, id, change, insert, now, show])

  useFonts((s) => s.version)
  const box = textBox(e)
  return (
    <div className="text-editor" data-interactive>
      <div
        ref={ref} contentEditable="plaintext-only" suppressContentEditableWarning role="textbox" aria-multiline spellCheck={false} aria-label="Element text"
        onPaste={(ev) => { ev.preventDefault(); insert(ev.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')) }}
        onKeyDown={(ev) => {
          // While an input method is composing (229 in WebKit), Escape belongs to it.
          if (ev.nativeEvent.isComposing || ev.keyCode === 229) return
          const k = ev.key.toLowerCase(), run = (fn: () => void) => { ev.preventDefault(); ev.stopPropagation(); fn() }
          if (ev.key === 'Escape') return run(() => board.set({ editing: null }))
          if (!(ev.metaKey || ev.ctrlKey) || ev.altKey) return
          if (k === 'z') run(ev.shiftKey ? board.redo : board.undo)
          else if (k === 'y') run(board.redo)
          else if (k === 'b') run(() => toggleText(board, 'bold'))
          else if (k === 'u') run(() => toggleText(board, 'underline'))
          else if (k === 'x' && ev.shiftKey) run(() => toggleText(board, 'strike'))
        }}
        style={{ ...textCss(e), color: e.color, position: 'absolute', left: box.x, top: box.y, width: box.w, minHeight: box.height }}
      />
    </div>
  )
}
