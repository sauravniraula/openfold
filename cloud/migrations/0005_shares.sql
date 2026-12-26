-- Links with which anyone can look at one document. Turning a link off deletes its row, and a new one has another token.
CREATE TABLE share (
  file TEXT PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL,
  created_by TEXT
);
CREATE INDEX share_workspace ON share (workspace);
