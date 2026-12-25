import { getStroke } from 'perfect-freehand'
import { combine } from './boolean'
import { flatten, pathLength, pathSegs, segsPath, type Seg } from './curves'
import { arrowHeads, boxFromPoints, center, corners, inkReach, lineSegs, outline, outlines, pathOutlines, resizeTo, rotate } from './geometry'
import { weightOf, type Cap, type Dash, type DrawEl, type El, type FrameEl, type Gradient, type ImageEl, type Join, type LineEl, type PathEl, type PathPt, type Pt, type Shadow, type Sides, type Stroke, type ShapeEl, type TextEl, type TextStyle } from './model'
import { boxSegs, cornerRadii, isCurved, lidSegs, outlineSegs, roundSegs, shapePoints, textArea } from './outline'
import { cutSpans, pieces, type SpanLook } from './text'

export { shapePoints }

/** Only fonts that come with a system: any other name could be added by the person, and would then change all text. */
export const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif`
/** The CSS list for a chosen family. What it lacks, or all of it where it is not installed, falls back to the usual font. */
export const fontStack = (font?: string) => (font ? `'${font}', ${FONT}` : FONT)
export const LINE_HEIGHT = 1.35
export const TEXT_PAD = 12
/** Text boxes stop growing sideways here and wrap instead. */
const TEXT_MAX = 600

// Control characters are illegal in XML even when escaped, and one is enough to make an SVG file unreadable.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g
export const esc = (v: unknown) =>
  String(v).replace(ILLEGAL, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const n = (v: number) => String(Math.round(v * 100) / 100)
/** For strokes and dashes, where rounding shows when zoomed in or adds up along a line. */
const fine = (v: number) => String(Math.round(v * 1e4) / 1e4)

/** One look for the editor and the layout probe, so text never moves when editing starts or ends. */
export type Face = Pick<TextStyle, 'fontSize' | 'weight' | 'lineHeight' | 'letterSpacing' | 'font' | 'spans' | 'maxLines'> & { align?: TextStyle['align'] }
/** Changes that make text take up different room. */
export const REFLOWS = ['fontSize', 'weight', 'lineHeight', 'letterSpacing', 'font', 'spans', 'maxLines'] as const
const spacingOf = (e: Face) => (e.letterSpacing ?? 0) * e.fontSize
export const textCss = (e: Face) => ({
  font: `${weightOf(e)} ${e.fontSize}px/${e.lineHeight ?? LINE_HEIGHT} ${fontStack(e.font)}`, textAlign: e.align ?? 'left', letterSpacing: `${spacingOf(e)}px`,
  whiteSpace: 'pre-wrap', overflowWrap: 'break-word', hyphens: 'none', WebkitHyphens: 'none', tabSize: 8,
  // Keeps glyph widths identical at every zoom level.
  textRendering: 'geometricPrecision',
  // The exporters do not thicken a font that has no bold, so the screen does not either.
  fontSynthesis: e.font ? 'none' : 'weight style'
}) as const

/** Where lines under and through text are and how thick, as shares of the font size. They are drawn as boxes, so that every program shows the same. */
const LINE = 1 / 16, UNDER = 0.11, THROUGH = 0.3
/** How the editor shows a part with a look of its own. */
export const lookCss = (l: SpanLook) => ({
  ...(l.weight ? { fontWeight: String(l.weight) } : {}), ...(l.color ? { color: l.color } : {}),
  ...(l.underline || l.strike ? { textDecorationLine: [l.underline && 'underline', l.strike && 'line-through'].filter(Boolean).join(' '), textDecorationThickness: `${LINE}em`, textUnderlineOffset: `${UNDER}em`, textDecorationSkipInk: 'none' } : {})
})

/** A place in a line. `y` is the baseline. */
interface Spot { left: number; right: number; y: number; look: SpanLook }
/** A piece of a line that is placed on its own. */
interface Run extends Spot { text: string; spaced?: Spaced }
/** A text node with its place in the text. */
interface Piece { node: Text; from: number; to: number; weight: number; look: SpanLook }
/** The parts that text with letter spacing is drawn in, from the start of the run. */
interface Spaced { width: number; parts: { from: number; x: number }[] }
/** `lines` are the places that are underlined or struck through, `ends` where each line stops in the text. */
interface Layout { runs: Run[]; lines: Spot[]; ends: number[]; width: number; height: number }

const WIDE = '[\\u2600-\\u27bf\\u2e80-\\ufdff\\ufe10-\\uffff]'
const IS_WIDE = new RegExp(WIDE)
/** Tabs separate runs. Joiners and variation selectors stay with their character, so emoji sequences are never split. */
const RUNS = new RegExp(`(?:${WIDE}[\\u200d\\u20e3\\ufe0f]*)+|(?:(?!${WIDE})[^\\t])+`, 'g')

let probe: HTMLElement | null = null
const layouts = new Map<string, Layout>()

/** The probe lives in a frame of its own: in the app's document every measurement would lay out the whole board again. */
function createProbe(): HTMLElement {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
  document.body.append(frame)
  const doc = frame.contentDocument!
  doc.open()
  doc.write('<!doctype html><body style="margin:0"><div></div>')
  doc.close()
  return doc.querySelector('div')!
}

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/
/**
 * With letter spacing, WebKit leaves the kerning out of SVG text but not out of HTML text, and engines disagree on whether
 * the space after the last letter counts for the alignment. So such text is always placed by its start, and cut before every
 * letter that kerning moves. Nothing within a part is kerned then.
 */
function spacedParts(text: string, style: Face): Spaced | undefined {
  const spacing = spacingOf(style), ctx = spacing && !IS_WIDE.test(text) && !RTL.test(text) ? probe!.ownerDocument.createElement('canvas').getContext('2d') : null
  if (!ctx) return undefined
  ctx.font = `${weightOf(style)} ${style.fontSize}px ${fontStack(style.font)}`
  const widths = (kerning: 'normal' | 'none') => { ctx.fontKerning = kerning; return Array.from({ length: text.length + 1 }, (_, i) => ctx.measureText(text.slice(0, i)).width) }
  const plain = widths('none'), real = widths('normal'), parts = [{ from: 0, x: 0 }]
  let shift = 0
  for (let i = 1; i < text.length; i++) {
    const by = real[i + 1] - plain[i + 1]
    if (Math.abs(by - shift) < style.fontSize / 1000 || /[\udc00-\udfff]/.test(text[i])) continue
    shift = by
    parts.push({ from: i, x: plain[i] + by + spacing * i })
  }
  return { parts, width: real[text.length] + spacing * text.length }
}

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'height'>
/**
 * The box around characters of one line, from the boxes of their range. The WebKit of newer systems puts an empty box
 * at the end of the line before in front of the first character after a wrap, so empty ones only count when there is nothing else.
 */
export function around(boxes: Box[]): Box {
  const full = boxes.filter((b) => b.right > b.left), all = full.length ? full : boxes.slice(-1)
  if (!all.length) return { left: 0, right: 0, top: 0, height: 0 }
  const top = Math.min(...all.map((b) => b.top))
  return { left: Math.min(...all.map((b) => b.left)), right: Math.max(...all.map((b) => b.right)), top, height: Math.max(...all.map((b) => b.top + b.height)) - top }
}

function remember(key: string, layout: Layout): Layout {
  if (layouts.size >= 2000) layouts.clear()
  layouts.set(key, layout)
  return layout
}

const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
/** Lays out as much of a text as fits in a number of lines, and ends it in "…". Text that fits stays as it is. */
function layoutCut(text: string, width: number | null, face: Face, most: number): Layout {
  const style = { ...face, maxLines: undefined }, all = layoutText(text, width, style)
  if (all.ends.length <= most) return all
  const start = all.ends[most - 2] ?? 0, last = text.slice(start, all.ends[most - 1])
  // The dots take up room as well, so letters at the end of the last line go until there is enough.
  const cuts = [last.length, ...Array.from(letters.segment(last), (s) => s.index).reverse()]
  let layout = all
  for (const n of cuts) {
    const at = start + last.slice(0, n).replace(/[ \t]+$/, '').length
    layout = layoutText(`${text.slice(0, at)}…`, width, { ...style, spans: cutSpans(style.spans, at) })
    if (layout.ends.length <= most) break
  }
  return layout
}

/**
 * Lays text out with the browser's own engine, since only that breaks lines exactly like the editor
 * does (CJK, emoji, hyphens, tabs, bidi). Without a width it only breaks at newlines.
 */
function layoutText(text: string, width: number | null, style: Face): Layout {
  const key = `${width}|${REFLOWS.map((k) => (k === 'spans' ? '' : (style[k] ?? ''))).join('|')}|${style.align ?? ''}|${style.spans ? JSON.stringify(style.spans) : ''}|${text}`
  const known = layouts.get(key)
  if (known) return known
  if (style.maxLines) return remember(key, layoutCut(text, width, style, style.maxLines))
  probe ??= createProbe()
  const document = probe.ownerDocument
  Object.assign(probe.style, textCss(style),
    { tabSize: '8', width: width === null ? 'max-content' : `${width}px` }, width === null ? { whiteSpace: 'pre' } : {})
  const cut = pieces(text, style.spans), breaks = [...text.matchAll(/\r\n?|\n/g)]
  // Parts with a look of their own sit in elements of their own, as they do in the editor.
  const paragraphs = [...breaks, undefined].map((b, i) => {
    const last = breaks[i - 1], from = last ? last.index + last[0].length : 0, to = b ? b.index : text.length, block = document.createElement('div'), nodes: Piece[] = []
    if (from === to) block.append(document.createElement('br'))
    for (const p of cut) {
      const a = Math.max(p.from, from), b = Math.min(p.to, to)
      if (a >= b) continue
      const node = document.createTextNode(text.slice(a, b)), weight = p.look.weight ?? weightOf(style)
      if (style.spans) { const s = document.createElement('span'); s.style.fontWeight = String(weight); s.append(node); block.append(s) } else block.append(node)
      nodes.push({ node, from: a, to: b, weight, look: p.look })
    }
    return { from, to, block, nodes }
  })
  // Each weight can be a font with letters of another height.
  const rulers = new Map([weightOf(style), ...cut.flatMap((p) => p.look.weight ?? [])].map((w) => {
    const ruler = document.createElement('div'), foot = document.createElement('span')
    foot.style.display = 'inline-block'
    // Marks where the text ends without widening the box.
    Object.assign(ruler.style, { position: 'absolute', fontWeight: String(w) })
    ruler.append('x', foot)
    return [w, { ruler, foot }]
  }))
  probe.replaceChildren(...paragraphs.map((p) => p.block), ...[...rulers.values()].map((r) => r.ruler))

  const range = document.createRange()
  const rectOf = (node: Node, from: number, to: number) => { range.setStart(node, from); range.setEnd(node, to); return around([...range.getClientRects()]) }
  const box = probe.getBoundingClientRect()
  const ascents = new Map([...rulers].map(([w, { ruler, foot }]) => [w, foot.getBoundingClientRect().bottom - rectOf(ruler.firstChild!, 0, 1).top]))
  const runs: Run[] = [], lines: Layout['lines'] = [], ends: number[] = []
  for (const { from: start, to: stop, nodes } of paragraphs) {
    if (!text.slice(start, stop).trim()) { ends.push(stop); continue }
    const at = (i: number) => nodes.find((n) => i < n.to)!, rect = (n: Piece, from: number, to: number) => rectOf(n.node, from - n.from, to - n.from)
    /** The baseline of a character. Second halves of emoji have no box in some engines; they share the line of what precedes them. */
    const base = (i: number) => {
      let n = at(i), r = rect(n, i, i + 1)
      while (!r.height && i > start) { n = at(--i); r = rect(n, i, i + 1) }
      return r.top + ascents.get(n.weight)!
    }
    for (let from = start; from < stop;) {
      const line = base(from)
      let last = stop - 1
      if (base(last) > line + 1) {
        let lo = from
        while (lo < last) {
          const mid = (lo + last + 1) >> 1
          if (base(mid) > line + 1) last = mid - 1
          else lo = mid
        }
      }
      const inside = (a: number, b: number) => nodes.flatMap((n) => { const p = Math.max(a, n.from), q = Math.min(b, n.to); return p < q ? [{ n, from: p, to: q }] : [] })
      // WebKit rounds the ends of a range to whole pixels, except where they are those of the text node on this line. Parts of
      // a line need the exact ones to meet. A line that is all one is right as it is: both of its ends are rounded alike.
      const whole = new Map((style.spans ? inside(from, last + 1) : []).map((p) => [p.n, { ...p, r: rect(p.n, p.from, p.to) }]))
      const placed = (n: Piece, from: number, to: number) => {
        const w = whole.get(n), r = rect(n, from, to)
        return { left: (from === w?.from ? w.r : r).left - box.left, right: (to === w?.to ? w.r : r).right - box.left, y: r.top - box.top + ascents.get(n.weight)!, look: n.look }
      }
      // SVG has no tab stops, and rounds the widths of CJK and emoji glyphs differently, so each run is placed on its own.
      for (const m of text.slice(from, last + 1).matchAll(RUNS)) for (const p of inside(from + m.index, from + m.index + m[0].length)) {
        // Spaces between two parts stay with the second, since only the start of a part has an exact place.
        const all = text.slice(p.from, p.to), run = all.replace(p.from > from && p.from === p.n.from ? / +$/ : /^ +| +$/g, '')
        if (!run) continue
        const at = p.from + all.indexOf(run)
        runs.push({ text: run, ...placed(p.n, at, at + run.length), spaced: spacedParts(run, { ...style, weight: p.n.weight }) })
      }
      // Lines under and through text also run through its spaces, except for those at the end of the line.
      const end = from + text.slice(from, last + 1).trimEnd().length
      for (const p of inside(from, end)) if (p.n.look.underline || p.n.look.strike) lines.push(placed(p.n, p.from, p.to))
      from = last + 1
      ends.push(from)
    }
  }
  const layout = { runs, lines, ends, width: box.width, height: [...rulers.values()][0].ruler.getBoundingClientRect().top - box.top }
  probe.replaceChildren()
  return remember(key, layout)
}

/** The frame text is measured in. It has fonts of its own. */
export function measuringWindow(): Window & typeof globalThis {
  probe ??= createProbe()
  return probe.ownerDocument.defaultView!
}
export const forgetMeasured = (): void => layouts.clear()

/** Width of the longest line, also when it is one that is cut off. */
export const measureText = (text: string, face: Face): number => layoutText(text, null, { ...face, align: 'left', maxLines: undefined }).width

export const textHeight = (text: string, width: number, face: Face): number => Math.ceil(layoutText(text, width, { ...face, align: 'left' }).height)
/** The height of a text box always follows from its text. */
export const refit = (e: El): El => (e.type === 'text' ? { ...e, h: textHeight(e.text, e.w, e) } : e)
/** Restyles a text box so that lines that fitted keep fitting, as when dragging its corner. The top left corner stays. */
export function restyle(e: TextEl, change: Partial<TextEl>): TextEl {
  const next = { ...e, ...change }, scaled = (e.w * next.fontSize) / e.fontSize
  const w = measureText(e.text, e) <= e.w + 0.5 ? Math.max(scaled, Math.ceil(measureText(next.text, next)) + 2) : scaled
  return { ...next, ...resizeTo(e, e.rotation, 'se', { w, h: textHeight(next.text, w, next) }) }
}

type TextualEl = Extract<El, { text: string }>

/** Where an element's text sits in its local space. The editor is placed on the same box. */
export function textBox(e: TextualEl): Layout & { x: number; y: number; w: number } {
  const area = e.type === 'shape' ? textArea(e.shape, e.w, e.h) : { x: 0, y: 0, w: e.w, h: e.h }
  const pad = e.type === 'text' ? 0 : Math.min(TEXT_PAD, area.w / 4)
  const w = Math.max(1, area.w - pad * 2), layout = layoutText(e.text, w, e)
  return { ...layout, w, x: area.x + pad, y: e.type === 'text' ? 0 : e.type === 'sticky' ? pad : area.y + (area.h - layout.height) / 2 }
}

/**
 * Refits the box after the text or its style changed. Text boxes that hug their text keep doing so, resized
 * ones keep their width, and shapes and stickies grow (never below `minH`) so text stays inside.
 */
export function fitText<T extends TextualEl>(from: T, to: T, minH = to.h): T {
  let w = to.w, h: number
  if (to.type === 'text') {
    const hug = (e: TextualEl) => Math.min(TEXT_MAX, Math.ceil(measureText(e.text, e)) + 2)
    // Scaling a box by its corner scales the spare 2px as well, hence the tolerance.
    if (Math.abs(from.w - hug(from)) <= 2 + from.fontSize * 0.12) w = hug(to)
    h = textHeight(to.text, w, to)
  } else {
    // Some shapes keep only a part of their height free for text.
    const share = to.type === 'shape' && to.h ? textArea(to.shape, to.w, to.h).h / to.h : 1
    h = Math.max(minH, Math.ceil((Math.ceil(textBox(to).height) + TEXT_PAD * 2) / share))
  }
  if (w === to.w && h === to.h) return to
  // Grow away from the aligned edge. A rotated box turns around its centre, which moves as it grows.
  const k = to.align === 'left' ? 0 : to.align === 'right' ? 1 : 0.5
  const c = { x: to.x + to.w / 2, y: to.y + to.h / 2 }
  const pin = rotate({ x: to.x + to.w * k, y: to.y }, c, to.rotation)
  const d = rotate({ x: w * (0.5 - k), y: h / 2 }, { x: 0, y: 0 }, to.rotation)
  return { ...to, x: pin.x + d.x - w / 2, y: pin.y + d.y - h / 2, w, h }
}

/** `apart` draws text with letter spacing in parts. That only fits the font it was measured with. */
function textSvg(e: TextualEl, apart: boolean): string {
  if (!e.text.trim()) return ''
  const box = textBox(e), spacing = spacingOf(e)
  const anchor = { left: 'start', center: 'middle', right: 'end' }[e.align]
  const spans = box.runs.map((r) => {
    const look = `${r.look.weight ? ` font-weight="${esc(r.look.weight)}"` : ''}${r.look.color ? ` fill="${esc(r.look.color)}"` : ''}`
    if (apart && r.spaced) {
      const { parts, width } = r.spaced, start = box.x + (e.align === 'left' ? r.left : e.align === 'right' ? r.right - width : (r.left + r.right - width) / 2)
      return parts.map((p, i) => `<tspan x="${n(start + p.x)}" y="${n(box.y + r.y)}" text-anchor="start"${look}>${esc(r.text.slice(p.from, parts[i + 1]?.from))}</tspan>`).join('')
    }
    // The WebKit of newer systems orders right-to-left words across all lines, which moves them to other lines, and is off by a few pixels when they are placed by their end.
    const rtl = RTL.test(r.text), own = apart && (spacing !== 0 || !!e.spans || rtl), x = e.align === 'left' || own ? r.left : e.align === 'right' ? r.right : (r.left + r.right) / 2
    const length = IS_WIDE.test(r.text) ? ` textLength="${n(r.right - r.left - spacing)}"` : ''
    return `<tspan x="${n(box.x + x)}" y="${n(box.y + r.y)}"${length}${rtl ? ' unicode-bidi="isolate"' : ''}${own ? ' text-anchor="start"' : ''}${look}>${esc(r.text)}</tspan>`
  }).join('')
  return `<text font-family="${esc(fontStack(e.font))}" font-size="${esc(e.fontSize)}" font-weight="${esc(weightOf(e))}"${spacing ? ` letter-spacing="${fine(spacing)}"` : ''} fill="${esc(e.color)}" text-anchor="${anchor}" text-rendering="geometricPrecision"${e.font ? ' style="font-synthesis:none"' : ''} xml:space="preserve">${spans}</text>` + box.lines.flatMap((l) => {
    const bar = (y: number) => `<rect x="${n(box.x + l.left)}" y="${n(box.y + l.y + y * e.fontSize)}" width="${n(l.right - l.left)}" height="${n(LINE * e.fontSize)}" fill="${esc(l.look.color ?? e.color)}"/>`
    return [...(l.look.underline ? [bar(UNDER)] : []), ...(l.look.strike ? [bar(-THROUGH - LINE / 2)] : [])]
  }).join('')
}

/** Dashes are stretched slightly to fit the length: lines start and end on one, closed outlines show no seam. */
function dashAttr(dash: Dash, w: number, length: number, closed = false, cap?: Cap): string {
  if (dash === 'solid' || !w || !length) return ''
  // Dots are ends without a line between them. Flat ends would leave nothing of them, so those are drawn as short dashes.
  const flat = dash === 'dotted' && cap === 'butt', on = dash === 'dashed' ? w * 4 : flat ? w : 0.01, period = on + w * (dash === 'dashed' ? 3 : flat ? 1.2 : 2.2)
  const count = Math.max(1, Math.round((closed ? length : length - on) / period))
  const k = length / (count * period + (closed ? 0 : on))
  return ` stroke-dasharray="${fine(on * k)} ${fine((period - on) * k)}"${dash === 'dotted' || cap ? ` stroke-linecap="${esc(cap ?? 'round')}"` : ''}`
}

function outlineLength(e: ShapeEl, radius: number): number {
  if (e.shape === 'rect' && !e.radii) return 2 * (e.w + e.h) - (8 - 2 * Math.PI) * radius
  if (e.shape === 'ellipse') {
    // Ramanujan's approximation.
    const a = e.w / 2, b = e.h / 2
    return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))
  }
  return pathLength(outline(e))
}

/** Runs through the box the way CSS does it, so an angle looks the same in a wide box as in a square one. */
function gradientSvg(g: Gradient | undefined, w: number, h: number, id: string): string {
  if (!g) return ''
  const stops = g.stops.map((s) => `<stop offset="${fine(s.at)}" stop-color="${esc(s.color)}"/>`).join('')
  if (g.type === 'radial') return `<radialGradient id="${id}">${stops}</radialGradient>`
  const t = (g.angle * Math.PI) / 180, x = Math.sin(t), y = -Math.cos(t), half = (Math.abs(w * x) + Math.abs(h * y)) / 2
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${fine(w / 2 - x * half)}" y1="${fine(h / 2 - y * half)}" x2="${fine(w / 2 + x * half)}" y2="${fine(h / 2 + y * half)}">${stops}</linearGradient>`
}

/** The ends and corners set for a path, which all of its strokes have. */
const endsOf = (e: El): [Cap?, Join?] => (e.type === 'path' ? [e.cap, e.join] : [])
/** Paints a closed outline. `body` draws it with the attributes it gets, `d` is the same outline as path data. */
function painted(e: ShapeEl | PathEl | FrameEl, key: string, length: () => number, body: (attrs: string) => string, d: () => string): string {
  const defs = gradientSvg(e.gradient, e.w, e.h, `${key}-fill`), fill = e.gradient ? `url(#${key}-fill)` : esc(e.fill), sides = 'strokeWidths' in e ? e.strokeWidths : undefined
  if (sides || e.strokes) {
    const own: Stroke = { color: e.stroke, width: e.strokeWidth, dash: e.dash, align: e.strokeAlign }
    return `${defs}${body(`fill="${fill}" stroke="none"`)}${(e.strokes ?? []).map((s, i) => band(e, s, `${key}-s${i}`, length, body, d)).reverse().join('')}${sides ? sidesSvg(e as ShapeEl | FrameEl, sides) : band(e, own, `${key}-edge`, length, body, d)}`
  }
  const [cap, join = 'round'] = endsOf(e), dash = dashAttr(e.dash, e.strokeWidth, e.dash === 'solid' ? 0 : length(), true, cap)
  const stroke = (width: number) => `stroke="${esc(width ? e.stroke : 'none')}" stroke-width="${esc(width)}" stroke-linejoin="${esc(join)}"${dash}`
  if (!e.strokeAlign || !e.strokeWidth) return `${defs}${body(`fill="${fill}" ${stroke(e.strokeWidth)}`)}`
  // Twice as wide, with the half on the other side cut off.
  const id = `${key}-edge`, wide = stroke(e.strokeWidth * 2), m = e.strokeWidth * 2 + 1
  if (e.strokeAlign === 'inside') return `${defs}<clipPath id="${id}">${body('')}</clipPath><g clip-path="url(#${id})">${body(`fill="${fill}" ${wide}`)}</g>`
  return `${defs}<clipPath id="${id}"><path clip-rule="evenodd" d="M${n(-m)} ${n(-m)}H${n(e.w + m)}V${n(e.h + m)}H${n(-m)}Z${d()}"/></clipPath>` +
    `${body(`fill="${fill}" stroke="none"`)}<g clip-path="url(#${id})">${body(`fill="none" ${wide}`)}</g>`
}

/** One stroke of several, by itself. */
function band(e: El, s: Stroke, id: string, length: () => number, body: (attrs: string) => string, d: () => string): string {
  if (!s.width) return ''
  const [cap, join = 'round'] = endsOf(e), line = (width: number) => body(`fill="none" stroke="${esc(s.color)}" stroke-width="${esc(width)}" stroke-linejoin="${esc(join)}"${dashAttr(s.dash, s.width, s.dash === 'solid' ? 0 : length(), true, cap)}`)
  if (!s.align) return line(s.width)
  const m = s.width * 2 + 1
  const kept = s.align === 'inside' ? body('') : `<path clip-rule="evenodd" d="M${n(-m)} ${n(-m)}H${n(e.w + m)}V${n(e.h + m)}H${n(-m)}Z${d()}"/>`
  return `<clipPath id="${id}">${kept}</clipPath><g clip-path="url(#${id})">${line(s.width * 2)}</g>`
}
/** A box as path data, with the two radii of each corner from the top left one clockwise. */
function roundBox(x0: number, y0: number, x1: number, y1: number, [tl, tr, br, bl]: [number, number][]): string {
  const arc = ([rx, ry]: [number, number], x: number, y: number) => (rx ? `A${fine(rx)} ${fine(ry)} 0 0 1 ${fine(x)} ${fine(y)}` : '')
  return `M${fine(x0 + tl[0])} ${fine(y0)}H${fine(x1 - tr[0])}${arc(tr, x1, y0 + tr[1])}V${fine(y1 - br[1])}${arc(br, x1 - br[0], y1)}H${fine(x0 + bl[0])}${arc(bl, x0, y1 - bl[1])}V${fine(y0 + tl[1])}${arc(tl, x0 + tl[0], y0)}Z`
}
/** A stroke with another width on each side, as CSS draws borders: what is between an outer and an inner box. */
function sidesSvg(e: ShapeEl | FrameEl, widths: Sides): string {
  const out = widths.map((w) => (e.strokeAlign === 'outside' ? w : e.strokeAlign ? 0 : w / 2)), into = widths.map((w, i) => w - out[i]), radii = cornerRadii(e)
  if (!widths.some((w) => w)) return ''
  if (e.dash !== 'solid') {
    // A dashed line down the middle of each side.
    const mid = widths.map((_, i) => (into[i] - out[i]) / 2), ends = [[0, mid[0], e.w, mid[0]], [e.w - mid[1], 0, e.w - mid[1], e.h], [0, e.h - mid[2], e.w, e.h - mid[2]], [mid[3], 0, mid[3], e.h]]
    return widths.map((w, i) => { const [a, b, c, d] = ends[i]; return w ? `<line x1="${n(a)}" y1="${n(b)}" x2="${n(c)}" y2="${n(d)}" stroke="${esc(e.stroke)}" stroke-width="${n(w)}"${dashAttr(e.dash, w, i % 2 ? e.h : e.w)}/>` : '' }).join('')
  }
  const box = (by: number[], grow: number) => {
    let [t, r, b, l] = by.map((v) => v * grow)
    // Strokes that meet in the middle leave no hole.
    const kx = Math.min(1, e.w / Math.max(-l - r, 1e-9)), ky = Math.min(1, e.h / Math.max(-t - b, 1e-9))
    if (l + r < 0) { l *= kx; r *= kx }
    if (t + b < 0) { t *= ky; b *= ky }
    const x0 = -l, y0 = -t, x1 = e.w + r, y1 = e.h + b
    const round = (i: number, x: number, y: number): [number, number] => (radii[i] > 0 && radii[i] + x > 0 && radii[i] + y > 0 ? [radii[i] + x, radii[i] + y] : [0, 0])
    return roundBox(x0, y0, x1, y1, [round(0, l, t), round(1, r, t), round(2, r, b), round(3, l, b)])
  }
  return `<path fill-rule="evenodd" d="${box(out, 1)}${box(into, -1)}" fill="${esc(e.stroke)}"/>`
}

function shapeSvg(e: ShapeEl, key: string): string {
  const [radius] = cornerRadii(e), d = () => segsPath(outlineSegs(e.shape, e.w, e.h, e.radius, e.radii), true, fine)
  const paint = (body: (attrs: string) => string) => painted(e, key, () => outlineLength(e, radius), body, d)
  if (e.shape === 'rect' && !e.radii) return paint((a) => `<rect width="${n(e.w)}" height="${n(e.h)}" rx="${n(radius)}" ${a}/>`)
  if (e.shape === 'ellipse') return paint((a) => `<ellipse cx="${n(e.w / 2)}" cy="${n(e.h / 2)}" rx="${n(e.w / 2)}" ry="${n(e.h / 2)}" ${a}/>`)
  if (e.shape === 'rect' || isCurved(e.shape) || e.radius > 0) {
    const rim = e.shape === 'cylinder' ? `<path d="${segsPath(lidSegs(e.w, e.h), false, fine)}" fill="none" stroke="${esc(e.strokeWidth ? e.stroke : 'none')}" stroke-width="${esc(e.strokeWidth)}" stroke-linejoin="round"${dashAttr(e.dash, e.strokeWidth, outlineLength(e, radius), true)}/>` : ''
    return paint((a) => `<path d="${d()}" ${a}/>`) + rim
  }
  return paint((a) => `<polygon points="${shapePoints(e.shape, e.w, e.h).map((p) => `${n(p.x)},${n(p.y)}`).join(' ')}" ${a}/>`)
}

const strokeCache = new WeakMap<DrawEl['points'], { key: string; path: string }>()
function drawPath(e: DrawEl): string {
  const key = `${e.w}|${e.h}|${e.strokeWidth}`
  const hit = strokeCache.get(e.points)
  if (hit?.key === key) return hit.path
  const r = e.strokeWidth / 2
  let path = ''
  if (e.points.length < 2 || Math.max(e.w, e.h) <= r / 2) {
    // A tap leaves a round dot centred where it landed.
    path = `M${fine(e.w / 2 - r)} ${fine(e.h / 2)}a${fine(r)} ${fine(r)} 0 1 0 ${fine(r * 2)} 0a${fine(r)} ${fine(r)} 0 1 0 ${fine(-r * 2)} 0Z`
  } else {
    // Only pens report pressure. Guessing it from speed would change the line weight whenever the drawing is resized.
    const pen = e.points.some((p) => p[2] !== 0.5)
    const pts = getStroke(e.points.map(([x, y, p]) => [x * e.w, y * e.h, p]), { size: e.strokeWidth, thinning: pen ? 0.7 : 0, smoothing: 0.5, streamline: 0.4, simulatePressure: false, last: true })
    if (pts.length) {
      path = `M${fine(pts[0][0])} ${fine(pts[0][1])}Q`
      pts.forEach(([x0, y0], i) => {
        const [x1, y1] = pts[(i + 1) % pts.length]
        path += `${fine(x0)} ${fine(y0)} ${fine((x0 + x1) / 2)} ${fine((y0 + y1) / 2)} `
      })
      path += 'Z'
    }
  }
  strokeCache.set(e.points, { key, path })
  return path
}

function lineSvg(e: LineEl): string {
  const at = (p: Pt): Pt => ({ x: p.x - e.x, y: p.y - e.y }), stroke = `stroke="${esc(e.stroke)}" stroke-width="${esc(e.strokeWidth)}"`
  const segs = lineSegs(e).map((s): Seg => ({ a: at(s.a), b: at(s.b), ...(s.c1 && s.c2 ? { c1: at(s.c1), c2: at(s.c2) } : {}) })), [one] = segs
  const { cap = 'round', join = 'round' } = e, style = `${stroke} ${e.dash === 'solid' ? `stroke-linecap="${esc(cap)}"` : dashAttr(e.dash, e.strokeWidth, pathLength(flatten(segs)), false, e.cap)}`
  const line = segs.length === 1 && !one.c1 ? `<line x1="${n(one.a.x)}" y1="${n(one.a.y)}" x2="${n(one.b.x)}" y2="${n(one.b.y)}" ${style}/>` : `<path d="${segsPath(segs, false, fine)}" fill="none" stroke-linejoin="${esc(join)}" ${style}/>`
  return line + arrowHeads(e).map((head) => `<polyline points="${head.map(at).map((p) => `${n(p.x)},${n(p.y)}`).join(' ')}" fill="none" ${stroke} stroke-linecap="${esc(cap)}" stroke-linejoin="${esc(join)}"/>`).join('')
}

/** What a path looks like from its points in any space. An open one is never filled, whatever colour it keeps for when it is closed. */
export const pathSvg = (pts: PathPt[], e: PathLook): string => ringsSvg([roundSegs(pathSegs(pts, e.closed), e.closed, e.radius)], e)
type PathLook = Pick<PathEl, 'closed' | 'fill' | 'stroke' | 'strokeWidth' | 'dash' | 'radius' | 'cap' | 'join'>
function ringsSvg(rings: Seg[][], e: PathLook): string {
  // Dashes start over on every outline, so each needs its own to end where it began.
  if (e.dash !== 'solid' && e.strokeWidth && rings.length > 1) return (e.closed && e.fill !== 'none' ? ringsSvg(rings, { ...e, strokeWidth: 0 }) : '') + rings.map((r) => ringsSvg([r], { ...e, fill: 'none' })).join('')
  const dash = dashAttr(e.dash, e.strokeWidth, e.dash === 'solid' ? 0 : pathLength(flatten(rings[0])), e.closed, e.cap)
  return `<path d="${ringsPath(rings, e.closed)}" fill="${esc(e.closed ? e.fill : 'none')}" stroke="${esc(e.strokeWidth ? e.stroke : 'none')}" stroke-width="${esc(e.strokeWidth)}" stroke-linejoin="${esc(e.join ?? 'round')}"${dash.includes('linecap') ? '' : ` stroke-linecap="${esc(e.dash === 'solid' ? (e.cap ?? 'round') : 'butt')}"`}${dash}/>`
}
const ringsPath = (rings: Seg[][], closed: boolean) => rings.map((r) => segsPath(r, closed, fine)).join('')

/** Wraps markup so that it is mirrored inside the element's box. */
function flipped(e: ShapeEl | ImageEl, svg: string): string {
  if (!e.flipX && !e.flipY) return svg
  return `<g transform="translate(${e.flipX ? n(e.w) : 0} ${e.flipY ? n(e.h) : 0}) scale(${e.flipX ? -1 : 1} ${e.flipY ? -1 : 1})">${svg}</g>`
}

function closedPathSvg(e: PathEl, key: string): string {
  const rings = pathOutlines(e), d = ringsPath(rings, true)
  return painted(e, key, () => pathLength(flatten(rings[0])), (a) => `<path d="${d}" ${a}/>`, () => (rings.length > 1 && (e.strokeAlign === 'outside' || e.strokes) ? ringsPath(merged(rings), true) : d))
}
/** Outlines that lie over each other as one, because the stroke outside them is cut out by counting crossings. */
const merged = (rings: Seg[][]) => { try { return combine('union', [rings]) } catch { return rings } }

/** The outline of anything as path data in its own box: what is behind it shows blurred only there. */
export function outlinePath(e: El): string {
  const all = e.type === 'shape' || e.type === 'path' ? outlines(e) : [flatten(boxSegs(e.w, e.h, e.type === 'frame' || e.type === 'image' ? cornerRadii(e) : [0, 0, 0, 0]))]
  return all.map((pts) => `M${pts.map((p) => `${n(p.x)} ${n(p.y)}`).join('L')}Z`).join('')
}
export const backdropBlur = (e: El): number => Math.max(0, ...(e.effects ?? []).map((f) => (f.type === 'background-blur' ? f.blur : 0)))

/** How far effects paint past the element. */
export const effectReach = (e: El): number => {
  let far = 0, soft = 0
  for (const f of e.effects ?? []) {
    if (f.type === 'layer-blur') soft = Math.max(soft, f.blur * 1.5)
    else if (f.type === 'drop-shadow' || f.type === 'inner-shadow') far = Math.max(far, f.blur * 1.5 + Math.max(0, f.spread) + Math.max(Math.abs(f.x), Math.abs(f.y)))
  }
  return far + soft
}

const translucent = (color: string) => /^#([0-9a-f]{4}|[0-9a-f]{8})$|^(rgb|hsl)a?\(.*[,/]/i.test(color) && !/^(rgb|hsl)\([^,]*,[^,]*,[^,]*\)$/i.test(color)
/** Whether something under the fill would show through it. */
const seeThrough = (e: El): boolean => 'fill' in e && !('gradient' in e && e.gradient) && translucent(e.fill)
/** Whether a colour is sure to hide what is under it. */
const solid = (color: string) => /^(#|(rgb|hsl)a?\(|[a-z]+$)/i.test(color) && !/^(none|transparent|currentcolor)$/i.test(color) && !translucent(color)

/** What an element covers completely: its box with the stroke around it, and the two radii of each corner. */
interface Cover { x0: number; y0: number; x1: number; y1: number; round: [number, number][] }
/** A faint or dashed line around an element that is no wider than this makes no difference to its shadow. */
const HAIRLINE = 2
/** Null for anything that is not one solid box or ellipse. */
function coverOf(e: El): Cover | null {
  if (e.type !== 'sticky' && e.type !== 'frame' && !(e.type === 'shape' && (e.shape === 'rect' || e.shape === 'ellipse'))) return null
  if ('text' in e && e.text && textBox(e).height > e.h) return null
  let radii: number[] = [4, 4, 4, 4], reach = 0
  if (e.type === 'sticky') { if (!solid(e.fill)) return null }
  else {
    if (!(e.gradient ? e.gradient.stops.every((s) => solid(s.color)) : solid(e.fill)) || e.strokeWidths || (e.type === 'shape' && e.radii && (e.flipX || e.flipY))) return null
    for (const s of [{ color: e.stroke, width: e.strokeWidth, dash: e.dash, align: e.strokeAlign }, ...(e.strokes ?? [])]) {
      const out = s.align === 'outside' ? s.width : s.align ? 0 : s.width / 2
      if (s.dash === 'solid' && solid(s.color)) reach = Math.max(reach, out)
      else if (out > HAIRLINE) return null
    }
    radii = e.type === 'frame' ? frameRadii(e) : cornerRadii(e)
  }
  const oval = e.type === 'shape' && e.shape === 'ellipse'
  return { x0: -reach, y0: -reach, x1: e.w + reach, y1: e.h + reach, round: radii.map((r) => (oval ? [e.w / 2 + reach, e.h / 2 + reach] : [r + reach, r + reach])) }
}
/** The outline grown by a distance, or shrunk when that is negative, and moved. Its corners keep their radii, as they do with `feMorphology`. Empty when nothing is left. */
function grown({ x0, y0, x1, y1, round }: Cover, by: number, at: Pt): string {
  const w = x1 - x0 + by * 2, h = y1 - y0 + by * 2
  return w > 0 && h > 0 ? roundBox(x0 - by + at.x, y0 - by + at.y, x1 + by + at.x, y1 + by + at.y, round.map(([rx, ry]) => [Math.min(rx, w / 2), Math.min(ry, h / 2)])) : ''
}
/**
 * Shadows of something with a plain outline, drawn as shapes of their own: beneath it and above it. Filters work out the
 * spread of a shadow on the processor, for every pixel around every pixel, which takes seconds for a large one.
 */
function castSvg(e: El, cover: Cover, shadows: Shadow[], key: string): { under: string; over: string } {
  let under = '', over = ''
  shadows.forEach((f, i) => {
    // Shadows fall the same way however the element is turned.
    const at = rotate({ x: f.x, y: f.y }, { x: 0, y: 0 }, -e.rotation), id = `${key}-c${i}`, inner = f.type === 'inner-shadow', soft = f.blur * 1.5 + 1
    const far = soft + Math.abs(f.spread) + Math.max(Math.abs(at.x), Math.abs(at.y)), box = { x: cover.x0 - far, y: cover.y0 - far, w: cover.x1 - cover.x0 + far * 2, h: cover.y1 - cover.y0 + far * 2 }
    // An inner shadow is that of everything around the element, kept only inside it.
    const d = inner ? `M${fine(box.x)} ${fine(box.y)}h${fine(box.w)}v${fine(box.h)}h${fine(-box.w)}Z${grown(cover, -f.spread, at)}` : grown(cover, f.spread, at)
    if (!d) return
    const blur = f.blur ? `<filter id="${id}" filterUnits="userSpaceOnUse" x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${n(f.blur / 2)}"/></filter>` : ''
    const body = `${blur}<path d="${d}" fill="${esc(f.color)}" fill-opacity="${n(f.opacity)}"${inner ? ' fill-rule="evenodd"' : ''}${blur && ` filter="url(#${id})"`}/>`
    if (inner) over += `<clipPath id="${id}-in"><path d="${grown(cover, 0, { x: 0, y: 0 })}"/></clipPath><g clip-path="url(#${id}-in)">${body}</g>`
    else under += body
  })
  return { under, over }
}

/** Shadows and blurs around an element's markup. */
export function withEffects(e: El, svg: string, key: string): string {
  let effects = (e.effects ?? []).filter((f) => f.type !== 'background-blur')
  if (!effects.length || !svg) return svg
  const shadows = effects.filter((f): f is Shadow => f.type !== 'layer-blur' && f.type !== 'background-blur'), soft = shadows.length < effects.length
  // WebKit draws an inner shadow too light when a filter around it blurs it again.
  const cover = shadows.some((f) => f.spread) && !(soft && shadows.some((f) => f.type === 'inner-shadow')) ? coverOf(e) : null
  if (cover) {
    const { under, over } = castSvg(e, cover, shadows, key)
    svg = under + svg + over
    effects = effects.filter((f) => f.type === 'layer-blur')
  }
  const steps: string[] = [], under: string[] = [], over: string[] = []
  const flood = (f: Shadow, more: string) => `<feFlood flood-color="${esc(f.color)}" flood-opacity="${n(f.opacity)}"${more}/>`
  const spread = (by: number, from: string, to: string) => `<feMorphology in="${from}" operator="${by > 0 ? 'dilate' : 'erode'}" radius="${n(Math.abs(by))}" result="${to}"/>`
  const cut = seeThrough(e) && effects.some((f) => f.type === 'drop-shadow')
  // Its shadow must not darken a translucent element. Only for those, because the cut shows as a fine line on solid ones.
  if (cut) steps.push('<feComponentTransfer in="SourceAlpha" result="solid"><feFuncA type="linear" slope="255"/></feComponentTransfer>')
  effects.forEach((f, i) => {
    if (f.type === 'drop-shadow') {
      if (f.spread) steps.push(spread(f.spread, 'SourceAlpha', `a${i}`))
      steps.push(`<feGaussianBlur in="${f.spread ? `a${i}` : 'SourceAlpha'}" stdDeviation="${n(f.blur / 2)}"/><feOffset dx="${n(f.x)}" dy="${n(f.y)}" result="b${i}"/>${flood(f, '')}<feComposite in2="b${i}" operator="in" result="${cut ? 'c' : 's'}${i}"/>`)
      if (cut) steps.push(`<feComposite in="c${i}" in2="solid" operator="out" result="s${i}"/>`)
      under.push(`s${i}`)
    } else if (f.type === 'inner-shadow') {
      // The shadow of everything around the element, kept only inside it.
      steps.push(`${flood(f, ` result="f${i}"`)}<feComposite in="f${i}" in2="SourceAlpha" operator="out" result="o${i}"/>`)
      if (f.spread) steps.push(spread(f.spread, `o${i}`, `g${i}`))
      steps.push(`<feGaussianBlur in="${f.spread ? 'g' : 'o'}${i}" stdDeviation="${n(f.blur / 2)}"/><feOffset dx="${n(f.x)}" dy="${n(f.y)}" result="b${i}"/><feComposite in="b${i}" in2="SourceAlpha" operator="in" result="s${i}"/>`)
      over.push(`s${i}`)
    }
  })
  const blur = Math.max(0, ...effects.map((f) => (f.type === 'layer-blur' ? f.blur : 0)))
  if (steps.length) steps.push(`<feMerge result="all">${[...under, 'SourceGraphic', ...over].map((s) => `<feMergeNode in="${s}"/>`).join('')}</feMerge>`)
  if (blur) steps.push(`<feGaussianBlur in="${steps.length ? 'all' : 'SourceGraphic'}" stdDeviation="${n(blur / 2)}"/>`)
  if (!steps.length) return svg
  // Text, arrowheads and titles can stick out of the box.
  const tall = 'text' in e && e.text ? Math.max(0, textBox(e).height - e.h) : 0, room = effectReach(e) + 40 + tall + ('strokeWidth' in e ? e.strokeWidth * 6 : 0) + inkReach(e)
  // Shadows fall the same way however the element is turned, so the filter works in the directions of the board.
  const own = { x: 0, y: 0, w: e.w, h: e.h }, c = center(own), box = boxFromPoints(corners({ ...own, rotation: e.rotation })), turn = (by: number, s: string) => (e.rotation ? `<g transform="rotate(${fine(by)} ${n(c.x)} ${n(c.y)})">${s}</g>` : s)
  return `<filter id="${key}-fx" filterUnits="userSpaceOnUse" x="${n(box.x - room)}" y="${n(box.y - room)}" width="${n(box.w + room * 2)}" height="${n(box.h + room * 2)}" color-interpolation-filters="sRGB">${steps.join('')}</filter>` +
    turn(-e.rotation, `<g filter="url(#${key}-fx)">${turn(e.rotation, svg)}</g>`)
}

/** Corners that nobody rounded look a little soft, unless each side is drawn for itself. */
const frameRadii = (e: FrameEl) => cornerRadii(e.radius || e.radii || e.strokeWidths ? e : { ...e, radius: 2 })
function frameSvg(e: FrameEl, key: string): string {
  const radii = frameRadii(e), segs = boxSegs(e.w, e.h, radii), d = segsPath(segs, true, fine)
  return painted(e, key, () => pathLength(flatten(segs)), (a) => (e.radii ? `<path d="${d}" ${a}/>` : `<rect width="${n(e.w)}" height="${n(e.h)}" rx="${n(radii[0])}" ${a}/>`), () => d)
}
function imageSvg(e: ImageEl, key: string): string {
  if (!/^data:image\//i.test(e.src)) return ''
  const c = e.crop, w = c ? e.w / c.w : e.w, h = c ? e.h / c.h : e.h, at = c ? ` x="${n(-c.x * w)}" y="${n(-c.y * h)}"` : ''
  const image = flipped(e, `<image href="${esc(e.src)}"${at} width="${n(w)}" height="${n(h)}" preserveAspectRatio="${c || !e.fit ? 'none' : e.fit === 'fill' ? 'xMidYMid slice' : 'xMidYMid meet'}"/>`)
  return e.radius || e.radii || c ? `<clipPath id="${key}-box"><path d="${segsPath(boxSegs(e.w, e.h, cornerRadii(e)), true, fine)}"/></clipPath><g clip-path="url(#${key}-box)">${image}</g>` : image
}

/** SVG markup in the element's local space. The screen and every exporter use this. `key` starts the ids in it, which must differ between everything in one document. */
export function elementSvg(e: El, hideText = false, key = 'el'): string {
  return withEffects(e, plainSvg(e, hideText, key), key)
}
/** The same without effects, for measuring. Set `apart` to false when the text gets another font afterwards. */
export function plainSvg(e: El, hideText: boolean, key: string, apart = true): string {
  const text = 'text' in e && !hideText ? textSvg(e, apart) : ''
  switch (e.type) {
    case 'shape': return flipped(e, shapeSvg(e, key)) + text
    case 'sticky': return `<rect width="${n(e.w)}" height="${n(e.h)}" rx="4" fill="${esc(e.fill)}"/>` + text
    case 'text': return text
    case 'frame':
      return frameSvg(e, key) +
        (e.hideTitle ? '' : `<text x="0" y="-8" font-family="${esc(FONT)}" font-size="12" fill="#6b7280">${esc(e.name || 'Frame')}</text>`)
    case 'draw': return `<path d="${drawPath(e)}" fill="${esc(e.stroke)}"/>`
    case 'line': return lineSvg(e)
    case 'path': return e.closed && (e.gradient || e.strokeAlign || e.strokes) ? closedPathSvg(e, key) : ringsSvg(pathOutlines(e), e)
    case 'image': return imageSvg(e, key)
    case 'doc': return ''
  }
}
