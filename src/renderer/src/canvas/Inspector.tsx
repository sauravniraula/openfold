import { ALargeSmall, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, Baseline, Blend, Bold, BringToFront, Component, Contrast, Copy, Group, Keyboard, LetterSpacing, LineHeight, Lock, LockOpen, SendToBack, SquareRoundCorner, Strikethrough, StrokeWidth, TextAlignCenter, TextAlignEnd, TextAlignStart, Trash2, Underline, Ungroup } from 'lucide-react'
import { memo, useRef } from 'react'
import { isFolder } from './arrange'
import { ArrangeActions } from './ArrangeActions'
import { withFrameContents, type Board, type BoardState } from './board'
import { freedom, isMain } from './components'
import { shortcut } from './ContextMenu'
import { bounds, scaleInto, translate, union } from './geometry'
import { isAuto, resized } from './layout'
import { ComponentControls, LayoutControls } from './LinkControls'
import { BOLD, MAX_LINE, MAX_LINES, MAX_SPACING, MIN_LINE, MIN_SPACING, SHAPES, type Box, type Dash, type El, type TextEl } from './model'
import { fitText, LINE_HEIGHT, refit, REFLOWS, restyle } from './svg'
import { panelInput, sameState } from './Toolbar'
import { ThemeControl, WithPalette } from './ColorControls'
import { colored } from './colors'
import { ICONS, Seg, Toggle } from './controls'
import { Bound, Color, Num, same } from './fields'
import { FontPicker } from './FontPicker'
import { SizeControls, TitleControl } from './FrameControls'
import { AddEffect, AddStroke, BlendControl, Corners, cornerToggle, DASHES, Effects, FillStops, FillType, hasRadius, LineEnds, sidesToggle, Strokes, StrokeSide } from './LookControls'
import { ClipControl, ImageControls } from './ImageControls'
import { ShapeActions } from './ShapeControls'
import { looks } from './text'
import { painted, rangeIn, toggleText } from './TextEditor'
import { VariableRows } from './Variables'
import { VectorControls } from './VectorControls'

const SHAPE_TOOLS = new Set<string>([...SHAPES, 'round-rect', 'pen'])
const STROKE_TOOLS = new Set(['line', 'arrow', 'curve', 'elbow', 'draw'])
/** Elements with an outline around a fill. Either can be left out. */
const isArea = (e: El) => e.type === 'shape' || (e.type === 'path' && e.closed)
/** Whether it is still something without its stroke. */
const canBeBare = (e: El) => isArea(e) || e.type === 'frame'
/** Lines and drawings are nothing but stroke, so they cannot go down to zero like a shape's outline. */
const THINNEST = 0.5

const SHORTCUTS = [['Pan', 'Space + drag, scroll'], ['Zoom', '⌘/Ctrl + scroll, pinch'], ['Duplicate', '⌥/Alt + drag'], ['Skip snapping', 'Hold ⌘/Ctrl'], ['Keep ratio', 'Hold Shift'], ['Group', '⌘/Ctrl + G'], ['Flip', 'Shift + H, Shift + V'], ['Turn by 90°', 'Shift + R'], ['Union, subtract', '⌥/Alt + Shift + U, S'], ['Intersect, exclude', '⌥/Alt + Shift + I, E'], ['Flatten, mask', '⌥/Alt + Shift + F, M'], ['Auto layout', 'Shift + A'], ['Create component', '⌥⌘K/Ctrl + Alt + K'], ['Copy for AI', '⇧⌘C/Ctrl + Shift + C'], ['All actions', 'Right-click'], ['Fit', 'Shift + 1'], ['Edit text or docs', 'Double-click'], ['Bold, underline', '⌘/Ctrl + B, U'], ['Strikethrough', '⌘/Ctrl + Shift + X'], ['Edit path points', 'Double-click']]

export const Inspector = memo(function Inspector({ board, state }: { board: Board; state: BoardState }) {
  const sel = board.selected()
  const free = sel.filter((e) => !e.locked), ids = free.map((e) => e.id)
  const one = sel.length === 1 ? sel[0] : null
  const locked = sel.length > 0 && !free.length
  // Edits skip locked elements, so the values shown are those of the elements an edit would reach.
  const items = locked ? sel : free
  const having = <K extends string>(k: K) => items.filter((e): e is Extract<El, Record<K, unknown>> => k in e)

  /** Where the running slider or picker drag left the board. */
  const drag = useRef<{ key: string; elements: El[]; background: string; colors: BoardState['colors'] } | null>(null)
  const endDrag = () => { drag.current = null }
  /** Makes a whole drag one undo step. Any other change in between, such as undo, starts a new step. */
  const dragStep = (key: string, fn: () => void) => {
    const s = board.get(), d = drag.current
    if (d?.key !== key || d.elements !== s.elements || d.background !== s.background || d.colors !== s.colors) board.mark()
    fn()
    drag.current = { key, ...board.snapshot() }
  }
  const change = (name: string, fn: (e: El) => El, live = false) => {
    if (!ids.length) return
    const key = `${name}:${ids.join()}`, set = new Set(ids)
    if (live) dragStep(key, () => board.update((els) => els.map((e) => (set.has(e.id) ? fn(e) : e))))
    else board.patch(ids, fn, key)
  }
  const setDefault = (p: Partial<BoardState['style']>) => board.set({ style: { ...board.get().style, ...p } })

  const drawing = !sel.length && (SHAPE_TOOLS.has(state.tool) || STROKE_TOOLS.has(state.tool))
  if (!sel.length && !drawing) {
    const setBackground = (background: string, live?: boolean) => {
      if (live) return dragStep('background', () => board.set({ background }))
      board.commit((e) => e)
      board.set({ background })
    }
    return (
      <aside className="panel inspector" aria-label="Properties" {...panelInput}>
        <h2>{state.pages.find((p) => p.id === state.page)?.name}</h2>
        <section><Color label="Background" icon={ICONS.fill} value={state.background} onPick={endDrag} onChange={setBackground} /></section>
        <VariableRows board={board} />
        <section>
          <details><summary title="Shortcuts" aria-label="Shortcuts"><Keyboard size={16} /></summary><dl>{SHORTCUTS.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>
        </section>
      </aside>
    )
  }

  const btn = (label: string, Icon: typeof Copy, fn: () => void, { pressed, disabled, keys }: { pressed?: boolean; disabled?: boolean; keys?: string } = {}) =>
    <button key={label} title={keys ? `${label} (${shortcut(keys)})` : label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={fn}><Icon size={16} /></button>

  // A single element shows its own box, and an instance that can have a size of its own that of its frame. Several show the box around them, as on the canvas.
  const own = board.sized(items)
  const box: Box | null = own ?? (one ? (one.type === 'line' ? null : one) : union(items.map(bounds)))
  const move = (key: 'x' | 'y', to: number) => {
    // Whatever sits on a frame moves with it, as when dragging.
    const moving = withFrameContents(board.get().elements, ids)
    const dx = key === 'x' ? to - box!.x : 0, dy = key === 'y' ? to - box!.y : 0
    board.patch([...moving], (e) => translate(e, dx, dy, moving), `${key}:${ids.join()}`)
  }
  const size = (key: 'w' | 'h', to: number) => {
    const from = box!
    if (own) board.patch([own.id], (e) => resized(e, key === 'w' ? to : e.w, key === 'h' ? to : e.h), `${key}:${own.id}`)
    else if (one) change(key, (e) => refit(resized(e, key === 'w' ? to : e.w, key === 'h' ? to : e.h)))
    else if (from[key]) change(key, (e) => refit(scaleInto(e, from, { x: from.x, y: from.y, w: from.w, h: from.h, [key]: to })))
  }
  const smallest = one?.type === 'doc' ? 120 : 1

  const fills = having('fill').filter((e) => e.type !== 'path' || e.closed), strokes = having('stroke'), dashes = having('dash'), texts = having('fontSize'), rounded = items.filter(hasRadius)
  // The outline of a frame says nothing about how new shapes should look.
  const framed = strokes.length > 0 && strokes.every((e) => e.type === 'frame')
  const lines = items.filter((e) => e.type === 'line')
  // Grouping exactly what one folder holds would only wrap it in another folder.
  const whole = state.groups.length > 0 && isFolder(state.elements, state.groups, ids)
  const { style, tool } = state
  // What auto layout or a main component decides cannot be typed in.
  const can = freedom(state, items), main = isMain(state, ids)
  const setText = (key: string, p: Partial<TextEl>, live?: boolean) => {
    const reflows = (REFLOWS as readonly string[]).includes(key)
    change(key, (e) => (!('fontSize' in e) ? e : !reflows ? ({ ...e, ...p } as El) : e.type === 'text' ? restyle(e, p) : fitText(e, { ...e, ...p } as typeof e)), live)
  }
  // While a part of a text is selected in the editor, its look is what is shown and changed.
  const range = rangeIn(state, one?.id), look = texts.map((e) => looks(e, range)), weight = same(look.map((l) => l.weight)), ink = same(look.map((l) => l.color))
  const paint = (key: string, p: Parameters<typeof painted>[2], live?: boolean) => change(range ? `${key}-${range.from}-${range.to}` : key, (e) => ('fontSize' in e ? painted(e, range, p) : e), live)
  const align = same(texts.map((e) => e.align))
  const strokeMin = (drawing ? SHAPE_TOOLS.has(tool) : strokes.some(canBeBare)) ? 0 : THINNEST
  const opacity = drawing ? style.opacity : same(items.map((e) => e.opacity))
  const setOpacity = (v: number) => { if (drawing) setDefault({ opacity: v }); else change('opacity', (e) => ({ ...e, opacity: v })) }

  return (
    <WithPalette board={board} colors={state.colors}><Bound value={{ board, items }}><aside className="panel inspector" aria-label="Properties" {...panelInput}>
      <h2>{drawing ? 'New element style' : one ? board.label(one) : `${sel.length} selected`}</h2>
      {sel.length > 0 && <div className="row">
        {btn('Bring to front', BringToFront, () => board.order('front'), { disabled: locked })}{btn('Send to back', SendToBack, () => board.order('back'), { disabled: locked })}
        {btn('Duplicate', Copy, () => board.duplicate())}
        {free.length > 1 && !whole && btn('Group', Group, () => board.group(), { keys: 'Mod+G' })}{free.some((e) => e.groupId) && btn('Ungroup', Ungroup, () => board.ungroup(), { keys: 'Shift+Mod+G' })}
        {!items.some((e) => e.source) && !main && btn('Create component', Component, () => board.createComponent(), { disabled: locked, keys: 'Alt+Mod+K' })}
        {btn(locked ? 'Unlock' : 'Lock', locked ? Lock : LockOpen, () => board.setFlag(items.map((e) => e.id), 'locked', !locked))}
        {btn('Delete', Trash2, board.remove, { disabled: locked })}
      </div>}
      {locked && <p className="muted">Locked. Unlock to make changes.</p>}
      {free.length > 0 && free.length < sel.length && <p className="muted">{sel.length - free.length} locked and won’t change.</p>}
      <fieldset role="presentation" disabled={locked} style={{ display: 'contents' }}>
        {sel.length > 0 && <ComponentControls board={board} items={items} />}
        {(box || free.length > 0) && <section>
          {free.length > 1 && (can.size || (can.whole && !whole)) && <div className="row" role="group" aria-label="Align">
            {btn('Align left', AlignStartVertical, () => board.align('left'))}{btn('Align horizontal centers', AlignCenterVertical, () => board.align('centerX'))}{btn('Align right', AlignEndVertical, () => board.align('right'))}
            {btn('Align top', AlignStartHorizontal, () => board.align('top'))}{btn('Align vertical centers', AlignCenterHorizontal, () => board.align('centerY'))}{btn('Align bottom', AlignEndHorizontal, () => board.align('bottom'))}
            {free.length > 2 && <>{btn('Distribute horizontally', AlignHorizontalSpaceBetween, () => board.distribute('x'))}{btn('Distribute vertically', AlignVerticalSpaceBetween, () => board.distribute('y'))}</>}
          </div>}
          {free.length > 0 && can.size && <ArrangeActions board={board} several={free.length > 1 && !whole} />}
          {free.length > 0 && can.size && <ShapeActions board={board} />}
          {box && <div className="grid2">
            <Num label="X" value={box.x} disabled={!can.move} onChange={(v) => move('x', v)} />
            <Num label="Y" value={box.y} disabled={!can.move} onChange={(v) => move('y', v)} />
            <Bound value={{ board, items: own ? [own] : items }}>
              <Num label="W" name="Width" slot="w" value={box.w} min={smallest} disabled={!can.size && !own} onChange={(v) => size('w', v)} />
              {/* The height of a text box follows from its text. */}
              {one?.type !== 'text' && <Num label="H" name="Height" slot="h" value={box.h} min={smallest} disabled={!can.size && !own} onChange={(v) => size('h', v)} />}
            </Bound>
            {one && <Num label="Angle" name="Rotation" icon={ICONS.angle} value={one.rotation} disabled={!can.size} onChange={(v) => change('rotation', (e) => ({ ...e, rotation: ((v % 360) + 360) % 360 }))} />}
            {rounded.length > 0 && <Num label="Radius" icon={SquareRoundCorner} after={cornerToggle({ items: rounded, change })} slot="radius" value={rounded.some((e) => 'radii' in e && e.radii) ? null : same(rounded.map((e) => e.radius ?? 0))} min={0} onChange={(radius) => change('radius', (e) => (hasRadius(e) ? ({ ...e, radius, ...('radii' in e ? { radii: undefined } : {}) } as El) : e))} />}
          </div>}
          {/* Frames with auto layout have this among its settings. */}
          {(own || (can.size && !items.some(isAuto))) && <SizeControls board={board} items={own ? [own] : items} of="Element" />}
          <Corners items={rounded} change={change} />
        </section>}
        {sel.length > 0 && <LayoutControls board={board} items={items} />}
        {(drawing ? SHAPE_TOOLS.has(tool) : fills.length > 0) && <section>{fills.some((e) => 'gradient' in e && e.gradient) ? <FillStops items={fills} change={change} onPick={endDrag} /> : <Color label="Fill" icon={ICONS.fill} none={drawing || fills.some(isArea)} value={drawing ? style.fill : same(fills.map((e) => e.fill))} link={drawing ? undefined : same(fills.map((e) => e.refs?.fill))} onPick={endDrag} onChange={(fill, live, ref) => {
          // New shapes are outlines, unless a fill was picked for them. Only shapes can go without one.
          if (drawing) setDefault({ fill })
          change('fill', (e) => ('fill' in e && (fill !== 'none' || isArea(e)) ? colored(e, 'fill', fill, ref) : e), live)
        }}><FillType items={fills} change={change} /></Color>}{items.every((e) => e.type === 'frame') && items.length > 0 && <div className="line"><ThemeControl items={items} change={change} /><ClipControl items={items} change={change} /><TitleControl items={items} change={change} /></div>}</section>}
        <ImageControls board={board} items={items} change={change} />
        {(drawing || strokes.length > 0) && <section>
          <Color label="Stroke" icon={ICONS.stroke} value={drawing ? style.stroke : same(strokes.map((e) => e.stroke))} link={drawing ? undefined : same(strokes.map((e) => e.refs?.stroke))} onPick={endDrag} onChange={(stroke, live, ref) => {
            if (!framed) setDefault({ stroke })
            change('stroke', (e) => ('stroke' in e ? colored(e, 'stroke', stroke, ref) : e), live)
          }}><StrokeSide items={drawing ? [] : items.filter(canBeBare)} change={change} /></Color>
          <div className="line">
            <Num label="Width" name="Stroke width" icon={StrokeWidth} after={drawing ? undefined : sidesToggle({ items: items.filter(canBeBare), change })} slot="strokeWidth" value={drawing ? style.strokeWidth : same(strokes.map((e) => e.strokeWidth))} min={strokeMin} onChange={(strokeWidth) => {
              if (!framed) setDefault({ strokeWidth })
              change('strokeWidth', (e) => ('stroke' in e ? { ...e, strokeWidth: canBeBare(e) ? strokeWidth : Math.max(THINNEST, strokeWidth), ...('strokeWidths' in e ? { strokeWidths: undefined } : {}) } : e))
            }} />
            {(drawing ? tool !== 'draw' : dashes.length > 0) && <Seg<Dash> label="Stroke style" value={drawing ? style.dash : same(dashes.map((e) => e.dash))} options={DASHES} onChange={(dash) => {
              if (!framed) setDefault({ dash })
              change('dash', (x) => ('dash' in x ? { ...x, dash } : x))
            }} />}
            {!drawing && <AddStroke items={items} change={change} />}
          </div>
          {!drawing && <Strokes items={items} change={change} onPick={endDrag} />}
          <LineEnds items={drawing ? [] : items} change={change} />
          <VectorControls board={board} state={state} items={items}>{lines.length > 0 && (['startArrow', 'endArrow'] as const).map((k) => {
            const on = same(lines.map((e) => !!e[k]))
            return <Toggle key={k} label={k === 'startArrow' ? 'Start arrow' : 'End arrow'} icon={ICONS[k]} on={on} onChange={(on) => change(k, (e) => (e.type === 'line' ? { ...e, [k]: on } : e))} />
          })}</VectorControls>
        </section>}
        {texts.length > 0 && <section aria-label={range ? 'Selected text' : undefined} onMouseDown={(e) => {
          // Pressing a button must not take the selection out of the text. The panel would.
          if (state.editing?.mode === 'text' && (e.target as Element).closest('button')) { e.preventDefault(); e.stopPropagation() }
        }}>
          <Color label="Text" icon={Baseline} value={ink} link={same(look.map((l) => l.ref))} onPick={endDrag} onChange={(color, live, ref) => paint('color', { color, ref }, live)} />
          <FontPicker value={texts.every((e) => e.font === texts[0].font) ? texts[0].font : null} onChange={(font) => { if (texts.some((e) => e.font !== font)) setText('font', { font }) }} />
          <div className="grid2">
            <Num label="Size" name="Text size" icon={ALargeSmall} slot="fontSize" value={same(texts.map((e) => e.fontSize))} min={4} onChange={(fontSize) => setText('fontSize', { fontSize })} />
            <Num label="Weight" name="Text weight" icon={Bold} value={weight} min={1} max={1000} step={100} onChange={(w) => paint('weight', { weight: Math.round(w) })} />
            <Num label="Line" name="Line height" icon={LineHeight} value={same(texts.map((e) => e.lineHeight ?? LINE_HEIGHT))} min={MIN_LINE} max={MAX_LINE} step={0.05} onChange={(lineHeight) => setText('lineHeight', { lineHeight: lineHeight === LINE_HEIGHT ? undefined : lineHeight })} />
            <Num label="Space %" name="Letter spacing" icon={LetterSpacing} value={same(texts.map((e) => (e.letterSpacing ?? 0) * 100))} min={MIN_SPACING * 100} max={MAX_SPACING * 100} step={0.5} onChange={(v) => setText('letterSpacing', { letterSpacing: v / 100 || undefined })} />
            <Num label="Lines" name="Maximum lines" icon={ICONS.lines} none="All" value={same(texts.map((e) => e.maxLines ?? 0))} min={0} max={MAX_LINES} onChange={(v) => setText('maxLines', { maxLines: Math.round(v) || undefined })} />
          </div>
          <div className="row">
            {btn('Bold', Bold, () => toggleText(board, 'bold'), { pressed: look.every((l) => (l.weight ?? 0) >= BOLD) })}
            {btn('Underline', Underline, () => toggleText(board, 'underline'), { pressed: look.every((l) => l.underline) })}
            {btn('Strikethrough', Strikethrough, () => toggleText(board, 'strike'), { pressed: look.every((l) => l.strike) })}<i />
            {([['left', TextAlignStart], ['center', TextAlignCenter], ['right', TextAlignEnd]] as const).map(([a, Icon]) => btn(`Text ${a}`, Icon, () => { if (align !== a) setText('align', { align: a }) }, { pressed: align === a }))}
          </div>
        </section>}
        <section>
          <div className="line ends">
            <Num label="Opacity" icon={Contrast} value={opacity === null ? null : Math.round(opacity * 100)} min={5} max={100} onChange={(v) => setOpacity(v / 100)} />
            {!drawing && <BlendControl items={items} change={change} icon={Blend} />}
            {!drawing && <AddEffect items={items} change={change} />}
          </div>
          {!drawing && <Effects items={items} change={change} onPick={endDrag} />}
        </section>
      </fieldset>
    </aside></Bound></WithPalette>
  )
}, sameState('elements', 'groups', 'background', 'colors', 'sizes', 'fonts', 'pages', 'page', 'selection', 'tool', 'style', 'editing', 'textRange'))
