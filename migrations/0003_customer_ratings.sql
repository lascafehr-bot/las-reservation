-- Private staff rating per customer phone number (good = gold star, bad = black X).
-- Kept separately from bookings so it survives the booking-retention cleanup.
CREATE TABLE IF NOT EXISTS customer_ratings (
  phone      TEXT    PRIMARY KEY,
  rating     TEXT    NOT NULL CHECK (rating IN ('good', 'bad')),
  updated_at INTEGER NOT NULL
);
