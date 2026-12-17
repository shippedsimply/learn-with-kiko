-- Kiko family sync: the whole database. Plain SQL that works in SQLite (Cloudflare D1) and, with INTEGER read as
-- BIGINT, in Postgres (Supabase) too. Each child's progress is one JSON document, so moving is a straight copy.
CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
-- each device that joined the family has its own key (only its SHA-256 hash is kept here)
CREATE TABLE IF NOT EXISTS devices (
  key_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS devices_family ON devices(family_id);
-- one row per child: their whole progress as JSON (what the app keeps on the device)
CREATE TABLE IF NOT EXISTS kids (
  family_id TEXT NOT NULL REFERENCES families(id),
  kid_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (family_id, kid_id)
);
-- short codes for adding another device (they work for 15 minutes)
CREATE TABLE IF NOT EXISTS pair_codes (
  code TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  expires_at INTEGER NOT NULL
);
