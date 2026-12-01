-- Each item is stored as its JSON document; the app loads and filters items in the Worker.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
