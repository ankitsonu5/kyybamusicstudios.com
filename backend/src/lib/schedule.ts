// One calendar for every bookable thing: studio rooms, services (consulting,
// workshops, KYYLIVE) and Monday Madness, plus admin blocks.
//
// Rules:
// - A room is busy during its own bookings, bookings of services that occupy it
//   (KYYLIVE → a-room), admin blocks for it or for everything, and Monday Madness
//   sessions (MONDAY_ROOM_ID).
// - A service has its own calendar with `seats` attendees per time; its own
//   bookings use up seats, its blocks (and, if it occupies a room, everything
//   that makes that room busy) block it outright.
// - Every writer takes transaction-scoped advisory locks "room-day:<id>:<date>"
//   (lockRoomDay) for each resource it touches, in sorted order. Monday Madness
//   takes the same lock for its room, so no two writers can sell the same time.
import { config } from "../config.ts";
import {
  blockingBookings,
  listRooms,
  lockRoomDay,
  pool,
  type Exclude,
  type Queryable,
  type Room,
} from "../db.ts";
import type { Busy } from "./booking-rules.ts";

const S = config.bookingSchema;

/** SQL condition: a studio/service booking that holds its time. */
export const ACTIVE_SQL =
  "(status = 'confirmed' OR (status = 'pending_payment' AND hold_expires_at > now()))";

/** What makes `room` busy on `date` (see the rules above). */
export async function busyFor(
  room: Room,
  date: string,
  c: Queryable = pool,
  exclude?: Exclude,
): Promise<Busy[]> {
  if (room.kind === "room") return blockingBookings(room.id, date, c, exclude);
  const skip = exclude?.source === "studio" ? exclude.id : null;
  const { rows } = await c.query(
    `SELECT start_minute, end_minute, attendees FROM ${S}.bookings
     WHERE room_id = $1 AND date = $2 AND ($3::uuid IS NULL OR id <> $3::uuid) AND ${ACTIVE_SQL}`,
    [room.id, date, skip],
  );
  const busy: Busy[] = rows.map((r) => ({
    startMinute: Number(r.start_minute),
    endMinute: Number(r.end_minute),
    attendees: Number(r.attendees),
  }));
  const blocks = await c.query(
    `SELECT start_minute, end_minute FROM ${S}.blocks WHERE date = $2 AND (room_id = $1 OR room_id IS NULL)`,
    [room.id, date],
  );
  for (const b of blocks.rows)
    busy.push({ startMinute: Number(b.start_minute), endMinute: Number(b.end_minute) });
  if (room.occupiesRoomId)
    busy.push(...(await blockingBookings(room.occupiesRoomId, date, c, exclude, room.id)));
  return busy;
}

/** Resource ids whose calendars a booking of `room` writes to. */
export const lockIdsFor = (room: Room) =>
  room.occupiesRoomId ? [room.id, room.occupiesRoomId] : [room.id];

/** Take the room+day locks for several (resource, date) pairs, in a fixed order. */
export async function lockAll(c: Queryable, pairs: [string, string][]) {
  const keys = [...new Set(pairs.map(([r, d]) => `${r}\u0000${d}`))].sort();
  for (const k of keys) {
    const [r, d] = k.split("\u0000") as [string, string];
    await lockRoomDay(c, r, d);
  }
}

/** Locks for a booking of `room` on `date`. */
export const lockBooking = (c: Queryable, room: Room, date: string) =>
  lockAll(c, lockIdsFor(room).map((id) => [id, date] as [string, string]));

/** Every resource id (for closures that apply to everything). */
export async function allResourceIds(): Promise<string[]> {
  return (await listRooms(true)).map((r) => r.id);
}
