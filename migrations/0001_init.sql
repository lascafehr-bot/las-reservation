-- LAS Cafe waitlist system: tables, bookings, settings, rate limits.
-- Timestamps are unix seconds (UTC).

CREATE TABLE IF NOT EXISTS cafe_tables (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  number   INTEGER NOT NULL UNIQUE,
  location TEXT    NOT NULL CHECK (location IN ('inside', 'outside')),
  active   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token       TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  phone       TEXT    NOT NULL DEFAULT '',
  guests      INTEGER NOT NULL,
  party       TEXT    NOT NULL CHECK (party IN ('guys', 'families')),
  preference  TEXT    NOT NULL CHECK (preference IN ('inside', 'outside', 'any')),
  status      TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'seated', 'finished', 'cancelled')),
  table_id    INTEGER REFERENCES cafe_tables (id),
  source      TEXT    NOT NULL DEFAULT 'web',
  created_at  INTEGER NOT NULL,
  seated_at   INTEGER,
  finished_at INTEGER,
  cancelled_at INTEGER,
  reminder_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings (status, created_at);
CREATE INDEX IF NOT EXISTS idx_bookings_phone ON bookings (phone, status);
CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings (created_at);
-- A table can hold only one seated booking at a time (enforced by the database).
CREATE UNIQUE INDEX IF NOT EXISTS uq_table_seated ON bookings (table_id) WHERE status = 'seated';

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_events (
  key TEXT    NOT NULL,
  ts  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events (key, ts);

-- Starting layout: 10 tables, editable later from the staff settings page.
INSERT OR IGNORE INTO cafe_tables (number, location) VALUES
  (1, 'outside'), (2, 'outside'), (3, 'outside'), (4, 'outside'), (5, 'outside'),
  (6, 'inside'),  (7, 'inside'),  (8, 'inside'),  (9, 'inside'),  (10, 'inside');
