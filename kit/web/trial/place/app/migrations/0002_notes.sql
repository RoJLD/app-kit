-- The trial's own data: numbers that never come back (AUTOINCREMENT), links between tables, bytes. 0001 is the kit's
-- accounts and opening, written by rehearse.ts.
CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  mood REAL,
  author TEXT NOT NULL
);
CREATE TABLE labels (
  note INTEGER NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  PRIMARY KEY (note, label)
) WITHOUT ROWID;
CREATE TABLE pictures (
  note INTEGER PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
  bytes BLOB NOT NULL
);
CREATE INDEX labels_label ON labels (label);
