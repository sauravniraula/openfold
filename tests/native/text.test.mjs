// The web view of the system measures text differently from the WebKit that the other tests use.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WRAPPED, wrongLines } from '../wrapping.ts'
import { App, scratch, until } from './app.mjs'

test('text wraps on the canvas and in files where it does in the editor', { timeout: 240_000 }, async () => {
  const dir = scratch(), board = join(dir, 'wrap.board'), file = join(dir, 'wrap.svg')
  writeFileSync(board, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups: [], elements: WRAPPED }))
  const app = await App.start({ args: [board] })
  try {
    await until('the board', async () => (await app.eval(`document.querySelectorAll('[data-element] text').length`)) === WRAPPED.length)
    await app.menu('SVG…')
    await app.choose(file)
    await until('the file', () => existsSync(file))
    assert.deepEqual(await wrongLines((js) => app.eval(js), readFileSync(file, 'utf8')), [])
  } finally { await app.stop(); for (const d of [dir, app.data]) rmSync(d, { recursive: true, force: true }) }
})
