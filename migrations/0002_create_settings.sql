-- Editable website copy managed from the Creator Studio (the owner-only panel
-- lives at the secret ADMIN_PATH, never at a public /admin URL).
-- Values are simple key / text pairs; built-in defaults live in src/index.js
-- and are used for any key that has not been saved yet.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
