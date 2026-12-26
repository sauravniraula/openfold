-- Rooms that are open, so that a change of access can reach them.
CREATE TABLE open_room (file TEXT PRIMARY KEY, workspace TEXT NOT NULL);
CREATE INDEX open_room_workspace ON open_room (workspace);
