-- Migration number: 0001 	 initial schema
--
-- Every table and index of design.md "D1 schema", plus host_last_request
-- (task 10.2). All text and BLOB rows are capped at 2 MB by the Server
-- (packages/worker/src/db.ts), matching the D1 limit (R27.2).
-- Times are epoch milliseconds unless the column says otherwise.

-- Runs (R9.1, R23.5, R28.6). run_id is unguessable; visitor_key is the
-- salted HMAC of the IP, never the IP itself (OD-9).
CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,
  a_id TEXT NOT NULL,
  b_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL,              -- 'open' | 'alive' | 'buried' | 'abandoned'
  visitor_key TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_runs_created ON runs(created_at);

-- The Server's own copy of each Input_Record (R25.2).
CREATE TABLE input_records (
  run_id TEXT NOT NULL,
  slot TEXT NOT NULL,               -- 'A' | 'B'
  entry_id TEXT NOT NULL,
  source TEXT NOT NULL,             -- 'live' | 'fossil' | 'failed'
  fetched_at INTEGER NOT NULL,
  error_text TEXT,
  sample_json TEXT NOT NULL,        -- at most 1,536 UTF-8 bytes
  PRIMARY KEY (run_id, slot)
);

-- Raw OpenRouter SSE copy per Attempt (R13.7, R25.2, OD-2).
CREATE TABLE generation_text (
  run_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  raw_sse TEXT NOT NULL,            -- at most 2 MB
  PRIMARY KEY (run_id, attempt)
);

-- Proxied image bytes (R12.4, R25.2).
CREATE TABLE images (
  run_id TEXT NOT NULL,
  url TEXT NOT NULL,
  bytes BLOB NOT NULL,              -- at most 1.5 MB upstream, 2 MB row
  PRIMARY KEY (run_id, url)
);

-- ALIVE publications (R26.1, R30.1).
CREATE TABLE bundles (
  run_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  a_id TEXT NOT NULL,
  b_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mood TEXT NOT NULL,
  bundle_json TEXT NOT NULL,        -- serialised Bundle, images by key
  hidden INTEGER NOT NULL DEFAULT 0, -- report threshold (R39.4)
  is_seed INTEGER NOT NULL DEFAULT 0 -- never hidden (R37.5)
);
CREATE INDEX idx_bundles_created ON bundles(created_at);

-- Buried publications (R26.2).
CREATE TABLE tombstones (
  run_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  a_id TEXT NOT NULL,
  b_id TEXT NOT NULL,
  creature_name TEXT,               -- where parsed text exists (R36.1)
  stage TEXT NOT NULL,
  check_name TEXT,
  error_type TEXT,
  fetch_error_text TEXT             -- real text only for Stage fetch (R26.3)
);
CREATE INDEX idx_tombstones_created ON tombstones(created_at);

-- Latest live Fossil per entry; also the 10-minute sample cache (R10.6, OD-10).
CREATE TABLE fossils (
  entry_id TEXT PRIMARY KEY,
  sample_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

-- Model-call counters (R28).
CREATE TABLE quota_day (
  utc_day TEXT NOT NULL,            -- 'YYYY-MM-DD'
  scope TEXT NOT NULL,              -- 'global' | a Visitor_Key
  count INTEGER NOT NULL,
  PRIMARY KEY (utc_day, scope)
);

-- Daily row-write guard (R27.5).
CREATE TABLE writes_day (
  utc_day TEXT PRIMARY KEY,         -- 'YYYY-MM-DD'
  count INTEGER NOT NULL
);

-- One report per visitor per creature (R39.3).
CREATE TABLE reports (
  creature_id TEXT NOT NULL,
  visitor_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (creature_id, visitor_key)
);

-- Upstream politeness shared across isolates (R4.2, R4.5, task 10.2).
-- One row per upstream host: the time of the last request sent to it (at
-- least 1 s spacing) and a fixed one-minute window with the number of
-- requests sent in it (JokeAPI: at most 120 per minute).
CREATE TABLE host_last_request (
  host TEXT PRIMARY KEY,
  last_request_at INTEGER NOT NULL,
  minute_window_start INTEGER NOT NULL,
  minute_count INTEGER NOT NULL
);
