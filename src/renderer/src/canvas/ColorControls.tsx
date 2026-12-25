import { Moon, Sun, SunMoon } from 'lucide-react'
import { useMemo } from 'react'
import type { Board } from './board'
import type { BoardColor } from './colors'
import { Seg } from './controls'
import { Palette, same } from './fields'
import type { El, FrameEl } from './model'

/** Offers the named colours of a board to every colour field inside. */
export function WithPalette({ board, colors, children }: { board: Board; colors: BoardColor[]; children: React.ReactNode }) {
  const palette = useMemo(() => ({ board, colors, add: (color: string, use: (id: string) => void) => {
    // Naming a colour and using it is one step to undo.
    const id = board.addColor(color), at = board.point()
    use(id)
    board.squash(at)
  } }), [board, colors])
  return <Palette.Provider value={palette}>{children}</Palette.Provider>
}

/** Which values named colours have on a frame. */
export function ThemeControl({ items, change }: { items: El[]; change: (name: string, fn: (e: El) => El) => void }) {
  const frames = items.filter((e): e is FrameEl => e.type === 'frame')
  if (!frames.length || frames.length < items.length) return null
  return <Seg label="Theme" value={same(frames.map((e) => e.theme ?? 'around'))} options={[['around', 'As around it', SunMoon], ['light', 'Light', Sun], ['dark', 'Dark', Moon]]} onChange={(theme) =>
    change('theme', (e) => (e.type === 'frame' ? { ...e, theme: theme === 'around' ? undefined : theme } : e))} />
}
