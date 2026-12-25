import type { Board } from './board'
import { Num, same } from './fields'
import { cropFor, fitOf, pictureSize, slid, slide, zoomed, zoomOf, type Fit } from './images'
import type { Box, El, FrameEl, ImageEl } from './model'

/** How pictures lie in their boxes, and whether frames cut off what is on them, in the properties panel. */
interface Props { items: El[]; change: (name: string, fn: (e: El) => El) => void }

export function ImageControls({ board, items, change }: Props & { board: Board }) {
  const images = items.filter((e): e is ImageEl => e.type === 'image')
  if (!images.length || images.length < items.length) return null
  const crops = images.flatMap((e) => e.crop ?? []), all = crops.length === images.length
  const set = async (fit: Fit) => {
    if (fit !== 'crop') return change('fit', (e) => (e.type === 'image' ? { ...e, fit: fit === 'stretch' ? undefined : fit, crop: undefined } : e))
    const sizes = new Map(await Promise.all(images.filter((e) => !e.crop).map(async (e) => [e.id, await pictureSize(e.src).catch(() => null)] as const)))
    // The board may have changed while the pictures were read.
    board.patch([...sizes.keys()], (e) => { const size = sizes.get(e.id); return e.type === 'image' && size && !e.locked ? { ...e, fit: undefined, crop: cropFor(e, size) } : e })
  }
  const crop = (key: string, fn: (c: Box) => Box) => change(`crop-${key}`, (e) => (e.type === 'image' && e.crop ? { ...e, crop: fn(e.crop) } : e))
  const part = (axis: 'x' | 'y') => same(crops.map((c) => Math.round(slide(c, axis) * 1000) / 10))
  return <section role="group" aria-label="Image">
    <label className="pick"><span>Image</span><select aria-label="Image fit" value={same(images.map(fitOf)) ?? ''} onChange={(e) => { void set(e.target.value as Fit); e.target.blur() }}>
      <option value="" hidden disabled>Mixed</option><option value="stretch">Stretch</option><option value="fill">Fill</option><option value="fit">Fit</option><option value="crop">Crop</option>
    </select></label>
    {all && <div className="grid2">
      <Num label="Zoom %" name="Crop zoom" min={100} max={100_000} step={10} value={same(crops.map((c) => Math.round(zoomOf(c) * 1000) / 10))} onChange={(v) => crop('zoom', (c) => zoomed(c, v / 100))} /><span />
      <Num label="X %" name="Crop X" min={0} max={100} step={5} value={part('x')} disabled={crops.every((c) => c.w > 0.9999)} onChange={(v) => crop('x', (c) => slid(c, 'x', v / 100))} />
      <Num label="Y %" name="Crop Y" min={0} max={100} step={5} value={part('y')} disabled={crops.every((c) => c.h > 0.9999)} onChange={(v) => crop('y', (c) => slid(c, 'y', v / 100))} />
    </div>}
  </section>
}

export function ClipControl({ items, change }: Props) {
  const frames = items.filter((e): e is FrameEl => e.type === 'frame'), on = frames.every((e) => e.clip)
  if (!frames.length || frames.length < items.length) return null
  return <div className="checks"><label><input type="checkbox" checked={on} ref={(el) => { if (el) el.indeterminate = !on && frames.some((e) => e.clip) }} onChange={(ev) => {
    change('clip', (e) => (e.type === 'frame' ? { ...e, clip: on ? undefined : true } : e))
    ev.target.blur()
  }} />Clip content</label></div>
}
