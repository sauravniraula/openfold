import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceBetween, ArrowDown, ArrowRight, BetweenHorizontalStart, BetweenVerticalStart, Component, Diamond, Layers2, LayoutList, Locate, RotateCcw, SquarePadding, Unlink, X } from 'lucide-react'
import { useState } from 'react'
import type { Board } from './board'
import { instanceAt } from './components'
import { shortcut } from './ContextMenu'
import { ICONS, Pick, Seg } from './controls'
import { Num, same } from './fields'
import { SizeControls } from './FrameControls'
import { MAX_SPACE, type AutoLayout } from './links'
import { groupPaths, type El, type FrameEl } from './model'
import { canCombine, mainsOf, variantName, variantsOf } from './variants'

/** Auto layout and components in the properties panel. `items` are the selected elements an edit would reach. */

const SIDES = [['Left', 3], ['Right', 1], ['Top', 0], ['Bottom', 2]] as const
const ALIGN = {
  vertical: [['start', 'Align children left', AlignStartVertical], ['center', 'Center children', AlignCenterVertical], ['end', 'Align children right', AlignEndVertical]],
  horizontal: [['start', 'Align children to the top', AlignStartHorizontal], ['center', 'Center children', AlignCenterHorizontal], ['end', 'Align children to the bottom', AlignEndHorizontal]]
} as const
const DISTRIBUTE = {
  vertical: [['start', 'At the start', AlignVerticalJustifyStart], ['center', 'Centered', AlignVerticalJustifyCenter], ['end', 'At the end', AlignVerticalJustifyEnd], ['space-between', 'Space between', AlignVerticalSpaceBetween]],
  horizontal: [['start', 'At the start', AlignHorizontalJustifyStart], ['center', 'Centered', AlignHorizontalJustifyCenter], ['end', 'At the end', AlignHorizontalJustifyEnd], ['space-between', 'Space between', AlignHorizontalSpaceBetween]]
} as const

export function LayoutControls({ board, items }: { board: Board; items: El[] }) {
  const [sides, setSides] = useState(false)
  const frames = items.filter((e): e is FrameEl => e.type === 'frame' && !e.source), on = frames.filter((e): e is FrameEl & { layout: AutoLayout } => !!e.layout)
  if (!frames.length || frames.length < items.length || (frames.length > 1 && on.length < frames.length)) return null
  if (!on.length) return <section><div className="row"><button aria-label="Auto layout" title={`Auto layout (${shortcut('Shift+A')})`} onClick={() => board.autoLayout()}><LayoutList size={16} /></button></div></section>
  const ids = on.map((e) => e.id), all = <K extends keyof AutoLayout>(k: K) => same(on.map((e) => e.layout[k]))
  const set = (p: Partial<AutoLayout>) => board.setLayout(ids, p, `layout-${Object.keys(p)[0]}:${ids.join()}`)
  const pads = on.map((e) => e.layout.padding), pad = [0, 1, 2, 3].map((i) => same(pads.map((p) => p[i]))), even = pads.every((p) => p.every((v) => v === p[0])), each = sides || !even
  const direction = all('direction'), sidesName = each ? 'Same padding on all sides' : 'Padding for each side', limit = (v: number) => Math.min(MAX_SPACE, v)
  return (
    <section className="auto-layout" role="group" aria-label="Auto layout">
      <div className="line apart">
        <Seg<AutoLayout['direction']> label="Direction" value={direction} options={[['vertical', 'Vertical', ArrowDown], ['horizontal', 'Horizontal', ArrowRight]]} onChange={(v) => set({ direction: v })} />
        <Seg<AutoLayout['align']> label="Align children" value={all('align')} options={ALIGN[direction ?? 'vertical']} onChange={(v) => set({ align: v })} />
        <button className="end" aria-label="Remove auto layout" title={`Remove auto layout (${shortcut('Alt+Shift+A')})`} onClick={() => board.setLayout(ids, null)}><X size={14} /></button>
      </div>
      <Seg<AutoLayout['distribute']> label="Distribute children" value={all('distribute')} options={DISTRIBUTE[direction ?? 'vertical']} onChange={(v) => set({ distribute: v })} />
      <div className="grid2">
        <Num label="Gap" slot="gap" icon={direction === 'horizontal' ? BetweenVerticalStart : BetweenHorizontalStart} value={all('gap')} min={0} disabled={all('distribute') === 'space-between'} onChange={(v) => set({ gap: limit(v) })} />
        <Num label="Padding" slot="padding" icon={SquarePadding} value={even ? pad[0] : null} min={0} onChange={(v) => set({ padding: Array(4).fill(limit(v)) as AutoLayout['padding'] })}
          after={<button className="after" title={sidesName} aria-label={sidesName} aria-pressed={each} onClick={() => { if (!even) set({ padding: Array(4).fill(pad[0] ?? 0) as AutoLayout['padding'] }); setSides(!each) }}><ICONS.sides size={13} /></button>} />
      </div>
      {each && <div className="grid4">
        {SIDES.map(([label, i]) => <Num key={label} label={label[0]} name={`${label} padding`} value={pad[i]} min={0} onChange={(v) => {
          board.patch(ids, (e) => (e.type === 'frame' && e.layout ? { ...e, layout: { ...e.layout, padding: e.layout.padding.map((p, k) => (k === i ? limit(v) : p)) as AutoLayout['padding'] } } : e), `padding-${i}:${ids.join()}`)
        }} />)}
      </div>}
      <SizeControls board={board} items={on} of="Frame" />
    </section>
  )
}

export function ComponentControls({ board, items }: { board: Board; items: El[] }) {
  const { groups } = board.get(), inside = instanceAt(groups), path = groupPaths(groups)
  // The main component of an instance can be on another page.
  const everywhere = board.allGroups()
  const instances = items.length && items.every((e) => e.source) ? [...new Set(items.map((e) => inside(e.groupId)))] : []
  const main = !instances.length && items.length ? groups.find((g) => g.component && items.every((e) => path(e.groupId).includes(g.id))) : undefined
  const mains = !instances.length && !main ? mainsOf(board.get(), items) : []
  if (canCombine(groups, mains)) return <section role="group" aria-label="Component"><div className="row"><button aria-label="Combine as variants" title="Combine as variants" onClick={() => board.combineVariants()}><Layers2 size={16} /></button></div></section>
  if (!instances.length && !main) return null
  // Instances of different variants of one component can be switched together.
  const used = main ? [main.id] : instances.map((g) => g!.instance!), variants = variantsOf(everywhere, used[0]), together = variants.length > 0 && used.every((id) => variants.some((v) => v.id === id))
  const of = same(instances.map((g) => g?.instance)), count = main && everywhere.filter((g) => g.instance === main.id).length
  return (
    <section role="group" aria-label="Component">
      <div className="component-name">
        <span className="lead" role="img" aria-label={main ? 'Main component' : 'Instance'} title={main ? 'Main component' : 'Instance'}>{main ? <Component size={14} /> : <Diamond size={14} />}</span>
        <span className="grow">{main ? main.name : of ? everywhere.find((g) => g.id === of)?.name : `${instances.length} instances`}</span>
        {main && <span className="muted" title={count === 1 ? 'Used once' : `Used ${count} times`}>{count}</span>}
      </div>
      {together && !main && <Pick label="Variant" icon={Layers2} value={same(used) ?? ''} options={variants.map((v) => [v.id, variantName(everywhere, v)])} onChange={(v) => board.switchVariant(v)} />}
      {together && main && <p className="muted">{variantName(everywhere, main)}, one of {variants.length} variants</p>}
      {instances.length > 0 && <div className="row">
        <button aria-label="Go to main component" title="Go to main component" disabled={!of} onClick={() => board.goToMain()}><Locate size={16} /></button>
        <button aria-label="Reset overrides" title="Reset overrides" disabled={!items.some((e) => e.overrides)} onClick={() => board.resetOverrides()}><RotateCcw size={16} /></button>
        <button aria-label="Detach instance" title={`Detach instance (${shortcut('Alt+Mod+B')})`} onClick={() => board.detach()}><Unlink size={16} /></button>
      </div>}
    </section>
  )
}
