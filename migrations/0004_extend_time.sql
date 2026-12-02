-- Extra minutes staff added to a seated session (on top of the standard session length).
ALTER TABLE bookings ADD COLUMN extra_minutes INTEGER NOT NULL DEFAULT 0;
