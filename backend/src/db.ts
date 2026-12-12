import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Opens the SQLite database (":memory:" for tests) and creates the tables if needed. */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS drivers (
      driver_id       TEXT PRIMARY KEY,
      full_name       TEXT NOT NULL,
      mobile          TEXT NOT NULL UNIQUE,
      employee_id     TEXT NOT NULL UNIQUE,
      hospital_id     TEXT NOT NULL,
      approval        TEXT NOT NULL CHECK (approval IN ('pending', 'approved', 'rejected')),
      created_at      INTEGER NOT NULL,
      approved_at     INTEGER,
      pin_hash        TEXT NOT NULL,
      pin_salt        TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until    INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS otps (
      request_id  TEXT PRIMARY KEY,
      mobile      TEXT NOT NULL,
      purpose     TEXT NOT NULL,
      code_hash   TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      attempts    INTEGER NOT NULL DEFAULT 0,
      verified    INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS otps_mobile ON otps (mobile, created_at);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash  TEXT PRIMARY KEY,
      driver_id   TEXT NOT NULL REFERENCES drivers (driver_id) ON DELETE CASCADE,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_driver ON sessions (driver_id);
  `);
  return db;
}
