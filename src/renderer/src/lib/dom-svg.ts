import { esc } from '../canvas/svg'

const n = (v: number) => String(Math.round(v * 100) / 100)

let ctx: CanvasRenderingContext2D | null = null
const context = () => (ctx ??= document.createElement('canvas').getContext('2d')!)

/** Any CSS colour as #rrggbb plus alpha, the form every SVG reader understands. */
export function plainColor(color: string): { hex: string; alpha: number } {
  const c = context()
  c.fillStyle = '#000000'
  c.fillStyle = color
  const [r, g, b, alpha = 1] = (/^rgba?\((.+)\)$/.exec(String(c.fillStyle))?.[1] ?? '').split(/[\s,/]+/).map(Number)
  if (b === undefined) return { hex: String(c.fillStyle), alpha: 1 }
  return { hex: `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`, alpha }
}
/** Empty when nothing would show. */
function paint(attr: 'fill' | 'stroke', color: string): string {
  const { hex, alpha } = plainColor(color)
  return alpha === 0 ? '' : ` ${attr}="${esc(hex)}"${alpha < 1 ? ` ${attr}-opacity="${n(alpha)}"` : ''}`
}

/** Font weight as a hundred; many SVG readers ignore anything in between. */
export const plainWeight = (weight: string) => Math.min(900, Math.max(100, Math.round(Number(weight) / 100) * 100)) || 400

function measure(cs: CSSStyleDeclaration, text = 'x') {
  const c = context()
  c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  const m = c.measureText(text)
  return { up: m.fontBoundingBoxAscent, down: m.fontBoundingBoxDescent, width: m.width }
}

function counter(type: string, i: number): string {
  const upper = type.startsWith('upper')
  let s = ''
  if (/alpha|latin/.test(type) && i > 0) for (let k = i; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(97 + ((k - 1) % 26)) + s
  else if (/roman/.test(type) && i > 0 && i < 4000) {
    let k = i
    for (const [v, r] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const)
      for (; k >= v; k -= v) s += r
  } else return String(i)
  return upper ? s.toUpperCase() : s
}

/** The number shown beside a list item, following start, reversed and value. */
function ordinal(li: Element): number {
  const list = li.parentElement, items = [...(list?.children ?? [])].filter((c) => c.tagName === 'LI')
  const ol = list instanceof HTMLOListElement ? list : null, step = ol?.reversed ? -1 : 1
  let i = ol?.reversed && !ol.hasAttribute('start') ? items.length : (ol?.start ?? 1)
  for (const item of items) {
    if (item.hasAttribute('value')) i = (item as HTMLLIElement).value
    if (item === li) break
    i += step
  }
  return i
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
// Only characters shown as pictures: © and ™ are pictographs too, but belong to the text around them.
const EMOJI = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\ufe0f|\u20e3/u
const EMOJI_FONTS = "'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji'"
/** The first fonts in the app's list that have Hebrew and Arabic, which is where a browser takes them from. */
const RTL_FONTS = "'Segoe UI', Arial"
const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' }

/** A run of characters any text engine lays out the same way on its own: `from`..`to` in the text node. */
interface Part { from: number; to: number; kind: 'plain' | 'rtl' | 'emoji' | 'mark' }
/**
 * Emoji widths differ between engines, and mixed-direction text needs the surrounding paragraph to be
 * ordered correctly, so those are split into parts that can be placed one by one.
 */
function parts(word: string, at: number, rtl: boolean): Part[] {
  if (!rtl && !EMOJI.test(word) && !RTL.test(word)) return [{ from: at, to: at + word.length, kind: 'plain' }]
  const bidi = rtl || RTL.test(word), out: Part[] = []
  for (const { segment: s, index } of graphemes.segment(word)) {
    const kind = EMOJI.test(s) ? 'emoji' : RTL.test(s) ? 'rtl' : bidi && !/[\p{L}\p{N}]/u.test(s) ? 'mark' : 'plain'
    const last = out.at(-1), from = at + index, to = from + s.length
    if (last && last.kind === kind && (kind === 'plain' || kind === 'rtl')) last.to = to
    else out.push({ from, to, kind })
  }
  return out
}

/** Fonts for text that converters cannot place on their own; empty for everything else. */
const ownFonts = (s: string) => (EMOJI.test(s) ? EMOJI_FONTS : RTL.test(s) ? RTL_FONTS : '')

/**
 * Splits emoji and mixed-direction text of a drawn element into pieces with their own positions, read from
 * the same markup laid out in `live`. Left in one line, the PDF and PNG converter draws boxes instead.
 */
export function placeText(svg: string, live: Element, family: string, chosen?: string): string {
  if (!ownFonts(svg)) return svg
  const leaves = [...live.querySelectorAll<SVGTextContentElement>('text,tspan')].filter((e) => !e.childElementCount)
  let i = 0
  return svg.replace(/<(tspan|text)\b([^>]*)>([^<]*)<\/\1>/g, (all, tag: string, attrs: string) => {
    const leaf = leaves[i++], s = leaf?.textContent ?? ''
    if (!ownFonts(s) || leaf.getNumberOfChars() !== s.length) return all
    const left = (from: number, to: number) => Math.min(...Array.from({ length: to - from }, (_, k) => leaf.getExtentOfChar(from + k).x))
    const right = (from: number, to: number) => Math.max(...Array.from({ length: to - from }, (_, k) => { const r = leaf.getExtentOfChar(from + k); return r.x + r.width }))
    // The length belongs to the whole run; on every piece it would push the characters over their neighbours.
    const sized = attrs.includes(' textLength="'), rest = tag === 'tspan' ? attrs.replace(/ (x|textLength|text-anchor)="[^"]*"/g, '') : ''
    const spans = parts(s, 0, false).filter((p) => s.slice(p.from, p.to).trim()).map(({ from, to }) => {
      let value = s.slice(from, to)
      const next = '([{<«'.includes(value), k = next ? to : from - 1
      if (MIRROR[value] && RTL.test(s) && s[k] && (next ? left(k, k + 1) < left(from, to) : left(k, k + 1) > left(from, to))) value = MIRROR[value]
      const own = ownFonts(value)
      return `<tspan x="${n(left(from, to))}"${rest}${sized ? ` textLength="${n(right(from, to) - left(from, to))}"` : ''} text-anchor="start"${own ? ` font-family="${esc(`${chosen ? `'${chosen}', ` : ''}${own}, ${family}`)}"` : ''}>${esc(value)}</tspan>`
    }).join('')
    return tag === 'tspan' ? spans : `<text${attrs}>${spans}</text>`
  })
}

interface Run { pieces: { x: number; text: string; rtl?: boolean }[]; top: number; height: number }
export interface DomSvg {
  svg: string
  /** Heights, from the top of the root, where a page can end without cutting a line, a table row or an image. */
  breaks: number[]
}

/**
 * Converts laid-out, app-styled DOM (rendered Markdown) into plain vector SVG: real <text>, boxes and
 * images. The result also feeds the PDF and PNG converters, so it only uses static SVG attributes and
 * gives every word its own position: a substituted font then cannot make lines drift or stretch.
 * `prefix` keeps clip ids unique when several documents end up in one file.
 */
export async function domToSvg(root: HTMLElement, imageData: (img: HTMLImageElement, w: number, h: number) => Promise<string>, prefix = 'md'): Promise<DomSvg> {
  const o = root.getBoundingClientRect()
  const out: string[] = []
  const solid: [number, number][] = [], frames: [number, number][] = []
  const range = document.createRange()
  let ids = 0
  const keep = (list: [number, number][], top: number, bottom: number) => { if (bottom > top) list.push([top, bottom]) }

  /** Positions are the left edge and the baseline, relative to the root. */
  const text = (pieces: Run['pieces'], y: number, cs: CSSStyleDeclaration, deco = '') => {
    const spacing = parseFloat(cs.letterSpacing)
    // Some readers do not pass decorations on to tspans, so they go on whatever holds the characters.
    const line = deco ? ` text-decoration="${esc(deco)}"` : '', one = pieces.length === 1
    // Converters replace a missing font less cleverly than browsers, so emoji and right-to-left text name theirs.
    const font = (s: string) => (ownFonts(s) ? `${ownFonts(s)}, ${cs.fontFamily}` : '')
    out.push(`<text x="${n(pieces[0].x)}" y="${n(y)}" font-family="${esc((one && font(pieces[0].text)) || cs.fontFamily)}" font-size="${n(parseFloat(cs.fontSize))}" font-weight="${plainWeight(cs.fontWeight)}"` +
      `${cs.fontStyle === 'normal' ? '' : ' font-style="italic"'}${spacing ? ` letter-spacing="${n(spacing)}"` : ''}${one ? line : ''}` +
      `${paint('fill', cs.color) || ' fill="none"'} xml:space="preserve">${one ? esc(pieces[0].text) : pieces.map((p) => `<tspan x="${n(p.x)}"${line}${font(p.text) ? ` font-family="${esc(font(p.text))}"` : ''}>${esc(p.text)}</tspan>`).join('')}</text>`)
  }
  const baseline = (top: number, height: number, cs: CSSStyleDeclaration) => {
    const { up, down } = measure(cs)
    return top - o.top + (height - up - down) / 2 + up
  }

  const textNode = (node: Text, cs: CSSStyleDeclaration, deco: string) => {
    const collapses = !/^(pre|pre-wrap|break-spaces)$/.test(cs.whiteSpace), rtl = cs.direction === 'rtl'
    let run: Run | null = null
    const rectsOf = (from: number, to: number) => {
      range.setStart(node, from)
      range.setEnd(node, to)
      return [...range.getClientRects()].filter((r) => r.width > 0)
    }
    const flush = () => {
      if (!run) return
      // Trailing spaces only show when a line is drawn through or under them.
      if (!deco) run.pieces.at(-1)!.text = run.pieces.at(-1)!.text.trimEnd()
      text(run.pieces, baseline(run.top, run.height, cs), cs, deco)
      run = null
    }
    const add = (value: string, left: number, top: number, height: number, rtl = false) => {
      if (run && Math.abs(run.top - top) >= 1) flush()
      if (!run) { run = { pieces: [], top, height }; keep(solid, top - o.top, top - o.top + height) }
      const x = left - o.left, last = run.pieces.at(-1)
      // Neighbouring right-to-left words need no help with their order, and one piece keeps their spacing.
      if (rtl && last?.rtl && x < last.x) { last.text += value; last.x = x }
      else run.pieces.push({ x, text: value, rtl })
    }
    const mirrored = ({ from, to }: Part) => {
      const c = node.data.slice(from, to), next = '([{<«'.includes(c), i = next ? to : from - 1
      if (!MIRROR[c] || i < 0 || i >= node.data.length) return c
      const own = rectsOf(from, to)[0], other = rectsOf(i, i + 1)[0]
      return own && other && (next ? other.left < own.left : other.left > own.left) ? MIRROR[c] : c
    }
    const place = (p: Part) => {
      const rects = rectsOf(p.from, p.to)
      if (!rects.length) return
      const { top, height } = rects[0]
      if (rects.every((r) => Math.abs(r.top - top) < 1))
        return add(p.kind === 'mark' ? mirrored(p) : node.data.slice(p.from, p.to), Math.min(...rects.map((r) => r.left)), top, height, p.kind === 'rtl')
      // The line breaks inside the word: collect whole characters per line, never half an emoji or accent.
      let line: { text: string; left: number; top: number; height: number } | null = null
      for (const { segment: s, index } of graphemes.segment(node.data.slice(p.from, p.to))) {
        const r = rectsOf(p.from + index, p.from + index + s.length)[0]
        if (!r) { if (line) line.text += s; continue }
        if (line && Math.abs(line.top - r.top) < 1) { line.text += s; line.left = Math.min(line.left, r.left); continue }
        if (line) add(line.text, line.left, line.top, line.height)
        line = { text: s, left: r.left, top: r.top, height: r.height }
      }
      if (line) add(line.text, line.left, line.top, line.height)
    }
    for (const m of node.data.matchAll(/[ \t\r\n\f]+|[^ \t\r\n\f]+/g)) {
      if (!/^[ \t\r\n\f]/.test(m[0])) { parts(m[0], m.index, rtl).forEach(place); continue }
      const current = run as Run | null
      const r = current || deco ? rectsOf(m.index, m.index + m[0].length).find((c) => !current || Math.abs(c.top - current.top) < 1) : undefined
      if (!r) continue
      const gap = collapses ? ' ' : m[0].replace(/[\r\n\f]/g, '').replace(/\t/g, ' ')
      if (current) current.pieces.at(-1)!.text += gap
      else add(gap, r.left, r.top, r.height)
    }
    flush()
  }

  const boxOf = (el: Element, cs: CSSStyleDeclaration) => {
    // An inline box has one piece per line; its ends are rounded only where it really starts and stops.
    const inline = cs.display.startsWith('inline'), pieces = cs.display === 'inline' ? [...el.getClientRects()] : [el.getBoundingClientRect()]
    const sides = (['Top', 'Right', 'Bottom', 'Left'] as const).map((s) => ({ w: parseFloat(cs[`border${s}Width`]) || 0, c: paint('fill', cs[`border${s}Color`]) }))
    const [t, rt, b, l] = sides
    const even = pieces.length === 1 && t.w > 0 && sides.every((s) => s.w === t.w && s.c === t.c)
    const radius = parseFloat(cs.borderTopLeftRadius) || 0
    const fill = paint('fill', cs.backgroundColor)
    pieces.forEach((r, i) => {
      const x = r.left - o.left, y = r.top - o.top, w = r.width, h = r.height
      if (!w && !h) return
      if (fill || sides.some((s) => s.w && s.c)) keep(inline ? solid : frames, y, y + h)
      if (even) {
        // Collapsed table borders are shared, so they sit on the cell edge rather than inside it.
        const inset = cs.display === 'table-cell' && cs.borderCollapse === 'collapse' ? 0 : t.w / 2
        out.push(`<rect x="${n(x + inset)}" y="${n(y + inset)}" width="${n(Math.max(0, w - 2 * inset))}" height="${n(Math.max(0, h - 2 * inset))}" rx="${n(Math.max(0, radius - inset))}"${fill || ' fill="none"'}${paint('stroke', cs.borderTopColor)} stroke-width="${n(t.w)}"/>`)
        return
      }
      const first = i === 0, last = i === pieces.length - 1
      if (fill && pieces.length > 1 && radius && (first || last)) {
        const k = Math.min(radius, w / 2, h / 2), arc = (dx: number, dy: number) => `a${n(k)} ${n(k)} 0 0 1 ${n(dx)} ${n(dy)}`
        out.push(first
          ? `<path d="M${n(x + w)} ${n(y)}V${n(y + h)}H${n(x + k)}${arc(-k, -k)}V${n(y + k)}${arc(k, -k)}Z"${fill}/>`
          : `<path d="M${n(x)} ${n(y)}H${n(x + w - k)}${arc(k, k)}V${n(y + h - k)}${arc(-k, k)}H${n(x)}Z"${fill}/>`)
      } else if (fill) out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${pieces.length === 1 && radius ? ` rx="${n(radius)}"` : ''}${fill}/>`)
      const bar = (bx: number, by: number, bw: number, bh: number, c: string) => { if (bw > 0 && bh > 0 && c) out.push(`<rect x="${n(bx)}" y="${n(by)}" width="${n(bw)}" height="${n(bh)}"${c}/>`) }
      bar(x, y, w, t.w, t.c); bar(x, y + h - b.w, w, b.w, b.c)
      if (first) bar(x, y, l.w, h, l.c)
      if (last) bar(x + w - rt.w, y, rt.w, h, rt.c)
    })
  }

  /** Baseline of the first line inside an element, which is where its list marker sits. */
  const firstBaseline = (el: Element): number | null => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof HTMLImageElement) return node.getBoundingClientRect().bottom - o.top
      if (!(node instanceof Text)) continue
      range.selectNodeContents(node)
      const r = [...range.getClientRects()].find((c) => c.width > 0)
      if (r) return baseline(r.top, r.height, getComputedStyle(node.parentElement!))
    }
    return null
  }

  const marker = (el: Element, cs: CSSStyleDeclaration) => {
    const type = cs.listStyleType, summary = el.tagName === 'SUMMARY'
    if (type === 'none' || (!summary && cs.display !== 'list-item')) return
    const r = el.getBoundingClientRect(), size = parseFloat(cs.fontSize), rtl = cs.direction === 'rtl'
    const y = firstBaseline(el) ?? baseline(r.top, parseFloat(cs.lineHeight) || size * 1.65, cs)
    const fill = paint('fill', cs.color)
    if (summary) {
      const w = size * 0.5, x = rtl ? r.right - o.left - w : r.left - o.left, cy = y - size * 0.33
      const points = (el.parentElement as HTMLDetailsElement).open ? [[x, cy - w / 2], [x + w * 1.2, cy - w / 2], [x + w * 0.6, cy + w / 2]]
        : rtl ? [[x + w, cy - w * 0.6], [x, cy], [x + w, cy + w * 0.6]] : [[x, cy - w * 0.6], [x + w, cy], [x, cy + w * 0.6]]
      out.push(`<polygon points="${points.map((p) => p.map(n).join(',')).join(' ')}"${fill}/>`)
      return
    }
    if (!/^(disc|circle|square)$/.test(type)) {
      const label = `${counter(type, ordinal(el))}.`
      const w = measure(cs, label).width, gap = measure(cs, ' ').width
      text([{ x: rtl ? r.right - o.left + gap : r.left - o.left - gap - w, text: label }], y, cs)
      return
    }
    // Browser bullets scale with the font's ascent.
    const { up } = measure(cs), offset = (up * 2) / 3, d = (offset + 0.5) / 2
    const x = rtl ? r.right - o.left + offset + 8 - d : r.left - o.left - offset - 8, top = y - up + (3 * (up - offset)) / 2
    if (type === 'square') out.push(`<rect x="${n(x)}" y="${n(top)}" width="${n(d)}" height="${n(d)}"${fill}/>`)
    else if (type === 'disc') out.push(`<circle cx="${n(x + d / 2)}" cy="${n(top + d / 2)}" r="${n(d / 2)}"${fill}/>`)
    else out.push(`<circle cx="${n(x + d / 2)}" cy="${n(top + d / 2)}" r="${n(d / 2)}" fill="none"${paint('stroke', cs.color)}/>`)
  }

  const image = async (img: HTMLImageElement, cs: CSSStyleDeclaration) => {
    const r = img.getBoundingClientRect(), x = r.left - o.left, y = r.top - o.top
    if (!r.width || !r.height) return
    keep(solid, y, y + r.height)
    const href = img.complete && (await img.decode().then(() => true, () => false)) ? await imageData(img, r.width, r.height) : ''
    if (!href) {
      // Missing pictures show their description, as they do on screen.
      if (img.alt) text([{ x: x + 16, text: img.alt }], baseline(r.top, Math.min(r.height, parseFloat(cs.lineHeight) || r.height), cs), cs)
      return
    }
    const radius = parseFloat(cs.borderTopLeftRadius) || 0, id = `${prefix}-${ids++}`
    const box = `x="${n(x)}" y="${n(y)}" width="${n(r.width)}" height="${n(r.height)}"`
    if (radius) out.push(`<clipPath id="${id}"><rect ${box} rx="${n(radius)}"/></clipPath><g clip-path="url(#${id})">`)
    out.push(`<image ${box} preserveAspectRatio="none" href="${esc(href)}"/>${radius ? '</g>' : ''}`)
  }

  const walk = async (el: Element, inherited: string): Promise<void> => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') return
    const faded = el !== root && Number(cs.opacity) < 1
    if (faded) out.push(`<g opacity="${n(Number(cs.opacity))}">`)
    if (el !== root) boxOf(el, cs)
    marker(el, cs)
    // A heading stays on the same page as the line it introduces.
    const next = /^H[1-6]$/.test(el.tagName) && el.nextElementSibling
    if (next) keep(solid, el.getBoundingClientRect().top - o.top, firstBaseline(next) ?? 0)
    // A table row stays whole. The pixel left out at each end keeps the edge between two rows free for a break.
    if (el.tagName === 'TR') { const r = el.getBoundingClientRect(); keep(solid, r.top - o.top + 1, r.bottom - o.top - 1) }
    // Underlines and strikethroughs reach into nested inline elements but not into inline blocks.
    const own = cs.textDecorationLine === 'none' ? '' : cs.textDecorationLine
    const deco = [...new Set(`${cs.display === 'inline-block' ? '' : inherited} ${own}`.split(' ').filter(Boolean))].join(' ')
    const clipped = el !== root && cs.overflowX !== 'visible' && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)
    if (clipped) {
      const r = el.getBoundingClientRect(), id = `${prefix}-${ids++}`
      out.push(`<clipPath id="${id}"><rect x="${n(r.left - o.left + el.clientLeft)}" y="${n(r.top - o.top + el.clientTop)}" width="${n(el.clientWidth)}" height="${n(el.clientHeight)}" rx="${n(parseFloat(cs.borderTopLeftRadius) || 0)}"/></clipPath><g clip-path="url(#${id})">`)
    }
    if (el instanceof HTMLImageElement) await image(el, cs)
    else {
      const closed = el instanceof HTMLDetailsElement && !el.open
      for (const child of el.childNodes) {
        if (closed && !(child instanceof Element && child.tagName === 'SUMMARY')) continue
        if (child instanceof Text) textNode(child, cs, deco)
        else if (child instanceof Element) await walk(child, deco)
      }
    }
    if (clipped) out.push('</g>')
    if (faded) out.push('</g>')
  }
  await walk(root, '')

  const breaks: number[] = []
  let end: number | null = null
  for (const [top, bottom] of solid.sort((a, b) => a[0] - b[0])) {
    if (end !== null && top - end > 0.5) {
      // Between blocks, prefer an edge outside every box so no sliver of a background or cell moves to the next page.
      const from = end, cuts = (y: number) => frames.filter(([a, b]) => a < y - 0.01 && b > y + 0.01).length
      const spots = [(from + top) / 2, ...frames.flat().filter((y) => y >= from && y <= top)]
      breaks.push(Math.round(spots.reduce((best, y) => (cuts(y) < cuts(best) ? y : best)) * 100) / 100)
    }
    end = Math.max(end ?? bottom, bottom)
  }
  return { svg: out.join(''), breaks }
}
