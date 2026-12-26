# Openfold architecture guide

Tauri 2 (Rust) + React + TypeScript desktop app with three document kinds: Markdown, HTML and an edgeless canvas (`.board`). The same interface runs on the web, with accounts, shared workspaces and live editing, on a Cloudflare Worker. It has a built-in MCP server, so AI apps can do what a person can. There is no Electron code; do not add any.

## Layout

Interface (`src/`):

| Path | Responsibility |
| --- | --- |
| `src/shared/api.ts` | `window.api`, the contract between the page and the Rust core; the product name |
| `src/shared/cloud.ts`, `collab.ts` | The contract with the cloud service; documents as Yjs |
| `src/renderer/src/lib/tauri-api.ts` | Implements `window.api`. The only file that knows about Tauri |
| `src/renderer/src/web/` | The web version: `window.api` on top of the cloud, sign-in and other pages, people, shared links. Not in the desktop build |
| `src/renderer/src/lib/live.ts`, `room.ts`, `merge.ts` | Editing a document together with others. `room.ts` brings Yjs and is loaded when needed |
| `src/renderer/src/canvas/remote.ts`, `wire.ts` | Changes of others on a board, and undo that leaves them alone |
| `src/renderer/src/App.tsx` | Window layout, tabs, menu commands, dialogs |
| `src/renderer/src/lib/docs.ts` | Open tabs, dirty state, save, close, export entry points |
| `src/renderer/src/lib/workspace.ts` | The opened folder: listings, selection, file operations |
| `src/renderer/src/lib/export.ts` | PDF, PNG, SVG and HTML of every document kind |
| `src/renderer/src/lib/dom-svg.ts` | Laid-out Markdown DOM to plain vector SVG |
| `src/renderer/src/lib/selection.ts` | What is selected, in words an AI app can look up: Copy for AI and `get_status` |
| `src/renderer/src/lib/markdown.ts` | Markdown to sanitized HTML |
| `src/renderer/src/lib/commands/` | The MCP tools: names, input schemas and what they do |
| `src/renderer/src/components/` | Code editor and previews, folder sidebar, start screen, MCP settings and approval |
| `src/renderer/src/canvas/model.ts` | Element types and the board file format |
| `src/renderer/src/canvas/board.ts` | Board state, history, selection, commands |
| `src/renderer/src/canvas/select.ts` | What a click and a double-click select: the outermost folder or frame, then one level further in |
| `src/renderer/src/canvas/follow.ts`, `steps.ts` | What follows from a change (connectors, components, auto layout); the same for one step of a drag, with only the elements it concerns |
| `src/renderer/src/canvas/geometry.ts` | Hit testing, resizing, rotation, connectors |
| `src/renderer/src/canvas/{outline,curves,route,pen,fit}.ts` | Shape outlines, curves, elbow connectors, pen paths, freehand strokes |
| `src/renderer/src/canvas/{arrange,snap}.ts` | Flip, rotate and match size; snapping |
| `src/renderer/src/canvas/svg.ts` | Element to SVG markup, text wrapping |
| `src/renderer/src/canvas/text.ts` | Parts of a text with a style of their own |
| `src/renderer/src/canvas/colors.ts` | Named colours with light and dark values |
| `src/renderer/src/canvas/values.ts` | Named sizes and fonts, and what follows them |
| `src/renderer/src/canvas/mains.ts` | Main components on other pages, lent to the page that is worked out |
| `src/renderer/src/canvas/Pages.tsx`, `Layers.tsx` | The sidebar of a board: its pages, and the layers of the open one |
| `src/renderer/src/canvas/Variables.tsx` | Lists and editor of the variables: named colours, sizes and fonts |
| `src/renderer/src/canvas/controls.tsx`, `fields.tsx` | The small controls of the properties panel, and fields that can follow a variable |
| `src/renderer/src/canvas/variants.ts` | Variants of a component, switching instances |
| `src/renderer/src/canvas/{mask,images}.ts` | Masks and frames that clip; how pictures fill their box |
| `src/renderer/src/canvas/svg-shapes.ts`, `svg-import.ts` | SVG markup to elements; reading markup that nobody checked |
| `src/renderer/src/canvas/pictures.ts` | Pictures of whole frames, made by the exporter and shown instead of their elements while a large board is seen from far |
| `src/renderer/src/canvas/CanvasView.tsx` | Pointer gestures, keyboard, clipboard, culling |
| `src/renderer/src/canvas/*.tsx` | The rest of the canvas UI: toolbar, inspector, layers, overlay, menus |

Native core (`src-tauri/src/`):

| Path | Responsibility |
| --- | --- |
| `lib.rs` | Window, menus, dialogs, Tauri commands, open/close lifecycle |
| `files.rs`, `recent.rs` | Reading and saving documents, noticing changes by other programs, recent files |
| `workspace.rs` | File operations confined to the opened folder |
| `preview.rs` | `preview://` protocol that isolates untrusted HTML |
| `html_render.rs` | Untrusted HTML to PNG and PDF in a hidden web view |
| `export.rs`, `export/` | The app's own SVG to PNG and PDF, without a browser |
| `mcp/` | MCP server: HTTP, OAuth, stored settings, forwarding calls to the page |
| `background.rs` | "Always running": login item, menu bar icon, hiding instead of closing |
| `sync/` | Sync with the cloud: sign-in and session, requests, comparing and moving files, when to run |
| `debug.rs` | Lets tests script the app. Debug builds only |

Cloud service (`cloud/`): one Worker for the page, the API, the rooms and previews. It is reached through the website (`website/functions/`), at the address of the site. `docs/cloud/PLAN.md` has the architecture, routes and rules, `cloud/README.md` how to run and deploy it.

`design/DESIGN.md` covers the interface and `design/BRAND.md` the name, icon and artwork. Read them before changing how anything looks.

## Invariants

- `elementSvg` draws every non-document element both on screen and in exports. Never fork the two.
- Elements are immutable. Every change goes through `board.commit`/`patch`, or `mark` + `update` + `settle` for gestures, so undo and dirty tracking work.
- Untrusted HTML runs only on `preview://` or in a sandboxed frame, always with an opaque origin. Never add `allow-same-origin`.
- Only the `main` window has a Tauri capability. Windows that render HTML get none.
- Rendered Markdown always passes through DOMPurify. Values written into SVG strings always pass through `esc`.
- SVG that becomes shapes is only read as data (`readSvg`) and never put into the page. What a board cannot show is named in a message.
- The page can only save to paths the user picked in a dialog or opened. The `mcp*` file calls take any path, but only while an MCP call is running.
- The MCP server of the desktop app is web only (Streamable HTTP with OAuth, no stdio), listens on this computer only, and is off until switched on. Only the dialog in the app can approve a client. No tool may change MCP settings or approvals.
- In the cloud, an AI app gets one workspace, and at most what the person may do there at that moment. Only the person can let it in, in the browser. Its tools run in an open tab of that person; run `npm run tools` after changing a command. `docs/cloud/MCP.md` has the rules.
- What a person can do in the app, an MCP tool can do too. Add or extend a command in `lib/commands/` with every new feature.
- SVG files use an ordinary font instead of the system font, which browsers draw wider inside an SVG image. PNG and PDF use the font on screen.
- Element DOM order is stable (sorted by id) and stacking uses `z-index`; moving an iframe in the DOM reloads it.
- The board has no bounds. Do not clamp coordinates.
- `elements`, `groups` and `background` of a board are those of the open page; the others are in `others`. Ids are unique on the whole board. Work on a page that is not open goes through `board.onPage`, so the person's view stays.
- An element keeps the plain value of everything that follows a variable, with the id of the variable in `refs`. A link holds only while the two agree, so code that sets a value needs to know nothing about variables.
- A board with one page is written as it was before there were pages. One with several has file version 2, which older versions refuse instead of dropping pages.
- On the web, only the room of a document writes it, and everything stored is reached through the Worker. Workspace, file and role are looked up together on every request; whoever is not a member gets `not-found`.
- The session of the cloud is only in the keychain: never in the page, a log or the state of the sync. Signing in and out stays with the person; no tool does it.
- Sync never deletes for good and never overwrites what it has not seen: deletions go to the trash, a file changed on both sides stays twice, and a missing folder is an error.
- The interface is black, white and neutral grey, without tints. Magenta is only for snapping, and small colours only tell people apart in live editing.

## Checks

```sh
npm run typecheck
npm test            # unit tests
npm run test:e2e    # builds the interface and drives it in WebKit
npm run test:rust   # native code
npm run check       # all of the above
npm run test:cloud  # the Worker, in its real runtime
npm run test:web    # the web version in browsers, with its real server
```

The e2e tests replace the Rust core with a stand-in for `window.api` in `tests/e2e/harness.ts`. A new `Api` method needs an implementation there and in `tauri-api.ts`.

The real app can be tested on macOS, with its window kept off the screen:

```sh
npx tauri build --debug --no-bundle
node --test --test-concurrency=1 tests/native/*.test.mjs
```

With `npm run dev:cloud` running, `OPENPLEAT_CLOUD_URL=http://localhost:8787 node --test tests/native/sync.test.mjs` tests the sync of the real app.

On a busy machine WebKit sometimes delivers a click in the wrong place, so an e2e test can fail once. Repeat it with `--repeat-each=10` before deciding; do not add retries.
