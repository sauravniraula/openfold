import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Role } from '../../../shared/cloud'
import { ROLES } from './session'

const ORDER: Role[] = ['owner', 'admin', 'member', 'viewer']

/** Someone's role, and a menu that says what each one can do. `owner` is whether one may make others owners. `remove` is the last thing in the menu. */
export function RolePicker({ role, label, owner, onChange, remove }: { role: Role; label: string; owner: boolean; onChange: (role: Role) => void; remove?: { label: string; run: () => void } }) {
  const [at, setAt] = useState<{ right: number; top: number; byKey: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null)
  const options = () => [...(list.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])]
  const close = (back = true) => { setAt(null); if (back) button.current?.focus() }
  const open = (byKey: boolean) => { const b = button.current!.getBoundingClientRect(); setAt({ right: innerWidth - b.right, top: b.bottom + 4, byKey }) }
  useLayoutEffect(() => {
    const el = list.current
    if (!at || !el) return
    // Above the button when there is no room below.
    // Above the dialog, which would cut it off.
    el.showPopover?.()
    const over = el.getBoundingClientRect().bottom - innerHeight + 8
    if (over > 0) el.style.top = `${Math.max(8, at.top - el.offsetHeight - button.current!.offsetHeight - 8)}px`
    ;(at.byKey ? options().find((o) => o.ariaChecked === 'true') : el)?.focus()
  }, [at])
  useEffect(() => {
    if (!at) return
    const outside = (e: Event) => { if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false) }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', outside, true)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('scroll', outside, true) }
  }, [at])
  const keys = (e: KeyboardEvent) => {
    if (!at) return
    const all = options(), i = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape' || e.key === 'Tab') close()
    else if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus()
    else if (e.key === 'ArrowUp') all.at(i < 0 ? -1 : i - 1)!.focus()
    else return
    // Escape must not close the dialog as well.
    e.preventDefault()
    e.stopPropagation()
  }
  const pick = (run: () => void) => () => { close(); run() }
  return (
    <div className="role-picker" onKeyDown={keys}>
      <button ref={button} type="button" className="select role-button" aria-label={`${label}: ${ROLES[role].name}`} aria-haspopup="menu" aria-expanded={!!at} onClick={(e) => (at ? close() : open(!e.detail))}>{ROLES[role].name}<ChevronDown size={13} /></button>
      {at && <div ref={list} className="popup roles" popover="manual" role="menu" aria-label={label} tabIndex={-1} style={{ right: at.right, top: at.top }}>
        {ORDER.filter((r) => r !== 'owner' || owner).map((r) => (
          <button key={r} type="button" role="menuitemradio" aria-checked={r === role} tabIndex={-1} onPointerMove={(e) => e.currentTarget.focus()} onClick={pick(() => { if (r !== role) onChange(r) })}>
            <span>{ROLES[r].name}<small>{ROLES[r].can}</small></span>{r === role && <Check className="check" size={15} />}
          </button>
        ))}
        {remove && <><hr /><button type="button" role="menuitem" className="danger" tabIndex={-1} onPointerMove={(e) => e.currentTarget.focus()} onClick={pick(remove.run)}>{remove.label}</button></>}
      </div>}
    </div>
  )
}
