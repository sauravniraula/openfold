-- Without it, removing a file for good looks through all files for children, and so does walking down a folder.
CREATE INDEX file_parent ON file (parent) WHERE parent IS NOT NULL;

-- Versions that are being deleted from R2. A version is named by its content, so someone can write the same
-- content again at that moment. The new version only counts once the deletion is over. See store.ts.
CREATE TABLE dropping (
  workspace TEXT NOT NULL,
  file TEXT NOT NULL,
  version TEXT NOT NULL,
  token TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (file, version, token)
);

-- Fonts people added to a workspace, a row for each weight and slant. The files are in R2, at w/<workspace>/fonts/<file>.
CREATE TABLE font (
  workspace TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  family TEXT NOT NULL,
  -- In lower case, because families are the same in any case.
  family_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('file', 'google')),
  file TEXT NOT NULL,
  weight_from INTEGER NOT NULL,
  weight_to INTEGER NOT NULL,
  italic INTEGER NOT NULL,
  PRIMARY KEY (workspace, family_key, weight_from, weight_to, italic)
);
CREATE INDEX font_file ON font (workspace, file);

-- How many pages someone had drawn in the current minute.
CREATE TABLE render_count (user TEXT PRIMARY KEY, minute INTEGER NOT NULL, n INTEGER NOT NULL);
