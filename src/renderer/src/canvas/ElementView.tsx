import { Eye, Maximize2, MousePointerClick, SquarePen } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CodeEditor, HtmlPreview, MarkdownPreview } from '../components/DocumentEditor'
import { KindIcon } from '../components/icons'
import { useFonts } from '../lib/fonts'
import type { Board, Editing } from './board'
import { alike } from './links'
import { uid, type DocEl, type El, type TextStyle } from './model'
import { backdropBlur, elementSvg, fitText, outlinePath, textBox, textCss } from './svg'

type TextualEl = Extract<El, TextStyle>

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

function TextEditor({ e, board }: { e: TextualEl; board: Board }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const fresh = useRef(e.type === 'text' && !e.text)
  const minH = useRef(e.h)
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }); ref.current?.select() }, [])
  useLayoutEffect(() => {
    // Runs as soon as editing ends rather than on unmount, which can come after the next element was added.
    const off = board.store.subscribe((s) => {
      if (s.editing?.id === e.id) return
      off()
      dropEmpty(board, e.id, fresh.current)
    })
    return off
  }, [board, e.id])
  const change = (text: string) => {
    const apply = (els: El[]) => els.map((x) => (x.id === e.id && 'text' in x ? fitText(x, { ...x, text }, minH.current) : x))
    // Placing a new text box and typing into it is one undo step.
    if (fresh.current) board.update(apply)
    else board.commit(apply, `text-${e.id}`)
  }
  useFonts((s) => s.version)
  const box = textBox(e)
  return (
    <div className="text-editor" data-interactive>
      <textarea
        ref={ref} value={e.text} spellCheck={false} aria-label="Element text"
        onChange={(ev) => change(ev.target.value)}
        // While an input method is composing (229 in WebKit), Escape belongs to it.
        onKeyDown={(ev) => { if (ev.key === 'Escape' && !ev.nativeEvent.isComposing && ev.keyCode !== 229) { ev.stopPropagation(); board.set({ editing: null }) } }}
        style={{ ...textCss(e), color: e.color, position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.height }}
      />
    </div>
  )
}

function DocCard({ e, board, editing, clip }: { e: DocEl; board: Board; editing: Editing; clip?: string }) {
  const mode = editing?.mode
  const body = useRef<HTMLDivElement>(null)
  // Two open boards can hold the same element ids, but previews need one each.
  const [previewId] = useState(() => `embed-${uid()}`)
  // The page stays mounted behind its source and only reloads once editing is done, and only if it changed.
  const page = useRef(e.content)
  if (mode !== 'source') page.current = e.content
  const set = (m: 'source' | 'interact') => () => {
    board.select([e.id])
    board.set({ tool: 'select', editing: mode === m ? null : { id: e.id, mode: m } })
  }
  useEffect(() => {
    if (mode !== 'interact') return
    const el = body.current!
    // Key presses inside a page never reach the app, so the page reports Escape itself.
    const message = (ev: MessageEvent) => {
      if (ev.data === 'canvas:escape' && ev.source === el.querySelector('iframe')?.contentWindow) { window.focus(); board.set({ editing: null }) }
    }
    window.addEventListener('message', message)
    return () => {
      window.removeEventListener('message', message)
      // Left-over selected text would take over the next copy.
      const s = getSelection()
      if (s?.anchorNode && el.contains(s.anchorNode)) s.removeAllRanges()
    }
  }, [mode, board])
  const interact = e.kind === 'markdown' ? 'Scroll and select text' : 'Interact with page'
  return (
    <div
      className={`doc-card ${editing ? 'active' : ''}`} data-kind={e.kind} style={{ clipPath: clip }}
      // The code editor uses Escape for its own popups first.
      onKeyDown={(ev) => { if (editing && ev.key === 'Escape' && !ev.defaultPrevented) { ev.stopPropagation(); board.set({ editing: null }) } }}
    >
      <header>
        <KindIcon kind={e.kind} />
        <span>{e.title}</span>
        <div data-interactive>
          <button title={interact} aria-label={interact} aria-pressed={mode === 'interact'} onClick={set('interact')}><MousePointerClick size={14} /></button>
          <button disabled={e.locked} title={mode === 'source' ? 'Show preview' : 'Edit source'} aria-label={mode === 'source' ? 'Show preview' : 'Edit source'} onClick={set('source')}>{mode === 'source' ? <Eye size={14} /> : <SquarePen size={14} />}</button>
          <button disabled={e.locked} title="Open large editor" aria-label="Open large editor" onClick={() => board.set({ expanded: e.id, editing: null })}><Maximize2 size={13} /></button>
        </div>
      </header>
      <div ref={body} className="doc-body" data-interactive={editing ? true : undefined} style={{ pointerEvents: editing ? 'auto' : 'none' }}>
        {e.kind === 'html' && <HtmlPreview id={previewId} html={page.current} />}
        {mode === 'source'
          ? <div style={{ position: 'absolute', inset: 0, background: '#fff' }}><CodeEditor kind={e.kind} value={e.content} autoFocus onEscape={() => board.set({ editing: null })} onChange={(content) => board.patch([e.id], (x) => ({ ...x, content }) as El, `doc-${e.id}`)} /></div>
          : e.kind === 'markdown' && <div className="doc-scroll"><MarkdownPreview id={e.id} text={e.content} /></div>}
      </div>
    </div>
  )
}

const PLACEMENT = new Set(['x', 'y', 'rotation', 'opacity', 'locked', 'hidden', 'groupId'])
/** Whether two versions of an element draw the same. Lines are drawn relative to their moving endpoints. */
const looksSame = (a: El, b: El) => a === b || (a.type !== 'line' && (a.rotation === b.rotation || !a.effects) && Object.keys({ ...a, ...b }).every((k) => PLACEMENT.has(k) || a[k as keyof El] === b[k as keyof El]))

function Drawing({ e, hideText, clip }: { e: El; hideText: boolean; clip?: string }) {
  // Moving an element must not rebuild its markup, which can be megabytes for an image.
  const last = useRef<{ e: El; hideText: boolean; fonts: number; html: string }>(null)
  const fonts = useFonts((s) => s.version)
  // Two open boards can hold the same element ids.
  const [key] = useState(() => `s${uid().replace(/\W/g, '')}`)
  if (!last.current || last.current.hideText !== hideText || last.current.fonts !== fonts || !looksSame(last.current.e, e)) last.current = { e, hideText, fonts, html: elementSvg(e, hideText, key) }
  // Browsers skip an SVG with no width or height, which would hide straight lines and dots.
  return <svg width={Math.max(1, e.w)} height={Math.max(1, e.h)} style={{ clipPath: clip }} dangerouslySetInnerHTML={{ __html: last.current.html }} />
}

/** Blurs what is behind an element, inside its outline. */
function Backdrop({ path, blur }: { path: string; blur: number }) {
  const filter = `blur(${blur / 2}px)`
  return <div className="backdrop" style={{ clipPath: `path('${path}')`, backdropFilter: filter, WebkitBackdropFilter: filter }} />
}

/** `clip` is what a mask leaves of the element, as path data in its box, and `behind` where the background shows blurred. */
export const ElementView = memo(function ElementView({ e, z, board, editing, clip, behind }: { e: El; z: number; board: Board; editing: Editing; clip?: string; behind?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const active = !!editing, blur = backdropBlur(e), cut = clip && `path('${clip}')`
  useLayoutEffect(() => {
    if (!active) return
    // Selecting something else, for example in the layers panel, ends editing.
    const off = board.store.subscribe((s) => { if (s.editing?.id === e.id && !s.selection.includes(e.id)) board.set({ editing: null }) })
    // The browser scrolls the canvas to keep the caret visible. Pan by that much instead, or everything drawn over it is off.
    const canvas = ref.current!.closest('.canvas')
    const pan = () => {
      const { scrollLeft: x, scrollTop: y } = canvas!, { camera: c } = board.get()
      if (!x && !y) return
      canvas!.scrollTo(0, 0)
      board.setCamera({ ...c, x: c.x + x / c.z, y: c.y + y / c.z })
    }
    canvas?.addEventListener('scroll', pan)
    return () => { off(); canvas?.removeEventListener('scroll', pan) }
  }, [active, board, e.id])
  return (
    <div
      ref={ref} className="element" data-element={e.id} data-type={e.type} data-cut={cut && ''}
      style={{ transform: `translate(${e.x}px, ${e.y}px) rotate(${e.rotation}deg)`, width: e.w, height: e.h, zIndex: z, opacity: e.opacity, mixBlendMode: e.blend }}
    >
      {/* The parts are cut, not the whole: that would hide what is beneath from the blur. Text being written shows in full. */}
      {blur > 0 && <Backdrop path={behind ?? outlinePath(e)} blur={blur} />}
      {e.type === 'doc' ? <DocCard e={e} board={board} editing={editing} clip={cut} /> : <Drawing e={e} hideText={editing?.mode === 'text'} clip={cut} />}
      {editing?.mode === 'text' && 'text' in e && <TextEditor e={e} board={board} />}
    </div>
  )
})
