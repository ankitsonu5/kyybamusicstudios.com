import pg from "pg";

// bigint (epoch-ms columns, COUNT) as numbers; DATE as plain 'YYYY-MM-DD'.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const parseJson = (value) =>
  typeof value === "string" ? JSON.parse(value) : value;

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
    checkoutParams: parseJson(row.checkout_params),
  };
}

/**
 * Durable PostgreSQL booking storage (own schema, default "monday"). Every
 * occupied half-hour has a unique row, so the database itself refuses a double
 * booking. Writers for one date are serialised with a transaction-scoped
 * advisory lock. Transactions never span Stripe/network calls.
 * Provider-verified expiry, rather than a local timer, releases unpaid reservations.
 */
export class BookingStore {
  /**
   * @param {{ pool?: pg.Pool, connectionString?: string, schema?: string,
   *   beforeReserve?: (client: pg.PoolClient, input: { date: string, start: number, hours: number }) => Promise<void> }} options
   *   beforeReserve runs inside the reservation transaction, after the date lock
   *   (used to lock and check a room shared with another booking system).
   */
  constructor({
    pool,
    connectionString,
    schema = "monday",
    beforeReserve,
  } = {}) {
    if (!/^[a-z_][a-z0-9_]*$/.test(schema))
      throw new TypeError("schema must be a plain lowercase identifier");
    this.ownsPool = !pool;
    this.pool = pool ?? new pg.Pool({ connectionString, max: 5 });
    this.s = schema;
    this.beforeReserve = beforeReserve;
  }

  /** Create the store and its tables (idempotent). */
  static async open(options) {
    const store = new this(options);
    await store.migrate();
    return store;
  }

  async migrate() {
    const s = this.s;
    await this.transaction(async (q) => {
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `${s}:migrate`,
      ]);
      await q.query(`
      CREATE SCHEMA IF NOT EXISTS ${s};
      CREATE TABLE IF NOT EXISTS ${s}.bookings (
        id uuid PRIMARY KEY,
        owner_hash text NOT NULL,
        request_id text NOT NULL,
        payload_hash text NOT NULL,
        date date NOT NULL,
        start integer NOT NULL CHECK(start >= 540 AND start % 30 = 0),
        hours integer NOT NULL CHECK(hours BETWEEN 2 AND 8),
        name text NOT NULL,
        email text NOT NULL,
        notes text NOT NULL DEFAULT '',
        amount integer NOT NULL CHECK(amount = hours * 5000),
        currency text NOT NULL CHECK(currency = 'usd'),
        created_at bigint NOT NULL,
        stripe_session_id text UNIQUE,
        checkout_url text,
        status text NOT NULL DEFAULT 'creating'
          CHECK(status IN ('creating','pending','confirmed','expired','payment_review')),
        confirmed_at bigint,
        checkout_params text NOT NULL,
        UNIQUE(owner_hash, request_id),
        CHECK(start + hours * 60 <= 1320)
      );
      CREATE TABLE IF NOT EXISTS ${s}.occupancy (
        date date NOT NULL,
        minute integer NOT NULL CHECK(minute >= 540 AND minute < 1320 AND minute % 30 = 0),
        booking_id uuid NOT NULL REFERENCES ${s}.bookings(id) ON DELETE CASCADE,
        PRIMARY KEY(date, minute)
      );
      CREATE INDEX IF NOT EXISTS occupancy_booking ON ${s}.occupancy(booking_id);
      CREATE TABLE IF NOT EXISTS ${s}.processed_events (
        event_id text PRIMARY KEY,
        booking_id uuid NOT NULL REFERENCES ${s}.bookings(id),
        session_id text NOT NULL,
        processed_at bigint NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${s}.notification_outbox (
        booking_id uuid PRIMARY KEY REFERENCES ${s}.bookings(id),
        type text NOT NULL CHECK(type = 'booking_confirmed'),
        payload text NOT NULL,
        created_at bigint NOT NULL,
        delivered_at bigint
      );
      CREATE INDEX IF NOT EXISTS bookings_recovery ON ${s}.bookings(status, created_at);
    `);
    });
  }

  async transaction(callback) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async #one(q, sql, params) {
    return (await q.query(sql, params)).rows[0];
  }

  static #uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async get(id, q = this.pool) {
    if (typeof id !== "string" || !BookingStore.#uuid.test(id)) return null;
    return bookingFromRow(
      await this.#one(q, `SELECT * FROM ${this.s}.bookings WHERE id = $1`, [
        id,
      ]),
    );
  }

  async getOwned(id, ownerHash, q = this.pool) {
    if (typeof id !== "string" || !BookingStore.#uuid.test(id)) return null;
    return bookingFromRow(
      await this.#one(
        q,
        `SELECT * FROM ${this.s}.bookings WHERE id = $1 AND owner_hash = $2`,
        [id, ownerHash],
      ),
    );
  }

  async findByRequest(ownerHash, requestId, q = this.pool) {
    return bookingFromRow(
      await this.#one(
        q,
        `SELECT * FROM ${this.s}.bookings WHERE owner_hash = $1 AND request_id = $2`,
        [ownerHash, requestId],
      ),
    );
  }

  reserve(input) {
    const s = this.s;
    return this.transaction(async (q) => {
      // One writer per Monday at a time; the occupancy primary key is the final guard.
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `${s}:${input.date}`,
      ]);
      const existing = await this.findByRequest(
        input.ownerHash,
        input.requestId,
        q,
      );
      if (existing) {
        if (existing.payloadHash !== input.payloadHash) {
          throw failure(
            "REQUEST_CONFLICT",
            "This request key was already used for different booking details.",
          );
        }
        return { booking: existing, created: false };
      }
      // Validate before loops or writes; the database repeats critical invariants.
      if (
        !Number.isInteger(input.start) ||
        !Number.isInteger(input.hours) ||
        input.start < 540 ||
        input.start % 30 !== 0 ||
        input.hours < 2 ||
        input.hours > 8 ||
        input.start + input.hours * 60 > 1320 ||
        input.amount !== input.hours * 5000 ||
        input.currency !== "usd"
      ) {
        throw failure(
          "INVALID_BOOKING",
          "Invalid session time, duration, or server price.",
        );
      }
      if (this.beforeReserve) await this.beforeReserve(q, input);
      const overlap = await this.#one(
        q,
        `
        SELECT booking_id FROM ${s}.occupancy
        WHERE date = $1 AND minute >= $2 AND minute < $3 LIMIT 1
      `,
        [input.date, input.start, input.start + input.hours * 60],
      );
      if (overlap)
        throw failure(
          "SLOT_UNAVAILABLE",
          "That session overlaps an existing reservation.",
        );
      if (await this.get(input.id, q))
        throw failure("BOOKING_CONFLICT", "The booking ID already exists.");
      await q.query(
        `
        INSERT INTO ${s}.bookings
        (id, owner_hash, request_id, payload_hash, date, start, hours, name,
         email, notes, amount, currency, created_at, checkout_params)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `,
        [
          input.id,
          input.ownerHash,
          input.requestId,
          input.payloadHash,
          input.date,
          input.start,
          input.hours,
          input.name,
          input.email,
          input.notes ?? "",
          input.amount,
          input.currency,
          input.createdAt,
          JSON.stringify(input.checkoutParams),
        ],
      );
      try {
        await q.query(
          `
          INSERT INTO ${s}.occupancy(date, minute, booking_id)
          SELECT $1, m, $2 FROM generate_series($3::int, $4::int - 30, 30) AS m
        `,
          [input.date, input.id, input.start, input.start + input.hours * 60],
        );
      } catch (error) {
        if (error.code === "23505")
          throw failure(
            "SLOT_UNAVAILABLE",
            "That session overlaps an existing reservation.",
          );
        throw error;
      }
      return { booking: await this.get(input.id, q), created: true };
    });
  }

  attachSession(id, session) {
    return this.transaction(async (q) => {
      const booking = await this.#locked(q, id);
      this.checkSession(booking, session.id);
      await q.query(
        `
        UPDATE ${this.s}.bookings SET stripe_session_id = $1, checkout_url = COALESCE($2, checkout_url),
        status = CASE WHEN status = 'creating' THEN 'pending' ELSE status END
        WHERE id = $3
      `,
        [session.id, session.url ?? null, id],
      );
      return this.get(id, q);
    });
  }

  /** Row-locks a booking for the rest of the transaction. */
  async #locked(q, id) {
    const booking =
      typeof id === "string" && BookingStore.#uuid.test(id)
        ? bookingFromRow(
            await this.#one(
              q,
              `SELECT * FROM ${this.s}.bookings WHERE id = $1 FOR UPDATE`,
              [id],
            ),
          )
        : null;
    if (!booking) throw failure("NOT_FOUND", "Booking not found.");
    return booking;
  }

  checkSession(booking, sessionId) {
    if (typeof sessionId !== "string" || !sessionId)
      throw failure(
        "INVALID_SESSION",
        "A verified Checkout Session ID is required.",
      );
    if (booking.stripeSessionId && booking.stripeSessionId !== sessionId) {
      throw failure(
        "SESSION_CONFLICT",
        "The Checkout Session does not match this booking.",
      );
    }
    if (!booking.stripeSessionId && booking.status !== "creating") {
      throw failure(
        "SESSION_CONFLICT",
        "A Checkout Session cannot be rebound to this booking.",
      );
    }
  }

  applySession({
    bookingId,
    sessionId,
    paymentStatus,
    sessionStatus,
    amount,
    currency,
    eventId = null,
    now = Date.now(),
  }) {
    const s = this.s;
    return this.transaction(async (q) => {
      const booking = await this.#locked(q, bookingId);
      this.checkSession(booking, sessionId);
      if (eventId) {
        const event = await this.#one(
          q,
          `SELECT * FROM ${s}.processed_events WHERE event_id = $1`,
          [eventId],
        );
        if (event) {
          if (
            event.booking_id !== bookingId ||
            event.session_id !== sessionId
          ) {
            throw failure(
              "EVENT_CONFLICT",
              "This event was already associated with a different booking.",
            );
          }
          return { booking, duplicate: true };
        }
      }
      let status = booking.status;
      let confirmedAt = booking.confirmedAt;
      if (
        paymentStatus === "paid" &&
        status !== "confirmed" &&
        status !== "payment_review"
      ) {
        const { count } = await this.#one(
          q,
          `
          SELECT COUNT(*) AS count FROM ${s}.occupancy
          WHERE booking_id = $1 AND date = $2 AND minute >= $3 AND minute < $4
        `,
          [
            bookingId,
            booking.date,
            booking.start,
            booking.start + booking.hours * 60,
          ],
        );
        if (
          amount !== booking.amount ||
          currency !== booking.currency ||
          count !== booking.hours * 2
        ) {
          status = "payment_review";
        } else {
          status = "confirmed";
          confirmedAt = now;
          await q.query(
            `
            INSERT INTO ${s}.notification_outbox (booking_id, type, payload, created_at)
            VALUES ($1, 'booking_confirmed', $2, $3) ON CONFLICT (booking_id) DO NOTHING
          `,
            [
              bookingId,
              JSON.stringify({
                id: booking.id,
                date: booking.date,
                start: booking.start,
                hours: booking.hours,
                email: booking.email,
              }),
              now,
            ],
          );
        }
      } else if (
        sessionStatus === "expired" &&
        paymentStatus === "unpaid" &&
        (status === "creating" || status === "pending")
      ) {
        status = "expired";
        await q.query(`DELETE FROM ${s}.occupancy WHERE booking_id = $1`, [
          bookingId,
        ]);
      } else if (status === "creating") {
        status = "pending";
      }
      await q.query(
        `
        UPDATE ${s}.bookings SET stripe_session_id = $1, status = $2, confirmed_at = $3 WHERE id = $4
      `,
        [sessionId, status, confirmedAt, bookingId],
      );
      if (eventId)
        await q.query(
          `
        INSERT INTO ${s}.processed_events (event_id, booking_id, session_id, processed_at) VALUES ($1, $2, $3, $4)
      `,
          [eventId, bookingId, sessionId, now],
        );
      return { booking: await this.get(bookingId, q), duplicate: false };
    });
  }

  /** @param {string} date @param {Pick<pg.Pool, 'query'>} [q] */
  async listActive(date, q = this.pool) {
    const { rows } = await q.query(
      `
      SELECT b.id, b.start, b.hours, b.status FROM ${this.s}.bookings b
      WHERE b.date = $1 AND EXISTS (SELECT 1 FROM ${this.s}.occupancy o WHERE o.booking_id = b.id)
      ORDER BY b.start, b.id
    `,
      [date],
    );
    return rows.map((row) => ({ ...row }));
  }

  async pendingRecovery(limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw failure("INVALID_LIMIT", "Recovery limit must be 1–1000.");
    const { rows } = await this.pool.query(
      `
      SELECT * FROM ${this.s}.bookings WHERE status IN ('creating', 'pending') ORDER BY created_at, id LIMIT $1
    `,
      [limit],
    );
    return rows.map(bookingFromRow);
  }

  /** Remove uncertain checkout/payment states from automatic retries without freeing inventory. */
  markForReview(id) {
    return this.transaction(async (q) => {
      await this.#locked(q, id);
      await q.query(
        `
        UPDATE ${this.s}.bookings SET status = 'payment_review' WHERE id = $1 AND status IN ('creating', 'pending')
      `,
        [id],
      );
      return this.get(id, q);
    });
  }

  async listOutbox(limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw failure("INVALID_LIMIT", "Outbox limit must be 1–1000.");
    const { rows } = await this.pool.query(
      `
      SELECT * FROM ${this.s}.notification_outbox ORDER BY created_at, booking_id LIMIT $1
    `,
      [limit],
    );
    return rows.map((row) => ({
      bookingId: row.booking_id,
      type: row.type,
      payload: JSON.parse(row.payload),
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
    }));
  }

  /** Closes the pool only if this store created it. */
  async close() {
    if (this.ownsPool) await this.pool.end();
  }
}

export default BookingStore;
