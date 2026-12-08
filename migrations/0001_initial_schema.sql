-- GUANWEI D1 initial schema
-- Canonical snapshot of the current SQLite schema at 0e93905686d77fdae4fa02718aaa8daf7d49a38d.
-- This file is for a NEW D1 database only. Do not apply to an existing production DB without a schema check.
-- Keep the desktop/local SQLite schema in server/src/services/db.ts unchanged.

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  pass_hash     TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  profile_json  TEXT NOT NULL DEFAULT '{}',
  samples_json  TEXT NOT NULL DEFAULT '[]',
  records_json  TEXT NOT NULL DEFAULT '[]',
  token         TEXT,
  token_expires INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_token ON users(token);

CREATE TABLE IF NOT EXISTS divinations (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL,
  art_id          TEXT NOT NULL,
  kind            TEXT NOT NULL,
  question        TEXT,
  profile_id      TEXT NOT NULL DEFAULT 'main',
  profile_json    TEXT,
  params_json     TEXT,
  result_raw_json TEXT NOT NULL,
  display_json    TEXT NOT NULL,
  report_json     TEXT,
  report_quality  TEXT,
  status          TEXT NOT NULL DEFAULT 'divined',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_div_user_time
  ON divinations(username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_div_user_profile
  ON divinations(username, profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_fail_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  art_id      TEXT NOT NULL,
  kind        TEXT NOT NULL,
  divine_id   TEXT,
  raw_output  TEXT,
  fail_reason TEXT,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ritual_runs (
  id                    TEXT PRIMARY KEY,
  username              TEXT NOT NULL REFERENCES users(username),
  request_id            TEXT NOT NULL,
  profile_id            TEXT NOT NULL,
  plan_json             TEXT NOT NULL,
  ritual_at             TEXT NOT NULL,
  created_at            INTEGER NOT NULL,
  ai_status             TEXT NOT NULL DEFAULT 'pending',
  ai_claim_token        TEXT,
  ai_report_json        TEXT,
  ai_failure_code       TEXT,
  ai_updated_at         INTEGER,
  adaptive_reserve_json TEXT,
  adaptive_mode         TEXT NOT NULL DEFAULT 'rules',
  adaptive_claim_token  TEXT,
  UNIQUE(username, request_id)
);
CREATE INDEX IF NOT EXISTS idx_ritual_owner
  ON ritual_runs(username, created_at DESC);

CREATE TABLE IF NOT EXISTS ritual_stages (
  ritual_id    TEXT NOT NULL REFERENCES ritual_runs(id) ON DELETE CASCADE,
  priority     INTEGER NOT NULL CHECK(priority BETWEEN 1 AND 3),
  art_id       TEXT NOT NULL,
  stage_json   TEXT NOT NULL,
  inputs_json  TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK(status IN ('pending','running','completed','failed')),
  claim_token  TEXT,
  result_json  TEXT,
  failure_code TEXT,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY(ritual_id, priority),
  UNIQUE(ritual_id, art_id)
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
