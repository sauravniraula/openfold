-- AI apps that are connected over MCP. See docs/cloud/MCP.md. Codes and tokens are only here as SHA-256.

-- Apps that registered themselves. One that identifies itself with an address is not here.
CREATE TABLE mcp_client (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  -- JSON array.
  redirects TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX mcp_client_created ON mcp_client (created);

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
  -- Until it is redeemed: the code, and what has to come with it.
  code TEXT UNIQUE,
  code_expires INTEGER,
  challenge TEXT,
  redirect TEXT,
  redeemed INTEGER NOT NULL DEFAULT 0,
  token TEXT UNIQUE,
  token_expires INTEGER,
  refresh TEXT UNIQUE,
  refresh_expires INTEGER,
  -- The one before, which still works for a moment after `rotated`.
  refresh_before TEXT,
  rotated INTEGER
);
CREATE INDEX mcp_grant_user ON mcp_grant (user, workspace);
CREATE INDEX mcp_grant_workspace ON mcp_grant (workspace);
CREATE INDEX mcp_grant_client ON mcp_grant (client);
CREATE INDEX mcp_grant_before ON mcp_grant (refresh_before);
