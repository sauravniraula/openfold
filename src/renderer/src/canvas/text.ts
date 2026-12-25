import type { Refs } from './colors'
import { weightOf, type TextStyle } from './model'

/**
 * Parts of a text with a look of their own. They are ranges of the text, in order and never over each other, so the text stays
 * one string that wraps, is searched and is edited as a whole. Every change to the text has to take them along.
 */
export interface SpanLook { weight?: number; color?: string; /** The named colour that is. */ ref?: string; underline?: true; strike?: true }
export interface Span extends SpanLook { from: number; to: number }
/** A change of the look. Null takes something away, so that the part looks like the rest of the text. */
export type LookChange = { weight?: number | null; color?: string | null; ref?: string; underline?: boolean; strike?: boolean }

type Worded = Pick<TextStyle, 'text' | 'color' | 'weight' | 'spans'> & { refs?: Refs }
const KEYS = ['weight', 'color', 'ref', 'underline', 'strike'] as const
export const MAX_SPANS = 2000

const lookOf = ({ weight, color, ref, underline, strike }: SpanLook): SpanLook => ({ ...(weight ? { weight } : {}), ...(color ? { color, ...(ref ? { ref } : {}) } : {}), ...(underline ? { underline } : {}), ...(strike ? { strike } : {}) })
const sameLook = (a: SpanLook, b: SpanLook) => KEYS.every((k) => a[k] === b[k])

/** The whole text cut where the look changes. `look` is empty where the text has no look of its own. */
export function pieces(text: string, spans: Span[] = []): { from: number; to: number; look: SpanLook }[] {
  const out: ReturnType<typeof pieces> = []
  let at = 0
  for (const s of spans) {
    if (s.from > at) out.push({ from: at, to: s.from, look: {} })
    out.push({ from: s.from, to: s.to, look: lookOf(s) })
    at = s.to
  }
  if (at < text.length || !out.length) out.push({ from: at, to: text.length, look: {} })
  return out
}

/** Leaves out what is empty and joins neighbours that look the same. */
function joined(parts: { from: number; to: number; look: SpanLook }[]): Span[] | undefined {
  const out: Span[] = []
  for (const { from, to, look } of parts) {
    if (from >= to || KEYS.every((k) => look[k] === undefined)) continue
    const last = out.at(-1)
    if (last?.to === from && sameLook(last, look)) last.to = to
    else out.push({ from, to, ...look })
  }
  return out.length ? out : undefined
}

/** Changes the look of a part. */
export function paintSpans(text: string, spans: Span[] | undefined, from: number, to: number, change: LookChange): Span[] | undefined {
  return joined(pieces(text, spans).flatMap((p) => {
    const a = Math.max(p.from, from), b = Math.min(p.to, to)
    if (a >= b) return [p]
    const next = { ...p.look, ...change, ...(change.color === undefined ? {} : { ref: change.ref }) }
    return [{ ...p, to: a }, { from: a, to: b, look: lookOf(next as SpanLook) }, { ...p, from: b }]
  }))
}

/** Takes the parts along when the text changes. What was typed looks like the letter before it, what replaces something like that. `caret` is where typing ended. */
export function shiftSpans(spans: Span[] | undefined, was: string, now: string, caret = now.length): Span[] | undefined {
  if (!spans || was === now) return spans
  let end = 0, start = 0
  // Of several ways to read a change, such as another l in "hello", the caret tells which it was.
  const most = Math.min(was.length, now.length)
  while (end < Math.min(most, now.length - caret) && was[was.length - 1 - end] === now[now.length - 1 - end]) end++
  while (start < most - end && was[start] === now[start]) start++
  if (caret === now.length) while (end < most - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++
  const gone = was.length - end - start, by = now.length - was.length, all = pieces(was, spans)
  const like = gone || !start ? start : start - 1
  const typed = all.find((p) => p.from <= like && like < p.to)?.look ?? {}
  return joined([
    ...all.map((p) => ({ ...p, to: Math.min(p.to, start) })), { from: start, to: now.length - end, look: typed },
    ...all.map((p) => ({ ...p, from: Math.max(p.from, start + gone) + by, to: p.to + by }))
  ])
}
/** The parts of the start of a text that ends in "…" instead, which looks like the letter before it. */
export const cutSpans = (spans: Span[] | undefined, at: number): Span[] | undefined => spans?.flatMap((s) => (s.from < at ? [{ ...s, to: s.to < at ? s.to : at + 1 }] : []))
/** An element with other words. */
export const withText = <T extends Worded>(e: T, text: string, caret?: number): T => ({ ...e, text, ...(e.spans ? { spans: shiftSpans(e.spans, e.text, text, caret) } : {}) })

export interface Range { from: number; to: number }
/** The fields that give a part of a text, or without a range all of it, another look. */
export function restyled(e: Worded, range: Range | null, change: LookChange): Partial<Worded> {
  const all = !range || (range.from <= 0 && range.to >= e.text.length)
  if (!all) {
    // What looks like the rest anyway needs no look of its own, and then follows it.
    const { weight, color, ref } = change
    return { spans: paintSpans(e.text, e.spans, range.from, range.to, { ...change, ...(weight === weightOf(e) ? { weight: null } : {}), ...(color === e.color && ref === e.refs?.color ? { color: null } : {}) }) }
  }
  const { weight, color, ref, ...lines } = change, off = { ...(weight !== undefined ? { weight: null } : {}), ...(color !== undefined ? { color: null } : {}) }
  return {
    ...(weight ? { weight: weight === 400 ? undefined : weight } : {}), ...(color ? { color, refs: { ...e.refs, color: ref } } : {}),
    ...(e.spans || lines.underline || lines.strike ? { spans: paintSpans(e.text, e.spans, 0, e.text.length, { ...lines, ...off }) } : {})
  }
}
/** How a part looks, or all of the text. Null where it is mixed. */
export function looks(e: Worded, range: Range | null): { weight: number | null; color: string | null; ref: string | null | undefined; underline: boolean; strike: boolean } {
  const { from, to } = range ?? { from: 0, to: e.text.length }, some = pieces(e.text, e.spans).filter((p) => p.from < to && p.to > from), all = some.length ? some : [{ look: {} as SpanLook }]
  const same = <T,>(v: T[]) => (v.every((x) => x === v[0]) ? v[0] : null)
  return { weight: same(all.map((p) => p.look.weight ?? weightOf(e))), color: same(all.map((p) => p.look.color ?? e.color)), ref: same(all.map((p) => (p.look.color ? p.look.ref : e.refs?.color))), underline: all.every((p) => p.look.underline), strike: all.every((p) => p.look.strike) }
}
/** Every weight a text is set in. */
export const weightsOf = (e: Worded): number[] => [...new Set(e.text ? pieces(e.text, e.spans).map((p) => p.look.weight ?? weightOf(e)) : [weightOf(e)])]
