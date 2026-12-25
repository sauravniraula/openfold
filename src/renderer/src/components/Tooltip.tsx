import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const WAIT = 350
/** `Group (⌘G)` is a name with its keys. */
const parts = (text: string) => { const m = /^(.*?) \(([^)]+)\)$/s.exec(text); return m ? [m[1], m[2]] : [text, ''] }

/** Shows the title of whatever the pointer rests on, or the keyboard is on, right away once one is open. Titles stay the only place names are written. */
export function Tooltip() {
  const [tip, setTip] = useState<{ el: HTMLElement; text: string } | null>(null), ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, warm = 0, now: HTMLElement | null = null, shown = false
    const hide = () => {
      clearTimeout(timer)
      if (shown) warm = Date.now()
      // The element may have been given another title in the meantime.
      if (now && !now.title) now.title = now.dataset.tip ?? ''
      delete now?.dataset.tip
      now = null
      shown = false
      setTip(null)
    }
    const show = (t: EventTarget | null) => {
      const el = (t as Element | null)?.closest?.<HTMLElement>('[title], [data-tip]') ?? null
      if (el === now) return
      hide()
      if (!el?.title || el.closest('iframe, .doc-card')) return
      const text = el.title
      now = el
      // The browser would show its own as well.
      el.dataset.tip = text
      el.removeAttribute('title')
      timer = setTimeout(() => { shown = true; setTip({ el, text }) }, Date.now() - warm < 300 ? 0 : WAIT)
    }
    const events: [string, (e: never) => void][] = [
      ['pointerover', (e: PointerEvent) => { if (e.buttons || e.pointerType === 'touch') hide(); else show(e.target) }],
      // Out of the window.
      ['pointerout', (e: PointerEvent) => { if (!e.relatedTarget) hide() }],
      ['focusin', (e: FocusEvent) => { if ((e.target as Element).matches?.(':focus-visible:not(input)')) show(e.target) }],
      ['pointerdown', hide], ['keydown', hide], ['scroll', hide]
    ]
    for (const [name, fn] of events) window.addEventListener(name, fn as EventListener, true)
    return () => { hide(); for (const [name, fn] of events) window.removeEventListener(name, fn as EventListener, true) }
  }, [])
  useLayoutEffect(() => {
    if (!tip) return
    const p = ref.current!, r = tip.el.getBoundingClientRect(), below = r.bottom + 6 + p.offsetHeight < window.innerHeight - 6
    p.style.left = `${Math.max(6, Math.min(window.innerWidth - p.offsetWidth - 6, r.left + r.width / 2 - p.offsetWidth / 2))}px`
    p.style.top = `${below ? r.bottom + 6 : r.top - p.offsetHeight - 6}px`
  }, [tip])
  if (!tip) return null
  const [name, keys] = parts(tip.text)
  return <div className="tooltip" role="tooltip" ref={ref}>{name}{keys && <kbd>{keys}</kbd>}</div>
}
