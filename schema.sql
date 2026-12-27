CREATE TABLE IF NOT EXISTS forms (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS responses (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  submitted_at TEXT NOT NULL,
  answers TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS responses_form ON responses (form_id, submitted_at);

-- Created on first upload by the API as well.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  data BLOB NOT NULL
);

-- A file's parts after the first (D1 rows hold about 2 MB). Created on first upload by the API as well.
CREATE TABLE IF NOT EXISTS file_parts (
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (id, seq)
);

-- Billing app (quotations, invoices, customers). Created on first request by the API as well.
CREATE TABLE IF NOT EXISTS billing (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);

-- Google sign-in sessions. Created on first request by the API as well.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Old form ids, kept so links shared before ids were shortened still open. Created by the API as well.
CREATE TABLE IF NOT EXISTS form_aliases (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL
);
