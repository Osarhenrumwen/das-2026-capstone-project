export function up(db) {
  const bookingColumns = db.prepare('PRAGMA table_info(bookings)').all();
  if (!bookingColumns.some((column) => column.name === 'hold_until')) {
    db.exec('ALTER TABLE bookings ADD COLUMN hold_until TEXT');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS refunds (
      id              TEXT PRIMARY KEY,
      booking_id      TEXT NOT NULL UNIQUE REFERENCES bookings (id),
      amount_cents    INTEGER NOT NULL CHECK (amount_cents >= 0),
      idempotency_key TEXT NOT NULL UNIQUE,
      status          TEXT NOT NULL CHECK (status IN ('pending', 'succeeded')),
      gateway_ref     TEXT,
      created_at      TEXT NOT NULL,
      completed_at    TEXT
    );

    CREATE TABLE IF NOT EXISTS waitlist_entries (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users (id),
      event_id    TEXT NOT NULL REFERENCES events (id),
      tier_id     TEXT NOT NULL REFERENCES ticket_tiers (id),
      quantity    INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
      status      TEXT NOT NULL CHECK (status IN ('waiting', 'offered', 'fulfilled', 'removed')),
      created_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS waitlist_offers (
      id              TEXT PRIMARY KEY,
      waitlist_id     TEXT NOT NULL REFERENCES waitlist_entries (id),
      tier_id         TEXT NOT NULL REFERENCES ticket_tiers (id),
      quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
      status          TEXT NOT NULL CHECK (status IN ('active', 'accepted', 'expired')),
      created_at      TEXT NOT NULL,
      expires_at      TEXT NOT NULL,
      accepted_at     TEXT
    );

    CREATE INDEX IF NOT EXISTS refunds_booking_id ON refunds (booking_id);
    CREATE INDEX IF NOT EXISTS waitlist_fifo ON waitlist_entries (tier_id, status, created_at);
    CREATE INDEX IF NOT EXISTS waitlist_offers_active ON waitlist_offers (tier_id, status, expires_at);
  `);
}
