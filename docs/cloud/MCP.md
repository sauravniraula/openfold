# MCP in the cloud

An AI app connects to `<APP_URL>/mcp`, signs in with OAuth and can then do in one workspace what the person can do in the web version. The tools are those of `src/renderer/src/lib/commands/`, which need a real page: they measure text, lay out and draw. So the tools run in the browser tab where the person has the workspace open, and the server only passes messages on. Without an open tab every tool answers with the address to open.

```
AI app ── POST /mcp ──> Worker (token, role) ──> Hub (Durable Object, one for each person and workspace) ── WebSocket ──> tab of that person
```

## Rules

- A grant belongs to one person, one workspace and one app, and has the access `edit` or `read`. What an app may do is the smaller of its access and the role the person has right now. The role is read from the database with every request, so someone who is removed is out at once. Their grants for the workspace are deleted with the membership and do not come back with it. The hub looks again before and after every call.
- Only the person can approve, on a page of our own, with the cookie of the browser. A bearer token, of the desktop app or of an AI app, can neither approve, list nor disconnect. No tool changes grants.
- Tokens of AI apps work at `/mcp` and nowhere else, and the session of a person does not work at `/mcp`.
- Tokens and codes are 256 random bits. The database has only their SHA-256. None of them, and no arguments of tools, reach a log.
- PKCE with S256 is required. A redirect address must be exactly one that the app registered; for `http://127.0.0.1`, `http://[::1]` and `http://localhost` the port may differ. Allowed are `https:`, `http:` on those three hosts, and schemes of apps such as `cursor:`. Never `javascript:`, `data:`, `file:`, `blob:`, `about:`, `vbscript:`.
- An error only goes back to the redirect address after client and address were found to be right. Before that it is shown on our page. What else is wrong with a request, `GET /api/v1/mcp/request` says as an error for the page; `decide` then lets nobody in and gives the address that tells the app.
- The name of an app is what it says about itself. It is cleaned (no control or bidirectional characters, at most 60) and shown together with the host that the answer goes to.
- The consent page cannot be shown in a frame of another site.

## Addresses

| | |
| --- | --- |
| `GET /.well-known/oauth-protected-resource`, also with `/mcp` at the end | RFC 9728. `resource` is `<APP_URL>/mcp` |
| `GET /.well-known/oauth-authorization-server` | RFC 8414. Issuer `<APP_URL>`, authorization endpoint `<APP_URL>/connect`, also says `client_id_metadata_document_supported` and `authorization_response_iss_parameter_supported` |
| `POST /oauth/register` | RFC 7591. Public clients only (`token_endpoint_auth_method: none`). Limited by IP address |
| `POST /oauth/token` | `authorization_code` and `refresh_token` |
| `POST /oauth/revoke` | RFC 7009 |
| `GET /connect?…` | The consent page, part of the web version. The query is that of the authorization request |
| `POST /mcp` | Streamable HTTP without sessions, answers as JSON. `GET` and `DELETE` give 405 |
| `GET /api/v1/mcp/request?…` | With the query of `/connect`: checks it and gives `McpRequest`. Needs a session |
| `POST /api/v1/mcp/decide` | `McpDecision`, gives `{ to }`, the address to go to. Only from our own origin and with the cookie |
| `GET /api/v1/mcp/apps`, `DELETE /api/v1/mcp/apps/:id` | `McpApp[]` of the person; disconnects one |
| `GET /api/v1/w/:ws/mcp` | The WebSocket of a tab. Cookie and own origin, as for live editing |

`/.well-known/*`, `/oauth/*`, `/mcp` and `/connect` are listed in `website/public/_routes.json`. Metadata, `/oauth/*` and `/mcp` answer to any origin (`access-control-allow-origin: *`, never with credentials), expose `www-authenticate` and allow the headers of MCP.

The scopes are `read` and `edit`. What an app asks for decides nothing: the person does, and `scope` in the answer with the tokens says it.

`/mcp` speaks the versions 2026-07-28 (without `initialize`), 2025-11-25, 2025-06-18, 2025-03-26 (the only one with batches) and 2024-11-05. A message has at most 16 MB.

An app identifies itself with an id from `/oauth/register`, or with an `https:` address of a client ID metadata document. That is fetched with a time limit, at most 10 KB, without following redirects, never from our own host, and kept as its headers allow, at most a day.

## Lifetimes

Codes 5 minutes, used once; a second use ends the grant. Access tokens 1 hour. Refresh tokens 30 days, and each use gives a new one. The one before it still works for 60 seconds, because an answer can get lost on the way; after that its use ends the grant, however many came after it. Only the pair that was given out last works, so of several uses at the same moment one wins. Apps that registered and were never approved go after a day. A person can have 20 grants. A new password ends all grants whenever it ends the other sessions: always with the link from a mail, and under Account if the person signs out the other devices.

## Hub

One for `<user>:<workspace>`, with hibernating WebSockets. Messages are JSON:

- Tab to hub: `{ type: 'hello', front, id }` first, `{ type: 'front' }` when the tab gets the focus, `{ type: 'reply', id, result }` or `{ type: 'reply', id, error }`.
- Hub to tab: `{ type: 'call', id, name, args, app }`.

A call goes to the tab that was in front last. After 120 seconds without an answer, or when the tab closes, the app is told that the command may be partly done. Results have the form of the desktop app (`src-tauri/src/mcp/hub.rs`, `content`): one `image` becomes a picture, text stays text, everything else is JSON.

A page only connects while the person has a grant for its workspace, so everyone else costs nothing. Another tab of the same browser that has just approved one tells it over the `BroadcastChannel` `openpleat-mcp`.

The grant exists, and `GET /api/v1/mcp/apps` lists it, from the answer to `decide` on, because the tab connects before the app has fetched its tokens. Whenever its connection ends, a tab asks for that list again, with growing pauses, and only comes back while an app is connected to the workspace. The text `ping` is answered with `pong` without waking the hub, so a tab notices a dead connection. A reply is at most 16 MB (`MAX_MESSAGE` in `cloud/src/mcp-common.ts`); instead of a larger result the tab sends an error that says so.

The list of tools has to be there without a tab. It is `cloud/src/tools.json`, written by `npm run tools` from the commands, and a test fails when it is out of date. Every tool has `readOnly` (changes nothing) and, for access `read`, `look` (changes nothing that is stored, such as opening a document). Tools that make no sense on the web are left out.
