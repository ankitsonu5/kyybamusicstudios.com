import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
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

function open(file: string): DatabaseSync {
  if (file !== ":memory:")
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
  );
  return db;
}

export const db = open(config.databasePath);

db.exec(`
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  hourly_rate_cents INTEGER NOT NULL,
  min_hours INTEGER NOT NULL DEFAULT 1,
  max_hours INTEGER NOT NULL DEFAULT 12,
  open_minute INTEGER NOT NULL,
  close_minute INTEGER NOT NULL,
  capacity TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS addons (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  pricing TEXT NOT NULL CHECK (pricing IN ('per_hour','flat')),
  price_cents INTEGER NOT NULL,
  rooms TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  date TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  hours INTEGER NOT NULL,
  addons TEXT NOT NULL DEFAULT '[]',
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  subtotal_cents INTEGER NOT NULL,
  amount_due_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  payment_provider TEXT NOT NULL,
  payment_session_id TEXT UNIQUE,
  payment_intent_id TEXT,
  hold_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bookings_room_date ON bookings(room_id, date, status);

CREATE TABLE IF NOT EXISTS form_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  form TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

// ---------- seed (only inserts rows that don't exist yet)
{
  const insRoom = db.prepare(`INSERT OR IGNORE INTO rooms
    (id,name,subtitle,description,image,hourly_rate_cents,min_hours,max_hours,open_minute,close_minute,capacity,sort_order)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const r of ROOMS) {
    insRoom.run(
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
    );
  }
  const insAddon = db.prepare(
    `INSERT OR IGNORE INTO addons (id,name,description,pricing,price_cents,rooms,sort_order) VALUES (?,?,?,?,?,?,?)`,
  );
  for (const a of ADDONS)
    insAddon.run(
      a.id,
      a.name,
      a.description,
      a.pricing,
      a.priceCents,
      JSON.stringify(a.rooms),
      a.sortOrder,
    );
}

// ---------- mappers
type Row = Record<string, unknown>;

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
  active: Number(r.active) === 1,
  sortOrder: Number(r.sort_order),
});

export const toAddon = (r: Row): Addon => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  pricing: r.pricing as Addon["pricing"],
  priceCents: Number(r.price_cents),
  rooms: JSON.parse(r.rooms as string),
  active: Number(r.active) === 1,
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
  addons: JSON.parse(r.addons as string),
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
  holdExpiresAt: (r.hold_expires_at as string) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

// ---------- queries
export function listRooms(includeInactive = false): Room[] {
  const sql = `SELECT * FROM rooms ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort_order, name`;
  return db.prepare(sql).all().map(toRoom);
}

export function getRoom(id: string): Room | undefined {
  const r = db.prepare("SELECT * FROM rooms WHERE id = ?").get(id);
  return r ? toRoom(r) : undefined;
}

export function listAddons(includeInactive = false): Addon[] {
  const sql = `SELECT * FROM addons ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort_order, name`;
  return db.prepare(sql).all().map(toAddon);
}

/** Bookings that currently block a slot: confirmed, or unpaid but still inside their hold window. */
export function blockingBookings(
  roomId: string,
  date: string,
): Pick<Booking, "startMinute" | "endMinute">[] {
  return db
    .prepare(
      `SELECT start_minute, end_minute FROM bookings
       WHERE room_id = ? AND date = ?
         AND (status = 'confirmed'
              OR (status = 'pending_payment' AND hold_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')))`,
    )
    .all(roomId, date)
    .map((r) => ({
      startMinute: Number(r.start_minute),
      endMinute: Number(r.end_minute),
    }));
}

export function getBooking(id: string): Booking | undefined {
  const r = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
  return r ? toBooking(r) : undefined;
}

export function getBookingBySession(sessionId: string): Booking | undefined {
  const r = db
    .prepare("SELECT * FROM bookings WHERE payment_session_id = ?")
    .get(sessionId);
  return r ? toBooking(r) : undefined;
}

export function setBookingStatus(
  id: string,
  status: BookingStatus,
  extra: { paymentIntentId?: string | null } = {},
) {
  db.prepare(
    `UPDATE bookings SET status = ?, payment_intent_id = COALESCE(?, payment_intent_id),
       hold_expires_at = CASE WHEN ? = 'pending_payment' THEN hold_expires_at ELSE NULL END,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
  ).run(status, extra.paymentIntentId ?? null, status, id);
}

/** Run fn inside a write transaction (BEGIN IMMEDIATE serialises concurrent writers). */
export function tx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
