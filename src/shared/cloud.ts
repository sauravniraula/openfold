import type { Entry } from './api'

/** The contract between the cloud service (`cloud/`), the web app and the sync of the desktop app. See docs/cloud/PLAN.md. */

/** Owner and admin manage people, member edits, viewer only reads. */
export type Role = 'owner' | 'admin' | 'member' | 'viewer'
export const canEdit = (role: Role) => role !== 'viewer'
export const canManage = (role: Role) => role === 'owner' || role === 'admin'

export interface CloudUser { id: string; name: string; email: string; image: string | null }
export interface CloudWorkspace { id: string; name: string; role: Role }
/** `GET /api/v1/me` */
export interface Me { user: CloudUser; workspaces: CloudWorkspace[] }
/** `GET /api/v1/config`, which needs no session. What the sign-in page can offer. */
export interface CloudConfig { google: boolean; /** Whether accounts can have a password. Without it, Google is the only way in. */ password: boolean; /** Whether mail can be sent: for verifying addresses, resetting passwords and invitations. */ email: boolean }

export interface CloudFile {
  id: string
  workspace: string
  /** The folder it is in. Null at the top of the workspace. */
  parent: string | null
  name: string
  kind: Entry['kind']
  size: number
  /** SHA-256 of the content in lower case hex. Null for folders. */
  version: string | null
  /** Grows with every change in the workspace. */
  seq: number
  /** Milliseconds since 1970. */
  updated: number
  updatedBy: string | null
  deleted: boolean
}
/** `GET /api/v1/w/:workspace/changes?since=0`: files changed after `since`, by seq. Deleted ones are included unless `since` is 0. */
export interface Changes { files: CloudFile[]; /** What to ask with next. */ seq: number; more: boolean }

export type ErrorCode =
  | 'signed-out' | 'forbidden' | 'not-found' | 'conflict' | 'name-taken' | 'bad-name' | 'bad-request' | 'too-large' | 'too-many' | 'unavailable'
/** Every failure of `/api/v1`. The message is for people. With `conflict`, `file` is what is there now. */
export interface CloudError { error: { code: ErrorCode; message: string }; file?: CloudFile }

/** Documents are open in a room while people work on them, so they are kept smaller than other files. */
export const MAX_DOCUMENT = 25 * 1024 * 1024
export const MAX_FILE = 95 * 1024 * 1024

/** First byte of a message of a room. The first two are those of y-protocols; the last is a UTF-8 JSON `RoomNote` from the server. */
export const MESSAGE = { sync: 0, awareness: 1, note: 2 } as const
export type RoomNote =
  /** Everything received so far is in R2 as this version. */
  | { type: 'saved'; version: string }
  | { type: 'access'; canEdit: boolean }
export const CLOSE = { signedOut: 4401, forbidden: 4403, gone: 4404, tooLarge: 4413 } as const

/** Other codes a room closes with: 1003 when the file cannot be read, 1007 for a message that cannot be, 1008 for too many of them. */

/** What others see of a person in a room, under `user` in the awareness state. */
export interface Peer { id: string; name: string; image: string | null }

/** How to join the room of a document. */
export interface LiveRoom {
  /** `wss://…/api/v1/w/:workspace/files/:id/live` */
  url: string
  /** `https://…/api/v1/w/:workspace/files/:id/blobs`; append `/<sha256>`. */
  blobs: string
  canEdit: boolean
  me: Peer
}

/** A link with which anyone can look at one document, without an account. */
export interface Share {
  file: string
  /** `https://…/s/<token>`. Who has it can see the document, so it never goes into a log. */
  url: string
  created: number
}
/** `GET /api/v1/shared/:token`. All that a visitor learns besides the content: nothing about the workspace or its people. */
export interface SharedDocument { name: string; kind: 'canvas' | 'markdown' | 'html'; version: string; updated: number }

export type SyncState = 'signed-out' | 'signing-in' | 'idle' | 'syncing' | 'offline' | 'error'
/** The sync of the desktop app. The session itself never reaches the page. */
export interface SyncStatus {
  state: SyncState
  user: CloudUser | null
  /** While signing in: the code the person compares with the one in the browser, and the page it is on. */
  code?: string
  link?: string
  error?: string
  lastSynced: number | null
  /** `folder` is where a synced workspace is on this computer. */
  workspaces: (CloudWorkspace & { synced: boolean; folder: string | null })[]
  /** Copies made because a file was changed here and in the cloud at once, newest first. */
  conflicts: { path: string; at: number }[]
}

// AI apps that are connected over MCP. See docs/cloud/MCP.md.

/** What an AI app may do in a workspace. Never more than the person who allowed it. */
export type McpAccess = 'read' | 'edit'
/** An AI app that asks to be connected. `name` is what it says about itself. */
export interface McpRequest {
  name: string
  /** Where the answer goes, such as `127.0.0.1` or `claude.ai`, or the scheme of an app, such as `cursor`. */
  host: string
  /** Whether that is on this computer. */
  local: boolean
}
/** `query` is that of the page, as it came. `workspace` and `access` are only needed to allow. */
export interface McpDecision { query: string; allow: boolean; workspace?: string; access?: McpAccess }
export interface McpApp { id: string; name: string; host: string; workspace: string; access: McpAccess; created: number; /** Null when it was never used. */ used: number | null }
/** A tool as the server lists it. `look` changes nothing that is stored, so access to read is enough. */
export interface McpToolInfo { name: string; description: string; inputSchema: object; readOnly: boolean; look: boolean }
/** Between a tab and the hub, as JSON. */
export type FromTab = { type: 'hello'; id: string; front: boolean } | { type: 'front' } | { type: 'reply'; id: string; result?: unknown; error?: string }
export type ToTab = { type: 'call'; id: string; name: string; args: Record<string, unknown>; /** The name of the app that calls. */ app: string }
