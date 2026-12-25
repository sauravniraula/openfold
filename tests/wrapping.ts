/** Texts that wrap by themselves in different ways. Used in Playwright's WebKit and, by `tests/native`, in that of the system, which measures differently. */
const LONG = 'Images from the web can tell the sender when and where you opened a message. When this is off, you choose for each message.'
const KANJI = '日本語の文章はどこでも改行できますので、ここで折り返します。それでも句読点は行の頭に来ません。'
const HEBREW = 'שלום עולם זה טקסט ארוך שצריך להישבר לכמה שורות כדי לבדוק את הכיוון הנכון של הטקסט'
const look = (from: number, to: number, more: object) => ({ from, to, ...more })

const cases: [string, object][] = [
  ...[12, 13, 14.5].flatMap((fontSize) => [251, 277, 303].map((w): [string, object] => [LONG, { fontSize, w }])),
  [LONG, { align: 'center' }], [LONG, { align: 'right' }], [LONG, { letterSpacing: 0.05 }], [LONG, { weight: 700, lineHeight: 1 }],
  // One part starts in the middle of a line, one ends in the middle of a word.
  [LONG, { spans: [look(16, 45, { weight: 700, underline: true }), look(80, 101, { color: '#2f5bea', strike: true })] }],
  [KANJI, {}], [KANJI, { align: 'center' }], ['👩‍👩‍👧 emoji ' + '😀'.repeat(30) + ' and 👍🏽 text', {}],
  ['Spaced 日本語 and 😀 ' + '👍🏽'.repeat(12), { letterSpacing: 0.05 }], [HEBREW, { letterSpacing: 0.05 }],
  [HEBREW, {}], [HEBREW, { align: 'center' }], [HEBREW, { align: 'right' }], [`${LONG.slice(0, 60)} ${HEBREW}`, {}],
  ['A well-known state-of-the-art word-by-word hyphen-ated text-that-breaks at-its-hyphens', {}],
  ['a\tb\tc\td\te\tf\tg\th\ti\tj\tk\tl\tm\tn', {}], [`One${'very'.repeat(24)}longword`, {}], [`${LONG.slice(0, 75)}\n\n  ${LONG}`, {}]
]
/** The elements of a board with all of them, far enough apart. */
export const WRAPPED = cases.map(([text, more], i) => ({ id: `t${i}`, type: 'text', x: (i % 6) * 340, y: Math.floor(i / 6) * 190, w: 251, h: 150, text, fontSize: 13, align: 'left', color: '#1f2430', rotation: 0, opacity: 1, ...more }))

/** Runs in the page: the lines as they are drawn, without white space, which is not always drawn. Also where each line starts and ends, and whether its letters are apart from each other (WebKit's length leaves out spacing and fitting). */
export function drawnLines(root: ParentNode): { text: string; left: number; right: number; torn: boolean }[] {
  const lines: { y: number; text: string; left: number; right: number; torn: boolean }[] = []
  for (const s of root.querySelectorAll('tspan')) {
    const y = Number(s.getAttribute('y')), last = lines.at(-1), ends = Array.from({ length: s.getNumberOfChars() }, (_, i) => s.getExtentOfChar(i)).filter((r) => r.width)
    const left = Math.min(...ends.map((r) => r.x)), right = Math.max(...ends.map((r) => r.x + r.width)), text = s.textContent!.replace(/\s/g, ''), torn = !s.closest('[letter-spacing], [textLength]') && Math.abs(right - left - s.getComputedTextLength()) > 4
    if (last && Math.abs(last.y - y) < 1) { last.text += text; last.left = Math.min(last.left, left); last.right = Math.max(last.right, right); last.torn ||= torn } else lines.push({ y, text, left, right, torn })
  }
  return lines.map(({ y: _, ...l }) => l)
}

/** Runs in the page: the lines of the text that is being edited, found by moving the caret as the End key does. */
export function editedLines(): string[] {
  const root = document.querySelector('[aria-label="Element text"]')!, s = getSelection()!, lines: string[] = []
  const end = document.createRange()
  end.selectNodeContents(root)
  s.collapse(root, 0)
  for (let i = 0; i < 100; i++) {
    s.modify('extend', 'forward', 'lineboundary')
    const text = s.toString().replace(/\s/g, ''), [node, at] = [s.focusNode!, s.focusOffset]
    if (text) lines.push(text)
    const stuck = s.isCollapsed
    s.collapse(node, at)
    // At a line break the caret has to step over it.
    if (stuck) { s.modify('move', 'forward', 'character'); if (s.focusNode === node && s.focusOffset === at) break }
  }
  return lines
}

/** Runs in the page: the lines of every text in an SVG file. */
export function fileLines(svg: string): string[][] {
  const host = document.createElement('div')
  host.innerHTML = svg
  document.body.append(host)
  const all = [...host.querySelectorAll('text')].map((t) => drawnLines(t).map((l) => l.text))
  host.remove()
  return all
}

/** Runs in the page: double-clicks an element. */
export function doubleClick(id: string): void {
  const r = document.querySelector(`[data-element=${id}]`)!.getBoundingClientRect(), at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }
  document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, ...at }))
}

/**
 * Compares the lines on the canvas and in an SVG file with those of the editor. `run` evaluates an expression in the page.
 * Returns what differs.
 */
export async function wrongLines(run: (js: string) => Promise<unknown>, svg: string): Promise<string[]> {
  const inPage = [drawnLines, editedLines, fileLines, doubleClick].map(String).join('\n'), call = (js: string) => run(`(() => { ${inPage}\nreturn ${js} })()`), wrong: string[] = []
  const files = (await call(`fileLines(${JSON.stringify(svg)})`)) as string[][]
  for (const [i, e] of WRAPPED.entries()) {
    const drawn = (await call(`drawnLines(document.querySelector('[data-element=${e.id}]'))`)) as ReturnType<typeof drawnLines>
    await call(`doubleClick('${e.id}')`)
    let edited: string[] = []
    for (let n = 0; n < 40 && edited.join('') !== e.text.replace(/\s/g, ''); n++) {
      if (n) await new Promise((ok) => setTimeout(ok, 50))
      edited = (await call(`document.querySelector('[aria-label="Element text"]') ? editedLines() : []`)) as string[]
    }
    const about = `${e.id} (${e.fontSize}px, ${e.w} wide, ${e.align}) `, same = (lines: string[], where: string) => { if (edited.length < 2 || lines.join('\n') !== edited.join('\n')) wrong.push(`${about}${where}: ${JSON.stringify(lines)}, edited: ${JSON.stringify(edited)}`) }
    same(drawn.map((l) => l.text), 'drawn')
    same(files[i], 'in the file')
    drawn.forEach((l, k) => {
      const off = e.align === 'left' ? l.left : e.align === 'right' ? l.right - e.w : (l.left + l.right - e.w) / 2
      if (l.torn) wrong.push(`${about}line ${k + 1} is not in one piece`)
      // WebKit measures in whole pixels. Spaces at the start of a paragraph move its first line.
      if (Math.abs(off) > 1.5 && !/\n +/.test(e.text)) wrong.push(`${about}line ${k + 1} is ${off.toFixed(1)} from where it should be`)
    })
  }
  return wrong
}
