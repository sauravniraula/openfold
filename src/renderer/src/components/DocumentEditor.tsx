import { indentWithTab, redo, undo } from '@codemirror/commands'
import { html } from '@codemirror/lang-html'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { openSearchPanel } from '@codemirror/search'
import { Annotation, EditorState, Prec, Transaction } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { EditorView, basicSetup } from 'codemirror'
import { Code, Columns2, Eye } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { renderMarkdown } from '../lib/markdown'
import { fencedCode, markdownKeys } from './markdown-tools'
import { syncScroll } from './scroll-sync'

type Kind = 'markdown' | 'html'

/** Marks changes that came from outside, so they are not reported back as edits. */
const external = Annotation.define<boolean>()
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

export function CodeEditor({ kind, value, onChange, autoFocus, onEscape, viewRef }: {
  kind: Kind; value: string; onChange: (v: string) => void; autoFocus?: boolean
  /** Escape was pressed and the editor had no use for it. */
  onEscape?: () => void
  viewRef?: React.RefObject<EditorView | null>
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** The text the editor and its owner last agreed on. Saves comparing whole documents on every key. */
  const known = useRef(value)
  const handlers = useRef({ onChange, onEscape })
  handlers.current = { onChange, onEscape }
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
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || u.transactions.some((t) => t.annotation(external))) return
          // The editor works with \n; the file keeps the line endings it came with.
          known.current = u.state.doc.sliceString(0, u.state.doc.length, lineBreak(known.current))
          handlers.current.onChange(known.current)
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
  useEffect(() => {
    const v = view.current
    if (!v || value === known.current) return
    known.current = value
    // Replace only what differs, so the cursor, folds and scroll position survive.
    const old = v.state.doc.toString(), next = value.replace(/\r\n?/g, '\n')
    if (old === next) return
    const max = Math.min(old.length, next.length)
    let from = 0, end = 0
    while (from < max && old[from] === next[from]) from++
    while (end < max - from && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
    v.dispatch({ changes: { from, to: old.length - end, insert: next.slice(from, next.length - end) }, annotations: [external.of(true), Transaction.addToHistory.of(false)] })
  }, [value])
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
      if (root.current!.querySelector('iframe')?.contentWindow === e.source) scroll.current = [at[0], at[1]]
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [])
  useEffect(() => {
    let before: HTMLElement | null = null
    const focus = (e: FocusEvent) => { if (e.target instanceof HTMLElement && !root.current!.contains(e.target)) before = e.target }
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
export function DocumentEditor({ id, kind, text, path = null, onChange, children }: {
  id: string; kind: Kind; text: string; path?: string | null; onChange: (v: string) => void; children?: React.ReactNode
}) {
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
        <div className="pane source"><CodeEditor kind={kind} value={text} onChange={onChange} autoFocus viewRef={view} /></div>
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
