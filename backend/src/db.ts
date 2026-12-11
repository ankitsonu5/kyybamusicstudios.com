import pg from "pg";
import { config } from "./config.ts";
import { ROOMS, ADDONS } from "./catalog.ts";

export type Room = {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  image: string;
  hourlyRateCents: number;
  minHours: number;
  maxHours: number;
  openMinute: number;
  closeMinute: number;
  capacity: string;
  active: boolean;
  sortOrder: number;
};

export type Addon = {
  id: string;
  name: string;
  description: string;
  pricing: "per_hour" | "flat";
  priceCents: number;
  rooms: string[];
  active: boolean;
  sortOrder: number;
};

export type BookingStatus =
  "pending_payment" | "confirmed" | "cancelled" | "expired";

export type Booking = {
  id: string;
  reference: string;
  roomId: string;
  date: string; // YYYY-MM-DD (studio local time)
  startMinute: number;
  endMinute: number;
  hours: number;
  addons: string[];
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  notes: string;
  subtotalCents: number;
  amountDueCents: number;
  currency: string;
  status: BookingStatus;
  paymentProvider: string;
  paymentSessionId: string | null;
  paymentIntentId: string | null;
  holdExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

// ---------- connection (PostgreSQL)
// bigint (COUNT, epoch-ms columns) as numbers; DATE columns as plain "YYYY-MM-DD"
// strings so no timezone conversion ever shifts a booking day.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

if (!config.databaseUrl)
  throw new Error("DATABASE_URL is not set (see .env.example in the project root)");
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
});
pool.on("error", (err) =>
  console.error("[db] idle client error:", err.message),
);

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = Pick<pg.Pool, "query">;

const S = config.bookingSchema;
if (!/^[a-z_][a-z0-9_]*$/.test(S))
  throw new Error("DATABASE_SCHEMA must be a plain lowercase identifier");

/** Run fn in one transaction; rolls back on error. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Serialises every writer that books this room on this day (held until the
 * transaction ends). Monday Madness takes the same lock for the room it shares,
 * so the two booking systems can never sell the same time twice.
 */
export async function lockRoomDay(c: Queryable, roomId: string, date: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `room-day:${roomId}:${date}`,
  ]);
}

// ---------- schema + seed (idempotent; runs once at startup)
export async function migrate(): Promise<void> {
  await tx(async (c) => {
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('kyyba-booking-migrate', 0))",
    );
    await c.query(`
CREATE SCHEMA IF NOT EXISTS ${S};

CREATE TABLE IF NOT EXISTS ${S}.rooms (
  id text PRIMARY KEY,
  name text NOT NULL,
  subtitle text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  image text NOT NULL DEFAULT '',
  hourly_rate_cents integer NOT NULL CHECK (hourly_rate_cents >= 0),
  min_hours integer NOT NULL DEFAULT 1,
  max_hours integer NOT NULL DEFAULT 12,
  open_minute integer NOT NULL,
  close_minute integer NOT NULL,
  capacity text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ${S}.addons (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  pricing text NOT NULL CHECK (pricing IN ('per_hour','flat')),
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  rooms jsonb NOT NULL DEFAULT '[]',
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ${S}.bookings (
  id uuid PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  room_id text NOT NULL REFERENCES ${S}.rooms(id),
  date date NOT NULL,
  start_minute integer NOT NULL,
  end_minute integer NOT NULL CHECK (end_minute > start_minute),
  hours integer NOT NULL,
  addons jsonb NOT NULL DEFAULT '[]',
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  subtotal_cents integer NOT NULL,
  amount_due_cents integer NOT NULL,
  currency text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_payment','confirmed','cancelled','expired')),
  payment_provider text NOT NULL,
  payment_session_id text UNIQUE,
  payment_intent_id text,
  hold_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bookings_room_date ON ${S}.bookings(room_id, date, status);

CREATE TABLE IF NOT EXISTS ${S}.form_submissions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form text NOT NULL,
  page text NOT NULL DEFAULT '',
  data jsonb NOT NULL,
  ip text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${S}.webhook_events (
  id text PRIMARY KEY,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);`);
    // Seed only rows that don't exist yet (prices edited later are kept).
    for (const r of ROOMS)
      await c.query(
        `INSERT INTO ${S}.rooms (id,name,subtitle,description,image,hourly_rate_cents,min_hours,max_hours,open_minute,close_minute,capacity,sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
        [
          r.id,
          r.name,
          r.subtitle,
          r.description,
          r.image,
          r.hourlyRateCents,
          r.minHours,
          r.maxHours,
          r.openMinute,
          r.closeMinute,
          r.capacity,
          r.sortOrder,
        ],
      );
    for (const a of ADDONS)
      await c.query(
        `INSERT INTO ${S}.addons (id,name,description,pricing,price_cents,rooms,sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [
          a.id,
          a.name,
          a.description,
          a.pricing,
          a.priceCents,
          JSON.stringify(a.rooms),
          a.sortOrder,
        ],
      );
  });
}

// ---------- mappers
type Row = Record<string, unknown>;
const iso = (v: unknown) =>
  v instanceof Date ? v.toISOString() : v == null ? null : String(v);

export const toRoom = (r: Row): Room => ({
  id: r.id as string,
  name: r.name as string,
  subtitle: r.subtitle as string,
  description: r.description as string,
  image: r.image as string,
  hourlyRateCents: Number(r.hourly_rate_cents),
  minHours: Number(r.min_hours),
  maxHours: Number(r.max_hours),
  openMinute: Number(r.open_minute),
  closeMinute: Number(r.close_minute),
  capacity: r.capacity as string,
  active: r.active === true,
  sortOrder: Number(r.sort_order),
});

export const toAddon = (r: Row): Addon => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  pricing: r.pricing as Addon["pricing"],
  priceCents: Number(r.price_cents),
  rooms: r.rooms as string[],
  active: r.active === true,
  sortOrder: Number(r.sort_order),
});

export const toBooking = (r: Row): Booking => ({
  id: r.id as string,
  reference: r.reference as string,
  roomId: r.room_id as string,
  date: r.date as string,
  startMinute: Number(r.start_minute),
  endMinute: Number(r.end_minute),
  hours: Number(r.hours),
  addons: r.addons as string[],
  customerName: r.customer_name as string,
  customerEmail: r.customer_email as string,
  customerPhone: r.customer_phone as string,
  notes: r.notes as string,
  subtotalCents: Number(r.subtotal_cents),
  amountDueCents: Number(r.amount_due_cents),
  currency: r.currency as string,
  status: r.status as BookingStatus,
  paymentProvider: r.payment_provider as string,
  paymentSessionId: (r.payment_session_id as string) ?? null,
  paymentIntentId: (r.payment_intent_id as string) ?? null,
  holdExpiresAt: iso(r.hold_expires_at),
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- queries
export async function listRooms(includeInactive = false): Promise<Room[]> {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.rooms ${includeInactive ? "" : "WHERE active"} ORDER BY sort_order, name`,
  );
  return rows.map(toRoom);
}

export async function getRoom(id: string): Promise<Room | undefined> {
  const { rows } = await pool.query(`SELECT * FROM ${S}.rooms WHERE id = $1`, [
    id,
  ]);
  return rows[0] ? toRoom(rows[0]) : undefined;
}

export async function listAddons(includeInactive = false): Promise<Addon[]> {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.addons ${includeInactive ? "" : "WHERE active"} ORDER BY sort_order, name`,
  );
  return rows.map(toAddon);
}

type Block = Pick<Booking, "startMinute" | "endMinute">;
/** Other booking systems (e.g. Monday Madness) that occupy a room register here. */
export const externalBlockers: ((
  roomId: string,
  date: string,
  c: Queryable,
) => Promise<Block[]>)[] = [];

/** Bookings that currently block a slot: confirmed, or unpaid but still inside their hold window. */
export async function blockingBookings(
  roomId: string,
  date: string,
  c: Queryable = pool,
): Promise<Block[]> {
  const own = await ownBlockingBookings(roomId, date, c);
  const external = await Promise.all(
    externalBlockers.map((f) => f(roomId, date, c)),
  );
  return [...own, ...external.flat()];
}

/** Only this system's own bookings (no external blockers). */
export async function ownBlockingBookings(
  roomId: string,
  date: string,
  c: Queryable = pool,
): Promise<Block[]> {
  const { rows } = await c.query(
    `SELECT start_minute, end_minute FROM ${S}.bookings
     WHERE room_id = $1 AND date = $2
       AND (status = 'confirmed' OR (status = 'pending_payment' AND hold_expires_at > now()))`,
    [roomId, date],
  );
  return rows.map((r) => ({
    startMinute: Number(r.start_minute),
    endMinute: Number(r.end_minute),
  }));
}

export async function getBooking(
  id: string,
  c: Queryable = pool,
): Promise<Booking | undefined> {
  if (!UUID.test(id)) return undefined;
  const { rows } = await c.query(`SELECT * FROM ${S}.bookings WHERE id = $1`, [
    id,
  ]);
  return rows[0] ? toBooking(rows[0]) : undefined;
}

export async function getBookingBySession(
  sessionId: string,
): Promise<Booking | undefined> {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.bookings WHERE payment_session_id = $1`,
    [sessionId],
  );
  return rows[0] ? toBooking(rows[0]) : undefined;
}

export async function setBookingStatus(
  id: string,
  status: BookingStatus,
  extra: { paymentIntentId?: string | null } = {},
): Promise<void> {
  await pool.query(
    `UPDATE ${S}.bookings SET status = $1, payment_intent_id = COALESCE($2, payment_intent_id),
       hold_expires_at = CASE WHEN $1 = 'pending_payment' THEN hold_expires_at ELSE NULL END,
       updated_at = now() WHERE id = $3`,
    [status, extra.paymentIntentId ?? null, id],
  );
}

export async function insertBooking(
  c: Queryable,
  b: {
    id: string;
    reference: string;
    roomId: string;
    date: string;
    startMinute: number;
    endMinute: number;
    hours: number;
    addons: string[];
    name: string;
    email: string;
    phone: string;
    notes: string;
    subtotalCents: number;
    amountDueCents: number;
    currency: string;
    provider: string;
    holdExpiresAt: Date;
  },
): Promise<void> {
  await c.query(
    `INSERT INTO ${S}.bookings (id, reference, room_id, date, start_minute, end_minute, hours, addons,
       customer_name, customer_email, customer_phone, notes, subtotal_cents, amount_due_cents, currency,
       status, payment_provider, hold_expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending_payment',$16,$17)`,
    [
      b.id,
      b.reference,
      b.roomId,
      b.date,
      b.startMinute,
      b.endMinute,
      b.hours,
      JSON.stringify(b.addons),
      b.name,
      b.email,
      b.phone,
      b.notes,
      b.subtotalCents,
      b.amountDueCents,
      b.currency,
      b.provider,
      b.holdExpiresAt,
    ],
  );
}

export async function setPaymentSession(
  id: string,
  sessionId: string,
): Promise<void> {
  await pool.query(
    `UPDATE ${S}.bookings SET payment_session_id = $1, updated_at = now() WHERE id = $2`,
    [sessionId, id],
  );
}

/** Records a Stripe event id; false if it was already processed. */
export async function markWebhookEvent(
  id: string,
  type: string,
): Promise<boolean> {
  const r = await pool.query(
    `INSERT INTO ${S}.webhook_events (id, type) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
    [id, type],
  );
  return r.rowCount === 1;
}

export async function insertFormSubmission(
  form: string,
  page: string,
  data: unknown,
  ip: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO ${S}.form_submissions (form, page, data, ip) VALUES ($1, $2, $3, $4)`,
    [form, page, JSON.stringify(data), ip],
  );
}

export async function listBookings(
  from: string,
  status: string | null,
): Promise<Booking[]> {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.bookings WHERE date >= $1::date AND ($2::text IS NULL OR status = $2)
     ORDER BY date, start_minute LIMIT 500`,
    [from, status],
  );
  return rows.map(toBooking);
}

export async function listFormSubmissions(form: string | null) {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.form_submissions WHERE ($1::text IS NULL OR form = $1) ORDER BY id DESC LIMIT 500`,
    [form],
  );
  return rows;
}

/** Update the given room columns (names already whitelisted by the caller). */
export async function updateRoom(
  id: string,
  cols: Record<string, string | number | boolean>,
): Promise<boolean> {
  const entries = Object.entries(cols);
  const sets = entries.map(([k], i) => `${k} = $${i + 1}`).join(", ");
  const r = await pool.query(
    `UPDATE ${S}.rooms SET ${sets} WHERE id = $${entries.length + 1}`,
    [...entries.map(([, v]) => v), id],
  );
  return r.rowCount === 1;
}
