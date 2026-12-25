-- Existing invited devices are not downgraded; anonymous devices have smaller quotas.
ALTER TABLE sync_devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'invited' CHECK(kind IN ('invited','public'));
ALTER TABLE sync_devices ADD COLUMN enrollment_ip_hash TEXT;
CREATE INDEX sync_devices_kind_created ON sync_devices(kind, created_at);
CREATE INDEX sync_devices_ip_created ON sync_devices(enrollment_ip_hash, created_at);

-- Keep daily admission history even when a pack is deleted, so deleting it cannot
-- immediately reset new-pack/byte quotas. A replay must match the original identity.
CREATE TABLE sync_public_pack_usage (
  pack_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes > 0),
  revoked_at INTEGER
);
CREATE INDEX sync_public_usage_created ON sync_public_pack_usage(created_at);
CREATE INDEX sync_public_usage_device_created ON sync_public_pack_usage(device_id, created_at);
CREATE INDEX sync_public_usage_ip_created ON sync_public_pack_usage(ip_hash, created_at);
