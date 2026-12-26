![Openpleat: Markdown, HTML and an edgeless canvas](build/banner.png)

Openpleat is a desktop editor for three kinds of document:

- **Markdown** (`.md`, `.markdown`), written beside a live preview.
- **HTML** (`.html`, `.htm`), edited and run side by side. Pages run in an isolated frame with no access to the app or your files.
- **Boards** (`.board`), edgeless canvases for shapes, curves, connectors, pen paths, freehand drawing, text, sticky notes, frames and images. Frames can arrange what is on them (auto layout), and components have variants, and instances that follow every change. A board can have several pages. Colours, sizes and fonts can be named, and whatever uses a name follows it on every page; colours also have a light and a dark value. Live Markdown and HTML documents can sit on a board too.

Documents open in tabs. Changes are saved by themselves about a second after you stop; File > Auto Save turns that off. A dot marks changes that are not saved yet, and Openpleat asks before closing anything that has them. It never saves by itself over a file that another app has changed, moved or deleted. Files can be opened from the start screen, the + menu or by dropping them on the window. The window follows the system's light or dark setting; documents and boards keep their own colours.

Everything you make is kept in one folder, the library. It starts out in the app's own data: `~/Library/Application Support/com.sauravniraula.openpleat/Openpleat` on a Mac, `~/.local/share/com.sauravniraula.openpleat/Openpleat` on Linux. **Change Folder…** in the sidebar menu, or File > Change Library Folder…, puts it anywhere else, such as a folder that is synced or backed up, and takes your files along if you want. Programs that remove apps completely may delete the app's data too, so choose a folder of your own if you use one.

The sidebar on the left shows what is in the library: make documents and folders there, rename them, drag them from one folder to another, drag them onto a board, or move them to the trash. New documents go into the selected folder. It is an ordinary folder, so Finder and other apps can use it too; Reveal in Finder in the sidebar menu opens it. Save As… and Open… reach files anywhere else.

## Screenshots

| Light | Dark |
| --- | --- |
| ![A board where an app is being designed, with a Markdown brief, three illustrated phone screens for a night train app and a live landing page, in the light theme](docs/screenshots/board-light.webp) | ![A board where an app is being designed, with a Markdown brief, three illustrated phone screens for a night train app and a live landing page, in the dark theme](docs/screenshots/board-dark.webp) |
| ![A Markdown file with its source on the left and the preview on the right, in the light theme](docs/screenshots/markdown-light.webp) | ![A Markdown file with its source on the left and the preview on the right, in the dark theme](docs/screenshots/markdown-dark.webp) |
| ![An HTML file with its source on the left and the running page on the right, in the light theme](docs/screenshots/html-light.webp) | ![An HTML file with its source on the left and the running page on the right, in the dark theme](docs/screenshots/html-dark.webp) |

## Download

Installers for Macs with Apple silicon and for Linux on x86_64 and ARM64 are on the [releases page](https://github.com/sauravniraula/openpleat/releases). The Mac version is also on [openpleat.pages.dev](https://openpleat.pages.dev).

## Running

Openpleat is a [Tauri 2](https://v2.tauri.app) app with a React and TypeScript interface. It draws in the system's web view: WKWebView on macOS, WebView2 on Windows and WebKitGTK on Linux. There is no Electron code.

You need Node.js, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```sh
npm install
npm run tauri dev
```

## On the web

The same editor runs in a browser, with accounts, workspaces that several people share, and live editing. People in a workspace are owners, admins, members or viewers. A link shows one document to anyone, without an account, until it is turned off. All content is kept in a private bucket. `cloud/README.md` says how to run this yourself, on your computer or on Cloudflare.

The desktop app can keep workspaces as folders in the library, both ways. When a file was changed here and there at once, both versions stay. Builds offer this when they are made with the address of a server:

```sh
OPENPLEAT_CLOUD_URL=https://app.example.com npm run tauri build
```

## Fonts

Text on boards can use any font that is installed on your computer. The font list in the properties panel also adds your own `.ttf` and `.otf` files, and families from Google Fonts. Those are downloaded once, when you pick them, and work offline from then on. Added fonts are kept in the app, travel inside exported PDF, SVG and HTML files, and can be removed from the same list. A board opened on a computer without its font shows the usual one, and the list says that it is missing.

PDF and PNG files show PingFang, which Apple stores in a format of its own, in another font.

The app only contacts Google when you open the font list or pick a Google font.

## SVG

Paste SVG markup on a board, such as an icon copied from a site or a design tool, and it becomes ordinary shapes, paths and lines in one folder, ready to recolour and edit. An SVG file dropped on a board stays an image; right-click it and choose **Convert to shapes** to do the same with it. A message names what a board has no equivalent for, such as filters, patterns, masks and text.

## Testing

```sh
npm run typecheck
npm test            # unit tests
npm run test:e2e    # drives the interface in WebKit
npm run test:rust   # native code
npm run check       # all of the above
npm run test:cloud  # the server of the web version
npm run test:web    # the web version with its server, in WebKit
```

On macOS the finished app can be tested too, without showing its window:

```sh
npx tauri build --debug --no-bundle
node --test --test-concurrency=1 tests/native/*.test.mjs
```

## Packaging

```sh
npm run tauri build
```

This builds an installer for the system it runs on. To publish a release, set the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, describe it in `.github/release-notes.md`, and push a tag such as `v0.2.0`. GitHub then builds, tests and publishes the Linux installers. Build the `.dmg` from the same tag on a Mac with Apple silicon, and add it with `gh release upload`, along with a new `SHA256SUMS.txt`. The app icon is drawn in `build/icon.svg`; `build/icon.png` is the 1024 × 1024 version that the platform icons are generated from.

## AI apps (MCP)

Openpleat has a built-in [MCP](https://modelcontextprotocol.io) server, so AI apps can do what you can do in it: create, read and change documents, draw on boards, arrange, export, save, and organise your library.

1. Choose File > MCP Server…, or the MCP button at the top right, and then **Turn on**.
2. Pick your AI app and follow the steps. Claude Code gets a command to run in a terminal, and Cursor a few lines for `~/.cursor/mcp.json`. For another app, copy the address, for example `http://127.0.0.1:23847/mcp`, and add it there as a remote (Streamable HTTP) MCP server.
3. Start the sign-in in the app: **Authenticate** under `/mcp` in Claude Code, or **Sign In** under Customize > MCPs in Cursor. Then choose **Allow** when Openpleat comes forward.

Once an app is connected, **Connect an app** in the same dialog shows the steps again.

To show an AI app what you mean, select it on the board and say "this". Or right-click it, choose **Copy for AI** (⇧⌘C) and paste into the chat: that names the board, the elements and their ids, so it also works later or for several things at once.

The server also teaches AI apps to build boards the way a designer does: a page per subject, a frame per screen, named layers, variables, components and auto layout. They get the short version when they connect and look up the rest with `get_design_guide`. In apps that support MCP prompts, `design_board` starts a design that way.

**Always running** starts Openpleat at login without a window and keeps it in the menu bar when you close the window, so the server is always available.

The server is off until you switch it on, only answers on this computer, and only lets in apps you have allowed, using OAuth. An app you allow can open and save documents anywhere your account can. You can disconnect it in the same dialog. Apps that can only return to their own link type, such as `cursor://`, cannot sign in.

### In the browser

The web version has an MCP server too, at `https://openpleat.pages.dev/mcp`. For Claude Code:

```sh
claude mcp add --scope user --transport http openpleat https://openpleat.pages.dev/mcp
```

Then run `/mcp`, choose **Authenticate**, and pick a workspace on the page that opens. The app works in that workspace only, through a browser tab where you have it open, so you see what it does. You decide whether it can edit or only view, and it can never do more than you. Account lists the connected apps and disconnects them.

## Shortcuts

On Windows and Linux, use Ctrl where macOS uses ⌘ and Alt where it uses ⌥.

| Documents | |
| --- | --- |
| New canvas, Markdown, HTML | ⌘N, ⇧⌘M, ⇧⌘H |
| Open | ⌘O |
| Show or hide the sidebar, pages and layers, properties | ⌘\, ⌥⌘L, ⌥⌘P |
| In the sidebar: rename, trash, cut and paste to move | F2, ⌘⌫, ⌘X and ⌘V |
| Save, save as | ⌘S, ⇧⌘S |
| Export as PDF | ⇧⌘E |
| Close tab | ⌘W |
| Next, previous tab | Control+Tab, Control+Shift+Tab |
| Go to a tab, to the last tab | ⌘1 to ⌘8, ⌘9 |

With a tab focused, the arrow keys, Home and End move between tabs and Delete closes one.

| Board | |
| --- | --- |
| Select, pan | V, H |
| Frame, rectangle, ellipse, diamond, triangle | F, R, O, D, Y |
| Line, arrow, draw, eraser | L, A, P, E |
| Pen | B |
| Text, sticky note | T, S |
| Pan | Space and drag, or scroll |
| Zoom | ⌘ and scroll, or pinch; ⌘+, ⌘− |
| Zoom to 100%, to fit, to the selection | ⌘0, ⇧1, ⇧2 |
| Undo, redo | ⌘Z, ⇧⌘Z |
| Select all, duplicate | ⌘A, ⌘D |
| Copy for AI: names what is selected, to paste into a chat | ⇧⌘C |
| Group, ungroup | ⌘G, ⇧⌘G |
| Auto layout, remove it | ⇧A, ⌥⇧A |
| Create component, detach instance | ⌥⌘K, ⌥⌘B |
| Bring forward, send backward | ⌘], ⌘[ (add ⌥ for front and back) |
| Move by 1 or 10 | Arrow keys, ⇧ and arrow keys |
| Flip, turn by 90° | ⇧H and ⇧V, ⇧R |
| Copy while dragging | ⌥ and drag |
| Skip snapping | Hold ⌘ |
| Keep proportions, or turn in steps of 15° | Hold ⇧ |
| Go into a group or frame, and back out | Double-click or Enter, ⇧Enter. Every further quick click goes one level deeper |
| Select the element under the pointer, however deep | ⌘ and click |
| Edit text or a document | Enter or double-click |
| Edit the points of a path, or of a shape | Double-click a path; Edit points for a shape |
| Bend a side, add a point | Drag the side, click the side |
| Turn a corner into a curve and back | Double-click the point |

## Exporting

The Export menu saves the current document as PDF, PNG, SVG or HTML. On a board it exports the selection, or the whole board when nothing is selected, and the menu says which. Hidden elements are left out. The board's background colour is included.

| | PDF | PNG | SVG | HTML |
| --- | --- | --- | --- | --- |
| Board | One page the size of the drawing | Twice the drawing's size | Vector shapes, text and Markdown; HTML documents become images | Vector shapes and selectable text; documents still scroll and run |
| Markdown | A4 pages | One tall image, 1680 pixels wide | Vector, one tall page | One styled page with its images embedded |
| HTML | A4 pages | One tall image, 2560 pixels wide | One image of the page inside an SVG file | The document itself; files it links to are not included |

Very large boards are scaled down to fit the limits of PDF pages and PNG images.

On Linux, HTML pages and boards with HTML documents on them cannot be exported as PDF or PNG yet.

## License

[MIT](LICENSE). The interface font, Schibsted Grotesk, has its own license, the [SIL Open Font License](src/renderer/src/fonts/OFL.txt).
