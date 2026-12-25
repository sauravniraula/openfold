import type { Box, ImageEl } from './model'

/**
 * How a picture lies in its box. The stored picture never changes. `crop` is the part of it that fills the box, as shares of
 * its size, so nothing has to know how large the picture is to draw it.
 */

/** The size of a picture in pixels. */
export async function pictureSize(src: string): Promise<{ w: number; h: number }> {
  // `decode` can wait for a repaint that never comes while the window is hidden; loading does not.
  const img = new Image()
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('This picture cannot be read.')); img.src = src })
  return { w: img.naturalWidth || 300, h: img.naturalHeight || 300 }
}
/** The largest part from the middle of a picture that has the proportions of a box. */
export function cropFor(box: { w: number; h: number }, picture: { w: number; h: number }): Box {
  const k = Math.max(box.w / picture.w, box.h / picture.h), w = Math.min(1, box.w / (picture.w * k)), h = Math.min(1, box.h / (picture.h * k))
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
}
const SMALLEST = 0.001
/** Keeps a crop on the picture. */
export function onPicture({ x, y, w, h }: Box): Box {
  const width = Math.max(SMALLEST, Math.min(1, w)), height = Math.max(SMALLEST, Math.min(1, h))
  return { x: Math.max(0, Math.min(1 - width, x)), y: Math.max(0, Math.min(1 - height, y)), w: width, h: height }
}
/** How many times larger than needed to fill the box a cropped picture is. */
export const zoomOf = (c: Box): number => 1 / Math.max(c.w, c.h)
/** Zooms in on the middle of what shows. */
export function zoomed(c: Box, zoom: number): Box {
  const k = zoomOf(c) / Math.max(1, zoom), w = c.w * k, h = c.h * k
  return onPicture({ x: c.x + (c.w - w) / 2, y: c.y + (c.h - h) / 2, w, h })
}
/** Where the crop is between one edge of the picture and the other, from 0 to 1. */
export const slide = (c: Box, axis: 'x' | 'y'): number => { const room = 1 - (axis === 'x' ? c.w : c.h); return room < 1e-6 ? 0.5 : c[axis] / room }
export const slid = (c: Box, axis: 'x' | 'y', to: number): Box => onPicture({ ...c, [axis]: (1 - (axis === 'x' ? c.w : c.h)) * to })

/** Where the whole picture is, relative to the box. It reaches past the box where a part of it is cut off. */
export function pictureBox(e: ImageEl, picture: { w: number; h: number }): Box {
  if (e.crop) { const w = e.w / e.crop.w, h = e.h / e.crop.h; return { x: -e.crop.x * w, y: -e.crop.y * h, w, h } }
  if (!e.fit) return { x: 0, y: 0, w: e.w, h: e.h }
  const k = Math[e.fit === 'fill' ? 'max' : 'min'](e.w / picture.w, e.h / picture.h), w = picture.w * k, h = picture.h * k
  return { x: (e.w - w) / 2, y: (e.h - h) / 2, w, h }
}

export type Fit = 'stretch' | 'fill' | 'fit' | 'crop'
export const fitOf = (e: ImageEl): Fit => (e.crop ? 'crop' : (e.fit ?? 'stretch'))
