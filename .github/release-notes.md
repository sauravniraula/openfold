Openpleat is an editor for Markdown, HTML and edgeless boards, with a built-in MCP server.

**New in 0.4.2**

- **Sharp text when you zoom in.** Text and shapes on a board could turn blurry above 100%. They are now drawn again at every size.

**New in 0.4.1**

- **Large shadows no longer freeze a board.** A page with several large shadows could stop for seconds when you opened it or zoomed out. It now opens at once, and exports of such shadows are quicker too.
- **Smaller files.** Large boards take about 40% less space, from the next time they are saved.
- **Faster editing** on boards with several pages.
- **Switching pages.** Coming back to a large page that you see from far takes about half as long.
- The variables icon is a hexagon now, which no longer reads as text.

**New in 0.4.0**

- **Pages.** A board can have several, each with its own layers and background. Move elements between them, and use a component from one page on another.
- **Variables.** Name colours, sizes and fonts. Change one, and everything that uses it changes on every page. Colours can have a light and a dark value.
- **Selecting.** A group or frame is selected as one thing, with one box around it. Double-click to go one level further in, or ⌘-click to pick the element itself.
- **Properties panel.** Rebuilt with icons, and with names that show when you point at them.
- **Text and looks.** Text weights and spacing, different looks within one text, strokes per side, frames that clip what is on them, and variants of components.
- **SVG.** Paste SVG markup, or convert an SVG image, to get shapes you can edit.
- **AI apps.** Clear steps for connecting Claude Code, Cursor and others. AI apps now get a guide for building well-structured boards. Copy for AI puts what you have selected into words you can paste into a chat.
- **Large boards** stay smooth when you zoom out or drag.

Boards with one page still open in older versions of Openpleat. Once a board has several pages, it needs 0.4.0 or later.

Coming from Openfold? That was the name until 0.3.0. The first time you open Openpleat, it takes over your documents, settings, fonts and connected AI apps. Quit Openfold before that; afterwards you can delete it.

**Which file**

| System | File |
| --- | --- |
| Mac with Apple silicon, macOS 13 or later | `.dmg` |
| Debian, Ubuntu | `.deb`: `amd64` for Intel and AMD, `arm64` for ARM |
| Fedora, openSUSE | `.rpm`: `x86_64` for Intel and AMD, `aarch64` for ARM |
| Other Linux | `.AppImage`: `amd64` or `aarch64`. Make it executable, then run it |

Apple has not checked this app, so macOS stops it the first time. Open System Settings > Privacy & Security and choose Open Anyway.

The Linux builds are new and have been tried much less than the Mac one. HTML pages, and boards with HTML documents on them, cannot be exported as PDF or PNG on Linux yet. Please report what else does not work.
