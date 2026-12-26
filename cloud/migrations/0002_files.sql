-- The list of files. Their content is in R2, at w/<workspace>/f/<file>/<version>.
CREATE TABLE file (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  parent TEXT REFERENCES file(id),
  name TEXT NOT NULL,
  -- The name in lower case and Unicode NFC, because desktop file systems ignore case.
  name_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'canvas', 'markdown', 'html', 'other')),
  size INTEGER NOT NULL DEFAULT 0,
  version TEXT,
  seq INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  updated_by TEXT,
  -- When it went to the trash. Everything in a folder is marked along with it.
  deleted INTEGER
);
CREATE UNIQUE INDEX file_name ON file (workspace, ifnull(parent, ''), name_key) WHERE deleted IS NULL;
CREATE INDEX file_seq ON file (workspace, seq);
CREATE INDEX file_deleted ON file (deleted) WHERE deleted IS NOT NULL;

-- The last seq handed out in each workspace. Raised in the same batch as the change it is for.
CREATE TABLE workspace_seq (
  workspace TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL
);
