-- Workspaces that were deleted and whose content may still be in R2. Kept by a trigger, so none is missed when a Worker stops
-- halfway. The bucket is never compared with the list of workspaces: with a wrong or empty database that would delete everything.
CREATE TABLE dropped_workspace (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TRIGGER workspace_dropped AFTER DELETE ON organization
BEGIN
  INSERT OR REPLACE INTO dropped_workspace (id, at) VALUES (OLD.id, unixepoch() * 1000);
END;
