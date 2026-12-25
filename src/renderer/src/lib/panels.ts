import { create } from 'zustand'

/** The layers and properties panels beside a board: how wide they are and whether they show, for all boards at once. */

export type Panel = 'layers' | 'properties'
export interface Limits { min: number; max: number; start: number }
export const LIMITS: Record<Panel, Limits> = { layers: { min: 150, max: 420, start: 208 }, properties: { min: 232, max: 420, start: 248 } }

interface State {
  layers: boolean
  properties: boolean
  width: Record<Panel, number>
  /** Width of the document area. A small one has room for one panel. */
  area: number
}

const KEY = 'panels'
const saved = (): Partial<State> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } }
const fit = (panel: Panel, width: unknown) => {
  const { min, max, start } = LIMITS[panel]
  return typeof width === 'number' && Number.isFinite(width) ? Math.round(Math.max(min, Math.min(max, width))) : start
}

export const usePanels = create<State>(() => {
  const s = saved()
  return { layers: s.layers !== false, properties: s.properties !== false, width: { layers: fit('layers', s.width?.layers), properties: fit('properties', s.width?.properties) }, area: Infinity }
})
const { getState: get, setState: set } = usePanels

const small = (s: State) => s.area <= 700
/** What is on screen. Properties win where only one panel fits. */
export const visible = (s: State): Record<Panel, boolean> => ({ layers: s.layers && !(small(s) && s.properties), properties: s.properties })

/** Styles read the panels from the root element, so resizing never renders a board. */
function apply(s: State) {
  const { dataset, style } = document.documentElement, shown = visible(s)
  dataset.layers = shown.layers ? 'on' : 'off'
  dataset.properties = shown.properties ? 'on' : 'off'
  dataset.compactProperties = String(s.width.properties < LIMITS.properties.start || s.area < 760)
  style.setProperty('--layers-width', `${s.width.layers}px`)
  style.setProperty('--properties-width', `${s.width.properties}px`)
}
apply(get())
usePanels.subscribe((s, before) => {
  apply(s)
  if (s.area === before.area) localStorage.setItem(KEY, JSON.stringify({ layers: s.layers, properties: s.properties, width: s.width }))
})

export function togglePanel(panel: Panel) {
  const s = get(), on = !visible(s)[panel]
  if (!small(s)) set({ [panel]: on })
  // Hiding one must not bring up the other in its place.
  else set({ layers: on && panel === 'layers', properties: on && panel === 'properties' })
}
export const showPanel = (panel: Panel, on: boolean) => { if (visible(get())[panel] !== on) togglePanel(panel) }
export const resizePanel = (panel: Panel, width: number) => set((s) => ({ width: { ...s.width, [panel]: fit(panel, width) } }))
