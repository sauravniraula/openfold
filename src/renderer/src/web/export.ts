import type { AddedFont, RenderRequest } from '../../../shared/api'
import { esc } from '../canvas/svg'
import { faceFor, useFonts } from '../lib/fonts'

/**
 * PNG and PDF on the web.
 *
 * A PNG of our own SVG is drawn here, by the browser that shows it on screen. The server could do it as well, but it has
 * neither the system font of the person nor the time: a large board asks for pictures all the while (`canvas/pictures.ts`).
 * The one difference to the screen is that WebKit sets the system font wider inside an SVG image than on the page, unless
 * the text asks for `geometricPrecision`, as that of boards does. `holdText` keeps other text at its width on the page.
 *
 * Everything else needs a real renderer: PDF, and HTML of anybody. The server has one.
 */

/** What `POST /w/:workspace/render` takes. */
export type RenderJob =
  | { kind: 'png'; html: string; width: number; height?: number; scale?: number; transparent?: boolean }
  | { kind: 'pdf'; html: string; width: number; height?: number; paged?: boolean }
export interface Exporter {
  svgToPng(svg: string, scale?: number): Promise<Uint8Array>
  svgToPdf(svg: string): Promise<Uint8Array>
  svgToPdfPages(svg: string, breaks: number[]): Promise<Uint8Array>
  renderPng(req: RenderRequest): Promise<Uint8Array>
  renderPdf(req: RenderRequest): Promise<Uint8Array>
}

/** The limits of the desktop app. Browsers can hold a little more. */
const MAX_SIDE = 16_000, MAX_AREA = 120_000_000
/** The longest side of a PDF page that readers accept, 200 inches in CSS pixels. */
const MAX_PAGE = 19_200
/** A4 and its margins in CSS pixels, as in src-tauri/src/export.rs. */
export const A4 = { w: 595.276 / 0.75, h: 841.89 / 0.75, margin: 42.52 / 0.75 }

export function scaleFor(w: number, h: number, wanted: number): number {
  const scale = Number.isFinite(wanted) && wanted > 0 ? wanted : 1
  return Math.min(scale, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_AREA / (w * h)))
}

type Span = [top: number, bottom: number]
/**
 * Top and bottom of each page. `breaks` are the heights where a page may end, and each page takes as much as fits. Where there
 * is none, the cut moves up until it goes through none of `solid`, the lines of text and the images.
 */
export function paginate(height: number, room: number, breaks: number[], solid: Span[]): Span[] {
  const pages: Span[] = []
  let top = 0
  // Half a pixel of rounding is not worth another page.
  while (height - top > room + 0.5) {
    let bottom = Math.max(...breaks.filter((b) => b > top + 1 && b <= top + room + 0.01))
    if (bottom === -Infinity) {
      let cut = top + room
      for (let hit: Span | undefined; (hit = solid.find(([t, b]) => b - t <= room && t < cut - 0.01 && b > cut + 0.01));) cut = hit[0]
      bottom = cut > top + 1 ? cut : top + room
    }
    pages.push([top, bottom])
    top = bottom
  }
  return [...pages, [top, height]]
}

/** Files beside a document load from its preview, so the page gets that address, unless it names one itself. */
export function withBase(html: string, base: string): string {
  if (/<base\s[^>]*href/i.test(html)) return html
  // Behind the doctype, or the page would be laid out by the rules of the nineties.
  const start = /^\ufeff?(?:\s+|<!--[\s\S]*?-->|<!doctype[^>]*>|<html(?:\s[^>]*)?>|<head(?:\s[^>]*)?>)*/i.exec(html)![0]
  return `${start}<base href="${esc(base)}">${html.slice(start.length)}`
}

/** The added fonts that a drawing uses, and of those only the files for its weights. */
export function facesIn(svg: string, added: AddedFont[]): { family: string; face: AddedFont['faces'][number] }[] {
  const weights = [400, ...[...svg.matchAll(/font-weight="(\d+)"/g)].map((m) => Number(m[1]))]
  return added.filter((a) => svg.includes(esc(`'${a.family}'`))).flatMap(({ family, faces }) => {
    const upright = faces.some((f) => !f.italic) ? faces.filter((f) => !f.italic) : faces, needed = [...new Set(weights)].map((w) => faceFor(upright, w)!)
    // One weight can be spread over several files.
    return upright.filter((f) => needed.some((n) => n.from === f.from && n.to === f.to)).map((face) => ({ family, face }))
  })
}
const sources = new Map<string, Promise<string>>()
/** An SVG image and the server see none of the fonts of this page, so the drawing brings them along. */
async function fontRules(svg: string): Promise<string> {
  const used = facesIn(svg, useFonts.getState().added)
  if (!used.length) return ''
  const { base64 } = await import('../lib/export')
  return (await Promise.all(used.map(async ({ family, face: f }) => {
    // A font file never changes under its name.
    const source = sources.get(f.file) ?? window.api.fontFile(f.file).then(base64)
    sources.set(f.file, source)
    source.catch(() => sources.delete(f.file))
    return `@font-face{font-family:'${family}';font-weight:${f.from === f.to ? f.from : `${f.from} ${f.to}`};font-style:${f.italic ? 'italic' : 'normal'};src:url(data:font/${f.file.endsWith('.otf') ? 'otf' : 'ttf'};base64,${await source})}`
  }))).join('\n')
}

const DRAWN = 'text,image,rect,line,path,circle,ellipse,polygon,polyline,use'
/** Letters that join or stack. Spacing them out would tear words apart. */
const JOINED = /[\u0590-\u1dff\u200d\ufb1d-\ufdff\ufe70-\ufeff]/

/** Lays a drawing of our own out beside the page, where it can be measured. */
function lay<T>(svg: string, work: (root: SVGSVGElement) => T): T {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement as unknown as SVGSVGElement
  if (root.localName !== 'svg' || root.querySelector('parsererror')) throw new Error('The drawing could not be read.')
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden'
  host.append(document.adoptNode(root))
  document.body.append(host)
  try { return work(root) } finally { host.remove() }
}
const sizeOf = (root: Element) => ({ w: Number(root.getAttribute('width')), h: Number(root.getAttribute('height')) })
const text = (root: Element) => new XMLSerializer().serializeToString(root)

/** Writes down how wide each piece of text is on this page. `all` also those that only another font would change. */
function holdText(root: SVGSVGElement, all: boolean) {
  const leaves = [...root.querySelectorAll<SVGTextContentElement>('text,tspan')].filter((e) => !e.childElementCount && !e.hasAttribute('textLength'))
  const held = leaves.filter((e) => (e.textContent ?? '').trim().length > 1 && !JOINED.test(e.textContent!) && (all || !e.closest('[text-rendering="geometricPrecision"]')))
  const widths = held.map((e) => e.getComputedTextLength())
  held.forEach((e, i) => { if (widths[i] > 0) e.setAttribute('textLength', String(Math.round(widths[i] * 100) / 100)) })
}

/** The picture as the page shows it, or null when only the server can make it. */
async function draw(svg: string, scale: number): Promise<Uint8Array | null> {
  // A picture inside a picture cannot load anything.
  if (/<image[^>]* (?:xlink:)?href="https?:/i.test(svg)) return null
  const fonts = await fontRules(svg)
  const { source, w, h } = lay(svg, (root) => {
    // Boards need nothing, and are the ones drawn often.
    if (/<text(?![^>]*geometricPrecision)/.test(svg)) holdText(root, false)
    if (fonts) root.prepend(Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'style'), { textContent: fonts }))
    return { source: text(root), ...sizeOf(root) }
  })
  const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' })), img = new Image(), canvas = document.createElement('canvas')
  try {
    // Not decode(), which can wait for a repaint that never comes while the page is hidden.
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url })
    const k = scaleFor(w, h, scale)
    canvas.width = Math.max(1, Math.round(w * k))
    canvas.height = Math.max(1, Math.round(h * k))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
    return blob && new Uint8Array(await blob.arrayBuffer())
  } catch { return null } finally {
    URL.revokeObjectURL(url)
    // Safari keeps the memory of a canvas for long.
    canvas.width = canvas.height = 0
  }
}

const page = (css: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{margin:0}svg{display:block}${css}</style></head><body>${body}</body></html>`

/** `render` sends a job to the server, `baseOf` gives the address that files beside a document load from. */
export function exporter(render: (job: RenderJob) => Promise<Uint8Array>, baseOf: (path: string) => Promise<string>): Exporter {
  const html = async (req: RenderRequest) => (req.basePath ? withBase(req.html, await baseOf(req.basePath)) : req.html)
  return {
    async svgToPng(svg, scale = 2) {
      const png = await draw(svg, scale)
      if (png) return png
      const fonts = await fontRules(svg), { body, w, h } = lay(svg, (root) => { holdText(root, true); return { body: text(root), ...sizeOf(root) } })
      return render({ kind: 'png', html: page(fonts, body), width: w, height: h, scale: scaleFor(w, h, scale), transparent: true })
    },
    async svgToPdf(svg) {
      const fonts = await fontRules(svg)
      const { body, w, h } = lay(svg, (root) => {
        holdText(root, true)
        const { w, h } = sizeOf(root), k = Math.min(1, MAX_PAGE / w, MAX_PAGE / h)
        root.setAttribute('width', String(w * k))
        root.setAttribute('height', String(h * k))
        return { body: text(root), w: w * k, h: h * k }
      })
      return render({ kind: 'pdf', html: page(fonts, body), width: w, height: h })
    },
    async svgToPdfPages(svg, breaks) {
      const fonts = await fontRules(svg)
      const sheets = lay(svg, (root) => {
        holdText(root, true)
        const { w, h } = sizeOf(root), top = root.getBoundingClientRect().top
        const parts = (of: Element) => [...of.querySelectorAll(DRAWN)].filter((e) => !e.closest('defs,clipPath,mask,pattern,marker,symbol'))
        const els = parts(root), at = els.map((e): Span => { const r = e.getBoundingClientRect(); return [r.top - top, r.bottom - top] }), solid = at.filter((_, i) => /^(text|image)$/.test(els[i].localName))
        const k = Math.min(1, (A4.w - 2 * A4.margin) / w), pages = paginate(h, (A4.h - 2 * A4.margin) / k, breaks, solid)
        // Space below the last block must not leave an empty sheet. Backgrounds do not count.
        while (pages.length > 1 && !at.some(([t, b]) => b - t < h * 0.98 && b > pages.at(-1)![0] + 0.5)) pages.pop()
        return pages.map(([from, to]) => {
          const sheet = root.cloneNode(true) as SVGSVGElement
          // Each page holds only what it shows, or searching would find the same words on every one. A line of text is on one.
          parts(sheet).forEach((e, i) => { const [t, b] = at[i], mid = (t + b) / 2; if (e.localName === 'text' ? mid < from || mid >= to : b <= from || t >= to) e.remove() })
          sheet.setAttribute('viewBox', `0 ${from} ${w} ${to - from}`)
          sheet.setAttribute('width', String(w * k))
          sheet.setAttribute('height', String((to - from) * k))
          return `<section>${text(sheet)}</section>`
        })
      })
      const css = `@page{size:A4;margin:0}section{box-sizing:border-box;width:210mm;height:296.9mm;padding:${A4.margin}px 0;overflow:hidden;break-after:page}section:last-child{break-after:auto}svg{margin:0 auto;overflow:hidden}`
      return render({ kind: 'pdf', html: page(css + fonts, sheets.join('')), width: Math.round(A4.w), paged: true })
    },
    renderPng: async (req) => render({ kind: 'png', html: await html(req), width: req.width, height: req.height, scale: req.scale ?? 2, transparent: req.transparent }),
    renderPdf: async (req) => render({ kind: 'pdf', html: await html(req), width: req.width, height: req.height, paged: req.paged })
  }
}
