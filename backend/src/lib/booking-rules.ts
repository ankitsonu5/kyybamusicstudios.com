import { config } from "../config.ts";
import type { Addon, Room } from "../db.ts";

/** Minimum notice before a session can start */
export const LEAD_MINUTES = 60;
/** How far ahead customers can book */
export const MAX_DAYS_AHEAD = 90;

/** Current date (YYYY-MM-DD) and minute-of-day in the studio's timezone */
export function studioNow(now = new Date()): { date: string; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: config.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(date + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

export function daysBetween(a: string, b: string): number {
  return Math.round(
    (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000,
  );
}

export function formatMinute(m: number): string {
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, "0");
  const suffix = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${suffix}`;
}

export const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
  a0 < b1 && b0 < a1;

/** 0 = Sunday … 6 = Saturday for a YYYY-MM-DD date. */
export const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Services have a fixed length; rooms are booked by the hour. */
export function durationFor(room: Room, hours: number): number {
  return room.kind === "service" ? (room.durationMinutes ?? 60) : Math.round(hours * 60);
}

/** "2 hr" / "90 min" */
export const durationLabel = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`;

/** Free / price on request: no online payment, confirmed straight away. */
export const isFree = (room: Room) => room.kind === "service" && !room.priceCents;

/**
 * Something that makes a time busy. Without `attendees` it blocks the time
 * completely (another booking of a room, a closure); with `attendees` it is a
 * booking of the same group service and only uses up seats.
 */
export type Busy = { startMinute: number; endMinute: number; attendees?: number };

export type Slot = {
  start: number;
  end: number;
  label: string;
  available: boolean;
  /** Group services: seats still free at this time */
  seatsLeft?: number;
};

/** Staff (admin) bookings: no lead time, no horizon, opening hours not enforced. */
export type RuleOptions = { staff?: boolean };
/** Staff can start sessions on any half hour. */
export const STAFF_STEP_MINUTES = 30;
const stepFor = (room: Room, opts: RuleOptions) =>
  opts.staff ? Math.min(STAFF_STEP_MINUTES, room.slotStepMinutes) : room.slotStepMinutes;

/** Seats free for [start, end) — 0 if anything blocks it outright. */
export function seatsFree(room: Room, start: number, end: number, busy: Busy[]): number {
  let used = 0;
  for (const b of busy) {
    if (!overlaps(start, end, b.startMinute, b.endMinute)) continue;
    if (b.attendees === undefined) return 0;
    used += b.attendees;
  }
  return Math.max(0, room.seats - used);
}

/** All candidate start times for a room/date/length, marked available or not. */
export function computeSlots(
  room: Room,
  date: string,
  durationMinutes: number,
  busy: Busy[],
  now = studioNow(),
  opts: RuleOptions & { attendees?: number } = {},
): Slot[] {
  const slots: Slot[] = [];
  if (!opts.staff && !room.openDays.includes(weekday(date))) return slots;
  const step = stepFor(room, opts);
  const need = opts.attendees ?? 1;
  const from = opts.staff ? Math.min(room.openMinute, 8 * 60) : room.openMinute;
  const to = opts.staff ? 1440 : room.closeMinute;
  for (let start = from; start + durationMinutes <= to; start += step) {
    const end = start + durationMinutes;
    const tooSoon =
      !opts.staff && date === now.date && start < now.minute + LEAD_MINUTES;
    const free = seatsFree(room, start, end, busy);
    slots.push({
      start,
      end,
      label: formatMinute(start),
      available: !tooSoon && free >= need,
      ...(room.seats > 1 ? { seatsLeft: free } : {}),
    });
  }
  return slots;
}

export type BookingCheck = { ok: true } | { ok: false; error: string };

export function validateRequest(
  room: Room,
  date: string,
  startMinute: number,
  durationMinutes: number,
  now = studioNow(),
  opts: RuleOptions & { attendees?: number } = {},
): BookingCheck {
  const what = room.kind === "service" ? "This service" : "This room";
  if (!room.active && !opts.staff)
    return { ok: false, error: `${what} is not bookable right now.` };
  if (!isValidDate(date)) return { ok: false, error: "Invalid date." };
  const ahead = daysBetween(now.date, date);
  if (ahead < 0) return { ok: false, error: "That date is in the past." };
  if (ahead > MAX_DAYS_AHEAD && !opts.staff)
    return { ok: false, error: `Bookings open ${MAX_DAYS_AHEAD} days ahead.` };
  if (!Number.isInteger(startMinute) || !Number.isInteger(durationMinutes))
    return { ok: false, error: "Invalid time." };
  const attendees = opts.attendees ?? 1;
  if (!Number.isInteger(attendees) || attendees < 1 || attendees > room.seats)
    return {
      ok: false,
      error: room.seats > 1 ? `Up to ${room.seats} attendees per session.` : "One attendee per booking.",
    };
  if (room.kind === "service") {
    if (durationMinutes !== room.durationMinutes && !opts.staff)
      return { ok: false, error: `${room.name} is ${durationLabel(room.durationMinutes ?? 60)}.` };
    if (opts.staff && (durationMinutes < 15 || durationMinutes % 15 !== 0))
      return { ok: false, error: "Invalid length." };
  } else if (opts.staff) {
    if (durationMinutes < 30 || durationMinutes % 30 !== 0)
      return { ok: false, error: "Sessions are booked in half hours." };
  } else if (
    durationMinutes % 60 !== 0 ||
    durationMinutes < room.minHours * 60 ||
    durationMinutes > room.maxHours * 60
  ) {
    return {
      ok: false,
      error: `${room.name} books for ${room.minHours}–${room.maxHours} hours.`,
    };
  }
  if (startMinute % stepFor(room, opts) !== 0)
    return { ok: false, error: "Invalid start time." };
  if (opts.staff) {
    if (startMinute < 0 || startMinute + durationMinutes > 1440)
      return { ok: false, error: "A session has to end by midnight." };
    return { ok: true };
  }
  if (!room.openDays.includes(weekday(date)))
    return { ok: false, error: `${room.name} is not available on that day.` };
  if (
    startMinute < room.openMinute ||
    startMinute + durationMinutes > room.closeMinute
  ) {
    return { ok: false, error: "That time is outside studio hours." };
  }
  if (ahead === 0 && startMinute < now.minute + LEAD_MINUTES) {
    return { ok: false, error: "That start time has passed or is too soon." };
  }
  return { ok: true };
}

export type Quote = {
  lines: { label: string; amountCents: number }[];
  subtotalCents: number;
  amountDueCents: number;
  depositPercent: number;
  currency: string;
};

/**
 * Server-side price calculation — never trust prices sent by the browser.
 * Rooms: hourly rate × hours (+ add-ons). Services: price per attendee.
 */
export function quote(
  room: Room,
  durationMinutes: number,
  addons: Addon[],
  attendees = 1,
): Quote {
  const hours = durationMinutes / 60;
  const lines =
    room.kind === "service"
      ? [
          {
            label:
              `${room.name} · ${durationLabel(durationMinutes)}` +
              (attendees > 1 ? ` · ${attendees} × $${((room.priceCents ?? 0) / 100).toFixed(2)}` : ""),
            amountCents: (room.priceCents ?? 0) * attendees,
          },
        ]
      : [
          {
            label: `${room.name} · ${hours} hr × $${(room.hourlyRateCents / 100).toFixed(2)}`,
            amountCents: Math.round(room.hourlyRateCents * hours),
          },
        ];
  for (const a of room.kind === "service" ? [] : addons) {
    const amount =
      a.pricing === "per_hour" ? Math.round(a.priceCents * hours) : a.priceCents;
    lines.push({
      label: a.pricing === "per_hour" ? `${a.name} · ${hours} hr` : a.name,
      amountCents: amount,
    });
  }
  const subtotalCents = lines.reduce((s, l) => s + l.amountCents, 0);
  const amountDueCents = Math.round(
    (subtotalCents * config.depositPercent) / 100,
  );
  return {
    lines,
    subtotalCents,
    amountDueCents,
    depositPercent: config.depositPercent,
    currency: config.currency,
  };
}
