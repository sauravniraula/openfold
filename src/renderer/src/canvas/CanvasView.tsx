import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { kindFromName } from '../../../shared/api'
import { DocumentEditor } from '../components/DocumentEditor'
import { PanelEdge } from '../components/PanelEdge'
import { LIMITS, resizePanel, showPanel, usePanels, type Panel } from '../lib/panels'
import { openFile, toast } from '../lib/docs'
import { pointAt } from '../lib/live'
import { merged } from '../lib/merge'
import { copyForAi } from '../lib/selection'
import { withFrameContents, type Board, type BoardState, type Camera, type Editing } from './board'
import { bendPoint, bendTo, bounds, boxFromPoints, center, containsPt, corners, distToSegment, hit, intersects, lineWith, nearestAnchor, oddAnchors, onLine, outlines, resizeBox, resizeRotated, rotate, scaleInto, translate, union, withRoute, type Handle } from './geometry'
import { ContextMenu, isMenuKey, shortcut, type MenuSpot } from './ContextMenu'
import { ElementView } from './ElementView'
import { Inspector } from './Inspector'
import { movedBy, shiftOf } from './layout'
import { masksOf } from './mask'
import { clicked, entered, inside, outside } from './select'
import { FRAME_LINE, SHAPES, uid, type Bind, type Box, type DocEl, type El, type LineEl, type PathPt, type Pt, type ShapeKind, type Tool } from './model'
import { angleStep } from './outline'
import { Overlay } from './Overlay'
import { Pages } from './Pages'
import { Peers } from './Peers'
import { createPictures, lookAt } from './pictures'
import { dragTarget, finishPen, nudgeAt, pullHandles, readTarget, removeAt, toggleAt } from './pen'
import { pasteSvg, shapeKey } from './ShapeControls'
import { GRID, snapAngle, snapMove, snapPoint, snapSpot, type Guide, type SnapOpts, type Turned } from './snap'
import { backdropBlur, LINE_HEIGHT, measureText, refit, textHeight } from './svg'
import { Toolbar, ZoomBar } from './Toolbar'
import { VariableEditor } from './Variables'

/** The parts of a pointer event a gesture needs, so it can be replayed when a key or the camera changes. */
interface Targets { camera: Camera; exclude: Set<string>; elements: El[]; boxes: Box[]; spots: Pt[] }
interface Input { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }
interface ClientPoint { clientX: number; clientY: number }

type Action =
  | { type: 'pan' }
  | { type: 'marquee'; start: Pt; base: string[]; clear: boolean }
  | { type: 'move'; start: Pt; items: El[]; ids: Set<string>; still: Set<string>; box: Box; picked: string[]; click: string[] | null; copies?: El[]; copying: boolean }
  | { type: 'resize'; handle: Handle; grab: Pt; items: El[]; ids: Set<string>; box: Box }
  | { type: 'rotate'; items: El[]; c: Pt; from: number; base: number; reach: number; others: Turned[] }
  | { type: 'endpoint'; line: LineEl; end: 'a' | 'b'; grab: Pt }
  | { type: 'create'; el: El; start: Pt }
  /** Reshapes one element by a handle that is not on its box: the bend of a line, or a point of a path. */
  | { type: 'reshape'; id: string; start: Pt; from: Pt; spots: Pt[]; snap: boolean; exclude?: Set<string>; tap?: { path: El; point: number }; to: (p: Pt, e: Input) => El }
  | { type: 'pen'; start: Pt; i: number; close: boolean; base: PathPt[]; points: PathPt[] }
  | { type: 'draw'; id: string; points: [number, number, number][] }
  | { type: 'erase'; last: Pt; gone: Set<string> }
type Gesture = Action & {
  pointerId: number
  /** Bit of `PointerEvent.buttons` held during the gesture, or 0 when the browser did not report it. */
  button: number
  moved: boolean
  at: Input
  selection: string[]
  /** Elements before the first change and after the latest one. */
  before?: El[]
  after?: El[]
  targets?: Targets
}

const KEYS: Record<string, Tool> = { v: 'select', h: 'hand', r: 'rect', o: 'ellipse', d: 'diamond', y: 'triangle', l: 'line', a: 'arrow', b: 'pen', p: 'draw', e: 'eraser', t: 'text', s: 'sticky', f: 'frame' }
const NONE = new Set<string>()
const DRAG_START = 3
const isShape = (t: Tool): t is ShapeKind => (SHAPES as string[]).includes(t)
const isLine = (t: Tool) => t === 'line' || t === 'arrow' || t === 'curve' || t === 'elbow'
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('textarea, .cm-editor, [contenteditable]:not([contenteditable=false]), input:not([type=range]):not([type=checkbox]):not([type=color])')
/** Keys that belong to the focused control rather than the canvas. */
function isReserved(e: KeyboardEvent, clicked: Element | null): boolean {
  const t = e.target
  if (!(t instanceof HTMLElement)) return false
  if (isTyping(t)) return true
  if (e.metaKey || e.ctrlKey) return false
  if (t.matches('select')) return true
  if (t.matches('input')) return e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow')
  // A button keeps focus after a mouse click, but only keyboard users expect Space to press it again.
  // :focus-visible cannot tell them apart, because it turns on with the first key press.
  return (e.key === ' ' || e.key === 'Enter') && t.matches('button, [role=tab]') && t !== clicked
}
const isHollow = (e: El) => e.type === 'frame' || (e.type === 'shape' && e.fill === 'none' && !e.text) || (e.type === 'path' && e.closed && e.fill === 'none')
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i])
const readInput = (e: Input): Input => ({ clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey })

function onOutline(e: El, p: Pt, tol: number): boolean {
  const c = center(e), q = rotate(p, c, -e.rotation)
  const limit = tol + ('strokeWidth' in e ? e.strokeWidth / 2 : 0)
  if (e.type === 'shape' && e.shape === 'ellipse') {
    const rx = e.w / 2 || 1, ry = e.h / 2 || 1
    return Math.abs(Math.hypot((q.x - c.x) / rx, (q.y - c.y) / ry) - 1) * Math.min(rx, ry) <= limit
  }
  if (e.type === 'path' || (e.type === 'shape' && e.shape !== 'rect')) {
    const at = { x: q.x - e.x, y: q.y - e.y }
    return outlines(e).some((r) => r.some((b, i) => i > 0 && distToSegment(at, r[i - 1], b) <= limit))
  }
  const pts = corners({ x: e.x, y: e.y, w: e.w, h: e.h })
  return pts.some((a, i) => distToSegment(q, a, pts[(i + 1) % pts.length]) <= limit)
}

/** Adds an element on top, except that a frame goes under the content it surrounds. */
function place(els: El[], el: El): El[] {
  const i = el.type === 'frame' ? els.findIndex((o) => o.w <= el.w && o.h <= el.h && containsPt(el, center(o))) : -1
  return i < 0 ? [...els, el] : [...els.slice(0, i), el, ...els.slice(i)]
}

const DOC_STARTER = {
  markdown: '# New note\n\nDouble-click to edit. **Markdown** works here:\n\n- [x] Lists and tasks\n- [ ] Tables and code\n',
  html: '<!doctype html>\n<style>\n  body { font-family: system-ui; margin: 0; padding: 24px; }\n  button { padding: 8px 14px; }\n</style>\n<h2>HTML block</h2>\n<p>Double-click to interact.</p>\n<button onclick="this.textContent = \'Clicked!\'">Click me</button>\n'
}
export const makeDoc = (kind: 'markdown' | 'html', at: Pt, title?: string, content?: string): DocEl => {
  const w = kind === 'markdown' ? 380 : 480, h = kind === 'markdown' ? 320 : 360
  return { id: uid(), type: 'doc', kind, title: title ?? (kind === 'markdown' ? 'Note' : 'Page'), content: content ?? DOC_STARTER[kind], x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h, rotation: 0, opacity: 1 }
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp' }
/** Files built from a path often have no type, so the extension decides. */
const imageType = (f: File) => (f.type.startsWith('image/') ? f.type : f.type ? null : (IMAGE_TYPES[f.name.toLowerCase().split('.').pop()!] ?? null))

async function imageElement(file: Blob, type: string, at: Pt): Promise<El> {
  const src = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(file.type === type ? file : new Blob([file], { type })) })
  const img = new Image()
  // Not decode(): WebKit rejects it for some SVG files it can display.
  await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = src })
  const iw = img.naturalWidth || 300, ih = img.naturalHeight || 300, k = Math.min(1, 800 / Math.max(iw, ih))
  return { id: uid(), type: 'image', src, x: Math.round(at.x - (iw * k) / 2), y: Math.round(at.y - (ih * k) / 2), w: iw * k, h: ih * k, rotation: 0, opacity: 1 }
}

async function addFiles(board: Board, files: File[], at: Pt) {
  const items: El[] = []
  for (const f of files) {
    const p = { x: at.x + items.length * 30, y: at.y + items.length * 30 }
    const kind = kindFromName(f.name), image = imageType(f)
    try {
      if (kind === 'canvas') { const o = await window.api.openDropped(f); if (o) openFile(o) }
      else if (kind) items.push(makeDoc(kind, p, f.name, await f.text()))
      else if (image) items.push(await imageElement(f, image, p))
      else toast(`${f.name} can’t be placed on a canvas.`, true)
    } catch { toast(`Could not read ${f.name}.`, true) }
  }
  if (!items.length) return
  board.add(items)
  board.set({ tool: 'select' })
}

/** The latest elements copied here, for web views that do not let a menu read the clipboard. */
let lastCopy: string | null = null

const roots = new WeakMap<Board, HTMLElement>()
function clientToWorld(board: Board, { clientX, clientY }: ClientPoint): Pt {
  const r = roots.get(board)!.getBoundingClientRect(), c = board.get().camera
  return { x: c.x + (clientX - r.left) / c.z, y: c.y + (clientY - r.top) / c.z }
}
/**
 * Places dropped files where they landed. DOM drops and native drops both come through here.
 * Resolves to false, without doing anything, when the point is not on this board's visible canvas.
 */
export async function dropFiles(board: Board, files: File[], at: ClientPoint): Promise<boolean> {
  const r = roots.get(board)?.getBoundingClientRect()
  if (!r?.width || !containsPt({ x: r.left, y: r.top, w: r.width, h: r.height }, { x: at.clientX, y: at.clientY })) return false
  await addFiles(board, files, clientToWorld(board, at))
  return true
}

/**
 * Subscribes to the board except for what changes on every frame of a gesture (camera, guides, marquee
 * and elements), so panels stay idle meanwhile. `extra` adds back the parts a panel shows.
 */
function useQuiet(board: Board, extra?: (s: BoardState) => object): BoardState {
  useStore(board.store, useShallow((s) => {
    const { camera: _c, viewport: _v, guides: _g, marquee: _m, elements: _e, pen: _p, textRange: _t, ...rest } = s
    return { ...rest, ...extra?.(s) }
  }))
  return board.get()
}
/** Reads the selected elements, returning the same array until one of them changes. */
function selectedReader() {
  let elements: El[], selection: string[], items: El[] = []
  // With the part of a text that is selected, whose look the panel shows.
  return (s: BoardState) => {
    if (s.elements !== elements || s.selection !== selection) {
      ({ elements, selection } = s)
      const ids = new Set(selection), next = elements.filter((e) => ids.has(e.id))
      if (next.length !== items.length || next.some((e, i) => e !== items[i])) items = next
    }
    return { items, range: s.textRange }
  }
}
const InspectorPanel = memo(function InspectorPanel({ board }: { board: Board }) {
  return <Inspector board={board} state={useQuiet(board, useMemo(selectedReader, [board]))} />
})
const ZoomPanel = memo(function ZoomPanel({ board }: { board: Board }) {
  return <ZoomBar board={board} state={useQuiet(board, (s) => ({ z: s.camera.z }))} />
})
const ToolPanel = memo(function ToolPanel({ board }: { board: Board }) {
  const viewCenter = () => center(board.viewBox())
  const addDoc = (kind: 'markdown' | 'html') => { board.add([makeDoc(kind, viewCenter())]); board.set({ tool: 'select' }) }
  return <Toolbar board={board} state={useQuiet(board)} onDoc={addDoc} onFiles={(f) => void addFiles(board, f, viewCenter())} />
})
/** The lists wait for a drag to finish; dragging changes neither names nor order. */
const LayersPanel = memo(function LayersPanel({ board, paused, onMenu }: { board: Board; paused: boolean; onMenu: (spot: MenuSpot) => void }) {
  useStore(board.store, useShallow((s) => (paused ? null : { elements: s.elements, groups: s.groups, selection: s.selection, pages: s.pages, page: s.page })))
  return <Pages board={board} state={board.get()} onMenu={onMenu} />
})

/**
 * Area whose elements are mounted. It moves in coarse steps and only changes scale when the zoom
 * doubles or halves, so panning and zooming rarely touch the element list.
 */
function mountedArea({ camera: c, viewport: v }: BoardState): Box {
  const q = 2 ** Math.floor(Math.log2(c.z)), step = 400 / q
  return { x: (Math.floor(c.x / step) - 1) * step, y: (Math.floor(c.y / step) - 1) * step, w: v.w / q + step * 3, h: v.h / q + step * 3 }
}

/** With fewer elements, drawing each of them again is quick enough. */
const MANY = 500
/** Dots closer than this are too busy, so every fifth one takes over. */
const DOT_GAP = 12
/**
 * The grid. Each dot is drawn exactly where it belongs: a repeating background image snaps to whole pixels, which makes
 * the dots tremble while zooming. Those that become too close fade out before they go, so the pattern never jumps.
 */
function paintDots(el: HTMLCanvasElement, { camera: c, viewport: v }: BoardState) {
  const scale = window.devicePixelRatio || 1, w = Math.round(v.w * scale), h = Math.round(v.h * scale), g = el.getContext('2d')
  if (el.width !== w) el.width = w
  if (el.height !== h) el.height = h
  if (!g || !w || !h) return
  g.setTransform(scale, 0, 0, scale, 0, 0)
  g.clearRect(0, 0, v.w, v.h)
  g.fillStyle = '#84848452'
  let gap = GRID * c.z
  while (gap < DOT_GAP) gap *= 5
  while (gap >= DOT_GAP * 5) gap /= 5
  const x0 = c.x * c.z, y0 = c.y * c.z, r = 1.15
  const draw = (gap: number, alpha: number, others: boolean) => {
    g.globalAlpha = alpha
    g.beginPath()
    for (let i = Math.ceil((x0 - r) / gap); i * gap - x0 < v.w + r; i++)
      for (let j = Math.ceil((y0 - r) / gap); j * gap - y0 < v.h + r; j++) {
        if (others && !(i % 5) && !(j % 5)) continue
        const x = i * gap - x0, y = j * gap - y0
        g.moveTo(x + r, y)
        g.arc(x, y, r, 0, Math.PI * 2)
      }
    g.fill()
  }
  const alpha = Math.min(1, (gap - DOT_GAP) / 8)
  if (alpha < 1) draw(gap * 5, 1, false)
  if (alpha > 0) draw(gap, alpha, alpha < 1)
}

/** Holds the very image that was unpacked beforehand. One made anew for the same picture can show nothing for a moment. */
const FramePicture = memo(function FramePicture({ img, x, y, w, h, z }: { img: HTMLImageElement; x: number; y: number; w: number; h: number; z: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { ref.current!.replaceChildren(img) }, [img])
  return <div ref={ref} className="picture" style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: z }} />
})

/** Drawn by itself, so dragging it does not render the board. */
function Edge({ of: panel }: { of: Panel }) {
  const width = usePanels((s) => s.width[panel]), ref = useRef<HTMLSpanElement>(null)
  const layers = panel === 'layers'
  return <>
    <span ref={ref} hidden />
    <PanelEdge
      className={`panel-edge ${panel}-edge`} label={layers ? 'Layers width' : 'Properties width'} panel={layers ? 'left' : 'right'} width={width} limits={LIMITS[panel]}
      measure={() => ref.current!.closest('.canvas-layout')!.querySelector<HTMLElement>(layers ? '.pages' : '.inspector')!.offsetWidth}
      onResize={(w) => resizePanel(panel, w)} onFold={(folded) => showPanel(panel, !folded)}
    />
  </>
}

export const CanvasView = memo(function CanvasView({ board, active }: { board: Board; active: boolean }) {
  const { page, elements, groups, tool, editing, background, expanded: expandedId, readOnly, sized } = useStore(board.store, useShallow((s) => ({
    page: s.page, elements: s.elements, groups: s.groups, tool: s.tool, editing: s.editing, background: s.background, expanded: s.expanded, readOnly: s.readOnly, sized: s.viewport.w > 0
  })))
  const area = useStore(board.store, useShallow(mountedArea))
  const root = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const dots = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture | null>(null)
  /** Where the pointer rests, in client coordinates because the camera can move under it. */
  const pointer = useRef<ClientPoint | null>(null)
  const [space, setSpace] = useState(false)
  const [panning, setPanning] = useState(false)
  const [dragging, setDragging] = useState<Gesture['type'] | null>(null)
  const [near, setNear] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuSpot | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  /** Nearly everything in it is a change. */
  const openMenu = useCallback((spot: MenuSpot) => { if (!board.get().readOnly) setMenu(spot) }, [board])

  // Handlers below also run from listeners attached once, so they read live state from the board and refs.
  const toWorld = (e: ClientPoint) => clientToWorld(board, e)
  const viewCenter = () => center(board.viewBox())
  const readOnlyNow = () => board.get().readOnly
  const opts = (e: Input): SnapOpts => {
    const s = board.get(), off = e.metaKey || e.ctrlKey
    return { threshold: 6 / s.camera.z, objects: s.snapObjects && !off, grid: s.snapGrid && !off }
  }
  /** Snap targets: whatever was on screen before the gesture and is not being dragged. */
  const around = (g: { before?: El[]; targets?: Targets }, exclude = NONE): Targets => {
    const { camera } = board.get()
    if (g.targets?.camera !== camera || g.targets.exclude !== exclude) {
      const view = board.viewBox(), elements = g.before ?? board.get().elements
      const all = elements.filter((e) => !e.hidden && e.type !== 'line' && !exclude.has(e.id)).map((e) => ({ e, box: bounds(e) })).filter(({ box }) => intersects(box, view))
      g.targets = { camera, exclude, elements, boxes: all.map((o) => o.box), spots: all.flatMap((o) => oddAnchors(o.e)) }
    }
    return g.targets
  }
  const targets = (g: Gesture, exclude = NONE): Box[] => around(g, exclude).boxes
  /** Between clicks there is no gesture to keep the pen's targets, so they last until the board changes. */
  const penAround = useRef<{ targets?: Targets }>({})
  const snapPen = (p: Pt, own: Pt[], e: Input) => {
    if (penAround.current.targets?.elements !== board.get().elements) penAround.current = {}
    const { boxes, spots } = around(penAround.current), s = snapSpot(p, boxes, [...spots, ...own], opts(e))
    board.set({ guides: s.guides })
    return { x: p.x + s.dx, y: p.y + s.dy }
  }
  const pick = (p: Pt, locked = false): El | null => {
    const tol = 5 / board.get().camera.z, { elements, groups, selection } = board.get(), masks = masksOf(elements, groups)
    // A mask is not drawn. Once selected, elsewhere than here, it can be moved by its area.
    const own = selection.length === 1 && masks.ids.has(selection[0]) && elements.find((e) => e.id === selection[0])
    if (own && !!own.locked === locked && hit(own, p, 0)) return own
    const hits = elements.filter((e) => !e.hidden && !!e.locked === locked && masks.shows(e, p) && hit(e, p, e.type === 'line' || e.type === 'draw' || (e.type === 'path' && !e.closed) ? tol : 0)).reverse()
    return hits.find((e) => !isHollow(e) || onOutline(e, p, tol)) ?? hits[0] ?? null
  }
  /** A click selects the outermost folder or frame, or something next to what is selected. `deep` goes straight to the element. */
  const clickIds = (e: El, deep = false): string[] => (deep ? [e.id] : clicked(board.get(), e))

  /** Every step rebuilds the board from how it was before the gesture, as one undo step. */
  function write(g: Gesture, fn: (before: El[]) => El[], held?: ReadonlySet<string>) {
    if (!g.before) {
      g.before = board.get().elements
      // What others change meanwhile comes after it.
      board.hold(true)
      board.mark()
      if (['move', 'resize', 'rotate', 'endpoint', 'reshape'].includes(g.type)) setDragging(g.type)
    }
    const { before } = g
    board.update(() => fn(before), held)
    g.after = board.get().elements
  }
  const replace = (g: Gesture, items: El[], held?: ReadonlySet<string>) => {
    const m = new Map(items.map((x) => [x.id, x]))
    write(g, (els) => els.map((x) => m.get(x.id) ?? x), held)
  }
  /** Something else, such as the Undo menu, changed the board since this gesture last did. */
  const superseded = (g: Gesture) => !!g.after && board.get().elements !== g.after
  /** Takes in what a command changed elsewhere, so the gesture can go on. Otherwise, as after Undo, ends it and returns false. */
  function keepsUp(g: Gesture): boolean {
    if (!superseded(g)) return true
    const now = board.get().elements, live = new Map(now.map((e) => [e.id, e])), old = new Map(g.before!.map((e) => [e.id, e]))
    const own = new Set([...g.after!.filter((e) => old.get(e.id) !== e), ...('items' in g ? g.items : [])].map((e) => e.id))
    if (g.type !== 'erase' && g.after!.every((e) => !own.has(e.id) || live.get(e.id) === e)) {
      g.before = now.flatMap((e) => (own.has(e.id) ? (old.has(e.id) ? [old.get(e.id)!] : []) : [e]))
      g.after = now
      return true
    }
    release()
    board.settle()
    return false
  }
  function release() {
    gesture.current = null
    board.hold(false)
    setPanning(false); setDragging(null); setNear(null)
    board.set({ guides: [], marquee: null })
  }
  function cancel() {
    const g = gesture.current
    if (!g) return
    const own = !superseded(g)
    release()
    if (!own) return
    if (g.type === 'reshape' && g.tap) board.set({ editing: { id: g.id, mode: 'points' } })
    if (g.type === 'pen') board.set({ pen: g.base.length ? { points: g.base } : null })
    if (g.before) { board.putBack(g.before); board.settle() }
    board.set({ selection: g.selection })
  }

  /** Line endpoints prefer connector anchors, then alignment snapping. */
  function endpoint(g: Gesture, p: Pt, id: string, from: Pt, e: Input): { point: Pt; bind?: Bind } {
    const o = opts(e)
    if (o.objects) {
      // Where a mask cuts something, its own outline is what one sees and attaches to.
      const { elements, groups } = board.get(), masks = masksOf(elements, groups)
      const anchor = nearestAnchor(elements.filter((x) => x.id !== id && masks.whole(x)), p, 14 / board.get().camera.z)
      if (anchor) { board.set({ guides: [] }); return anchor }
    }
    if (e.shiftKey) {
      board.set({ guides: [] })
      return { point: angleStep(from, p) }
    }
    const { boxes, spots } = around(g), s = snapSpot(p, boxes, spots, o)
    board.set({ guides: s.guides })
    return { point: { x: p.x + s.dx, y: p.y + s.dy } }
  }

  /** Where the pen would put the next point. Near the first point, that closes the path. */
  function penPoint(e: Input): { point: Pt; close: boolean } {
    const pts = board.get().pen?.points ?? [], first = pts[0], last = pts.at(-1), p = toWorld(e)
    if (first && (pts.length > 2 || (pts.length === 2 && pts.some((q) => q.in || q.out))) && Math.hypot(p.x - first.x, p.y - first.y) * board.get().camera.z <= 9) {
      board.set({ guides: [] })
      return { point: { x: first.x, y: first.y }, close: true }
    }
    if (e.shiftKey && last) { board.set({ guides: [] }); return { point: angleStep(last, p), close: false } }
    return { point: snapPen(p, pts, e), close: false }
  }
  /** Previews the next piece while the pen hovers. */
  function hoverPen(e: Input) {
    const { point } = penPoint(e), { pen } = board.get()
    if (pen) board.set({ pen: { ...pen, next: point } })
  }
  const lastInput = useRef<Input | null>(null)
  /** When a click of the pen last finished a path: a double-click's second half must not act on the result. */
  const penDone = useRef(-Infinity)
  function endPen(closed = false) {
    finishPen(board, closed)
    board.set({ tool: 'select' })
    penDone.current = performance.now()
  }

  function newElement(t: Tool, p: Pt): El | null {
    const { style } = board.get()
    const base = { id: uid(), x: p.x, y: p.y, w: 0, h: 0, rotation: 0, opacity: 1 }
    const text = { text: '', fontSize: 16, color: '#1f2430' }
    if (isShape(t)) return { ...base, ...style, ...text, type: 'shape', shape: t, radius: t === 'rect' ? 6 : 0, align: 'center' }
    if (t === 'round-rect') return { ...base, ...style, ...text, type: 'shape', shape: 'rect', radius: 24, align: 'center' }
    if (t === 'sticky') return { ...base, ...text, type: 'sticky', fill: '#ffe58a', align: 'left' }
    if (t === 'frame') return { ...base, type: 'frame', fill: '#ffffff', ...FRAME_LINE }
    if (t === 'text') return { ...base, ...text, type: 'text', fontSize: 20, align: 'left' }
    if (isLine(t)) {
      const line: LineEl = { ...base, type: 'line', a: p, b: p, stroke: style.stroke, strokeWidth: style.strokeWidth || 2, dash: style.dash, opacity: style.opacity, startArrow: false, endArrow: t === 'arrow' || t === 'elbow' }
      return t === 'curve' || t === 'elbow' ? withRoute(line, t) : line
    }
    return null
  }

  function startEditing(e: El) {
    if (readOnlyNow()) { if (e.type === 'doc') board.set({ selection: [e.id], editing: { id: e.id, mode: 'interact' } }); return }
    if (e.locked) return
    if (e.type === 'doc') board.set({ selection: [e.id], editing: { id: e.id, mode: e.kind === 'markdown' ? 'source' : 'interact' } })
    // The text of a mask does not show.
    else if ('text' in e && !masksOf(board.get().elements, board.get().groups).ids.has(e.id)) board.set({ selection: [e.id], editing: { id: e.id, mode: 'text' } })
    else if (e.type === 'path' && !e.source) board.set({ selection: [e.id], editing: { id: e.id, mode: 'points' } })
  }

  function onPointerDown(e: React.PointerEvent) {
    if ((e.target as Element).closest('[data-interactive], [data-ui]')) return
    pressed.current = { x: e.clientX, y: e.clientY }
    if (gesture.current) {
      if (gesture.current.pointerId !== e.pointerId) return
      // The release of the previous press never arrived.
      finish()
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    // Text left selected in a document would otherwise be copied instead of the elements.
    const chosen = document.getSelection()
    if (chosen && !chosen.isCollapsed) chosen.removeAllRanges()
    // Keep focus in this window when an embedded page had it.
    window.focus()
    pinch.current = null
    const pan = e.button === 1 || (e.button === 0 && (space || tool === 'hand'))
    const { editing } = board.get(), handle = (e.target as Element).closest('[data-handle]')?.getAttribute('data-handle')
    if (editing?.mode === 'points') {
      // Pressing the path itself only lets go of the point; anywhere else ends point editing.
      if (!pan && !readTarget(handle)) {
        const stay = e.button === 0 && tool === 'select' && pick(toWorld(e))?.id === editing.id
        board.set({ editing: stay ? { id: editing.id, mode: 'points' } : null })
        if (stay) return
      }
    } else if (editing) board.set({ editing: null })
    if (!pan && e.button !== 0) return

    const p = toWorld(e), s = board.get(), at = readInput(e)
    const begin = (a: Action): Gesture => {
      // Without capture the drag still works, it just pauses outside the canvas.
      try { root.current!.setPointerCapture(e.pointerId) } catch { /* the pointer is already gone */ }
      return (gesture.current = { ...a, pointerId: e.pointerId, button: e.buttons & (e.button === 1 ? 4 : 1), moved: false, at, selection: s.selection })
    }
    if (pan) {
      begin({ type: 'pan' })
      return setPanning(true)
    }
    if (handle && tool === 'select' && !s.readOnly) return grabHandle(handle, p, begin)
    if (tool === 'select') {
      const target = pick(p)
      if (!target) return void begin({ type: 'marquee', start: p, base: e.shiftKey ? s.selection : [], clear: !e.shiftKey })
      const ids = clickIds(target, e.metaKey), already = s.selection.includes(target.id)
      if (!already) board.select(e.shiftKey ? [...s.selection, ...ids] : ids)
      // What a press on something already selected means is only known on release: a click or a drag.
      const click = already ? (e.shiftKey ? s.selection.filter((id) => !ids.includes(id)) : ids) : null
      // Someone who may only look selects, and moves nothing.
      if (s.readOnly) return click ? board.select(click) : undefined
      const { elements } = board.get(), moving = withFrameContents(elements, board.editable())
      const items = elements.filter((x) => moving.has(x.id))
      // A connector from something moving to something still stays glued at both ends.
      const still = new Set(items.filter((x) => x.type === 'line' && [x.aBind, x.bBind].some((b) => b && moving.has(b.id)) && [x.aBind, x.bBind].some((b) => b && !moving.has(b.id))).map((x) => x.id))
      return void begin({ type: 'move', start: p, items, ids: moving, still, box: union(items.map(bounds))!, picked: board.get().selection, click, copying: false })
    }
    if (tool === 'draw') return draw(begin({ type: 'draw', id: uid(), points: [] }), [e.nativeEvent])
    if (tool === 'pen') {
      const base = s.pen?.points ?? [], { point, close } = penPoint(at), points = close ? base : [...base, point]
      board.set({ pen: { points, next: close ? point : undefined }, selection: [] })
      return void begin({ type: 'pen', start: p, i: close ? 0 : points.length - 1, close, base, points })
    }
    if (tool === 'eraser') return erase(begin({ type: 'erase', last: p, gone: new Set() }) as Extract<Gesture, { type: 'erase' }>, p)
    const el = newElement(tool, p)
    if (!el) return
    const g = begin({ type: 'create', el, start: p }) as Extract<Gesture, { type: 'create' }>
    if (el.type === 'line') {
      const r = endpoint(g, p, el.id, p, at)
      g.el = { ...lineWith(el, r.point, r.point), aBind: r.bind }
    } else {
      const r = snapPoint(p, { x: true, y: true }, targets(g), opts(at))
      g.start = { x: p.x + r.dx, y: p.y + r.dy }
      g.el = { ...el, ...g.start }
    }
  }

  function grabHandle(handle: string, p: Pt, begin: (a: Action) => Gesture) {
    // The size and angle of the parts of an instance follow from its main component, except for a frame that holds them all.
    const free = board.selected().filter((x) => !x.locked), own = board.sized(free), picked = own ? [own] : free.filter((x) => !x.source), one = picked.length === 1 ? picked[0] : null
    if (!picked.length) return
    // Keep the distance between the pointer and the handle, so grabbing its edge does not move it.
    const offset = (to: Pt): Pt => ({ x: to.x - p.x, y: to.y - p.y })
    const target = readTarget(handle)
    if (target) {
      const drag = one?.type === 'path' ? dragTarget(one, target, p) : null
      if (!drag) return
      begin({ type: 'reshape', id: one!.id, start: p, from: drag.from, spots: drag.others, snap: target.kind === 'point', tap: drag.tap, to: drag.to })
      return board.set({ editing: { id: one!.id, mode: 'points', point: drag.point } })
    }
    if (one?.type === 'line' && handle === 'bend') {
      const { a, b } = one, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      return void begin({ type: 'reshape', id: one.id, start: p, from: bendPoint(one), spots: [mid], snap: true, to: (q, e) => {
        const bend = bendTo(a, b, q)
        return lineWith({ ...one, bend: e.shiftKey ? { x: 0, y: bend.y } : bend }, a, b)
      } })
    }
    if (one?.type === 'line') {
      const end = handle === 'a' ? 'a' : 'b'
      return void begin({ type: 'endpoint', line: one, end, grab: offset(one[end]) })
    }
    const box = one ? { x: one.x, y: one.y, w: one.w, h: one.h } : union(picked.map(bounds))!, c = center(box)
    if (handle === 'rotate') {
      const { elements } = board.get(), ids = withFrameContents(elements, picked.map((x) => x.id)), view = board.viewBox()
      const solid = picked.filter((x) => x.type !== 'line'), base = solid.every((x) => x.rotation === solid[0].rotation) ? (solid[0]?.rotation ?? 0) : 0
      const others = elements.filter((x) => !x.hidden && x.type !== 'line' && !ids.has(x.id) && intersects(bounds(x), view)).map((x) => ({ at: center(x), reach: Math.hypot(x.w, x.h) / 2, rotation: x.rotation }))
      return void begin({ type: 'rotate', items: elements.filter((x) => ids.has(x.id)), c, from: Math.atan2(p.y - c.y, p.x - c.x), base, reach: Math.hypot(box.w, box.h) / 2, others })
    }
    const nx = handle.includes('e') ? 1 : handle.includes('w') ? 0 : 0.5, ny = handle.includes('s') ? 1 : handle.includes('n') ? 0 : 0.5
    begin({ type: 'resize', handle: handle as Handle, grab: offset(rotate({ x: box.x + nx * box.w, y: box.y + ny * box.h }, c, one?.rotation ?? 0)), items: picked, ids: new Set((own ? free : picked).map((x) => x.id)), box })
  }

  function draw(g: Gesture, samples: PointerEvent[]) {
    if (g.type !== 'draw') return
    const r = root.current!.getBoundingClientRect(), { camera: c, style } = board.get()
    for (const s of samples) g.points.push([c.x + (s.clientX - r.left) / c.z, c.y + (s.clientY - r.top) / c.z, s.pointerType === 'pen' ? s.pressure : 0.5])
    const b = boxFromPoints(g.points.map(([x, y]) => ({ x, y }))), w = Math.max(b.w, 0.01), h = Math.max(b.h, 0.01)
    const el: El = { id: g.id, type: 'draw', x: b.x, y: b.y, w, h, rotation: 0, opacity: style.opacity, stroke: style.stroke, strokeWidth: Math.max(1, style.strokeWidth) * 1.5, points: g.points.map(([x, y, pr]) => [(x - b.x) / w, (y - b.y) / h, pr]) }
    write(g, (els) => [...els, el])
  }

  function erase(g: Extract<Gesture, { type: 'erase' }>, to: Pt) {
    const from = g.last, tol = 6 / board.get().camera.z, path = boxFromPoints([from, to])
    g.last = to
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / tol))
    const pts = Array.from({ length: steps + 1 }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }))
    const masks = masksOf(board.get().elements, board.get().groups)
    const touched = board.get().elements.filter((e) => {
      if (e.locked || e.hidden || e.type === 'frame') return false
      const pad = tol + ('strokeWidth' in e ? e.strokeWidth : 0)
      if (!intersects(bounds(e), { x: path.x - pad, y: path.y - pad, w: path.w + pad * 2, h: path.h + pad * 2 })) return false
      return pts.some((p) => masks.shows(e, p) && (e.type === 'line' ? onLine(e, p, pad) : isHollow(e) ? onOutline(e, p, tol) : hit(e, p, e.type === 'draw' || e.type === 'path' ? tol : 0)))
    })
    if (!touched.length) return
    for (const e of touched) g.gone.add(e.id)
    write(g, (els) => els.filter((e) => !g.gone.has(e.id)))
  }

  function onPointerMove(e: React.PointerEvent) {
    pointer.current = { clientX: e.clientX, clientY: e.clientY }
    if (window.api.web) pointAt(board, toWorld(e))
    const g = gesture.current
    if (g && e.pointerId !== g.pointerId) return
    const { tool, camera, elements } = board.get()
    lastInput.current = readInput(e)
    if (g?.type === 'endpoint' || isLine(tool)) {
      const p = toWorld(e), pad = 24 / camera.z, masks = masksOf(elements, board.get().groups)
      setNear(elements.findLast((x) => x.type !== 'line' && x.type !== 'draw' && !x.hidden && masks.whole(x) && hit(x, p, pad))?.id ?? null)
    } else setNear(null)
    if (!g) { if (tool === 'pen' && !space) hoverPen(lastInput.current); return }
    // The button was let go where we could not see it, outside the window for example.
    if (g.button && !(e.buttons & g.button)) return finish()
    if (!keepsUp(g)) return
    if (g.type === 'draw') {
      const samples = e.nativeEvent.getCoalescedEvents?.() ?? []
      draw(g, samples.length ? samples : [e.nativeEvent])
    } else step(g, readInput(e))
  }

  /** Repeats the last step after a modifier key or the camera changed under a resting pointer. */
  function replay(keys?: KeyboardEvent) {
    const g = gesture.current
    if (!g && pointer.current && lastInput.current && board.get().pen) {
      const { shiftKey, altKey, metaKey, ctrlKey } = keys ?? lastInput.current
      return hoverPen({ ...lastInput.current, shiftKey, altKey, metaKey, ctrlKey })
    }
    if (!g || g.type === 'draw' || !g.moved || !keepsUp(g)) return
    step(g, keys ? { ...g.at, shiftKey: keys.shiftKey, altKey: keys.altKey, metaKey: keys.metaKey, ctrlKey: keys.ctrlKey } : g.at)
  }

  function step(g: Gesture, e: Input) {
    const p = toWorld(e), { camera: c } = board.get(), last = g.at
    g.at = e
    if (g.type === 'pan') return board.setCamera({ ...c, x: c.x - (e.clientX - last.clientX) / c.z, y: c.y - (e.clientY - last.clientY) / c.z })
    if (g.type === 'erase') { g.moved = true; return erase(g, p) }
    // Engines also send moves that go nowhere, for example after the layout changes.
    if (!g.moved && e.clientX === last.clientX && e.clientY === last.clientY) return
    if ('start' in g && !g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) * c.z < DRAG_START) return
    g.moved = true
    switch (g.type) {
      case 'marquee': {
        const box = boxFromPoints([g.start, p]), { selection } = board.get()
        board.set({ marquee: box })
        board.selectIn(box, g.base)
        // Panels compare the selection by reference.
        if (sameIds(selection, board.get().selection)) board.set({ selection })
        return
      }
      case 'move': return move(g, p, e)
      case 'resize': return resize(g, { x: p.x + g.grab.x, y: p.y + g.grab.y }, e)
      case 'rotate': {
        let to = g.base + ((Math.atan2(p.y - g.c.y, p.x - g.c.x) - g.from) * 180) / Math.PI, guides: BoardState['guides'] = []
        // Shift steps by 15 degrees; otherwise settle gently on steps of 45 and on the angles of other elements.
        if (e.shiftKey) to = Math.round(to / 15) * 15
        else if (!e.metaKey && !e.ctrlKey) ({ deg: to, guides } = snapAngle(to, { at: g.c, reach: g.reach }, board.get().snapObjects ? g.others : []))
        board.set({ guides })
        const deg = to - g.base
        return replace(g, g.items.map((x): El => {
          if (x.type === 'line') return lineWith(x, rotate(x.a, g.c, deg), rotate(x.b, g.c, deg))
          const m = rotate(center(x), g.c, deg)
          return { ...x, x: m.x - x.w / 2, y: m.y - x.h / 2, rotation: (((x.rotation === g.base ? to : x.rotation + deg) % 360) + 360) % 360 }
        }))
      }
      case 'endpoint': {
        const { line } = g, r = endpoint(g, { x: p.x + g.grab.x, y: p.y + g.grab.y }, line.id, g.end === 'a' ? line.b : line.a, e)
        return replace(g, [g.end === 'a' ? { ...lineWith(line, r.point, line.b), aBind: r.bind } : { ...lineWith(line, line.a, r.point), bBind: r.bind }])
      }
      case 'reshape': {
        // Follows the pointer by the same distance, so grabbing a handle off its centre does not move it.
        const q = { x: g.from.x + p.x - g.start.x, y: g.from.y + p.y - g.start.y }, own = (g.exclude ??= new Set([g.id]))
        if (!g.snap || e.shiftKey) { board.set({ guides: [] }); return replace(g, [g.to(q, e)]) }
        const { boxes, spots } = around(g, own), s = snapSpot(q, boxes, [...spots, ...g.spots], opts(e))
        board.set({ guides: s.guides })
        return replace(g, [g.to({ x: q.x + s.dx, y: q.y + s.dy }, e)])
      }
      case 'pen': {
        const at = g.points[g.i], to = e.shiftKey ? angleStep(at, p) : p
        // Closing with a drag only shapes the piece that arrives at the first point.
        const points = pullHandles(g.points, g.i, to, e.altKey)
        return board.set({ guides: [], pen: { points: g.close ? points.map((q, i) => (i ? q : { ...g.points[0], in: q.in })) : points, next: g.close ? at : undefined } })
      }
      case 'create': {
        const { el } = g
        let next: El
        if (el.type === 'line') {
          const r = endpoint(g, p, el.id, el.a, e)
          next = { ...lineWith(el, el.a, r.point), bBind: r.bind }
        } else {
          const s = snapPoint(p, { x: true, y: true }, targets(g), opts(e)), square = e.shiftKey || el.type === 'sticky'
          const q = { x: p.x + s.dx, y: p.y + s.dy }
          if (square) {
            const side = Math.max(Math.abs(q.x - g.start.x), Math.abs(q.y - g.start.y))
            q.x = g.start.x + side * (q.x < g.start.x ? -1 : 1); q.y = g.start.y + side * (q.y < g.start.y ? -1 : 1)
          }
          board.set({ guides: square ? [] : s.guides })
          next = { ...el, ...boxFromPoints([g.start, q]) }
        }
        const first = !g.before
        write(g, (els) => place(els, next))
        if (first) board.select([el.id])
      }
    }
  }

  function move(g: Extract<Gesture, { type: 'move' }>, p: Pt, e: Input) {
    const copy = e.altKey
    if (copy) g.copies ??= board.cloneElements(g.items, 0, 0)
    if (copy !== g.copying) {
      g.copying = copy
      const picked = new Set(g.picked)
      board.select(copy ? g.copies!.filter((_, i) => picked.has(g.items[i].id)).map((x) => x.id) : g.picked)
    }
    let dx = p.x - g.start.x, dy = p.y - g.start.y
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0 }
    const s = snapMove({ ...g.box, x: g.box.x + dx, y: g.box.y + dy }, targets(g, copy ? NONE : g.ids), opts(e), { x: !e.shiftKey || !!dx, y: !e.shiftKey || !!dy })
    dx += s.dx
    dy += s.dy
    board.set({ guides: s.guides })
    if (copy) {
      const ids = new Set(g.copies!.map((x) => x.id)), copies = g.copies!.map((x) => translate(x, dx, dy, ids))
      write(g, (els) => [...els, ...copies], ids)
    } else if (dx || dy) replace(g, g.items.filter((x) => !g.still.has(x.id)).map((x) => translate(x, dx, dy, g.ids)), g.ids)
    else write(g, (els) => els)
  }

  function resize(g: Extract<Gesture, { type: 'resize' }>, p: Pt, e: Input) {
    const one = g.items.length === 1 ? g.items[0] : null
    const corner = g.handle.length === 2
    const ratio = e.shiftKey || (corner && (one?.type === 'image' || one?.type === 'text'))
    let q = p, guides: Guide[] = []
    // Turned by a multiple of 90 degrees, an element still has upright sides, though maybe other ones.
    if (!((one?.rotation ?? 0) % 90) && !ratio) {
      const across = /[ew]/.test(g.handle), along = /[ns]/.test(g.handle), swap = (one?.rotation ?? 0) % 180 !== 0
      const s = snapPoint(p, swap ? { x: along, y: across } : { x: across, y: along }, targets(g, g.ids), opts(e))
      q = { x: p.x + s.dx, y: p.y + s.dy }
      guides = s.guides
    }
    /** A minimum size can stop an edge short of what it snapped to, so only guides the result touches are shown. */
    const show = (els: El[]) => {
      const end = union(els.map(bounds))!
      board.set({ guides: guides.filter((u) => (u.axis === 'x' ? [end.x, end.x + end.w] : [end.y, end.y + end.h]).some((v) => Math.abs(v - u.at) < 0.01)) })
      replace(g, els)
    }
    const size = { ratio, fromCenter: e.altKey, min: one?.type === 'doc' ? 120 : 4 }
    /** Text scales with corners and rewraps with sides; its height always follows its content. */
    const fitText = (x: El, was: El): El => {
      if (x.type !== 'text' || was.type !== 'text') return x
      const fontSize = corner ? Math.max(4, Math.floor(was.fontSize * (x.w / (was.w || 1)) * 100) / 100) : was.fontSize
      return refit({ ...x, fontSize })
    }
    if (one) {
      const b = resizeRotated(g.box, one.rotation, g.handle, q, size), next = fitText({ ...one, ...b }, one)
      // Refitting text changes its height; keep the edge opposite the handle where it is.
      const grow = ((next.h - b.h) / 2) * (g.handle.includes('n') ? -1 : 1), was = center(b), c = rotate({ x: was.x, y: was.y + grow }, was, one.rotation)
      return show([{ ...next, x: c.x - next.w / 2, y: c.y - next.h / 2 }])
    }
    const b = resizeBox(g.box, g.handle, q, size)
    show(g.items.map((x) => fitText(scaleInto(x, g.box, b), x)))
  }

  function finish() {
    const g = gesture.current
    if (!g) return
    if (!keepsUp(g)) return
    if (g.type === 'marquee' && !g.moved && g.clear) board.select([])
    // A plain click inside a multi-selection narrows it to what was clicked.
    if (g.type === 'move' && !g.moved && g.click) board.select(g.click)
    if (g.type === 'erase' && g.before) board.select(g.selection.filter((id) => !g.gone.has(id)))
    if (g.type === 'create' && !finishCreate(g)) return cancel()
    if (g.type === 'endpoint' && collapsed()) return cancel()
    if (g.type === 'reshape' && !g.moved && g.tap) {
      replace(g, [g.tap.path])
      board.set({ editing: { id: g.id, mode: 'points', point: g.tap.point } })
      added.current = performance.now()
    }
    release()
    if (g.type === 'pen' && g.close) endPen(true)
    if (g.before) board.settle()
    if (g.type !== 'create') return
    board.set({ tool: 'select' })
    if (g.el.type === 'text' || g.el.type === 'sticky') board.set({ editing: { id: g.el.id, mode: 'text' } })
  }

  /** An endpoint dropped on the other end leaves a line nobody can see. */
  const collapsed = () => board.selected().some((x) => x.type === 'line' && x.a.x === x.b.x && x.a.y === x.b.y)

  /** Gives a clicked element its default size. Returns false when there is nothing worth keeping. */
  function finishCreate(g: Extract<Gesture, { type: 'create' }>): boolean {
    const { el } = g
    if (el.type === 'line') {
      const l = board.get().elements.find((x) => x.id === el.id)
      return l?.type === 'line' && Math.hypot(l.w, l.h) > 0
    }
    let next: El
    if (g.before) {
      const cur = board.get().elements.find((x) => x.id === el.id)!
      const w = Math.max(1, cur.w), h = cur.type === 'text' ? textHeight('', w, cur) : Math.max(1, cur.h)
      if (w === cur.w && h === cur.h) return true
      next = { ...cur, w, h }
    } else {
      const [w, h] = el.type === 'text' ? [2, el.fontSize * LINE_HEIGHT] : el.type === 'sticky' ? [180, 180] : el.type === 'frame' ? [640, 420] : [140, 100]
      next = { ...el, w, h, x: el.type === 'text' ? el.x : el.x - w / 2, y: el.y - h / 2 }
    }
    write(g, (els) => place(els, next))
    board.select([el.id])
    return true
  }

  function onPointerUp(e: React.PointerEvent) {
    if (gesture.current?.pointerId === e.pointerId) finish()
  }
  function onPointerCancel(e: React.PointerEvent) {
    if (gesture.current?.pointerId === e.pointerId) cancel()
  }
  function onLostPointerCapture(e: React.PointerEvent) {
    // Engines differ on whether this comes before or after the release that explains it, so let that go first.
    const g = gesture.current
    if (g?.pointerId === e.pointerId) setTimeout(() => { if (gesture.current === g) cancel() })
  }

  const pressed = useRef<Pt>({ x: 0, y: 0 })
  /** Which click of a quick series got to the element itself. */
  const reached = useRef(0)
  /** One level further in, until it is the element itself, which is edited then. */
  function goIn(e: React.MouseEvent, target: El): boolean {
    const next = entered(board.get(), target)
    if (next) { board.select(next); reached.current = e.detail }
    // A click too many in a series does not start writing. Another double-click does.
    else if (e.detail > 2 && e.detail < reached.current + 2) return true
    else if (target.type === 'frame') return false
    else startEditing(target)
    return true
  }
  /** Clicks after the second of a quick series each go in as well. Web views report no more double-clicks for them, and Chrome only for every other one. */
  function onClick(e: React.MouseEvent) {
    if (e.detail < 3 || e.shiftKey || space || tool !== 'select' || board.get().editing || performance.now() - penDone.current < 500) return
    if (Math.hypot(e.clientX - pressed.current.x, e.clientY - pressed.current.y) > 4) return
    const over = document.elementFromPoint(e.clientX, e.clientY), handle = over?.closest('[data-handle]')?.getAttribute('data-handle')
    if (over?.closest('[data-interactive], [data-ui]') || handle === 'bend' || readTarget(handle)) return
    const target = pick(toWorld(e))
    if (target) goIn(e, target)
  }

  /** When a point was last added by clicking a piece of a path. */
  const added = useRef(-Infinity)
  function onDoubleClick(e: React.MouseEvent) {
    // Pointer capture can retarget this event to the canvas, so look at what is really there.
    const over = document.elementFromPoint(e.clientX, e.clientY)
    if (over?.closest('[data-interactive], [data-ui]') || space) return
    const pen = board.get().pen
    if (tool === 'pen' && pen) {
      // The second click added a point on top of the first one's.
      const [q, r] = pen.points.slice(-2), z = board.get().camera.z
      if (r && Math.hypot(q.x - r.x, q.y - r.y) * z < 5) board.set({ pen: { points: pen.points.slice(0, -1) } })
      return endPen()
    }
    if (tool !== 'select' || performance.now() - penDone.current < 500) return
    const handle = over?.closest('[data-handle]')?.getAttribute('data-handle'), point = readTarget(handle), edited = board.get().editing
    if (handle === 'bend') return board.patch(board.editable(), (x) => (x.type === 'line' && x.bend ? lineWith({ ...x, bend: { x: 0, y: 0 } }, x.a, x.b) : x))
    if (edited?.mode === 'points') {
      // A double-click on a piece adds one point; its second half lands on that point.
      if (point?.kind === 'point' && performance.now() - added.current > 500) toggleAt(board, edited.id, point.i)
      return
    }
    // The third and later clicks are for `onClick`.
    if (e.detail > 2) return
    const p = toWorld(e), target = pick(p)
    if (target && goIn(e, target)) return
    if (over?.closest('[data-handle]') || readOnlyNow()) return
    const el = newElement('text', { x: p.x, y: p.y - 13 })!
    board.add([{ ...el, w: 2, h: 27 }])
    board.set({ editing: { id: el.id, mode: 'text' } })
  }

  /** Text fields, code editors and pages keep the menu of the web view. */
  function onContextMenu(e: React.MouseEvent) {
    const t = e.target as Element, g = gesture.current
    if (isTyping(t) || t.closest('[data-interactive]')) return
    e.preventDefault()
    if (t.closest('[data-ui]') || g?.moved || g?.before) return
    // Control-click on a Mac starts out as an ordinary press.
    cancel()
    const p = toWorld(e), { selection } = board.get()
    if (!selection.length || !t.closest('[data-handle]')) {
      // Locked elements cannot be clicked, but this is where people look for Unlock.
      const target = pick(p) ?? pick(p, true)
      if (!target) board.select([])
      else if (!selection.includes(target.id)) board.select(target.locked ? [target.id] : clickIds(target))
    }
    openMenu({ x: e.clientX, y: e.clientY, at: p, byKey: false })
  }
  /** At the selection, or at the pointer when nothing is selected. */
  function openMenuByKey() {
    const r = root.current!.getBoundingClientRect(), c = board.get().camera, box = union(board.selected().map(bounds)), m = box && center(box)
    const to = m ? { clientX: r.left + (m.x - c.x) * c.z, clientY: r.top + (m.y - c.y) * c.z } : (pointer.current ?? { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
    const x = Math.max(r.left, Math.min(r.right, to.clientX)), y = Math.max(r.top, Math.min(r.bottom, to.clientY))
    openMenu({ x, y, at: toWorld({ clientX: x, clientY: y }), byKey: true })
  }
  /** A clipboard command from the menu: where to paste, and whether the web view let it reach the handlers below. */
  const command = useRef<{ at?: Pt; done: boolean } | null>(null)
  function clipboard(what: 'cut' | 'copy' | 'paste', at?: Pt) {
    const c = (command.current = { at, done: false })
    try { document.execCommand(what) } finally { command.current = null }
    if (c.done) return
    if (what !== 'paste') {
      lastCopy = board.copyText()
      if (what === 'cut') board.remove()
      return toast(`Only copied for use in Canvas. Press ${shortcut(what === 'cut' ? 'Mod+X' : 'Mod+C')} to copy for other apps.`)
    }
    if (!lastCopy || !board.pasteText(lastCopy, at!)) return toast(`Menus cannot read the clipboard here. Press ${shortcut('Mod+V')} to paste.`, true)
    board.set({ tool: 'select' })
    toast(`Pasted what was last copied in Canvas. Press ${shortcut('Mod+V')} to paste from other apps.`)
  }

  /** Zoom at the start of a WebKit pinch, while one is running. */
  const pinch = useRef<number | null>(null)
  useEffect(() => {
    const el = root.current!
    roots.set(board, el)
    let left: number | undefined
    const ro = new ResizeObserver(() => {
      if (!el.clientWidth) return
      // A panel on the left moves the edge of the board. The drawing stays where it is on the screen.
      const { camera: c } = board.get(), was = left
      left = el.getBoundingClientRect().left
      board.set({ viewport: { w: el.clientWidth, h: el.clientHeight }, ...(was !== undefined && was !== left ? { camera: { ...c, x: c.x + (left - was) / c.z } } : {}) })
    })
    ro.observe(el)
    const zoomTo = (z: number, e: ClientPoint) => {
      const r = el.getBoundingClientRect()
      board.zoomAt(z, { x: e.clientX - r.left, y: e.clientY - r.top })
      replay()
    }
    // React attaches wheel listeners as passive, which cannot stop page zoom.
    const wheel = (e: WheelEvent) => {
      const zooming = e.ctrlKey || e.metaKey
      if (!zooming && (e.target as Element).closest('.doc-body[data-interactive]')) return
      e.preventDefault()
      const { camera: c } = board.get(), unit = e.deltaMode === 1 ? 16 : 1
      if (zooming) {
        // Chromium reports a pinch as Ctrl+wheel, WebKit as gesture events. Never apply both.
        if (pinch.current !== null) return
        return zoomTo(c.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) * 0.01), e)
      }
      const swap = e.shiftKey && !e.deltaX
      board.setCamera({ ...c, x: c.x + ((swap ? e.deltaY : e.deltaX) * unit) / c.z, y: c.y + (swap ? 0 : e.deltaY * unit) / c.z })
      replay()
    }
    const onPinch = (ev: Event) => {
      const e = ev as Event & ClientPoint & { scale: number }
      e.preventDefault()
      if (e.type === 'gesturestart') pinch.current = board.get().camera.z
      else if (pinch.current !== null && e.scale > 0) zoomTo(pinch.current * e.scale, e)
      if (e.type === 'gestureend') pinch.current = null
    }
    // Focusing a field that is partly out of view scrolls even a clipped box; move the camera instead.
    const scroll = () => {
      const { scrollLeft: x, scrollTop: y } = el, c = board.get().camera
      if (!x && !y) return
      el.scrollTo(0, 0)
      board.setCamera({ ...c, x: c.x + x / c.z, y: c.y + y / c.z })
    }
    const pinches = ['gesturestart', 'gesturechange', 'gestureend']
    el.addEventListener('wheel', wheel, { passive: false })
    pinches.forEach((n) => el.addEventListener(n, onPinch, { passive: false }))
    el.addEventListener('scroll', scroll)
    return () => {
      ro.disconnect()
      el.removeEventListener('wheel', wheel)
      pinches.forEach((n) => el.removeEventListener(n, onPinch))
      el.removeEventListener('scroll', scroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board])

  const [pictures] = useState(() => createPictures(board)), made = useStore(pictures.store, (s) => s.version), look = useStore(board.store, (s) => lookAt(s.camera.z))
  useEffect(() => (active ? pictures.open() : undefined), [pictures, active])
  useEffect(() => pictures.clear, [pictures])
  // On a large board most elements are the same as in the last render, so their order and nodes are kept. `shift` is how far the scene is moved.
  const kept = useRef({ elements: [] as El[], order: [] as number[], shift: { x: 0, y: 0 } as Pt, nodes: new Map<string, { e: El; z: number; editing: Editing; clip?: string; node: React.ReactNode }>() })
  const placeWorld = ({ x, y, z }: Camera) => { const { shift } = kept.current; world.current!.style.transform = `scale(${z}) translate(${shift.x - x}px, ${shift.y - y}px)` }
  // The camera is written straight to the DOM: rendering React for every frame of a pan costs more than the pan.
  useLayoutEffect(() => {
    const paint = (s: BoardState) => {
      const { camera: c } = s
      paintDots(dots.current!, s)
      placeWorld(c)
      // Zoomed out, the scene is one layer. Without it WebKit gives nearly every element a layer of its own while a large
      // board moves, which takes gigabytes. From 100% on few elements are mounted, and WebKit would enlarge the layer
      // instead of drawing it again, which blurs text; a fast, long pan is also slower with it.
      world.current!.style.willChange = c.z < 1 ? 'transform' : ''
    }
    paint(board.get())
    return board.store.subscribe((s, was) => { if (s.camera !== was.camera || s.viewport !== was.viewport) paint(s) })
  }, [board])

  // Picking another tool keeps what the pen has drawn so far.
  useEffect(() => { if (tool !== 'pen') finishPen(board) }, [tool, board])

  // Access can end in the middle of a drag.
  useEffect(() => { if (readOnly) cancel() }, [readOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  // Another page is on screen, and what was going on belongs to the one before.
  const shownPage = useRef(page)
  useLayoutEffect(() => {
    if (shownPage.current === page) return
    shownPage.current = page
    if (gesture.current) release()
    penAround.current = {}
    pinch.current = null
    setMenu(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  // Frame existing content the first time a saved board is shown. The board frames its other pages when they are opened.
  const framed = useRef(false)
  useEffect(() => {
    if (framed.current || !sized) return
    framed.current = true
    const { elements, viewport: v } = board.get()
    if (elements.length) board.fit()
    else board.setCamera({ x: -v.w / 2, y: -v.h / 2, z: 1 })
  }, [board, sized])

  useEffect(() => {
    if (!active) return
    const busy = () => !!board.get().expanded || !!gesture.current
    let clicked: Element | null = null
    const press = (e: PointerEvent) => { clicked = (e.target as Element).closest('button, [role=tab]') }
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Tab') clicked = null
      if (isReserved(e, clicked) || board.get().expanded) return
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase()
      const run = (fn: () => void) => { e.preventDefault(); fn() }
      if (gesture.current) {
        if (e.key === 'Escape' || (mod && k === 'z')) return run(cancel)
        if (['Shift', 'Alt', 'Meta', 'Control'].includes(e.key)) return run(() => replay(e))
        // Other commands would change the board under the pointer.
        if (!mod) e.preventDefault()
        return
      }
      if (isMenuKey(e)) return run(openMenuByKey)
      if (e.code === 'Space') return run(() => setSpace(true))
      if (mod) {
        if (k === 'z') return run(e.shiftKey ? board.redo : board.undo)
        if (k === 'y') return run(board.redo)
        if (k === 'd') return run(() => board.duplicate())
        if (k === 'c' && e.shiftKey) return run(() => void copyForAi(board))
        if (k === 'g') return run(e.shiftKey ? board.ungroup : board.group)
        // By key, because Option types another character on a Mac.
        if (e.altKey && e.code === 'KeyK') return run(() => board.createComponent())
        if (e.altKey && e.code === 'KeyB') return run(() => board.detach())
        if (k === 'a') return run(() => board.selectAll())
        if (k === '0') return run(() => board.zoomAt(1))
        if (k === '=' || k === '+') return run(() => board.zoomAt(board.get().camera.z * 1.25))
        if (k === '-') return run(() => board.zoomAt(board.get().camera.z / 1.25))
        if (e.code === 'BracketRight') return run(() => board.order(e.altKey ? 'front' : 'forward'))
        if (e.code === 'BracketLeft') return run(() => board.order(e.altKey ? 'back' : 'backward'))
        return
      }
      const { pen, editing } = board.get()
      if (pen) {
        if (e.key === 'Enter' || e.key === 'Escape') return run(() => endPen())
        if (e.key === 'Backspace' || e.key === 'Delete') return run(board.undo)
        if (['Shift', 'Alt'].includes(e.key)) return replay(e)
      }
      const by = e.shiftKey ? 10 : 1
      const arrow = ({ ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] } as Record<string, [number, number]>)[e.key]
      if (editing?.mode === 'points') {
        const { id, point } = editing
        if (e.key === 'Enter') return run(() => board.set({ editing: null }))
        // Without a chosen point these keys do nothing, rather than something to the whole path.
        if (e.key === 'Delete' || e.key === 'Backspace') return run(() => { if (point !== undefined) removeAt(board, id, point) })
        if (arrow) return run(() => { if (point !== undefined) nudgeAt(board, id, point, ...arrow) })
      }
      if (e.code === 'Digit1' && e.shiftKey) return run(() => board.fit())
      if (e.code === 'Digit2' && e.shiftKey) return run(() => board.get().selection.length && board.fit(board.get().selection))
      if (e.key === 'Escape') return run(() => board.set({ tool: 'select', selection: board.get().editing ? board.get().selection : [], editing: null }))
      if (e.key === 'Delete' || e.key === 'Backspace') return run(board.remove)
      if (e.key === 'Enter') {
        const [one, more] = board.selected(), next = e.shiftKey ? outside(board.get()) : inside(board.get())
        if (next) run(() => board.select(next))
        else if (one && !more && !e.shiftKey) run(() => startEditing(one))
        return
      }
      const shaped = shapeKey(board, e)
      if (shaped) return run(shaped)
      const turned = e.shiftKey && !e.altKey && ({ h: () => board.flip('x'), v: () => board.flip('y'), r: board.turn } as Record<string, () => void>)[k]
      if (turned) return run(turned)
      if (e.shiftKey && e.code === 'KeyA') return run(() => (e.altKey ? board.setLayout(board.editable(), null) : board.autoLayout()))
      if (arrow) return run(() => board.nudge(...arrow))
      if (!e.altKey && !e.shiftKey && KEYS[k]) run(() => board.set({ tool: KEYS[k], editing: null }))
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpace(false)
      else replay(e)
    }
    const blur = () => { setSpace(false); pinch.current = null }
    const copies = (e: Event) => !isTyping(e.target) && !busy() && document.getSelection()?.isCollapsed !== false && board.get().selection.length > 0
    const pastes = (e: Event) => !isTyping(e.target) && !busy()
    const copy = (e: ClipboardEvent) => {
      const text = copies(e) && e.clipboardData ? board.copyText() : null
      if (!text) return
      e.preventDefault()
      e.clipboardData!.setData('text/plain', text)
      lastCopy = text
      if (command.current) command.current.done = true
      if (e.type === 'cut') board.remove()
    }
    const paste = (e: ClipboardEvent) => {
      const data = e.clipboardData
      if (!pastes(e) || !data) return
      e.preventDefault()
      if (command.current) command.current.done = true
      const at = command.current?.at ?? (pointer.current ? toWorld(pointer.current) : viewCenter())
      // Some engines list a pasted image only under `items`.
      const files = data.files.length ? [...data.files] : [...data.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f) => f !== null)
      if (files.length) return void addFiles(board, files, at)
      const text = data.getData('text/plain').replace(/\r\n?/g, '\n').trimEnd()
      if (!text) return
      if (!board.pasteText(text, at) && !pasteSvg(board, text, at)) {
        const w = Math.min(600, Math.ceil(measureText(text, { fontSize: 18 })) + 2)
        board.add([{ id: uid(), type: 'text', text, fontSize: 18, color: '#1f2430', align: 'left', x: at.x, y: at.y, w, h: textHeight(text, w, { fontSize: 18 }), rotation: 0, opacity: 1 }])
      }
      board.set({ tool: 'select' })
    }
    // WebKit disables Copy, Cut and Paste outside text fields unless these events are claimed.
    const claimCopy = (e: Event) => { if (copies(e)) e.preventDefault() }
    const claimPaste = (e: Event) => { if (pastes(e)) e.preventDefault() }
    const docEvents: [string, (e: never) => void][] = [['copy', copy], ['cut', copy], ['paste', paste], ['beforecopy', claimCopy], ['beforecut', claimCopy], ['beforepaste', claimPaste]]
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    docEvents.forEach(([n, fn]) => document.addEventListener(n, fn as EventListener))
    return () => {
      // Another tab is taking over, so nothing here may stay half done.
      cancel()
      blur()
      setMenu(null)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      docEvents.forEach(([n, fn]) => document.removeEventListener(n, fn as EventListener))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, board])

  const layer = useMemo(() => {
    const k = kept.current, nodes: typeof k.nodes = new Map(), masks = masksOf(elements, groups)
    // Stable DOM order: stacking uses z-index, because moving an iframe in the DOM reloads it.
    if (elements.length !== k.elements.length || elements.some((e, i) => e.id !== k.elements[i].id))
      k.order = elements.map((_, i) => i).sort((a, b) => (elements[a].id < elements[b].id ? -1 : 1))
    k.elements = elements
    const far = pictures.view(elements, groups, look, area, (id) => k.nodes.has(id), editing?.id)
    // Documents stay mounted so embedded pages keep their state.
    const shown = k.order.filter((i) => { const e = elements[i]; return !(e.hidden || far?.hides(i) || masks.ids.has(e.id) || !(e.type === 'doc' || editing?.id === e.id || intersects(bounds(e), area))) })
    // When everything there is moves together, the scene is moved instead: drawing thousands of elements again takes many times longer.
    const known = shown.length > MANY ? shown.filter((i) => k.nodes.has(elements[i].id)) : [], [first] = known
    const by = known.length > MANY ? shiftOf(k.nodes.get(elements[first].id)!.e, elements[first]) : null
    const together = !!by && !!(by.x || by.y) && known.every((i) => movedBy(k.nodes.get(elements[i].id)!.e, elements[i], by))
    if (together) k.shift = { x: k.shift.x + by.x, y: k.shift.y + by.y }
    // It goes back when most of them are drawn again anyway, or only few are there.
    const anew = !together && !!(k.shift.x || k.shift.y) && (known.length <= MANY || known.filter((i) => k.nodes.get(elements[i].id)!.e !== elements[i]).length > known.length / 2)
    if (anew) k.shift = { x: 0, y: 0 }
    for (const i of shown) {
      const e = elements[i], z = i + 1, own = editing?.id === e.id ? editing : null, old = k.nodes.get(e.id), clip = masks.clip(e)
      const same = !anew && old && (together || old.e === e) && old.z === z && old.editing === own && old.clip === clip
      nodes.set(e.id, same ? (together ? { ...old, e } : old) : { e, z, editing: own, clip, node: <ElementView key={e.id} e={e} z={z} shift={k.shift} board={board} editing={own} clip={clip} behind={clip && backdropBlur(e) ? masks.backdrop(e) : undefined} /> })
    }
    k.nodes = nodes
    return [...nodes.values()].map((n) => n.node).concat((far?.pictures ?? []).filter((p) => intersects(p.box, area)).map(({ id, img, box: b, z }) =>
      <FramePicture key={`picture-${id}`} img={img} x={b.x - k.shift.x} y={b.y - k.shift.y} w={b.w} h={b.h} z={z} />))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elements, groups, area, board, editing, pictures, look, made])
  useLayoutEffect(() => placeWorld(board.get().camera), [layer, board])

  const expanded = expandedId ? (elements.find((e) => e.id === expandedId) as DocEl | undefined) : undefined
  const cursor = panning ? 'grabbing' : space || tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair'

  return (
    <div className="canvas-layout">
      <LayersPanel board={board} paused={!!dragging} onMenu={openMenu} />
      <Edge of="layers" />
      <div
        ref={root} className={`canvas ${space || tool !== 'select' ? 'tooling' : ''} ${dragging ? 'dragging' : ''} ${dragging === 'move' ? 'moving' : ''} ${readOnly ? 'viewing' : ''}`} data-testid="canvas" style={{ cursor, backgroundColor: background }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onLostPointerCapture} onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
        // The middle button pans; it must not start autoscroll or paste.
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }}
        onPointerLeave={() => {
          pointer.current = null
          pointAt(board, null)
          const { pen } = board.get()
          if (tool === 'pen' && !gesture.current) board.set({ guides: [], pen: pen && { points: pen.points } })
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void dropFiles(board, [...e.dataTransfer.files], e) }}
      >
        <canvas ref={dots} className="dots" aria-hidden />
        <div className="scene"><div ref={world} className="world">{layer}</div></div>
        <Overlay board={board} near={near} />
        <Peers board={board} />
        {!readOnly && <ToolPanel board={board} />}
        <ZoomPanel board={board} />
        {!readOnly && <VariableEditor board={board} />}
      </div>
      <Edge of="properties" />
      {/* Shows how something is made, also to those who cannot change it. */}
      {readOnly ? <fieldset className="looking" disabled><InspectorPanel board={board} /></fieldset> : <InspectorPanel board={board} />}
      {menu && <ContextMenu key={`${menu.x},${menu.y}`} board={board} spot={menu} clipboard={clipboard} onClose={closeMenu} />}
      {expanded && (
        <div className="modal" role="dialog" aria-label={expanded.title} onKeyDown={(e) => { if (e.key === 'Escape') board.set({ expanded: null }) }}>
          <div className="modal-body">
            <DocumentEditor id={`expanded-${expanded.id.toLowerCase().replace(/[^a-z0-9-]/g, '')}`} kind={expanded.kind} text={expanded.content} readOnly={readOnly} onChange={(content, was) => board.patch([expanded.id], (x) => ({ ...x, content: merged(was, (x as DocEl).content, content) }) as El, `doc-${expanded.id}`)}>
              <strong className="grow">{expanded.title}</strong>
              <button className="primary" onClick={() => board.set({ expanded: null })}>Done</button>
            </DocumentEditor>
          </div>
        </div>
      )}
    </div>
  )
})
