import { create } from 'zustand'
import type { AddedFont, GoogleFont } from '../../../shared/api'
import type { El } from '../canvas/model'
import { forgetMeasured, measuringWindow } from '../canvas/svg'

/**
 * The fonts text can be set in. System fonts work by name. Added ones, from files and Google Fonts, are kept by the Rust
 * core and handed to the page as bytes, for the page itself and for the frame that measures text.
 */
interface Fonts {
  system: string[]
  added: AddedFont[]
  google: GoogleFont[] | null
  /** Goes up when fonts came or went, so that text is drawn again. */
  version: number
}
export const useFonts = create<Fonts>(() => ({ system: [], added: [], google: null, version: 0 }))

const loaded = new Map<string, { win: Window; face: FontFace }[]>()
const keyOf = (family: string, f: AddedFont['faces'][number]) => [family, f.file, f.from, f.to, f.italic].join('|')

async function register(family: string, f: AddedFont['faces'][number]): Promise<void> {
  const bytes = await window.api.fontFile(f.file)
  loaded.set(keyOf(family, f), await Promise.all([window, measuringWindow()].map(async (win) => {
    // Each document needs a font of its own making.
    const face = new win.FontFace(family, bytes.slice().buffer, { weight: f.from === f.to ? `${f.from}` : `${f.from} ${f.to}`, style: f.italic ? 'italic' : 'normal' })
    await face.load()
    win.document.fonts.add(face)
    return { win, face }
  })))
}

let work: Promise<void> = Promise.resolve()
async function sync(): Promise<void> {
  const { system, added } = await window.api.fontList()
  const wanted = new Map(added.flatMap((a) => a.faces.map((f) => [keyOf(a.family, f), { family: a.family, f }] as const)))
  let changed = false
  for (const [key, faces] of loaded) if (!wanted.has(key)) {
    faces.forEach(({ win, face }) => win.document.fonts.delete(face))
    loaded.delete(key)
    changed = true
  }
  await Promise.all([...wanted].filter(([key]) => !loaded.has(key)).map(([, { family, f }]) =>
    // One damaged file must not keep the others from loading.
    register(family, f).then(() => { changed = true }, (e: unknown) => console.error(`The font ${family} could not be loaded`, e))))
  if (changed) forgetMeasured()
  useFonts.setState((s) => ({ system, added, version: s.version + (changed ? 1 : 0) }))
}
/** Reads the list again and loads what is new. */
export function loadFonts(): Promise<void> {
  work = work.then(sync).catch((e: unknown) => console.error('The fonts could not be read', e))
  return work
}
/** Resolves once every added font can be used, which exports have to wait for. */
export const fontsReady = (): Promise<void> => work

export async function addGoogleFont(family: string): Promise<string> {
  const name = await window.api.fontGoogle(family)
  await loadFonts()
  return name
}
/** Asks for files. Returns the families that were added, none when the dialog was cancelled. */
export async function importFonts(): Promise<string[]> {
  const names = await window.api.fontImport()
  if (names.length) await loadFonts()
  return names
}
export async function addFontFile(path: string): Promise<string[]> {
  const names = await window.api.mcpAddFont(path)
  await loadFonts()
  return names
}
export async function removeFont(family: string): Promise<void> {
  await window.api.fontRemove(family)
  await loadFonts()
}
let asking: Promise<GoogleFont[]> | null = null
export function googleFonts(): Promise<GoogleFont[]> {
  const { google } = useFonts.getState()
  if (google) return Promise.resolve(google)
  asking ??= window.api.fontCatalog().then((list) => { useFonts.setState({ google: list }); return list }).finally(() => { asking = null })
  return asking
}

const find = (names: string[], name: string) => names.find((n) => n.toLowerCase() === name.toLowerCase())
/** The exact name of a font that can be used here, or none. */
export function knownFont(name: string): string | undefined {
  const { system, added } = useFonts.getState()
  return find(added.map((a) => a.family), name) ?? find(system, name)
}

/** Style rules that carry the added fonts of these elements inside an exported file, since other computers lack them. */
export async function embeddedFonts(els: El[], base64: (bytes: Uint8Array) => string): Promise<string> {
  const used = new Map<string, Set<number>>()
  for (const e of els) if ('text' in e && e.font && e.text.trim()) {
    const weights = used.get(e.font.toLowerCase()) ?? new Set()
    used.set(e.font.toLowerCase(), weights.add(e.bold ? 600 : 400))
  }
  const rules: string[] = []
  for (const a of useFonts.getState().added) {
    const weights = used.get(a.family.toLowerCase()), upright = a.faces.some((f) => !f.italic) ? a.faces.filter((f) => !f.italic) : a.faces
    if (!weights) continue
    const lightest = Math.min(...upright.map((f) => f.from))
    // Without bold text, the bold file is left out.
    for (const f of upright) if (weights.has(600) || f.from < 600 || f.from === lightest) {
      const type = f.file.endsWith('.otf') ? 'otf' : 'ttf'
      rules.push(`@font-face{font-family:'${a.family}';font-weight:${f.from === f.to ? f.from : `${f.from} ${f.to}`};font-style:${f.italic ? 'italic' : 'normal'};src:url(data:font/${type};base64,${base64(await window.api.fontFile(f.file))})}`)
    }
  }
  return rules.join('\n')
}
