import { fail } from './http'

/** The rules of `check_name` in src-tauri/src/workspace.rs, with those of every platform at once. */

const MAX_BYTES = 200
const NOISE = ['node_modules', 'bower_components', '__pycache__', '$recycle.bin', 'system volume information', 'thumbs.db', 'desktop.ini']
const bytes = (s: string) => new TextEncoder().encode(s).length

/** What has to be unique in a folder: desktop file systems ignore case, and macOS also how accents are written. */
export const nameKey = (name: string) => name.normalize('NFC').toLowerCase()

/** Throws unless a file of this name can exist on every platform. */
export function checkName(name: string): void {
  if (!name.trim()) throw fail('bad-name', 'Enter a name.')
  // Half a character comes from a name that was cut in the middle of an emoji. It cannot be written as UTF-8.
  if (/[\p{Cc}\p{Cs}/\\:<>"|?*]/u.test(name)) throw fail('bad-name', 'A name can’t contain slashes, colons, control characters or any of < > " | ? *')
  if (/^[ .]|[ .]$/.test(name)) throw fail('bad-name', 'A name can’t start or end with a dot or a space.')
  if (/^(CON|PRN|AUX|NUL|(COM|LPT)[1-9¹²³])$/.test(name.split('.')[0].trimEnd().toUpperCase()) || NOISE.includes(name.toLowerCase())) throw fail('bad-name', `“${name}” is a reserved name.`)
  if (bytes(name) > MAX_BYTES) throw fail('bad-name', 'This name is too long.')
}

/** Splits off the ending. A dot in the name of a folder is none. */
export function splitName(name: string, folder: boolean): [stem: string, ending: string] {
  const dot = folder ? -1 : name.lastIndexOf('.')
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
}

/** “Note.md” as “Note 2.md”. A long name loses some of its end, so that the number fits. */
export function numbered(name: string, n: number, folder: boolean): string {
  const [stem, ending] = splitName(name, folder)
  const chars = [...stem], tail = ` ${n}${ending}`
  while (chars.length > 1 && bytes(chars.join('') + tail) > MAX_BYTES) chars.pop()
  return chars.join('').trimEnd() + tail
}
