/**
 * What the server gets instead of a password. Making a password slow to guess takes far more CPU time than a request has on the
 * free plan of Workers, so the page does that part, and the server only hashes the result once more. Whoever steals the database
 * still has to do all of this for every guess. The address makes the result differ between people with the same password.
 *
 * Changing anything here locks everyone out. A new way needs a new name in front, and the server has to know both.
 */
const ROUNDS = 600_000

export async function stretched(email: string, password: string): Promise<string> {
  const bytes = (s: string) => new TextEncoder().encode(s)
  const key = await crypto.subtle.importKey('raw', bytes(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits'])
  const salt = bytes(`openpleat:${email.trim().toLowerCase()}`)
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, key, 256))
  return `v1.${btoa(String.fromCharCode(...bits)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}`
}
