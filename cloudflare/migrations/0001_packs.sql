CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  license TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','published','deleted')),
  created_at INTEGER NOT NULL,
  published_at INTEGER,
  total_bytes INTEGER NOT NULL
);
CREATE TABLE stickers (
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pack_id, position)
);
CREATE INDEX packs_cleanup ON packs(status,created_at);
