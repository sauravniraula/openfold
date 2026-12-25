// Puts the site together in dist/: the pages, and the installer that `npx tauri build` made last, with its checksum.
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

process.chdir(import.meta.dirname)
const { version } = JSON.parse(readFileSync('../src-tauri/tauri.conf.json', 'utf8'))
const dmg = `../src-tauri/target/release/bundle/dmg/Openpleat_${version}_aarch64.dmg`, bytes = readFileSync(dmg)

rmSync('dist', { recursive: true, force: true })
cpSync('public', 'dist', { recursive: true })
mkdirSync('dist/download')
copyFileSync(dmg, `dist/download/Openpleat-${version}.dmg`)
const page = readFileSync('dist/index.html', 'utf8')
if (!page.includes(`/download/Openpleat-${version}.dmg`)) throw new Error(`index.html does not link to version ${version}`)
if (!page.includes(`"softwareVersion": "${version}"`)) throw new Error(`the structured data in index.html is not about version ${version}`)
writeFileSync('dist/index.html', page.replace('__SHA256__', createHash('sha256').update(bytes).digest('hex')).replaceAll('8 MB', `${Math.round(bytes.length / 1e6)} MB`))
console.log(`Openpleat ${version}, ${bytes.length} bytes`)
