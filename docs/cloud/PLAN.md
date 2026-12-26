# Openpleat on the web

Openpleat in the browser with accounts, workspaces for several people, live editing, and sync for the desktop app. All content is private in R2.

## Decisions

| Question | Choice | Why |
| --- | --- | --- |
| Hosting | One Cloudflare Worker for the page, the API and the rooms | R2 is there, and the website already is on Cloudflare |
| Content | R2, no public address, every read goes through the Worker | Asked for |
| Address | openpleat.pages.dev: the website passes the routes of the app on to the Worker, which has no address of its own | One address without a domain. Pages cannot hold the rooms itself |
| Accounts, members, list of files | D1 | R2 has no transactions, unique names or queries. Holds names and sizes, never content |
| Accounts | Better Auth: Google, passwords as an option, organizations, device authorization, bearer | Session, linking and reset code is not something to write again. The page makes a password slow to guess, because that takes more CPU time than a request has on the free plan; the server hashes the result once more. Passwords are off unless `PASSWORDS` is `on` |
| Live editing | Yjs in one Durable Object for each open document | Merges edits of several people. The object is the only writer of a document |
| Desktop | Whole files, both ways, with a conflict copy when both sides changed | Works offline and with every other editor on the computer |
| Desktop sign-in | Device authorization (RFC 8628) in the system browser | Google refuses embedded web views, and no secret passes through the page |
| People outside a workspace | A link to one document that anyone can view and that can be turned off | Needs no account. A random token of 256 bits is the permission |
| HTML and PDF export on the web | Cloudflare Browser Rendering | The Rust exporter needs system fonts, and a page cannot draw foreign HTML to pixels |

AI apps connect to the web version as described in [MCP.md](MCP.md).

Not in this version: live editing inside the desktop app, billing, version history, shared links that allow editing, links to whole folders.

## Shape

```
browser ── cookie ──► Worker ─┬─ /api/auth/*   Better Auth            ─► D1
desktop ── bearer ──►         ├─ /api/v1/*     files, blobs, fonts    ─► D1 + R2
                              ├─ …/live        WebSocket ─► Room (DO) ─► R2 + D1
                              ├─ /preview/*    untrusted HTML, sandboxed
                              ├─ /shared/*     the same for shared documents, without a session
                              └─ *             the page (static)
```

`src/shared/cloud.ts` is the contract. `cloud/src/env.ts`, `http.ts`, `index.ts` and `migrations/0002_files.sql` are fixed as well.

## HTTP API, below /api/v1

Every route needs a session, and membership where a workspace is named. A person who is not a member gets `not-found`, not `forbidden`, so ids cannot be probed. Viewers get `forbidden` on writes. Errors are `CloudError`.

| Route | |
| --- | --- |
| `GET /config` | `CloudConfig`, without a session |
| `GET /me` | `Me` |
| `GET /w/:ws/changes?since=N` | `Changes`, at most 1000 files at a time |
| `POST /w/:ws/files?name=&parent=&folder=1&unique=1` | Body is the content. `unique` numbers a taken name (“Note 2.md”), otherwise `name-taken`. Returns `CloudFile` |
| `GET /w/:ws/files/:id/content` | Bytes, `ETag: "<version>"`, honours `If-None-Match`. For a document with an open room, what is in the room now |
| `PUT /w/:ws/files/:id/content` | `If-Match: "<version>"` is required. `CloudFile`, or `conflict` |
| `PATCH /w/:ws/files/:id` | JSON `{ name?, parent? }` |
| `DELETE /w/:ws/files/:id` | To the trash, with everything in it. Purged after 30 days. With `If-Match` a file that was changed since stays: `conflict` |
| `GET` and `PUT /w/:ws/files/:id/blobs/:sha256` | Pictures of a board that is open in a room. The hash is checked |
| `GET /w/:ws/files/:id/live` | WebSocket |
| `POST /w/:ws/previews` | JSON `{ id, html, file: string \| null }` gives `{ url }`: `/preview/<token>/`, with files beside `file` below it |
| `POST /w/:ws/render` | JSON `RenderJob` gives the bytes |
| `GET /w/:ws/fonts`, `GET /w/:ws/fonts/:file`, `POST /w/:ws/fonts` (a font file), `POST /w/:ws/fonts/google` `{ family }`, `DELETE /w/:ws/fonts/:family`, `GET /fonts/catalog` | As `font*` in `src/shared/api.ts` |
| `GET /w/:ws/shares` | `Share[]`, for who can edit |
| `PUT` and `DELETE /w/:ws/files/:id/share` | Makes the link of a document, or gives the one it has: `Share`. Turns it off |
| `GET /shared/:token` | `SharedDocument`, without a session, as the next two |
| `GET /shared/:token/content` | Bytes with `ETag`, as last written to R2 |
| `GET /shared/:token/fonts`, `GET /shared/:token/fonts/:file` | Added fonts that the document uses |

Workspaces, members and invitations use the organization routes of Better Auth.

## Rules

- The Worker never trusts an id from a client: workspace, file and role are looked up together.
- State-changing requests with a cookie need an `Origin` equal to `APP_URL`; so does the WebSocket. Bearer requests do not.
- Untrusted HTML only at `/preview/…`, always with `Content-Security-Policy: sandbox allow-scripts allow-popups allow-forms`. Never `allow-same-origin`.
- A version in R2 is never overwritten: a new one is written, then D1 points at it, then the old one is deleted.
- An address counts as proven only by a mail or by Google. Google never links itself to a password account with an unproven address, or whoever registered the address first could get in.
- A shared link gives one document to look at, and nothing else: no names of people, workspace, folders or other files, no writing, no rendering, no room. An unknown link, one that was turned off and one of a deleted file give the same `not-found`.
- A shared HTML or Markdown document gives only those files beside it that it names itself, or that a stylesheet or script it names does. The folder is not shared.
- Passwords, tokens and content never reach a log. Addresses contain tokens, so requests are not logged at all.
- The desktop app offers sync only in a build made with `OPENPLEAT_CLOUD_URL`. There is no address in the code: whoever owned a made-up one would get the sessions.
- A room keeps what it receives in its own storage at once, writes R2 within 2 seconds of a pause and at least every 10, and clears its storage once R2 has it.

## Signatures between the parts

```ts
// 1 · cloud/src/access.ts
export const requireSession: MiddlewareHandler<App>          // cookie or bearer; checks Origin for cookies on anything but GET and HEAD
export async function roleIn(env: Env, user: string, workspace: string): Promise<Role | null>
export async function member(c: Context<App>, needs?: 'read' | 'edit' | 'manage'): Promise<{ workspace: string; role: Role }>  // from :ws; throws fail()
export function sameOrigin(c: Context<App>): boolean         // for the WebSocket
// 1 · cloud/src/accounts.ts
export const accounts: Hono<App>; export const authHandler: Handler<App>; export const config: Handler<App>
// 1 calls these when a member is removed or gets another role, and when a workspace is deleted:
// 2 · cloud/src/store.ts
export async function accessChanged(env: Env, workspace: string, user: string): Promise<void>   // tells the rooms
export async function dropWorkspace(env: Env, workspace: string): Promise<void>                 // rooms, then R2
export async function fileOf(env: Env, workspace: string, id: string): Promise<CloudFile | null>   // not deleted
export const keyOf: (f: { workspace: string; id: string }, version: string) => string
export const blobKey: (f: { workspace: string; id: string }, sha: string) => string           // w/<ws>/f/<id>/b/<sha>
export async function sha256(data: ArrayBuffer | Uint8Array): Promise<string>
export async function commitContent(env: Env, file: CloudFile, data: Uint8Array, by: string | null): Promise<CloudFile | null>  // file.version is what it must still be; null when it is not
// 3 · cloud/src/room.ts, called by 2 with env.ROOM.get(env.ROOM.idFromName(file.id))
class Room extends DurableObject<Env> {
  read(file: CloudFile): Promise<{ data: Uint8Array; version: string } | null>   // with what was edited last, written to R2 first
  write(file: CloudFile, data: Uint8Array, ifMatch: string, by: string): Promise<{ ok: true; file: CloudFile } | { ok: false; code: 'conflict' | 'not-found' | 'too-large' | 'bad-request'; file?: CloudFile }>
  accessChanged(user: string): Promise<void>   // looks the role up again, closes or changes the connections of that person
  close(): Promise<void>                       // the file is gone; closes everyone with CLOSE.gone and forgets everything
}
// Which rooms are open is kept by 3 in the table open_room (file TEXT PRIMARY KEY, workspace TEXT), migration 0003_rooms.sql.
// 3 · src/shared/collab.ts, no DOM and no import from the renderer, used by 3 and 4
export type LiveKind = 'canvas' | 'markdown' | 'html'
export type BoardJson = Record<string, unknown>              // a parsed .board file, unknown fields kept
export function readText(doc: Y.Doc): string
export function writeText(doc: Y.Doc, text: string, origin?: unknown): void          // the smallest change
export function readBoard(doc: Y.Doc): BoardJson
export function writeBoard(doc: Y.Doc, next: BoardJson, origin?: unknown, was?: BoardJson): void   // only what differs from was (default: what the doc has), so edits of others stay
export function fileOfDoc(doc: Y.Doc, kind: LiveKind): string  // the content of the file; blobs are still references
export function fillDoc(doc: Y.Doc, kind: LiveKind, content: string, origin?: unknown): void       // throws when the content is not of that kind
// Pictures: a data URL over 16 KB anywhere in an element is `blob:<mime>;<sha256>` in the doc.
export function detach(board: BoardJson, put: (sha: string, bytes: Uint8Array, mime: string) => Promise<void>): Promise<BoardJson>
export function attach(board: BoardJson, get: (sha: string) => Promise<Uint8Array | null>): Promise<BoardJson>
// 4 · src/renderer/src/components/Presence.tsx, placed in the tab bar by 6
export function Presence(): ReactNode    // who else is in the open document, and "Offline" or "View only" when it applies. Nothing in the desktop app
// 4 · src/renderer/src/lib/live.ts
export const unsent: () => boolean       // whether edits have not reached the server, for the question when the page closes
// 5 · src/renderer/src/web/api.ts
export function createWebApi(me: { user: CloudUser; workspace: CloudWorkspace }): Api
// 5 · src/renderer/src/web/http.ts, used by 5 and 6
export async function call<T>(path: string, init?: RequestInit): Promise<T>      // below /api/v1; throws CloudFailure
export class CloudFailure extends Error { code: ErrorCode; file?: CloudFile }
// 2 · cloud/src/render.ts and 5
type RenderJob =
  | { kind: 'png'; html: string; width: number; height?: number; scale?: number; transparent?: boolean }
  | { kind: 'pdf'; html: string; width: number; height?: number; paged?: boolean }     // 5 also uses it for svgToPdf and svgToPdfPages
```

Addresses of the page: `/s/:token` for a shared document, `/sign-in`, `/sign-up`, `/reset`, `/invite/:id`, `/device?user_code=`, `/w/:workspace`, `/w/:workspace/f/:file`. Changing the workspace loads the page again, so a `window.api` belongs to one workspace. In the web app a path is `/<workspace name>/<folder>/<name>`; only `web/tree.ts` knows the ids behind it.

`VITE_TARGET=web` builds the page for the web into `dist-web`; without it nothing of `src/renderer/src/web/` is in the app.

Tests of the Worker run with `npm run test:cloud` in the real runtime (`@cloudflare/vitest-plugin`), with real D1, R2 and Durable Objects on this computer. `npm run test:web` drives the web version in browsers against `wrangler dev`.

## Work

Each part has its own files. Nobody edits files of another part, `package.json`, or the contracts; report what is missing instead.

| Part | Files |
| --- | --- |
| 1 Accounts | `cloud/src/{access,accounts,auth,mail}.ts`, `cloud/migrations/0001_accounts.sql`, `cloud/README.md`, `cloud/tests/accounts*` |
| 2 Files | `cloud/src/{files,store,names,previews,render,fonts,purge}.ts`, `cloud/tests/{files,previews,fonts,purge}*` |
| 3 Rooms | `src/shared/collab.ts`, `cloud/src/{room,live}.ts`, `cloud/tests/room*`, `tests/unit/collab*` |
| 4 Live client | `src/renderer/src/lib/{live,docs}.ts`, `canvas/board.ts`, `canvas/CanvasView.tsx`, `canvas/Peers.tsx`, `components/{Presence,DocumentEditor}.tsx`, `tests/unit/{live,remote}*` |
| 5 Web API | `src/renderer/src/web/{api,http,tree,dialogs,export}.ts(x)`, `tests/unit/web*` |
| 6 Interface | `src/renderer/src/web/{main,session,…}.tsx`, `App.tsx`, `main.tsx`, `components/Sync*.tsx`, `components/Workspace.tsx`, CSS, `vite.config.ts`, `design/` |
| 7 Desktop sync | `src-tauri/**`, `src/renderer/src/lib/tauri-api.ts`, `lib/commands/sync.ts` and its entry in `lib/commands/index.ts` |
| 8 Shared links | `cloud/src/shares.ts`, `cloud/migrations/0005_shares.sql`, `cloud/tests/shares*`, `src/renderer/src/web/{Share,shared}.tsx`, `web/share.css`, `tests/e2e/web-share.test.ts` |

Then, together: one e2e run against a real `wrangler dev` with two people in one document, the desktop sync against the same server, and all existing checks.

## Acceptance

1. Sign up with a password; sign in with Google when it is set up; wrong password, reused reset link and unproven linking are refused.
2. A new account has a workspace. An invited person joins with the role that was given; a removed one loses access, also in an open document.
3. Someone from another workspace gets nothing: files, blobs, previews, fonts, rooms.
4. Two people edit one board and one Markdown document at once, both see both edits, and undo takes back only one's own.
5. Reloading, and restarting the server, loses nothing that was shown as saved.
6. The desktop app signs in through the browser, syncs both ways, and makes a conflict copy instead of losing either side.
7. The bucket cannot be read without the Worker.
8. A shared link shows the document to someone who is signed out, gives nothing else, and stops working at once when it is turned off or the file is deleted.
9. The desktop app without an account behaves as before; all existing tests pass.
