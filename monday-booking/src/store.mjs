import { DatabaseSync } from 'node:sqlite';

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function bookingFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerHash: row.owner_hash,
    requestId: row.request_id,
    payloadHash: row.payload_hash,
    date: row.date,
    start: row.start,
    hours: row.hours,
    name: row.name,
    email: row.email,
    notes: row.notes,
    amount: row.amount,
    currency: row.currency,
    createdAt: row.created_at,
    stripeSessionId: row.stripe_session_id,
    checkoutUrl: row.checkout_url,
    status: row.status,
    confirmedAt: row.confirmed_at,
    checkoutParams: JSON.parse(row.checkout_params),
  };
}

/**
 * Durable, single-disk booking storage. Every occupied half-hour has a unique
 * row. Transactions never span Stripe/network calls. Provider-verified expiry,
 * rather than a local timer, releases unpaid reservations.
 */
export class BookingStore {
  constructor(file = ':memory:') {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS bookings (
        id TEXT PRIMARY KEY,
        owner_hash TEXT NOT NULL,
        request_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        date TEXT NOT NULL,
        start INTEGER NOT NULL CHECK(start >= 540 AND start % 30 = 0),
        hours INTEGER NOT NULL CHECK(hours BETWEEN 2 AND 8),
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        amount INTEGER NOT NULL CHECK(amount = hours * 5000),
        currency TEXT NOT NULL CHECK(currency = 'usd'),
        created_at INTEGER NOT NULL,
        stripe_session_id TEXT UNIQUE,
        checkout_url TEXT,
        status TEXT NOT NULL DEFAULT 'creating'
          CHECK(status IN ('creating','pending','confirmed','expired','payment_review')),
        confirmed_at INTEGER,
        checkout_params TEXT NOT NULL,
        UNIQUE(owner_hash, request_id),
        CHECK(start + hours * 60 <= 1320)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS occupancy (
        date TEXT NOT NULL,
        minute INTEGER NOT NULL CHECK(minute >= 540 AND minute < 1320 AND minute % 30 = 0),
        booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
        PRIMARY KEY(date, minute)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS occupancy_booking ON occupancy(booking_id);
      CREATE TABLE IF NOT EXISTS processed_events (
        event_id TEXT PRIMARY KEY,
        booking_id TEXT NOT NULL REFERENCES bookings(id),
        session_id TEXT NOT NULL,
        processed_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS notification_outbox (
        booking_id TEXT PRIMARY KEY REFERENCES bookings(id),
        type TEXT NOT NULL CHECK(type = 'booking_confirmed'),
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS bookings_recovery ON bookings(status, created_at);
    `);
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(id) {
    return bookingFromRow(this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id));
  }

  getOwned(id, ownerHash) {
    return bookingFromRow(this.db.prepare('SELECT * FROM bookings WHERE id = ? AND owner_hash = ?').get(id, ownerHash));
  }

  findByRequest(ownerHash, requestId) {
    return bookingFromRow(this.db.prepare('SELECT * FROM bookings WHERE owner_hash = ? AND request_id = ?').get(ownerHash, requestId));
  }

  reserve(input) {
    return this.transaction(() => {
      const existing = this.findByRequest(input.ownerHash, input.requestId);
      if (existing) {
        if (existing.payloadHash !== input.payloadHash) {
          throw failure('REQUEST_CONFLICT', 'This request key was already used for different booking details.');
        }
        return { booking: existing, created: false };
      }
      // Validate before loops or writes; the database repeats critical invariants.
      if (!Number.isInteger(input.start) || !Number.isInteger(input.hours) ||
          input.start < 540 || input.start % 30 !== 0 || input.hours < 2 ||
          input.hours > 8 || input.start + input.hours * 60 > 1320 ||
          input.amount !== input.hours * 5000 || input.currency !== 'usd') {
        throw failure('INVALID_BOOKING', 'Invalid session time, duration, or server price.');
      }
      const overlap = this.db.prepare(`
        SELECT booking_id FROM occupancy
        WHERE date = ? AND minute >= ? AND minute < ? LIMIT 1
      `).get(input.date, input.start, input.start + input.hours * 60);
      if (overlap) throw failure('SLOT_UNAVAILABLE', 'That session overlaps an existing reservation.');
      if (this.get(input.id)) throw failure('BOOKING_CONFLICT', 'The booking ID already exists.');
      this.db.prepare(`
        INSERT INTO bookings
        (id, owner_hash, request_id, payload_hash, date, start, hours, name,
         email, notes, amount, currency, created_at, checkout_params)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.id, input.ownerHash, input.requestId, input.payloadHash,
        input.date, input.start, input.hours, input.name, input.email,
        input.notes ?? '', input.amount, input.currency, input.createdAt,
        JSON.stringify(input.checkoutParams));
      const occupy = this.db.prepare('INSERT INTO occupancy(date, minute, booking_id) VALUES (?, ?, ?)');
      for (let minute = input.start; minute < input.start + input.hours * 60; minute += 30) {
        occupy.run(input.date, minute, input.id);
      }
      return { booking: this.get(input.id), created: true };
    });
  }

  attachSession(id, session) {
    return this.transaction(() => {
      const booking = this.get(id);
      if (!booking) throw failure('NOT_FOUND', 'Booking not found.');
      this.checkSession(booking, session.id);
      this.db.prepare(`
        UPDATE bookings SET stripe_session_id = ?, checkout_url = COALESCE(?, checkout_url),
        status = CASE WHEN status = 'creating' THEN 'pending' ELSE status END
        WHERE id = ?
      `).run(session.id, session.url ?? null, id);
      return this.get(id);
    });
  }

  checkSession(booking, sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw failure('INVALID_SESSION', 'A verified Checkout Session ID is required.');
    if (booking.stripeSessionId && booking.stripeSessionId !== sessionId) {
      throw failure('SESSION_CONFLICT', 'The Checkout Session does not match this booking.');
    }
    if (!booking.stripeSessionId && booking.status !== 'creating') {
      throw failure('SESSION_CONFLICT', 'A Checkout Session cannot be rebound to this booking.');
    }
  }

  applySession({ bookingId, sessionId, paymentStatus, sessionStatus, amount, currency, eventId = null, now = Date.now() }) {
    return this.transaction(() => {
      const booking = this.get(bookingId);
      if (!booking) throw failure('NOT_FOUND', 'Booking not found.');
      this.checkSession(booking, sessionId);
      if (eventId) {
        const event = this.db.prepare('SELECT * FROM processed_events WHERE event_id = ?').get(eventId);
        if (event) {
          if (event.booking_id !== bookingId || event.session_id !== sessionId) {
            throw failure('EVENT_CONFLICT', 'This event was already associated with a different booking.');
          }
          return { booking, duplicate: true };
        }
      }
      let status = booking.status;
      let confirmedAt = booking.confirmedAt;
      if (paymentStatus === 'paid' && status !== 'confirmed' && status !== 'payment_review') {
        const count = this.db.prepare(`
          SELECT COUNT(*) AS count FROM occupancy
          WHERE booking_id = ? AND date = ? AND minute >= ? AND minute < ?
        `).get(bookingId, booking.date, booking.start, booking.start + booking.hours * 60).count;
        if (amount !== booking.amount || currency !== booking.currency || count !== booking.hours * 2) {
          status = 'payment_review';
        } else {
          status = 'confirmed';
          confirmedAt = now;
          this.db.prepare(`
            INSERT INTO notification_outbox (booking_id, type, payload, created_at)
            VALUES (?, 'booking_confirmed', ?, ?) ON CONFLICT(booking_id) DO NOTHING
          `).run(bookingId, JSON.stringify({
            id: booking.id, date: booking.date, start: booking.start,
            hours: booking.hours, email: booking.email,
          }), now);
        }
      } else if (sessionStatus === 'expired' && paymentStatus === 'unpaid' &&
          (status === 'creating' || status === 'pending')) {
        status = 'expired';
        this.db.prepare('DELETE FROM occupancy WHERE booking_id = ?').run(bookingId);
      } else if (status === 'creating') {
        status = 'pending';
      }
      this.db.prepare(`
        UPDATE bookings SET stripe_session_id = ?, status = ?, confirmed_at = ? WHERE id = ?
      `).run(sessionId, status, confirmedAt, bookingId);
      if (eventId) this.db.prepare(`
        INSERT INTO processed_events (event_id, booking_id, session_id, processed_at) VALUES (?, ?, ?, ?)
      `).run(eventId, bookingId, sessionId, now);
      return { booking: this.get(bookingId), duplicate: false };
    });
  }

  listActive(date) {
    return this.db.prepare(`
      SELECT b.id, b.start, b.hours, b.status FROM bookings b
      WHERE b.date = ? AND EXISTS (SELECT 1 FROM occupancy o WHERE o.booking_id = b.id)
      ORDER BY b.start, b.id
    `).all(date).map(row => ({ ...row }));
  }

  pendingRecovery(limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw failure('INVALID_LIMIT', 'Recovery limit must be 1–1000.');
    return this.db.prepare(`
      SELECT * FROM bookings WHERE status IN ('creating', 'pending') ORDER BY created_at, id LIMIT ?
    `).all(limit).map(bookingFromRow);
  }

  /** Remove uncertain checkout/payment states from automatic retries without freeing inventory. */
  markForReview(id) {
    return this.transaction(() => {
      const booking = this.get(id);
      if (!booking) throw failure('NOT_FOUND', 'Booking not found.');
      this.db.prepare(`
        UPDATE bookings SET status = 'payment_review' WHERE id = ? AND status IN ('creating', 'pending')
      `).run(id);
      return this.get(id);
    });
  }

  listOutbox(limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw failure('INVALID_LIMIT', 'Outbox limit must be 1–1000.');
    return this.db.prepare(`
      SELECT * FROM notification_outbox ORDER BY created_at, booking_id LIMIT ?
    `).all(limit).map(row => ({
      bookingId: row.booking_id, type: row.type, payload: JSON.parse(row.payload),
      createdAt: row.created_at, deliveredAt: row.delivered_at,
    }));
  }

  close() { this.db.close(); }
}

export default BookingStore;
