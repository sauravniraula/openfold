-- Accounts, sessions, workspaces and their people. The names are those of Better Auth 1.7, which reads and writes these tables
-- itself; `accounts-schema.test.ts` compares the two. A workspace is an `organization`. Dates are ISO strings.
CREATE TABLE "user" (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  -- Whether the address is proven, by a mail or by Google.
  emailVerified INTEGER NOT NULL,
  image TEXT,
  createdAt DATE NOT NULL,
  updatedAt DATE NOT NULL
);

CREATE TABLE session (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt DATE NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt DATE NOT NULL,
  updatedAt DATE NOT NULL,
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  activeOrganizationId TEXT
);
CREATE INDEX session_user ON session (userId);
CREATE INDEX session_expires ON session (expiresAt);

-- The ways a person can sign in: `credential` with a password, or `google`.
CREATE TABLE account (
  id TEXT PRIMARY KEY NOT NULL,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt DATE,
  refreshTokenExpiresAt DATE,
  scope TEXT,
  password TEXT,
  createdAt DATE NOT NULL,
  updatedAt DATE NOT NULL
);
CREATE INDEX account_user ON account (userId);
CREATE UNIQUE INDEX account_provider ON account (providerId, accountId);

-- Links to reset a password, and sign-ins with Google that are under way.
CREATE TABLE verification (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt DATE NOT NULL,
  createdAt DATE NOT NULL,
  updatedAt DATE NOT NULL
);
CREATE INDEX verification_identifier ON verification (identifier);
CREATE INDEX verification_expires ON verification (expiresAt);

CREATE TABLE organization (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  logo TEXT,
  createdAt DATE NOT NULL,
  metadata TEXT
);

CREATE TABLE member (
  id TEXT PRIMARY KEY NOT NULL,
  organizationId TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  createdAt DATE NOT NULL
);
CREATE UNIQUE INDEX member_once ON member (organizationId, userId);
CREATE INDEX member_user ON member (userId);

CREATE TABLE invitation (
  id TEXT PRIMARY KEY NOT NULL,
  organizationId TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  status TEXT NOT NULL,
  expiresAt DATE NOT NULL,
  createdAt DATE NOT NULL,
  inviterId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
CREATE INDEX invitation_organization ON invitation (organizationId);
CREATE INDEX invitation_email ON invitation (email);
CREATE INDEX invitation_inviter ON invitation (inviterId);

-- A workspace always keeps an owner. The server checks this too, but two owners could remove each other at the same moment.
-- When the workspace itself is deleted its row is gone before those of its members, so that still works.
CREATE TRIGGER member_last_owner_deleted BEFORE DELETE ON member
WHEN OLD.role = 'owner'
  AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organizationId)
  AND NOT EXISTS (SELECT 1 FROM member WHERE organizationId = OLD.organizationId AND role = 'owner' AND id <> OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'a workspace needs an owner');
END;
CREATE TRIGGER member_last_owner_changed BEFORE UPDATE OF role ON member
WHEN OLD.role = 'owner' AND NEW.role <> 'owner'
  AND NOT EXISTS (SELECT 1 FROM member WHERE organizationId = OLD.organizationId AND role = 'owner' AND id <> OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'a workspace needs an owner');
END;

-- Invitations end with the right to invite. Otherwise someone could keep one for another address of theirs and come back.
CREATE TRIGGER member_deleted_invitations AFTER DELETE ON member
BEGIN
  UPDATE invitation SET status = 'canceled' WHERE organizationId = OLD.organizationId AND inviterId = OLD.userId AND status = 'pending';
END;
CREATE TRIGGER member_changed_invitations AFTER UPDATE OF role ON member WHEN NEW.role <> 'owner'
BEGIN
  UPDATE invitation SET status = 'canceled' WHERE organizationId = NEW.organizationId AND inviterId = NEW.userId AND status = 'pending'
    AND (role = 'owner' OR NEW.role <> 'admin');
END;

-- Desktop apps that wait for someone to approve them in the browser.
CREATE TABLE deviceCode (
  id TEXT PRIMARY KEY NOT NULL,
  deviceCode TEXT NOT NULL,
  userCode TEXT NOT NULL,
  userId TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  expiresAt DATE NOT NULL,
  status TEXT NOT NULL,
  lastPolledAt DATE,
  pollingInterval INTEGER,
  clientId TEXT,
  scope TEXT
);
CREATE UNIQUE INDEX device_code ON deviceCode (deviceCode);
CREATE UNIQUE INDEX device_user_code ON deviceCode (userCode);
CREATE INDEX device_user ON deviceCode (userId);

-- Requests counted for each address and route. Ours, not of Better Auth. `since` is in milliseconds.
CREATE TABLE rate_limit (key TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, since INTEGER NOT NULL);
CREATE INDEX rate_limit_since ON rate_limit (since);
