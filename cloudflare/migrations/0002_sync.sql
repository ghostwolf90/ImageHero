-- Existing v1 pack links and R2 keys remain readable.
ALTER TABLE packs ADD COLUMN storage_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE packs ADD COLUMN device_id TEXT;
ALTER TABLE packs ADD COLUMN fingerprint TEXT;
ALTER TABLE packs ADD COLUMN request_hash TEXT;
CREATE INDEX packs_fingerprint ON packs(fingerprint, status);
CREATE INDEX packs_device ON packs(device_id, status);
CREATE INDEX stickers_sha ON stickers(sha256, pack_id);

CREATE TABLE sync_devices (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE sync_assets (
  sha256 TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL,
  mime TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('reserved','ready','deleting')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX sync_assets_gc ON sync_assets(state, updated_at);
-- Duplicate v1 objects are retired only after the new Worker switches the pack to CAS.
CREATE TABLE sync_legacy_garbage (
  object_key TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL,
  delete_after INTEGER NOT NULL
);
