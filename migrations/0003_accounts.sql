-- User accounts. Every item and setting now belongs to a user, and ids are only unique per user.
-- Existing rows are kept under the placeholder owner 'legacy'; the first allowed email to sign in claims them.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE items_v2 (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
INSERT INTO items_v2 (user_id, id, data, created_at) SELECT 'legacy', id, data, created_at FROM items;
DROP TABLE items;
ALTER TABLE items_v2 RENAME TO items;

CREATE TABLE settings_v2 (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO settings_v2 (user_id, key, value) SELECT 'legacy', key, value FROM settings;
DROP TABLE settings;
ALTER TABLE settings_v2 RENAME TO settings;
