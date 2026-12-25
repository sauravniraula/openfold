/** A board on which the looks of text, colours, strokes, clipping, SVG shapes, variants and sizes meet. Used in Playwright's WebKit and, by `tests/native`, in that of the system. */
const TEXT = 'Images from the web can tell the sender when and where you opened a message. When this is off, you choose for each message.'
const at = (word: string) => ({ from: TEXT.indexOf(word), to: TEXT.indexOf(word) + word.length })
const LAYOUT = { direction: 'horizontal', gap: 10, padding: [10, 10, 10, 10], align: 'center', distribute: 'start', width: 'fixed', height: 'hug' }
const base = { rotation: 0, opacity: 1 }
const row = (g: string, y: number, fill: string) => [
  { ...base, id: `${g}-f`, type: 'frame', name: g, x: 0, y, w: 160, h: 60, fill, clip: true, hideTitle: true, layout: LAYOUT, groupId: g },
  { ...base, id: `${g}-t`, type: 'text', x: 10, y: y + 10, w: 90, h: 40, text: TEXT, fontSize: 13, lineHeight: 1.5, maxLines: 2, align: 'left', color: '#111111', refs: { color: 'ink' }, spans: [{ ...at('from the web'), weight: 700, underline: true, color: '#2f5bea', ref: 'accent' }], fillWidth: true, frameId: `${g}-f`, groupId: g },
  { ...base, id: `${g}-b`, type: 'shape', shape: 'rect', x: 130, y: y + 20, w: 40, h: 20, fill: '#2f5bea', refs: { fill: 'accent' }, stroke: '#111111', strokeWidth: 0, dash: 'solid', radius: 4, text: '', fontSize: 13, color: '#111111', align: 'center', strokes: [{ color: '#2f5bea', ref: 'accent', width: 3, dash: 'solid', align: 'outside' }], frameId: `${g}-f`, groupId: g }
]
export const BOARD = {
  type: 'canvas-board', version: 1, background: '#f6f7f9',
  colors: [{ id: 'ink', name: 'Ink', light: '#111111', dark: '#eeeeee' }, { id: 'accent', name: 'Accent', light: '#2f5bea', dark: '#8fb0ff' }],
  groups: [{ id: 'set', name: 'Row', variants: true }, { id: 'one', name: 'Row / Default', component: true, parentId: 'set' }, { id: 'two', name: 'Row / Hover', component: true, parentId: 'set' }],
  elements: [...row('one', 0, '#ffffff'), ...row('two', 120, '#eeeeee')]
}
/** An icon as Lucide has them. */
export const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><title>Bell</title><path d="M4 18h16l-3-6V8a5 5 0 0 0-10 0v4z"/><path d="M9 21h6"/></svg>'

export type Call = (name: string, args: object) => Promise<Record<string, any>>
/** Puts an instance of a size of its own, an icon and a dark frame on the board, as an AI app does. Returns the ids. */
export async function build(call: Call) {
  await call('duplicate_elements', { ids: ['one'], dx: 0, dy: 300 })
  const instance = (await call('get_board', {})).folders.find((g: { instance_of?: string }) => g.instance_of).id as string
  await call('transform_elements', { ids: [instance], width: 260 })
  await call('arrange_elements', { ids: [instance], action: 'switch_variant', variant: 'Hover' })
  const { created: [dark] } = await call('create_elements', { elements: [{ type: 'frame', name: 'Dark', x: 400, y: 0, width: 200, height: 200, fill: '#222222', theme: 'dark', clip_content: true, hide_title: true, stroke_widths: [0, 0, 4, 0] }] })
  const icon = await call('add_svg', { svg: ICON, x: 420, y: 20, width: 96 })
  const bell = icon.created.filter((e: { type: string }) => e.type === 'path').map((e: { id: string }) => e.id) as string[]
  await call('update_elements', { updates: [{ ids: bell, stroke: '$Ink' }, { ids: [bell[0]], fill: '$Accent', strokes: [{ color: '$Accent', width: 14 }] }] })
  return { instance, dark: dark.id as string, bell }
}
