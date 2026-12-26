import { addFontFile, addGoogleFont, googleFonts, loadFonts, removeFont, useFonts } from '../fonts'
import { absolutePath, choice, command, integer, object, READS, text, type Command } from './schema'

export const fontCommands: Command[] = [
  command<{ from?: string; search?: string; offset?: number; limit?: number }>('list_fonts', 'Lists font families for the font field of elements. "available" are those that can be used now, the ones that were added first. "google" are families of Google Fonts, most used first, which change_fonts has to add before they can be used.',
    object({ from: choice('Which list. available when left out.', ['available', 'google']), search: text('Only names that contain this.'), offset: integer('Entries to skip; use next_offset from the last page.', 0, 1e9), limit: integer('Page size. 200 when left out.', 1, 1000) }),
    async (a) => {
      await loadFonts()
      const { system, added } = useFonts.getState(), own = new Set(added.map((f) => f.family)), offset = a.offset ?? 0, limit = a.limit ?? 200
      const all = a.from === 'google' ? (await googleFonts()).map((g) => ({ font: g.family, category: g.category }))
        : [...added.map((f) => ({ font: f.family, added_from: f.source })), ...system.filter((n) => !own.has(n)).map((font) => ({ font }))]
      const q = a.search?.trim().toLowerCase() ?? '', hits = all.filter((f) => f.font.toLowerCase().includes(q))
      return { total: hits.length, fonts: hits.slice(offset, offset + limit), next_offset: offset + limit < hits.length ? offset + limit : null }
    }, READS),

  command<{ action: string; font?: string; path?: string }>('change_fonts', 'Adds a font to the app or removes one that was added. Added fonts are kept for all boards. add_google downloads a family of Google Fonts, add_file copies a .ttf or .otf file, remove takes an added font away; text set in it then shows in the usual font.',
    object({ action: choice('What to do.', ['add_google', 'add_file', 'remove']), font: text('Name of the family, for add_google and remove.', { minLength: 1 }), path: absolutePath('Font file, for add_file.') }, ['action']),
    async (a) => {
      const needs = a.action === 'add_file' ? 'path' : 'font'
      for (const k of ['font', 'path'] as const) if ((a[k] !== undefined) !== (k === needs)) throw new Error(k === needs ? `${k} is required for action ${a.action}.` : `${k} does not apply to action ${a.action}.`)
      if (a.action === 'add_google') return { added: [await addGoogleFont(a.font!)] }
      if (a.action === 'add_file') return { added: await addFontFile(a.path!) }
      await loadFonts()
      const known = useFonts.getState().added.find((f) => f.family.toLowerCase() === a.font!.trim().toLowerCase())
      if (!known) throw new Error(`"${a.font}" was not added, so it cannot be removed.`)
      await removeFont(known.family)
      return { removed: known.family }
    }, { web: { description: 'Adds a font to the workspace, for everyone in it, or removes one that was added. add_google adds a family of Google Fonts, add_file a .ttf or .otf file that is in the workspace, remove takes an added font away; text set in it then shows in the usual font.' } })
]
