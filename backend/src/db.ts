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

    -- Trips: live ones carry the coordinator state (run_json) so they survive a restart;
    -- finished ones keep the server's own stats for trip history.
    CREATE TABLE IF NOT EXISTS trips (
      trip_id         TEXT PRIMARY KEY,
      driver_id       TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('live', 'completed', 'cancelled', 'abandoned')),
      started_at      INTEGER NOT NULL,
      ended_at        INTEGER,
      arrived_at      INTEGER,
      start_json      TEXT,
      hospital_json   TEXT,
      route_json      TEXT,
      run_json        TEXT NOT NULL,
      app_stats_json  TEXT,
      stats_json      TEXT,
      updated_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trips_driver ON trips (driver_id, started_at);
    CREATE INDEX IF NOT EXISTS trips_status ON trips (status);

    -- The GPS trace the app sends during a trip, used to measure time stopped at signals.
    CREATE TABLE IF NOT EXISTS trip_points (
      trip_id   TEXT NOT NULL REFERENCES trips (trip_id) ON DELETE CASCADE,
      at        INTEGER NOT NULL,
      lat       REAL NOT NULL,
      lng       REAL NOT NULL,
      accuracy  REAL,
      speed     REAL,
      low_conf  INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS trip_points_trip ON trip_points (trip_id, at);

    -- Event ids already applied, so events the app re-sends are applied once, even across a restart.
    CREATE TABLE IF NOT EXISTS seen_events (
      event_id  TEXT PRIMARY KEY,
      at        INTEGER NOT NULL
    );
  `);
  return db;
}
