import pg from "pg";
import { config } from "./config.ts";
import { ROOMS, ADDONS } from "./catalog.ts";

export type Room = {
  id: string;
  /** "room" = booked by the hour; "service" = fixed duration + fixed price */
  kind: "room" | "service";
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
  /** Services: length of one appointment (rooms: null) */
  durationMinutes: number | null;
  /** Services: price of one appointment (rooms: null, see hourlyRateCents) */
  priceCents: number | null;
  /** Start times are offered every N minutes */
  slotStepMinutes: number;
  /** Weekdays it can be booked (0 = Sunday) */
  openDays: number[];
  /** Admin calendar colour */
  color: string;
  /** Attendees per time slot (rooms: 1 = the booking has the room to itself) */
  seats: number;
  /** Services: a room this service also occupies while it runs (e.g. KYYLIVE → a-room) */
  occupiesRoomId: string | null;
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

/** Payment providers of a booking: online (stripe, mock) or recorded by staff. */
export const OFFLINE_PROVIDERS = ["cash", "offline", "other"] as const;

export type Booking = {
  id: string;
  reference: string;
  roomId: string;
  date: string; // YYYY-MM-DD (studio local time)
  startMinute: number;
  endMinute: number;
  hours: number;
  attendees: number;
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
  paidAt: string | null;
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
    await migrateScheduling(c);
    // Seed only rows that don't exist yet (prices edited later are kept).
    for (const r of ROOMS) {
      await c.query(
        `INSERT INTO ${S}.rooms (id,name,subtitle,description,image,hourly_rate_cents,min_hours,max_hours,open_minute,close_minute,capacity,sort_order,
           kind,duration_minutes,price_cents,slot_step_minutes,open_days,color,seats,occupies_room_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (id) DO NOTHING`,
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
          r.kind ?? "room",
          r.durationMinutes ?? null,
          r.priceCents ?? null,
          r.slotStepMinutes ?? 60,
          r.openDays ?? [0, 1, 2, 3, 4, 5, 6],
          r.color,
          r.seats ?? 1,
          r.occupiesRoomId ?? null,
        ],
      );
      // Rooms seeded before calendar colours existed.
      await c.query(`UPDATE ${S}.rooms SET color = $1 WHERE id = $2 AND color = ''`, [r.color, r.id]);
    }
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

/**
 * Scheduling tables (own calendar instead of Thryv): services, admin blocks,
 * refunds, outcomes + reminders, staff notes, customer profiles and lead status.
 * Idempotent; runs inside migrate()'s transaction and lock.
 */
async function migrateScheduling(c: Queryable) {
  await c.query(`
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'room' CHECK (kind IN ('room','service'));
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS duration_minutes integer CHECK (duration_minutes > 0);
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS price_cents integer CHECK (price_cents >= 0);
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS slot_step_minutes integer NOT NULL DEFAULT 60 CHECK (slot_step_minutes IN (15, 30, 60));
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS open_days integer[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}';
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '';
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS seats integer NOT NULL DEFAULT 1 CHECK (seats BETWEEN 1 AND 500);
ALTER TABLE ${S}.rooms ADD COLUMN IF NOT EXISTS occupies_room_id text REFERENCES ${S}.rooms(id);

ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'web';
ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS email_suppressed boolean NOT NULL DEFAULT false;
ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS email_requested_at timestamptz;
ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS attendees integer NOT NULL DEFAULT 1 CHECK (attendees BETWEEN 1 AND 500);

CREATE TABLE IF NOT EXISTS ${S}.blocks (
  id uuid PRIMARY KEY,
  room_id text REFERENCES ${S}.rooms(id) ON DELETE CASCADE,
  date date NOT NULL,
  start_minute integer NOT NULL CHECK (start_minute >= 0),
  end_minute integer NOT NULL CHECK (end_minute > start_minute AND end_minute <= 1440),
  kind text NOT NULL DEFAULT 'closure' CHECK (kind IN ('closure','maintenance','hold','other')),
  reason text NOT NULL DEFAULT '',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blocks_date ON ${S}.blocks(date, room_id);

CREATE TABLE IF NOT EXISTS ${S}.refunds (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('studio','monday')),
  booking_id uuid NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL,
  method text NOT NULL CHECK (method IN ('stripe','mock','offline')),
  status text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  provider_refund_id text,
  reason text NOT NULL DEFAULT '',
  error text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_booking ON ${S}.refunds(source, booking_id);

CREATE TABLE IF NOT EXISTS ${S}.booking_meta (
  source text NOT NULL CHECK (source IN ('studio','monday')),
  booking_id uuid NOT NULL,
  outcome text CHECK (outcome IN ('completed','no_show')),
  outcome_at timestamptz,
  outcome_by uuid,
  reminder_sent_at timestamptz,
  reminder_claimed_at timestamptz,
  reminder_attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (source, booking_id)
);

CREATE TABLE IF NOT EXISTS ${S}.notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('booking','customer','lead')),
  entity_id text NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notes_entity ON ${S}.notes(entity, entity_id);

CREATE TABLE IF NOT EXISTS ${S}.customers (
  email text PRIMARY KEY CHECK (email = lower(email)),
  name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';
ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new'
  CHECK (status IN ('new','contacted','booked','closed'));
ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS updated_at timestamptz;
-- jsonb does not keep key order: the order the form sent its fields in
ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS field_order text[];
CREATE INDEX IF NOT EXISTS form_submissions_email ON ${S}.form_submissions(email);
CREATE INDEX IF NOT EXISTS bookings_email ON ${S}.bookings(lower(customer_email));
`);
  // 90-minute services need fractional hours.
  const { rows } = await c.query(
    `SELECT data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'bookings' AND column_name = 'hours'`,
    [S],
  );
  if (rows[0]?.data_type === "integer")
    await c.query(`ALTER TABLE ${S}.bookings ALTER COLUMN hours TYPE numeric(6,2)`);
  // Bookings paid before paid_at existed.
  await c.query(`UPDATE ${S}.bookings SET paid_at = updated_at WHERE status = 'confirmed' AND paid_at IS NULL`);
  // Contact details of submissions stored before they were extracted.
  const pending = await c.query(`SELECT id, data FROM ${S}.form_submissions WHERE email IS NULL LIMIT 20000`);
  for (const r of pending.rows) {
    const who = contactFromFields((r.data ?? {}) as Record<string, unknown>);
    await c.query(`UPDATE ${S}.form_submissions SET email = $1, name = $2, phone = $3 WHERE id = $4`, [
      who.email,
      who.name,
      who.phone,
      r.id,
    ]);
  }
}

// ---------- mappers
type Row = Record<string, unknown>;
const iso = (v: unknown) =>
  v instanceof Date ? v.toISOString() : v == null ? null : String(v);

export const toRoom = (r: Row): Room => ({
  id: r.id as string,
  kind: (r.kind as Room["kind"]) ?? "room",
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
  durationMinutes: r.duration_minutes == null ? null : Number(r.duration_minutes),
  priceCents: r.price_cents == null ? null : Number(r.price_cents),
  slotStepMinutes: Number(r.slot_step_minutes ?? 60),
  openDays: ((r.open_days as number[] | null) ?? [0, 1, 2, 3, 4, 5, 6]).map(Number),
  color: (r.color as string) ?? "",
  seats: Number(r.seats ?? 1),
  occupiesRoomId: (r.occupies_room_id as string | null) ?? null,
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
  attendees: Number(r.attendees ?? 1),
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
  paidAt: iso(r.paid_at),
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
/** A booking to leave out of a busy check (the one being rescheduled). */
export type Exclude = { source: "studio" | "monday"; id: string } | undefined;
/** Other booking systems (e.g. Monday Madness) that occupy a room register here. */
export const externalBlockers: ((
  roomId: string,
  date: string,
  c: Queryable,
  exclude?: Exclude,
) => Promise<Block[]>)[] = [];

/**
 * Everything that makes a room/service busy: its bookings (confirmed, or unpaid
 * but inside their hold), admin blocks, and other booking systems (Monday Madness).
 */
export async function blockingBookings(
  roomId: string,
  date: string,
  c: Queryable = pool,
  exclude?: Exclude,
  exceptResource?: string,
): Promise<Block[]> {
  const own = await ownBlockingBookings(roomId, date, c, exclude, exceptResource);
  const external = await Promise.all(
    externalBlockers.map((f) => f(roomId, date, c, exclude)),
  );
  return [...own, ...external.flat()];
}

/**
 * Everything in this schema that blocks a ROOM exclusively: its bookings, bookings
 * of services that occupy it (KYYLIVE → a-room) and admin blocks (closures/holds
 * for this room or for every room). Monday Madness checks this. Services with
 * several seats use lib/schedule.ts (busyFor) instead.
 */
export async function ownBlockingBookings(
  roomId: string,
  date: string,
  c: Queryable = pool,
  exclude?: Exclude,
  /** Leave out bookings of this service (it counts its own bookings as seats) */
  exceptResource?: string,
): Promise<Block[]> {
  const skip = exclude?.source === "studio" ? exclude.id : null;
  const { rows } = await c.query(
    `SELECT start_minute, end_minute FROM ${S}.bookings
     WHERE date = $2 AND ($3::uuid IS NULL OR id <> $3::uuid) AND room_id IS DISTINCT FROM $4
       AND (room_id = $1 OR room_id IN (SELECT id FROM ${S}.rooms WHERE occupies_room_id = $1))
       AND (status = 'confirmed' OR (status = 'pending_payment' AND hold_expires_at > now()))
     UNION ALL
     SELECT start_minute, end_minute FROM ${S}.blocks
     WHERE date = $2 AND (room_id = $1 OR room_id IS NULL)`,
    [roomId, date, skip, exceptResource ?? null],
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
       paid_at = CASE WHEN $1 = 'confirmed' THEN COALESCE(paid_at, now()) ELSE paid_at END,
       updated_at = now() WHERE id = $3`,
    [status, extra.paymentIntentId ?? null, id],
  );
}

/**
 * A payment arrived for a booking staff already cancelled: record it (so it can
 * be refunded) without taking the slot back.
 */
export async function recordLatePayment(id: string, paymentIntentId: string | null): Promise<void> {
  await pool.query(
    `UPDATE ${S}.bookings SET paid_at = COALESCE(paid_at, now()), payment_intent_id = COALESCE($1, payment_intent_id),
       updated_at = now() WHERE id = $2`,
    [paymentIntentId, id],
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
    holdExpiresAt: Date | null;
    /** Staff bookings: confirmed straight away (paid offline) — default pending_payment */
    status?: "pending_payment" | "confirmed";
    origin?: "web" | "admin";
    createdBy?: string | null;
    attendees?: number;
  },
): Promise<void> {
  const status = b.status ?? "pending_payment";
  await c.query(
    `INSERT INTO ${S}.bookings (id, reference, room_id, date, start_minute, end_minute, hours, addons,
       customer_name, customer_email, customer_phone, notes, subtotal_cents, amount_due_cents, currency,
       status, payment_provider, hold_expires_at, paid_at, origin, created_by, attendees)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$18,$16,$17,
       CASE WHEN $18 = 'confirmed' AND $14::int > 0 THEN now() END, $19, $20, $21)`,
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
      status,
      b.origin ?? "web",
      b.createdBy ?? null,
      b.attendees ?? 1,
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
  data: Record<string, unknown>,
  ip: string,
  opts: { notify: boolean } = { notify: false },
): Promise<void> {
  const who = contactFromFields(data);
  // notify: queue an email to the studio inbox (lib/mailer.ts sends it).
  await pool.query(
    `INSERT INTO ${S}.form_submissions (form, page, data, ip, email, name, phone, notify_pending, field_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [form, page, JSON.stringify(data), ip, who.email, who.name, who.phone, opts.notify, Object.keys(data)],
  );
}

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/**
 * The sender's email / name / phone from a form's fields (the website's forms
 * use different field names: "email", "your-email", "Email Address", …).
 * email "" = none found.
 */
export function contactFromFields(data: Record<string, unknown>) {
  const entries = Object.entries(data ?? {}).map(
    ([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(", ") : String(v ?? "").trim()] as const,
  );
  const pick = (re: RegExp, ok: (v: string) => boolean = (v) => v.length > 0) =>
    entries.find(([k, v]) => re.test(k) && ok(v))?.[1] ?? "";
  const email = (
    pick(/e-?mail/, (v) => EMAIL.test(v)) ||
    entries.find(([, v]) => EMAIL.test(v))?.[1] ||
    ""
  ).toLowerCase();
  let name = pick(/^(full[ _-]?name|your[ _-]?name|name|names|contact[ _-]?name)$/);
  if (!name) {
    const first = pick(/first[ _-]?name/);
    const last = pick(/last[ _-]?name|surname/);
    name = [first, last].filter(Boolean).join(" ");
  }
  if (!name) name = pick(/name/, (v) => v.length > 0 && !EMAIL.test(v));
  const phone = pick(/phone|tel|mobile|cell/);
  return { email: email.slice(0, 254), name: name.slice(0, 200), phone: phone.slice(0, 40) };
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
