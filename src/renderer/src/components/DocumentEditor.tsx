import { indentWithTab, redo, undo } from '@codemirror/commands'
import { html } from '@codemirror/lang-html'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { openSearchPanel } from '@codemirror/search'
import { Annotation, ChangeSet, Compartment, EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, keymap, WidgetType, type DecorationSet } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { EditorView, basicSetup } from 'codemirror'
import { Code, Columns2, Eye } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useDocs } from '../lib/docs'
import { caretAt, colorOf, othersIn, useLive } from '../lib/live'
import { renderMarkdown } from '../lib/markdown'
import { splice, type Splice } from '../lib/merge'
import { fencedCode, markdownKeys } from './markdown-tools'
import { syncScroll } from './scroll-sync'
import './presence.css'

type Kind = 'markdown' | 'html'

/** Marks changes that came from outside, so they are not reported back as edits. */
const external = Annotation.define<boolean>()
/**
 * Makes an editor show another text. Only what differs is replaced, so the cursor, folds and scroll position survive, and undo
 * only takes back what was typed here. `steps` are the changes that led there, when they are known.
 */
export function replaced(state: EditorState, value: string, steps?: Splice[][]): Transaction | null {
  const was = state.doc.toString(), next = value.replace(/\r\n?/g, '\n'), annotations = [external.of(true), Transaction.addToHistory.of(false)]
  if (was === next) return null
  const spec = ({ at, del, ins }: Splice) => ({ from: at, to: at + del, insert: ins })
  try {
    const all = steps?.reduce((set, step) => set.compose(ChangeSet.of(step.map(spec), set.newLength)), ChangeSet.empty(was.length))
    if (all && all.apply(state.doc).toString() === next) return state.update({ changes: all, annotations })
  } catch { /* They are for another text. */ }
  return state.update({ changes: spec(splice(was, next)!), annotations })
}
/** The editor of someone who may only read. Commands change an editor directly, so making it read-only is not enough. */
export const onlyRead = [EditorState.readOnly.of(true), EditorState.changeFilter.of((t) => !!t.annotation(external))]
const lineBreak = (text: string) => /\r\n?|\n/.exec(text)?.[0] ?? '\n'

const theme = EditorView.theme({
  '&': { color: 'var(--ink)' },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--accent)' },
  '.cm-gutters': { background: 'transparent', border: 0, color: 'var(--muted)' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '34px', fontSize: '11.5px' },
  '.cm-foldGutter .cm-gutterElement': { opacity: 0 },
  '.cm-gutters:hover .cm-foldGutter .cm-gutterElement': { opacity: 1 },
  '.cm-activeLine': { background: 'var(--soft)' },
  '.cm-activeLineGutter': { background: 'transparent', color: 'var(--ink)' },
  '&:not(.cm-focused) .cm-activeLine': { background: 'transparent' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { background: 'var(--accent-soft)' },
  '.cm-selectionMatch': { background: 'var(--hover)' },
  '&.cm-focused .cm-matchingBracket': { background: 'var(--accent-soft)' },
  '.cm-searchMatch': { background: 'var(--warn-soft)', outline: '1px solid var(--warn)' },
  '.cm-searchMatch.cm-searchMatch-selected': { background: 'var(--accent-soft)', outline: '2px solid var(--accent)' },
  '.cm-foldPlaceholder': { background: 'var(--hover)', border: 0, color: 'var(--muted)', padding: '0 6px' },
  '.cm-tooltip': { background: 'var(--raised)', border: 0, borderRadius: '8px', boxShadow: 'var(--lift-2)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--accent)', color: 'var(--on-accent)' },
  '.cm-panels': { background: 'var(--bar)', color: 'var(--ink)', zIndex: 5 },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--line)' },
  '.cm-panel.cm-search': { padding: '8px 34px 8px 10px', font: '12px/1.5 var(--font-ui)' },
  '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', marginRight: '8px', verticalAlign: 'middle' },
  '.cm-panel.cm-search input[type=checkbox]': { margin: 0 },
  '.cm-panel.cm-search [name=close]': { top: '8px', right: '8px', width: '24px', height: '24px', fontSize: '18px' },
  '.cm-textfield': { background: 'var(--raised)', border: '1px solid var(--line-strong)', borderRadius: '5px', padding: '3px 7px', fontSize: '12px' },
  '.cm-button': { backgroundImage: 'none', background: 'var(--raised)', border: '1px solid var(--line-strong)', borderRadius: '5px', padding: '3px 9px', fontSize: '12px' },
  '.cm-button:hover': { background: 'var(--accent-soft)' },
  // Same colors as code in the preview.
  '.hljs-comment, .hljs-quote': { color: 'var(--code-comment)' },
  '.hljs-keyword, .hljs-selector-tag, .hljs-type': { color: 'var(--code-keyword)' },
  '.hljs-string, .hljs-attr, .hljs-regexp': { color: 'var(--code-string)' },
  '.hljs-number, .hljs-literal, .hljs-built_in': { color: 'var(--code-number)' },
  '.hljs-title, .hljs-name, .hljs-section': { color: 'var(--code-title)' }
})

interface Caret { name: string; color: number; anchor: number; head: number }
class CaretFlag extends WidgetType {
  constructor(readonly name: string, readonly color: number) { super() }
  eq(o: CaretFlag) { return o.name === this.name && o.color === this.color }
  toDOM() {
    const el = document.createElement('span'), flag = document.createElement('span')
    el.className = 'cm-peer'
    el.dataset.person = String(this.color)
    el.ariaHidden = 'true'
    flag.textContent = this.name
    el.append(flag)
    return el
  }
  ignoreEvent() { return true }
}
export const setCarets = StateEffect.define<Caret[]>()
/** Where the others are in the text. They move along with every change until the next word from them. */
export const carets = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(all, t) {
    all = all.map(t.changes)
    for (const e of t.effects) if (e.is(setCarets)) {
      const at = (n: number) => Math.max(0, Math.min(t.newDoc.length, n))
      all = Decoration.set(e.value.flatMap((c) => {
        const from = at(Math.min(c.anchor, c.head)), to = at(Math.max(c.anchor, c.head))
        return [
          ...(from < to ? [Decoration.mark({ class: 'cm-peer-range', attributes: { 'data-person': String(c.color) } }).range(from, to)] : []),
          Decoration.widget({ widget: new CaretFlag(c.name, c.color), side: 1 }).range(at(c.head))
        ]
      }), true)
    }
    return all
  },
  provide: (f) => EditorView.decorations.from(f)
})

/** The search panel speaks in sentence case like the rest of the app. */
const phrases = EditorState.phrases.of({ next: 'Next', previous: 'Previous', all: 'All', 'match case': 'Match case', regexp: 'Regular expression', 'by word': 'Whole word', replace: 'Replace', 'replace all': 'Replace all' })

/** In Markdown the words carry the weight and the punctuation steps back. */
const highlight = syntaxHighlighting(HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName, t.comment, t.quote, t.angleBracket, t.documentMeta], color: 'var(--code-comment)' },
  { tag: [t.url, t.link, t.number, t.bool, t.atom, t.propertyName], color: 'var(--code-number)' },
  { tag: [t.string, t.attributeValue, t.inserted], color: 'var(--code-string)' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.deleted], color: 'var(--code-keyword)' },
  { tag: [t.tagName, t.className, t.typeName, t.definition(t.variableName)], color: 'var(--code-title)' },
  { tag: t.attributeName, color: 'var(--code-number)' }
]))

const languages = {
  markdown: () => [markdown({ base: markdownLanguage }), Prec.highest(keymap.of(markdownKeys)), fencedCode],
  html: () => [html()]
}

export function CodeEditor({ kind, value, onChange, autoFocus, onEscape, viewRef, readOnly = false, tab }: {
  kind: Kind; value: string; autoFocus?: boolean; readOnly?: boolean
  /** `was` is the text before the change. The owner can have another one by then, when someone else wrote in it too. */
  onChange: (v: string, was: string) => void
  /** Id of the tab whose text this is. Others can be in it as well. */
  tab?: string
  /** Escape was pressed and the editor had no use for it. */
  onEscape?: () => void
  viewRef?: React.RefObject<EditorView | null>
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** The text the editor and its owner last agreed on. Saves comparing whole documents on every key. */
  const known = useRef(value)
  const handlers = useRef({ onChange, onEscape, tab })
  handlers.current = { onChange, onEscape, tab }
  const [locked] = useState(() => new Compartment())
  useLayoutEffect(() => {
    const el = host.current!
    known.current = value
    const v = new EditorView({
      parent: el, doc: value,
      extensions: [
        basicSetup, languages[kind](), keymap.of([indentWithTab]), EditorView.lineWrapping, theme, highlight, phrases,
        EditorView.contentAttributes.of({ 'aria-label': kind === 'markdown' ? 'Markdown source' : 'HTML source' }),
        // Dropped files are opened or placed by the app; the editor would paste their contents as well.
        EditorView.domEventHandlers({ drop: (e) => !!e.dataTransfer?.files.length }),
        locked.of(readOnly ? onlyRead : []), carets,
        EditorView.updateListener.of((u) => {
          const others = u.transactions.some((t) => t.annotation(external)), { tab } = handlers.current
          if (u.docChanged && !others) {
            const was = known.current
            // The editor works with \n; the file keeps the line endings it came with.
            known.current = u.state.doc.sliceString(0, u.state.doc.length, lineBreak(was))
            handlers.current.onChange(known.current, was)
          }
          if (tab && !others && (u.docChanged || u.selectionSet || u.focusChanged)) { const { anchor, head } = u.state.selection.main; caretAt(tab, u.view.hasFocus ? { anchor, head } : null) }
        })
      ]
    })
    view.current = v
    if (viewRef) viewRef.current = v
    if (autoFocus) v.focus()
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Closing the search or a completion must not also close what surrounds the editor.
      if (e.defaultPrevented) e.stopPropagation()
      else handlers.current.onEscape?.()
    }
    el.addEventListener('keydown', escape)
    // Coming back to a hidden tab lets you type at once, unless something else is in use, such as the tab list.
    let shown = el.clientWidth > 0
    const ro = new ResizeObserver(() => {
      const now = el.clientWidth > 0, a = document.activeElement
      if (now && !shown && autoFocus && (!a || a === document.body)) v.focus()
      shown = now
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      el.removeEventListener('keydown', escape)
      if (viewRef) viewRef.current = null
      v.destroy()
    }
    // The editor owns its state after mount; outside edits are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])
  const [show] = useState(() => (value: string, others?: { was: string; steps: Splice[][] }) => {
    const v = view.current
    if (!v || value === known.current) return
    const t = replaced(v.state, value, others?.was === known.current ? others.steps : undefined)
    known.current = value
    if (t) v.dispatch(t)
  })
  useEffect(() => show(value), [show, value])
  // What others write arrives with the text of the tab at once: a key pressed before the next render has to be typed into it.
  useEffect(() => (tab === undefined ? undefined : useDocs.subscribe((s) => { const d = s.docs.find((x) => x.id === tab); if (d && d.kind !== 'canvas') show(d.text, d.others) })), [show, tab])
  useEffect(() => { view.current?.dispatch({ effects: locked.reconfigure(readOnly ? onlyRead : []) }) }, [locked, readOnly])
  const others = useLive((s) => (tab !== undefined && s[tab] ? othersIn(tab) : null))
  useEffect(() => {
    if (!others) return
    const put = () => view.current?.dispatch({ effects: setCarets.of(others.getState().flatMap((o) => (o.caret ? [{ name: o.user.name, color: colorOf(o.user.id), ...o.caret }] : []))) })
    put()
    const off = others.subscribe(put)
    return () => { off(); view.current?.dispatch({ effects: setCarets.of([]) }) }
  }, [others])
  return <div className="code-editor" ref={host} />
}

/** Undoes or redoes in the focused editor. For menu commands, which `execCommand` would not pass on after edits made by shortcuts. */
export function editorHistory(cmd: 'undo' | 'redo'): boolean {
  const el = document.activeElement?.closest<HTMLElement>('.cm-editor'), v = el && EditorView.findFromDOM(el)
  if (!v || document.activeElement!.closest('.cm-panel')) return false
  ;(cmd === 'undo' ? undo : redo)(v)
  return true
}

// Runs inside the page: puts the scroll position back after a refresh and reports where the reader goes.
const keepScroll = ([x, y]: [number, number]) => `<script>(()=>{document.currentScript.remove();let a,b;const go=()=>{scrollTo(${x},${y});a=scrollX;b=scrollY};go();addEventListener('load',()=>{if(scrollX===a&&scrollY===b)go()},{once:true});addEventListener('scroll',()=>{if(scrollX!==a||scrollY!==b)parent.postMessage({canvasScroll:[scrollX,scrollY]},'*')},{passive:true})})()</script>`

interface Frame { src: string; ready: boolean }

/**
 * Runs HTML in a sandboxed frame on its own origin, with no access to the app.
 * A new version loads behind the current one and replaces it when ready, so edits do not flash.
 */
export const HtmlPreview = memo(function HtmlPreview({ id, html: source, path = null, live = true }: {
  id: string; html: string; path?: string | null
  /** False while nobody can see the preview. It catches up when shown. */
  live?: boolean
}) {
  const [frames, setFrames] = useState<Frame[]>([])
  const root = useRef<HTMLDivElement>(null)
  const version = useRef(0)
  /** When the page was last replaced. */
  const changed = useRef(0)
  const scroll = useRef<[number, number]>([0, 0])
  const shown = useRef<{ source: string; path: string | null; live: boolean }>(null)
  const ready = (src: string) => setFrames((f) => {
    const i = f.findIndex((x) => x.src === src)
    return i < 0 || f[i].ready ? f : [{ src, ready: true }, ...f.slice(i + 1)]
  })
  useEffect(() => {
    const last = shown.current, wasLive = last?.live
    if (last) last.live = live
    if (!live || (last?.source === source && last.path === path)) return
    let current = true
    const t = setTimeout(async () => {
      const url = new URL(await window.api.setPreview(id, source + keepScroll(scroll.current), path))
      if (!current) return
      shown.current = { source, path, live }
      url.searchParams.set('v', String(++version.current))
      const src = url.href
      changed.current = performance.now()
      setFrames((f) => [...f.filter((x) => x.ready).slice(-1), { src, ready: false }])
      // A page waiting on a slow resource may take long to finish loading; show what there is.
      setTimeout(() => ready(src), 2000)
    }, wasLive ? 300 : 0)
    return () => { current = false; clearTimeout(t) }
  }, [id, source, path, live])
  useEffect(() => () => window.api.dropPreview(id), [id])
  useEffect(() => {
    const message = (e: MessageEvent) => {
      const at = e.data?.canvasScroll
      if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite)) return
      // Only the visible page counts, not the one loading behind it.
      if (root.current?.querySelector('iframe')?.contentWindow === e.source) scroll.current = [at[0], at[1]]
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [])
  useEffect(() => {
    let before: HTMLElement | null = null
    const focus = (e: FocusEvent) => { if (e.target instanceof HTMLElement && !root.current?.contains(e.target)) before = e.target }
    // A page that focuses a field while it loads must not take the keyboard from the editor.
    // The app only sees that its window lost focus to the frame; a reader's own click has the pointer there.
    const blur = () => setTimeout(() => {
      const a = document.activeElement
      if (!before?.isConnected || !(a instanceof HTMLIFrameElement) || !root.current?.contains(a)) return
      if (a.matches(':hover') || performance.now() - changed.current > 3000) return
      window.focus()
      before.focus({ preventScroll: true })
    })
    if (document.activeElement instanceof HTMLElement) before = document.activeElement
    document.addEventListener('focusin', focus)
    window.addEventListener('blur', blur)
    return () => { document.removeEventListener('focusin', focus); window.removeEventListener('blur', blur) }
  }, [])
  return (
    <div ref={root} style={{ position: 'relative', height: '100%' }}>
      {frames.map((f, i) => {
        const waiting = i > 0
        return (
          <iframe
            key={f.src} className={waiting ? undefined : 'html-preview'} data-loaded={f.ready || undefined} title="HTML preview" src={f.src}
            sandbox="allow-scripts allow-popups allow-forms" onLoad={() => ready(f.src)}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0, visibility: waiting ? 'hidden' : undefined }}
          />
        )
      })}
    </div>
  )
})

/** Replaces only the blocks that changed, so images, selections and the scroll position stay put. */
function patchBlocks(root: HTMLElement, before: string[], markup: string): string[] {
  const box = document.createElement('template')
  box.innerHTML = markup
  const nodes = [...box.content.childNodes], after = nodes.map((n) => (n instanceof Element ? n.outerHTML : n.textContent!))
  const max = Math.min(before.length, after.length)
  let from = 0, end = 0
  while (from < max && before[from] === after[from]) from++
  while (end < max - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  const old = [...root.childNodes], next = old[old.length - end] ?? null
  for (const n of old.slice(from, old.length - end)) n.remove()
  const added = document.createDocumentFragment()
  for (const n of nodes.slice(from, nodes.length - end)) added.append(n)
  root.insertBefore(added, next)
  return after
}

export const MarkdownPreview = memo(function MarkdownPreview({ id, text, path = null, live = true, onRender }: {
  id: string; text: string; path?: string | null
  /** False while nobody can see the preview. It catches up when shown. */
  live?: boolean
  onRender?: (text: string) => void
}) {
  // Undefined until the folder for relative images is known.
  const [base, setBase] = useState<string | null | undefined>(path ? undefined : null)
  const root = useRef<HTMLDivElement>(null)
  const blocks = useRef<string[]>([])
  const last = useRef({ cost: 0, live: false })
  useEffect(() => {
    if (!path) return setBase(null)
    let current = true
    void window.api.setPreview(`${id}-md`, '', path).then((u) => current && setBase(u), () => current && setBase(null))
    return () => { current = false }
  }, [id, path])
  useLayoutEffect(() => {
    if (!live) last.current.live = false
    if (!live || base === undefined) return
    const render = () => {
      const start = performance.now()
      blocks.current = patchBlocks(root.current!, blocks.current, renderMarkdown(text, base))
      last.current = { cost: performance.now() - start, live: true }
      onRender?.(text)
    }
    if (!last.current.live) return render()
    // Small documents follow every key. Large ones wait for a pause in proportion to what rendering costs.
    const t = setTimeout(render, Math.min(1000, last.current.cost * 4))
    return () => clearTimeout(t)
  }, [text, base, live, onRender])
  return <div className="markdown-body" ref={root} />
})

const countWords = (text: string) => text.match(/\S+/g)?.length ?? 0
function WordCount({ text }: { text: string }) {
  const [words, setWords] = useState(() => countWords(text))
  useEffect(() => {
    const t = setTimeout(() => setWords(countWords(text)), 200)
    return () => clearTimeout(t)
  }, [text])
  return <span className="muted">{words} {words === 1 ? 'word' : 'words'}</span>
}

type Mode = 'edit' | 'split' | 'preview'
const MODES = [['edit', Code, 'Editor'], ['split', Columns2, 'Split'], ['preview', Eye, 'Preview']] as const
const clampSplit = (v: number) => Math.min(0.85, Math.max(0.15, v))

/** Source editor with live preview. Used for tabs and for documents expanded from a canvas. */
export function DocumentEditor({ id, kind, text, path = null, onChange, readOnly = false, children }: {
  id: string; kind: Kind; text: string; path?: string | null; onChange: (v: string, was: string) => void; readOnly?: boolean; children?: React.ReactNode
}) {
  const locked = useLive((s) => s[id]?.canEdit === false)
  const [mode, setMode] = useState<Mode>('split')
  const [split, setSplit] = useState(0.5)
  const [dragging, setDragging] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const panes = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const sync = useRef<ReturnType<typeof syncScroll>>(null)
  const [onRender] = useState(() => (shown: string) => sync.current?.rendered(shown))

  useLayoutEffect(() => {
    if (kind !== 'markdown') return
    const s = sync.current = syncScroll(view.current!, preview.current!, preview.current!.querySelector<HTMLElement>('.markdown-body')!)
    s.rendered(text)
    return () => { s.stop(); sync.current = null }
    // Later text arrives through onRender.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])

  // Find works wherever the focus is. In preview mode the editor opens beside it to show the matches.
  useEffect(() => {
    const mac = navigator.platform.startsWith('Mac')
    const find = (e: KeyboardEvent) => {
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey
      if (e.defaultPrevented || !mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || !root.current!.clientWidth) return
      e.preventDefault()
      flushSync(() => setMode((m) => (m === 'preview' ? 'split' : m)))
      openSearchPanel(view.current!)
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])

  function show(next: Mode) {
    flushSync(() => setMode(next))
    // The hidden editor cannot keep the focus. The preview takes it, so keys still scroll and reach the dialog.
    if (next === 'preview') preview.current!.focus({ preventScroll: true })
    else if (preview.current!.contains(document.activeElement)) view.current!.focus()
  }
  function drag(e: React.PointerEvent) {
    const r = panes.current!.getBoundingClientRect()
    if (dragging) setSplit(clampSplit((e.clientX - r.left) / r.width))
  }

  const live = mode !== 'edit'
  return (
    <div className="document" ref={root}>
      <div className="document-bar">
        {children}
        {kind === 'markdown' && <WordCount text={text} />}
        <div className="segmented">
          {MODES.map(([m, Icon, label]) => (
            // Not taking the focus on press leaves the cursor in the editor.
            <button key={m} title={label} aria-label={label} aria-pressed={mode === m} onMouseDown={(e) => e.preventDefault()} onClick={() => show(m)}><Icon size={14} /><span>{label}</span></button>
          ))}
        </div>
      </div>
      <div ref={panes} className={`document-panes ${mode}`} style={{ position: 'relative', gridTemplateColumns: mode === 'split' ? `minmax(0, ${split}fr) minmax(0, ${1 - split}fr)` : undefined }}>
        <div className="pane source"><CodeEditor kind={kind} value={text} onChange={onChange} autoFocus viewRef={view} readOnly={readOnly || locked} tab={id} /></div>
        <div className={`pane preview ${kind}`} ref={preview} tabIndex={-1} style={{ outline: 'none', pointerEvents: dragging ? 'none' : undefined }}>
          {kind === 'markdown'
            ? <div className="paper"><MarkdownPreview id={id} text={text} path={path} live={live} onRender={onRender} /></div>
            : <HtmlPreview id={id} html={text} path={path} live={live} />}
        </div>
        {mode === 'split' && (
          <div
            role="separator" aria-label="Resize panes" aria-orientation="vertical" aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(split * 100)}
            tabIndex={0} title="Drag to resize, double-click to reset"
            style={{ position: 'absolute', top: 0, bottom: 0, left: `calc(${split * 100}% - 5px)`, width: 9, cursor: 'col-resize', touchAction: 'none', zIndex: 6 }}
            onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true) } }}
            onPointerMove={drag} onLostPointerCapture={() => setDragging(false)} onDoubleClick={() => setSplit(0.5)}
            onKeyDown={(e) => {
              const by = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]
              if (by) { e.preventDefault(); setSplit((s) => clampSplit(s + by)) }
            }}
          />
        )}
      </div>
    </div>
  )
}
