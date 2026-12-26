import { Eye, Moon, Sun } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { APP_NAME, type Api } from '../../../shared/api'
import type { CloudError, SharedDocument } from '../../../shared/cloud'
import { createBoard, type Board } from '../canvas/board'
import { CanvasView } from '../canvas/CanvasView'
import type { Pt } from '../canvas/model'
import { Mark } from '../components/Art'
import { HtmlPreview, MarkdownPreview } from '../components/DocumentEditor'
import { KindIcon } from '../components/icons'
import { loadFonts } from '../lib/fonts'
import { openLinksOutside } from '../lib/links'
import { fetchPatiently } from '../lib/patient'
import { setTheme, startTheme, useTheme } from '../lib/theme'
import { exporter } from './export'
import { Page } from './pages'
import './share.css'

/** What a visitor sees: one document, drawn by the same parts as in the app, and nothing to change it with. */

const EVERY = 30_000

/** `version` is that of the text. */
interface View { doc: SharedDocument; version: string; text: string; board: Board | null }
/** The link was turned off, or never was one. */
class Gone extends Error {}

/** Loads the document, and later whatever is new in it. */
function openShared(token: string) {
  let view: View | null = null, tag = ''

  /** Null when nothing changed since `known`. Never sends cookies: who the visitor is makes no difference. */
  async function ask(path: string, known = ''): Promise<Response | null> {
    const res = await fetchPatiently(`/api/v1/shared/${token}${path}`, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', headers: known ? { 'if-none-match': `"${known}"` } : {} })
      .catch(() => { throw new Error('The server can’t be reached. Check your internet connection and try again.') })
    if (res.ok) return res
    if (res.status === 304) return null
    if (res.status === 404) throw new Gone()
    const body = await res.json().catch(() => null) as Partial<CloudError> | null
    throw new Error(body?.error?.message ?? 'The server had a problem. Try again in a moment.')
  }
  const tagOf = (res: Response) => /"([^"]+)"/.exec(res.headers.get('etag') ?? '')?.[1] ?? ''

  async function look(): Promise<View> {
    // The first time both are needed in any case.
    const first = view ? null : ask('/content')
    first?.catch(() => {})
    const about = await ask('', tag)
    if (!about) return view!
    const doc = await about.json() as SharedDocument, content = await (first ?? ask('/content', view!.version))
    if (content) {
      const text = await content.text(), next = doc.kind === 'canvas' ? createBoard(text) : null, board = view?.board ?? next
      // The same board goes on, so the page that is open and the place on it stay.
      if (next && board !== next) board!.applyRemote(board!.snapshot(), next.snapshot())
      board?.setReadOnly(true)
      view = { doc, version: tagOf(content), text, board }
    } else view = { ...view!, doc }
    tag = tagOf(about)
    if (content && doc.kind === 'canvas') void loadFonts()
    return view
  }

  /** The address of a page for `HtmlPreview`, which hands over its HTML. The server has that already and only needs to know which it is. */
  async function setPreview(_id: string, html: string): Promise<string> {
    const { doc, text } = view!, url = new URL(`/shared/${token}/`, location.origin)
    if (doc.kind === 'markdown') return url.href
    if (doc.kind === 'canvas') url.pathname += encodeURIComponent(elementWith(text, html) ?? 'none')
    // Where the reader was, from the script that the preview adds at the end.
    const at = /scrollTo\(([\d.]+),([\d.]+)\)/.exec(html.slice(-600))
    if (at && (Number(at[1]) || Number(at[2]))) url.searchParams.set('at', `${at[1]},${at[2]}`)
    return url.href
  }

  const refuse = async (): Promise<never> => { throw new Error('This document can only be viewed.') }
  const json = async <T,>(path: string) => (await (await ask(path))!.json()) as T
  const known: Partial<Api> = {
    setPreview, dropPreview() {}, setTheme() {}, setDirty() {}, setAutoSave() {},
    // Drawn by this browser. A large board is shown with pictures of its frames while it is seen from far.
    svgToPng: exporter(refuse, refuse).svgToPng,
    openExternal(url) { if (/^(https?|mailto):/i.test(url)) Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener noreferrer' }).click() },
    fontList: async () => ({ system: [], added: await json('/fonts') }),
    fontFile: async (file) => new Uint8Array(await (await ask(`/fonts/${encodeURIComponent(file)}`))!.arrayBuffer()),
    web: undefined, sync: undefined
  }
  /** Whatever else the parts of the app could ask for would change something. */
  const api = new Proxy(known, { get: (all, name: string) => (name in all ? all[name as keyof Api] : /^on[A-Z]/.test(name) ? () => () => {} : refuse) }) as Api
  return { look, api }
}

/** The id of the element that holds this HTML, with something added at its end, as it is in the file. */
function elementWith(text: string, html: string): string | null {
  type Raw = { elements?: { type?: string; kind?: string; id: string; content: string }[] }
  const file = JSON.parse(text) as Raw & { pages?: Raw[] }
  let best: { id: string; content: string } | null = null
  for (const p of [file, ...(file.pages ?? [])]) for (const e of p.elements ?? [])
    if (e?.type === 'doc' && e.kind === 'html' && html.startsWith(e.content) && (!best || e.content.length > best.content.length)) best = e
  return best && best.id
}

const TURN: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
/**
 * Looking around on a board. Dragging moves it, with a finger as well, two fingers zoom, and a double-click lets one use a
 * page on it. In the app the same gestures select, so they are taken here before the canvas sees them. The wheel is the same.
 */
function lookAround(el: HTMLElement, board: Board): () => void {
  const held = new Map<number, Pt>()
  const at = (e: MouseEvent): Pt => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const pan = (dx: number, dy: number) => { const { camera: c } = board.get(); board.setCamera({ ...c, x: c.x - dx / c.z, y: c.y - dy / c.z }) }
  const own = (e: Event) => !!(e.target as Element).closest('[data-interactive], [data-ui]')
  const down = (e: PointerEvent) => {
    if (own(e)) return
    e.stopPropagation()
    if (e.button > 1 || held.size > 1) return
    // The release of the last press never arrived.
    if (e.isPrimary) held.clear()
    // Out of the page that was used until now.
    window.focus()
    board.set({ editing: null, selection: [] })
    held.set(e.pointerId, at(e))
    try { el.setPointerCapture(e.pointerId) } catch { /* It is gone already. */ }
    el.dataset.held = ''
  }
  const move = (e: PointerEvent) => {
    const was = held.get(e.pointerId), now = at(e)
    if (!was) return
    const other = [...held].find(([id]) => id !== e.pointerId)?.[1]
    held.set(e.pointerId, now)
    if (!other) return pan(now.x - was.x, now.y - was.y)
    const far = (p: Pt) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y))
    pan((now.x - was.x) / 2, (now.y - was.y) / 2)
    board.zoomAt((board.get().camera.z * far(now)) / far(was), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 })
  }
  const up = (e: PointerEvent) => { held.delete(e.pointerId); if (!held.size) delete el.dataset.held }
  const twice = (e: MouseEvent) => {
    if (own(e)) return
    e.stopPropagation()
    const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-type="doc"]')?.dataset.element
    if (id) board.set({ selection: [id], editing: { id, mode: 'interact' } })
  }
  // Safari also reports two fingers as a gesture of its own, which the canvas follows. That of a trackpad has no fingers here.
  const pinch = (e: Event) => { if (held.size) { e.preventDefault(); e.stopPropagation() } }
  const drop = (e: Event) => { e.preventDefault(); e.stopPropagation() }
  const menu = (e: Event) => e.stopPropagation()
  // More than two quick clicks go into groups in the app.
  const click = (e: MouseEvent) => { if (e.detail > 2 && !own(e)) e.stopPropagation() }

  const key = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey
    // The canvas knows these: leaving a page, zooming, and showing everything.
    if (e.key === 'Escape' || (mod && !e.altKey && '0=+-'.includes(e.key)) || (e.shiftKey && e.code === 'Digit1')) return
    // Its other keys are for editing.
    e.stopPropagation()
    if (mod || e.altKey || board.get().editing || (e.target instanceof Element && e.target.closest('select'))) return
    const by = TURN[e.key], far = e.shiftKey ? 240 : 60
    if (by) pan(-by[0] * far, -by[1] * far)
    else if (e.key === '+' || e.key === '=') board.zoomAt(board.get().camera.z * 1.25)
    else if (e.key === '-') board.zoomAt(board.get().camera.z / 1.25)
    else return
    e.preventDefault()
  }

  const events: [string, (e: never) => void][] = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', up], ['dblclick', twice], ['click', click], ['gesturestart', pinch], ['gesturechange', pinch], ['gestureend', pinch], ['drop', drop], ['contextmenu', menu]]
  events.forEach(([name, fn]) => el.addEventListener(name, fn as EventListener, { capture: true, passive: false }))
  window.addEventListener('keydown', key, true)
  return () => {
    events.forEach(([name, fn]) => el.removeEventListener(name, fn as EventListener, true))
    window.removeEventListener('keydown', key, true)
  }
}

function SharedBoard({ board }: { board: Board }) {
  const box = useRef<HTMLElement>(null)
  useEffect(() => lookAround(box.current!, board), [board])
  return <section ref={box} className="shared-board"><CanvasView board={board} active /></section>
}

function PagePicker({ board }: { board: Board }) {
  const { pages, page } = useStore(board.store, useShallow(({ pages, page }) => ({ pages, page })))
  if (pages.length < 2) return null
  return <select className="select" aria-label="Page" value={page} onChange={(e) => board.showPage(e.target.value)}>{pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
}

function ThemeButton() {
  const shown = useTheme((s) => s.shown), next = shown === 'dark' ? 'light' : 'dark', words = `Use the ${next} theme`
  // Back at what the system has, it follows the system again.
  const flip = () => setTheme(matchMedia('(prefers-color-scheme: dark)').matches === (next === 'dark') ? 'system' : next)
  return <button type="button" aria-label={words} title={words} onClick={flip}>{shown === 'dark' ? <Moon size={16} /> : <Sun size={16} />}</button>
}

function Shown({ view: { doc, text, board } }: { view: View }) {
  const reading = useRef<HTMLDivElement>(null)
  useEffect(() => { document.title = `${doc.name} – ${APP_NAME}` }, [doc.name])
  // So that keys scroll the text right away.
  useEffect(() => { if (doc.kind === 'markdown') reading.current?.focus({ preventScroll: true }) }, [doc.kind])
  const pane = (children: ReactNode) => (
    <section><div className="document"><div className="document-panes preview">
      <div className={`pane preview ${doc.kind}`} ref={reading} tabIndex={doc.kind === 'markdown' ? 0 : undefined}>{children}</div>
    </div></div></section>
  )
  return (
    <div className="app shared">
      <header className="shared-bar">
        <a href="/" aria-label={`${APP_NAME}, start page`} title={APP_NAME}><Mark size={18} /></a>
        <KindIcon kind={doc.kind} size={15} />
        <h1 title={doc.name}>{doc.name}</h1>
        <span className="muted"><Eye size={14} />View only</span>
        {board && <PagePicker board={board} />}
        <a className="shared-made" href="/">Made with {APP_NAME}</a>
        <ThemeButton />
      </header>
      <main>
        {board ? <SharedBoard board={board} />
          : doc.kind === 'html' ? pane(<HtmlPreview id="shared" html={text} />)
          // Any path will do: it only says that there is a folder, and the server knows which.
          : pane(<div className="paper"><MarkdownPreview id="shared" text={text} path="/" /></div>)}
      </main>
    </div>
  )
}

function Shared({ look }: { look: () => Promise<View> }) {
  const [state, setState] = useState<{ view?: View; problem?: unknown }>({}), again = useRef(() => {})
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, running = false, asked = false, over = false
    const visible = () => document.visibilityState === 'visible'
    const go = async () => {
      if (over) return
      // What is on its way may be from before whatever made someone look again.
      if (running) { asked = true; return }
      running = true
      asked = false
      clearTimeout(timer)
      try { const view = await look(); setState({ view }) } catch (e) {
        over ||= e instanceof Gone
        // Without a connection, what is there can still be read.
        setState((s) => (s.view && !(e instanceof Gone) ? s : { problem: e }))
      }
      running = false
      if (visible() && !over) timer = setTimeout(go, asked ? 0 : EVERY)
    }
    const wake = () => { if (visible()) void go(); else clearTimeout(timer) }
    again.current = () => void go()
    void go()
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => { over = true; clearTimeout(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake) }
  }, [look])

  const { view, problem } = state
  if (view) return <Shown view={view} />
  if (problem instanceof Gone) return <Page title="This link does not work" lead="It was turned off, or the document was deleted."><p className="gate-foot"><a href="/">Go to {APP_NAME}</a></p></Page>
  if (problem) return <Page title="This document can’t be shown" lead={problem instanceof Error ? problem.message : String(problem)}><button type="button" className="primary" data-first onClick={() => again.current()}>Try again</button></Page>
  return <main className="gate"><p role="status">Loading…</p></main>
}

/** The page of a shared document at /s/:token. It never asks who the visitor is. */
export async function startShared(token: string): Promise<void> {
  // The headers of the page say the same. These also hold where it is served without them.
  for (const [name, content] of [['robots', 'noindex'], ['referrer', 'no-referrer']]) document.head.append(Object.assign(document.createElement('meta'), { name, content }))
  const { look, api } = openShared(token)
  window.api = api
  startTheme()
  openLinksOutside()
  createRoot(document.getElementById('root')!).render(<Shared look={look} />)
}
