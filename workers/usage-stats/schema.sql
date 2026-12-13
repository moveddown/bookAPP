CREATE TABLE reports (
  id TEXT PRIMARY KEY NOT NULL,
  received_week TEXT NOT NULL,
  kind TEXT NOT NULL,
  format_version INTEGER NOT NULL,
  fields TEXT NOT NULL
) WITHOUT ROWID;
