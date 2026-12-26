import type { ExportFormat } from '../../../shared/api'
import { boxFromPoints, center, inkReach, rotate, union } from '../canvas/geometry'
import { BOLD, DOC_HEADER, type Box, type DocEl, type El } from '../canvas/model'
import { NO_MASKS, type Masks } from '../canvas/mask'
import { backdropBlur, effectReach, elementSvg, esc, FONT, measureText, plainSvg, withEffects } from '../canvas/svg'
import { embeddedFonts, fontsReady } from './fonts'
import { domToSvg, placeText, plainColor, plainWeight } from './dom-svg'
import { renderMarkdown } from './markdown'
import mdCss from './markdown.css?inline'

const PAD = 32
export const DOC_PAD = 20
const PAGE_WIDTH = 840, PAGE_PAD = 40
/** A4 at 96 dpi, minus the 0.6 inch margins the PDF renderer adds. */
const PDF_WIDTH = 794, PDF_TEXT_WIDTH = 678
const n = (v: number) => String(Math.round(v * 100) / 100)
/**
 * The font for SVG files. Browsers draw the system font wider inside an SVG image than on a page, and other apps do not
 * know its name, so files use the first ordinary font. PNG and PDF are drawn here, exactly as on screen, and keep it.
 */
const FILE_FONT = FONT.split(',').filter((f) => !/apple-system|BlinkMac|system-ui/.test(f)).join(',')

export function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const pngUrl = (bytes: Uint8Array) => `data:image/png;base64,${base64(bytes)}`
/** Control characters and broken surrogates are illegal in XML even when escaped, and make the whole file unreadable. */
const xmlSafe = (s: string) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
const svgDoc = (w: number, h: number, body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}" height="${n(h)}" viewBox="0 0 ${n(w)} ${n(h)}">` +
  // "transparent" is a CSS colour that some SVG readers paint black.
  `${xmlSafe(body).replace(/ (fill|stroke)="transparent"/g, ' $1="none"')}</svg>`
// The app sizes every box by its border and declares its language, which picks fonts, so exported pages must too.
const page = (css: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>*{box-sizing:border-box}${css}.markdown-body{font-family:${FONT}}</style></head><body>${body}</body></html>`
const safeColor = (c: string) => (CSS.supports('color', c) ? c : '#ffffff')
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))])

/** An image in Markdown as an embedded bitmap, so the exported file never points at anything outside itself. */
async function imageData(img: HTMLImageElement, w: number, h: number): Promise<string> {
  // Other formats, such as WebP and nested SVG, are not reliably supported inside SVG files.
  if (/^data:image\/(png|jpeg|gif)[;,]/i.test(img.src)) return img.src
  try {
    const copy = new Image()
    copy.crossOrigin = 'anonymous'
    copy.src = img.src
    if (await within(10_000, copy.decode().then(() => true))) {
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * 2), height: Math.ceil(h * 2) })
      canvas.getContext('2d')!.drawImage(copy, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/png')
    }
  } catch { /* The server does not let pages read this image; the renderer below can still show it. */ }
  return pngUrl(await window.api.renderPng({
    html: page('body{margin:0}img{display:block;width:100vw;height:100vh}', `<img src="${esc(img.src)}">`), width: w, height: h, transparent: true
  }))
}

/** Lays Markdown out off screen at a fixed width. `whole` wraps code and wide tables that a page would cut off. */
async function withMarkdown<T>(content: string, base: string | null, width: number, whole: boolean, fn: (host: HTMLElement) => T | Promise<T>, font = FONT): Promise<T> {
  const host = document.createElement('div')
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px`
  host.style.fontFamily = font
  host.className = 'markdown-body'
  host.innerHTML = renderMarkdown(content, base)
  document.body.append(host)
  try {
    // SVG readers only know font weights in hundreds, so the text is measured the way it will be drawn.
    host.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6').forEach((e) => { e.style.fontWeight = String(plainWeight(getComputedStyle(e).fontWeight)) })
    if (whole) {
      host.querySelectorAll('pre').forEach((e) => { e.style.whiteSpace = 'pre-wrap'; e.style.overflowWrap = 'anywhere' })
      // Only tables that do not fit, because this lets short words break as well.
      host.querySelectorAll('table').forEach((e) => { if (e.getBoundingClientRect().right > host.getBoundingClientRect().right + 1) e.style.overflowWrap = 'anywhere' })
    }
    await within(10_000, Promise.all([document.fonts.ready, ...[...host.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))]))
    return await fn(host)
  } finally { host.remove() }
}

const markdownSvg = (content: string, base: string | null, width: number, whole: boolean, prefix: string, font: string) =>
  withMarkdown(content, base, width, whole, async (host) => ({ ...(await domToSvg(host, imageData, prefix)), height: host.getBoundingClientRect().height }), font)

export interface MarkdownPage {
  svg: string
  width: number
  height: number
  /**
   * Heights in the SVG, top to bottom, where a page may end: between lines or blocks, never through a
   * line, a table row or an image, nor right after a heading. Something taller than a page has none inside.
   */
  breaks: number[]
}
/** A whole Markdown document as one tall SVG. For A4 paging, pass the printable width and no padding. */
export async function markdownDocument(content: string, base: string | null, { width = PAGE_WIDTH, pad = PAGE_PAD, font = FONT }: { width?: number; pad?: number; font?: string } = {}): Promise<MarkdownPage> {
  const { svg, breaks, height } = await markdownSvg(content, base, width - pad * 2, true, 'md', font)
  const h = Math.max(1, Math.ceil(height) + pad * 2)
  return {
    svg: svgDoc(width, h, `<rect width="${n(width)}" height="${h}" fill="#ffffff"/><g transform="translate(${n(pad)} ${n(pad)})">${svg}</g>`),
    width, height: h, breaks: breaks.map((y) => Math.round((y + pad) * 100) / 100)
  }
}

const TITLE = { fontSize: 12, weight: BOLD }
function ellipsis(text: string, width: number): string {
  if (measureText(text, TITLE) <= width) return text
  const chars = [...text]
  while (chars.length && measureText(`${chars.join('')}…`, TITLE) > width) chars.pop()
  return `${chars.join('')}…`
}

/** Lays SVG markup out off screen, one group per entry, so its real size and glyph positions can be read. */
function laidOut<T>(markup: string[], fn: (groups: SVGGElement[]) => T): T {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.style.cssText = 'position:fixed;left:-100000px;top:0;width:1px;height:1px'
  svg.innerHTML = markup.map((m) => `<g>${m}</g>`).join('')
  document.body.append(svg)
  try { return fn([...svg.children] as SVGGElement[]) } finally { svg.remove() }
}

/** The same box as the card on screen: a 1px border with the content inside it. */
async function docSvg(e: DocEl, id: string, font: string): Promise<string> {
  const title = `<text x="12" y="20.5" font-family="${esc(font)}" font-size="12" font-weight="600" fill="#4a5263">${esc(ellipsis(e.title, e.w - 24))}</text>`
  const w = Math.max(1, e.w - 2), h = Math.max(1, e.h - DOC_HEADER - 1)
  let body: string
  if (e.kind === 'markdown') {
    const { svg } = await markdownSvg(e.content, null, Math.max(1, w - DOC_PAD * 2), false, id, font)
    body = `<g transform="translate(${1 + DOC_PAD} ${DOC_HEADER + DOC_PAD})">${svg}</g>`
  } else {
    // Arbitrary HTML/CSS has no faithful SVG equivalent, so it is embedded as a 2x bitmap.
    body = `<image x="1" y="${DOC_HEADER}" width="${n(w)}" height="${n(h)}" preserveAspectRatio="none" href="${pngUrl(await window.api.renderPng({ html: e.content, width: w, height: h }))}"/>`
  }
  return `<clipPath id="${id}"><rect x="1" y="1" width="${n(w)}" height="${n(Math.max(1, e.h - 2))}" rx="9"/></clipPath>` +
    `<rect width="${n(e.w)}" height="${n(e.h)}" rx="10" fill="#ffffff"/><g clip-path="url(#${id})">` +
    `<line x1="0" y1="${DOC_HEADER - 0.5}" x2="${n(e.w)}" y2="${DOC_HEADER - 0.5}" stroke="#e6e9ef"/>` +
    `${laidOut([title], ([live]) => placeText(title, live, font))}${body}</g>` +
    `<rect x="0.5" y="0.5" width="${n(Math.max(1, e.w - 1))}" height="${n(Math.max(1, e.h - 1))}" rx="9.5" fill="none" stroke="#d5dae3"/>`
}

/** Markup of each element with the box it really paints: strokes, arrowheads, titles and overflowing text reach past its own. */
function drawn(els: El[], font: string): { markup: string; box: Box }[] {
  const markup = els.map((e, i) => (e.type === 'doc' ? '' : plainSvg(e, false, `e${i}`, font === FONT || ('text' in e && !!e.font)).replaceAll(esc(FONT), esc(font))))
  return laidOut(els.map((e, i) => (e.type === 'image' ? '' : markup[i])), (groups) => els.map((e, i) => {
    const b = groups[i].getBBox(), s = inkReach(e), far = effectReach(e)
    const x = e.x + Math.min(0, b.x) - s, y = e.y + Math.min(0, b.y) - s
    const r = e.x + Math.max(e.w, b.x + b.width) + s, d = e.y + Math.max(e.h, b.y + b.height) + s
    const c = center(e), box = boxFromPoints([{ x, y }, { x: r, y }, { x: r, y: d }, { x, y: d }].map((p) => rotate(p, c, e.rotation)))
    return {
      markup: withEffects(e, e.type === 'image' ? markup[i] : placeText(markup[i], groups[i], font, 'text' in e ? e.font : undefined), `e${i}`),
      box: { x: box.x - far, y: box.y - far, w: box.w + far * 2, h: box.h + far * 2 }
    }
  }))
}

/** The masks themselves are not drawn, except when nothing else is asked for. */
const unmasked = (els: El[], masks: Masks) => { const rest = els.filter((e) => !masks.ids.has(e.id)); return rest.length ? rest : els }
/** What the elements take up on the page, as far as masks let it show. */
function area(els: El[], boxes: Box[], masks: Masks): Box {
  const box = union(els.flatMap((e, i) => masks.cut(e, boxes[i]) ?? []))
  if (!box) throw new Error('There is nothing to export yet.')
  return { x: Math.floor(box.x - PAD), y: Math.floor(box.y - PAD), w: Math.ceil(box.w + PAD * 2), h: Math.ceil(box.h + PAD * 2) }
}

/** Each blurred background draws everything beneath it a second time, so many on top of each other would take forever. */
const MAX_BACKDROPS = 6

/** Draws the elements, cropped to `region` when given. */
export const boardSvg = async (all: El[], background: string, region?: Box, font = FONT, masks = NO_MASKS): Promise<string> => (await boardPicture(all, background, region, font, masks)).svg
/** The same, with the part of the board it shows. */
export async function boardPicture(all: El[], background: string, region?: Box, font = FONT, masks = NO_MASKS): Promise<{ svg: string; box: Box }> {
  await fontsReady()
  const els = unmasked(all, masks), items = drawn(els, font), a = region ?? area(els, items.map((i) => i.box), masks), { hex, alpha } = plainColor(safeColor(background))
  const paper = alpha ? `<rect width="${a.w}" height="${a.h}" fill="${esc(hex)}"${alpha < 1 ? ` fill-opacity="${n(alpha)}"` : ''}/>` : ''
  let parts: string[] = [], backdrops = 0
  for (const [i, e] of els.entries()) {
    // Ids in a board file are free text and may repeat, so clip paths are numbered instead.
    const inner = e.type === 'doc' ? await docSvg(e, `doc-${i}`, font) : items[i].markup
    const c = center({ x: 0, y: 0, w: e.w, h: e.h })
    const place = `transform="translate(${n(e.x - a.x)} ${n(e.y - a.y)})${e.rotation ? ` rotate(${n(e.rotation)} ${n(c.x)} ${n(c.y)})` : ''}"`, blur = backdropBlur(e), clip = masks.clip(e)
    if (blur && parts.length && backdrops++ < MAX_BACKDROPS) {
      const id = `under-${i}`
      parts = [`<g id="${id}">${parts.join('')}</g><clipPath id="${id}-box"><path ${place} d="${masks.backdrop(e)}"/></clipPath><filter id="${id}-blur" filterUnits="userSpaceOnUse" x="0" y="0" width="${n(a.w)}" height="${n(a.h)}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${n(blur / 2)}"/></filter>` +
        `<g clip-path="url(#${id}-box)"${e.opacity < 1 ? ` opacity="${n(e.opacity)}"` : ''}><g filter="url(#${id}-blur)">${paper}<use href="#${id}"/></g></g>`]
    }
    if (clip) parts.push(`<clipPath id="mask-${i}"><path d="${clip}"/></clipPath>`)
    // On the same group as the blending, because a group around it would keep it from what is beneath.
    parts.push(`<g ${place}${clip ? ` clip-path="url(#mask-${i})"` : ''}${e.opacity < 1 ? ` opacity="${n(e.opacity)}"` : ''}${e.blend ? ` style="mix-blend-mode:${e.blend}"` : ''}>${inner}</g>`)
  }
  // On screen, elements mix with each other but not with the paper.
  const body = parts.join('')
  return { svg: svgDoc(a.w, a.h, paper + (els.some((e) => e.blend) ? `<g style="isolation:isolate">${body}</g>` : body)), box: a }
}

const CARD_CSS = `.card{height:100%;display:flex;flex-direction:column;overflow:hidden;background:#fff;border:1px solid #d5dae3;border-radius:10px}
.card-title{flex:none;height:${DOC_HEADER - 1}px;padding:0 12px;border-bottom:1px solid #e6e9ef;font:600 12px/${DOC_HEADER - 2}px ${FONT};color:#4a5263;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-body{flex:1;min-height:0;overflow:auto;padding:${DOC_PAD}px}
.card iframe{flex:1;min-height:0;width:100%;border:0}
`
const htmlPage = (title: string, css: string, body: string) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
  `<title>${esc(title)}</title>\n<style>\n*{box-sizing:border-box}\n${css}</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`

/** Markdown as HTML that needs no other file. The prefix keeps the ids of several documents on one page apart. */
const markdownHtml = (content: string, base: string | null, width: number, prefix = '') => withMarkdown(content, base, width, false, async (host) => {
  host.querySelectorAll('picture source').forEach((s) => s.remove())
  for (const img of host.querySelectorAll('img')) {
    if (/^data:/i.test(img.src)) continue
    const box = img.getBoundingClientRect(), w = Math.round(box.width) || img.naturalWidth, h = Math.round(box.height) || img.naturalHeight
    const data = w && h && img.naturalWidth ? await imageData(img, w, h).catch(() => null) : null
    img.removeAttribute('srcset')
    if (data) {
      img.src = data
      // The embedded copy has twice the pixels, so it needs its size spelled out.
      img.setAttribute('width', String(w))
      img.removeAttribute('height')
    } else if (!/^https?:/i.test(img.src) || /^http:\/\/preview\.localhost\//i.test(img.src) || img.src.startsWith(`${location.origin}/preview/`)) img.removeAttribute('src')
  }
  if (prefix) {
    for (const name of ['id', 'name']) host.querySelectorAll(`[${name}]`).forEach((e) => e.setAttribute(name, prefix + e.getAttribute(name)))
    host.querySelectorAll('a[href^="#"]').forEach((e) => e.setAttribute('href', `#${prefix}${e.getAttribute('href')!.slice(1)}`))
  }
  return host.innerHTML
})

/** A board as a web page: vector shapes, selectable text, and documents that still scroll and run. */
async function boardHtml(all: El[], background: string, title: string, masks: Masks): Promise<string> {
  await fontsReady()
  const els = unmasked(all, masks), a = area(els, drawn(els, FONT).map((i) => i.box), masks)
  const parts: string[] = []
  for (const [i, e] of els.entries()) {
    const blur = backdropBlur(e), clip = masks.clip(e), cut = clip ? ` style="clip-path:path('${clip}')"` : ''
    let inner: string
    if (e.type !== 'doc') inner = `<svg width="${n(Math.max(1, e.w))}" height="${n(Math.max(1, e.h))}"${cut}>${elementSvg(e, false, `e${i}`)}</svg>`
    else {
      const body = e.kind === 'markdown'
        ? `<div class="card-body"><div class="markdown-body">${await markdownHtml(e.content, null, Math.max(1, e.w - 2 - DOC_PAD * 2), `doc-${i}-`)}</div></div>`
        // The same isolation as in the app: the page runs, but cannot reach the exported file around it.
        : `<iframe title="${esc(e.title)}" sandbox="allow-scripts allow-popups allow-forms" srcdoc="${esc(e.content)}"></iframe>`
      inner = `<div class="card"${cut}><div class="card-title">${esc(e.title)}</div>${body}</div>`
    }
    parts.push(`<div class="el" style="left:${n(e.x - a.x)}px;top:${n(e.y - a.y)}px;width:${n(e.w)}px;height:${n(e.h)}px${e.rotation ? `;transform:rotate(${n(e.rotation)}deg)` : ''}${e.opacity < 1 ? `;opacity:${n(e.opacity)}` : ''}${e.blend ? `;mix-blend-mode:${e.blend}` : ''}">${blur ? `<div class="backdrop" style="clip-path:path('${masks.backdrop(e)}');-webkit-backdrop-filter:blur(${n(blur / 2)}px);backdrop-filter:blur(${n(blur / 2)}px)"></div>` : ''}${inner}</div>`)
  }
  // An element's box can cover others, so only what can be read or used takes the pointer.
  const css = `body{margin:0;background:${esc(safeColor(background))}}\n.board{position:relative;isolation:isolate;width:${a.w}px;height:${a.h}px;margin:0 auto}\n` +
    `.el{position:absolute;pointer-events:none}\n.backdrop{position:absolute;inset:0}\n.el>svg{display:block;position:relative;overflow:visible}\n.el text,.card{pointer-events:auto}\n${CARD_CSS}`
  return htmlPage(title, css + mdCss + await embeddedFonts(els, base64), `<div class="board">\n${parts.join('\n')}\n</div>`)
}

/** `masks` are those of the whole board, so that a part of it looks as it does there. */
export async function exportBoard(format: ExportFormat, all: El[], background: string, title = 'Board', masks = NO_MASKS): Promise<Uint8Array | string> {
  const els = all.filter((e) => !e.hidden)
  if (all.length && !els.length) throw new Error('Everything here is hidden. Show an element, then export again.')
  if (format === 'html') return boardHtml(els, background, title, masks)
  const svg = await boardSvg(els, background, undefined, format === 'svg' ? FILE_FONT : FONT, masks)
  if (format === 'svg') {
    const fonts = await embeddedFonts(els, base64)
    return fonts ? svg.replace(/<svg [^>]*>/, (open) => `${open}<style>${fonts}</style>`) : svg
  }
  return format === 'png' ? window.api.svgToPng(svg) : window.api.svgToPdf(svg)
}

export async function exportText(format: ExportFormat, kind: 'markdown' | 'html', content: string, path: string | null, base: string | null, title = 'Document'): Promise<Uint8Array | string> {
  if (format === 'html') {
    // An HTML document already is the page.
    if (kind === 'html') return content
    const css = `body{margin:0;background:#fff}\n.page{max-width:${PAGE_WIDTH}px;margin:0 auto;padding:${PAGE_PAD}px}\n@media print{.page{padding:0}}\n`
    return htmlPage(title, css + mdCss, `<main class="page"><div class="markdown-body">${await markdownHtml(content, base, PAGE_WIDTH - PAGE_PAD * 2)}</div></main>`)
  }
  if (kind === 'markdown') {
    if (format !== 'pdf') {
      const { svg } = await markdownDocument(content, base, { font: format === 'svg' ? FILE_FONT : FONT })
      return format === 'svg' ? svg : window.api.svgToPng(svg)
    }
    const body = await withMarkdown(content, base, PDF_TEXT_WIDTH, true, (host) => host.innerHTML)
    try {
      return await window.api.renderPdf({ html: page(`${mdCss}body{margin:0;background:#fff;-webkit-print-color-adjust:exact}`, `<div class="markdown-body">${body}</div>`), width: PDF_WIDTH, paged: true })
    } catch {
      // Printing keeps links clickable but is not available on every system. Drawing the pages always works.
      const { svg, breaks } = await markdownDocument(content, base, { width: PDF_TEXT_WIDTH, pad: 0 })
      return window.api.svgToPdfPages(svg, breaks)
    }
  }
  if (format === 'pdf') return window.api.renderPdf({ html: content, width: 1024, paged: true, basePath: path })
  const png = await window.api.renderPng({ html: content, width: 1280, basePath: path })
  if (format === 'png') return png
  // PNG stores its pixel size at bytes 16-23.
  const view = new DataView(png.buffer, png.byteOffset)
  const h = (view.getUint32(20) * 1280) / view.getUint32(16)
  return svgDoc(1280, h, `<image width="1280" height="${n(h)}" href="${pngUrl(png)}"/>`)
}
