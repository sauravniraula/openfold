/** Changes of a text that two people make at once. */

/** The one place where a text became another: `del` characters at `at` were replaced by `ins`. */
export interface Splice { at: number; del: number; ins: string }

const isLow = (s: string, i: number) => i > 0 && i < s.length && (s.charCodeAt(i) & 0xfc00) === 0xdc00 && (s.charCodeAt(i - 1) & 0xfc00) === 0xd800

/** Null when nothing changed. Never cuts a character that takes two places, such as an emoji. */
export function splice(was: string, now: string): Splice | null {
  if (was === now) return null
  const max = Math.min(was.length, now.length)
  let from = 0, end = 0
  while (from < max && was.charCodeAt(from) === now.charCodeAt(from)) from++
  if (isLow(was, from) || isLow(now, from)) from--
  while (end < max - from && was.charCodeAt(was.length - 1 - end) === now.charCodeAt(now.length - 1 - end)) end++
  if (end && (isLow(was, was.length - end) || isLow(now, now.length - end))) end--
  return { at: from, del: was.length - end - from, ins: now.slice(from, now.length - end) }
}
export const spliced = (text: string, { at, del, ins }: Splice) => text.slice(0, at) + ins + text.slice(at + del)

/** Both changes of a text. Where they overlap, what either took out is gone and what both put in stays. */
export function merged(was: string, theirs: string, mine: string): string {
  if (was === mine || theirs === mine) return theirs
  const a = splice(was, theirs), b = splice(was, mine)!
  if (!a) return mine
  const endA = a.at + a.del, endB = b.at + b.del
  if (endB < a.at || (endB === a.at && b.at < a.at)) return spliced(theirs, b)
  if (endA <= b.at) return spliced(theirs, { ...b, at: b.at + a.ins.length - a.del })
  const [first, second] = b.at < a.at ? [b, a] : [a, b]
  return was.slice(0, first.at) + first.ins + second.ins + was.slice(Math.max(endA, endB))
}

/** Where a place in a text is after a change. What is put in right there comes after it, or before it with `after`. */
export function movedBy(at: number, s: Splice | null, after = false): number {
  if (!s || at < s.at || (at === s.at && !(after && !s.del))) return at
  return at >= s.at + s.del ? at + s.ins.length - s.del : s.at + s.ins.length
}
