-- AI apps that are connected over MCP. See docs/cloud/MCP.md. Codes and tokens are only here as SHA-256.

-- Apps that registered themselves. One that identifies itself with an address is not here.
CREATE TABLE mcp_client (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  -- JSON array.
  redirects TEXT NOT NULL,
  created INTEGER NOT NULL,
  -- Whether a person ever allowed it. Apps keep their id for good, so one that was allowed stays known after it was disconnected.
  approved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX mcp_client_unused ON mcp_client (created) WHERE approved = 0;

-- One approval by a person. Everything an app has belongs to one, so deleting the row ends it.
CREATE TABLE mcp_grant (
  id TEXT PRIMARY KEY NOT NULL,
  user TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  -- The id of a registered app, or an address.
  client TEXT NOT NULL,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  created INTEGER NOT NULL,
  used INTEGER,
  -- Until it is redeemed: what has to come with the code. The code itself stays, to notice a second use.
  code TEXT NOT NULL UNIQUE,
  code_expires INTEGER NOT NULL,
  challenge TEXT NOT NULL,
  redirect TEXT NOT NULL,
  redeemed INTEGER NOT NULL DEFAULT 0,
  token TEXT UNIQUE,
  token_expires INTEGER,
  refresh TEXT UNIQUE,
  refresh_expires INTEGER
);
CREATE INDEX mcp_grant_user ON mcp_grant (user, workspace);
CREATE INDEX mcp_grant_workspace ON mcp_grant (workspace);

-- Refresh tokens that were replaced at `at`. For a moment they still work; after that, whoever uses one has a copy.
CREATE TABLE mcp_replaced (
  refresh TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES mcp_grant(id) ON DELETE CASCADE,
  at INTEGER NOT NULL
);
CREATE INDEX mcp_replaced_grant ON mcp_replaced (grant_id);
CREATE INDEX mcp_replaced_at ON mcp_replaced (at);

-- Someone who comes back into a workspace later does not bring the apps of before.
CREATE TRIGGER member_deleted_grants AFTER DELETE ON member
BEGIN
  DELETE FROM mcp_grant WHERE user = OLD.userId AND workspace = OLD.organizationId;
END;
