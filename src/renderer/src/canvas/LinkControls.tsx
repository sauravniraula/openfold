import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDown, ArrowRight, Component, Diamond, Layers2, LayoutList, Locate, RotateCcw, Scan, Unlink, X } from 'lucide-react'
import { useState } from 'react'
import type { Board } from './board'
import { instanceAt } from './components'
import { shortcut } from './ContextMenu'
import { Num, same } from './fields'
import { MAX_SPACE, type AutoLayout } from './links'
import { groupPaths, type El, type FrameEl } from './model'
import { canCombine, mainsOf, variantName, variantsOf } from './variants'

/** Auto layout and components in the properties panel. `items` are the selected elements an edit would reach. */

const SIDES = [['Left', 3], ['Right', 1], ['Top', 0], ['Bottom', 2]] as const
const ALIGN = {
  vertical: [['start', 'Align children left', AlignStartVertical], ['center', 'Center children', AlignCenterVertical], ['end', 'Align children right', AlignEndVertical]],
  horizontal: [['start', 'Align children to the top', AlignStartHorizontal], ['center', 'Center children', AlignCenterHorizontal], ['end', 'Align children to the bottom', AlignEndHorizontal]]
} as const

export function LayoutControls({ board, items }: { board: Board; items: El[] }) {
  const [sides, setSides] = useState(false)
  const frames = items.filter((e): e is FrameEl => e.type === 'frame' && !e.source), on = frames.filter((e): e is FrameEl & { layout: AutoLayout } => !!e.layout)
  if (!frames.length || frames.length < items.length || (frames.length > 1 && on.length < frames.length)) return null
  if (!on.length) return <section><button className="button wide" title={`Auto layout (${shortcut('Shift+A')})`} onClick={() => board.autoLayout()}><LayoutList size={14} />Auto layout</button></section>
  const ids = on.map((e) => e.id), all = <K extends keyof AutoLayout>(k: K) => same(on.map((e) => e.layout[k]))
  const set = (p: Partial<AutoLayout>) => board.setLayout(ids, p, `layout-${Object.keys(p)[0]}:${ids.join()}`)
  const pads = on.map((e) => e.layout.padding), pad = [0, 1, 2, 3].map((i) => same(pads.map((p) => p[i]))), even = pads.every((p) => p.every((v) => v === p[0])), each = sides || !even
  const direction = all('direction'), limit = (v: number) => Math.min(MAX_SPACE, v)
  const icon = (label: string, Icon: typeof X, pressed: boolean, run: () => void) => <button key={label} title={label} aria-label={label} aria-pressed={pressed} onClick={run}><Icon size={16} /></button>
  const pick = <K extends 'distribute' | 'width' | 'height'>(k: K, label: string, options: readonly (readonly [AutoLayout[K], string])[]) =>
    <select aria-label={label} value={all(k) ?? ''} onChange={(e) => { set({ [k]: e.target.value } as Partial<AutoLayout>); e.target.blur() }}>
      <option value="" hidden disabled>Mixed</option>{options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  return (
    <section className="auto-layout" role="group" aria-label="Auto layout">
      <header><h3>Auto layout</h3><button aria-label="Remove auto layout" title={`Remove auto layout (${shortcut('Alt+Shift+A')})`} onClick={() => board.setLayout(ids, null)}><X size={13} /></button></header>
      <div className="row">
        {icon('Vertical', ArrowDown, direction === 'vertical', () => set({ direction: 'vertical' }))}
        {icon('Horizontal', ArrowRight, direction === 'horizontal', () => set({ direction: 'horizontal' }))}
        <i />
        {ALIGN[direction ?? 'vertical'].map(([v, label, Icon]) => icon(label, Icon, all('align') === v, () => set({ align: v })))}
      </div>
      <label className="pick"><span>Distribute</span>{pick('distribute', 'Distribute children', [['start', 'At the start'], ['center', 'Centered'], ['end', 'At the end'], ['space-between', 'Space between']])}</label>
      <div className="grid2">
        <Num label="Gap" value={all('gap')} min={0} disabled={all('distribute') === 'space-between'} onChange={(v) => set({ gap: limit(v) })} />
        {!each && <Num label="Padding" value={pad[0]} min={0} onChange={(v) => set({ padding: Array(4).fill(limit(v)) as AutoLayout['padding'] })} />}
      </div>
      {each && <div className="grid2">
        {SIDES.map(([label, i]) => <Num key={label} label={label} name={`${label} padding`} value={pad[i]} min={0} onChange={(v) => {
          board.patch(ids, (e) => (e.type === 'frame' && e.layout ? { ...e, layout: { ...e.layout, padding: e.layout.padding.map((p, k) => (k === i ? limit(v) : p)) as AutoLayout['padding'] } } : e), `padding-${i}:${ids.join()}`)
        }} />)}
      </div>}
      <button className="button wide" onClick={() => { if (!even) set({ padding: Array(4).fill(pad[0] ?? 0) as AutoLayout['padding'] }); setSides(!each) }}><Scan size={14} />{each ? 'Same padding on all sides' : 'Padding for each side'}</button>
      <div className="grid2">
        {pick('width', 'Frame width', [['hug', 'Hug width'], ['fixed', 'Fixed width']])}
        {pick('height', 'Frame height', [['hug', 'Hug height'], ['fixed', 'Fixed height']])}
      </div>
    </section>
  )
}

export function ComponentControls({ board, items }: { board: Board; items: El[] }) {
  const { groups } = board.get(), inside = instanceAt(groups), path = groupPaths(groups)
  const instances = items.length && items.every((e) => e.source) ? [...new Set(items.map((e) => inside(e.groupId)))] : []
  const main = !instances.length && items.length ? groups.find((g) => g.component && items.every((e) => path(e.groupId).includes(g.id))) : undefined
  const mains = !instances.length && !main ? mainsOf(board.get(), items) : []
  if (canCombine(groups, mains)) return <section role="group" aria-label="Component"><button className="button wide" title="Makes them variants of one component" onClick={() => board.combineVariants()}><Layers2 size={14} />Combine as variants</button></section>
  if (!instances.length && !main) return null
  // Instances of different variants of one component can be switched together.
  const used = main ? [main.id] : instances.map((g) => g!.instance!), variants = variantsOf(groups, used[0]), together = variants.length > 0 && used.every((id) => variants.some((v) => v.id === id))
  const of = same(instances.map((g) => g?.instance)), count = main && groups.filter((g) => g.instance === main.id).length
  return (
    <section role="group" aria-label="Component">
      <div className="component-name">
        {main ? <Component size={14} /> : <Diamond size={14} />}
        <span className="grow">{main ? 'Main component' : of ? `Instance of ${groups.find((g) => g.id === of)!.name}` : `${instances.length} instances`}</span>
        {main && <span className="muted">{count === 1 ? '1 instance' : `${count} instances`}</span>}
      </div>
      {together && !main && <label className="pick"><span>Variant</span><select aria-label="Variant" value={same(used) ?? ''} onChange={(e) => { board.switchVariant(e.target.value); e.target.blur() }}>
        <option value="" hidden disabled>Mixed</option>{variants.map((v) => <option key={v.id} value={v.id}>{variantName(groups, v)}</option>)}
      </select></label>}
      {together && main && <p className="muted">{variantName(groups, main)}, one of {variants.length} variants</p>}
      {instances.length > 0 && <div className="row">
        <button aria-label="Go to main component" title="Go to main component" disabled={!of} onClick={() => board.goToMain()}><Locate size={16} /></button>
        <button aria-label="Reset overrides" title="Reset overrides" disabled={!items.some((e) => e.overrides)} onClick={() => board.resetOverrides()}><RotateCcw size={16} /></button>
        <button aria-label="Detach instance" title={`Detach instance (${shortcut('Alt+Mod+B')})`} onClick={() => board.detach()}><Unlink size={16} /></button>
      </div>}
    </section>
  )
}
