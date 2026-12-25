-- One bounded operational snapshot; no sticker names, user credentials or IPs.
CREATE TABLE storage_monitor (
  id INTEGER PRIMARY KEY CHECK(id=1),
  checked_at INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  scan_json TEXT NOT NULL,
  alert_key TEXT NOT NULL,
  last_alert_at INTEGER NOT NULL
);
