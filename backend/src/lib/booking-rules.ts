import { config } from "../config.ts";
import type { Addon, Room } from "../db.ts";

export const SLOT_STEP_MINUTES = 60;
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

const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
  a0 < b1 && b0 < a1;

export type Slot = {
  start: number;
  end: number;
  label: string;
  available: boolean;
};

/** All candidate start times for a room/date/duration, marked available or not. */
export function computeSlots(
  room: Room,
  date: string,
  hours: number,
  blocking: { startMinute: number; endMinute: number }[],
  now = studioNow(),
): Slot[] {
  const slots: Slot[] = [];
  const len = hours * 60;
  for (
    let start = room.openMinute;
    start + len <= room.closeMinute;
    start += SLOT_STEP_MINUTES
  ) {
    const end = start + len;
    const tooSoon = date === now.date && start < now.minute + LEAD_MINUTES;
    const clash = blocking.some((b) =>
      overlaps(start, end, b.startMinute, b.endMinute),
    );
    slots.push({
      start,
      end,
      label: formatMinute(start),
      available: !tooSoon && !clash,
    });
  }
  return slots;
}

export type BookingCheck = { ok: true } | { ok: false; error: string };

export function validateRequest(
  room: Room,
  date: string,
  startMinute: number,
  hours: number,
  now = studioNow(),
): BookingCheck {
  if (!room.active)
    return { ok: false, error: "This room is not bookable right now." };
  if (!isValidDate(date)) return { ok: false, error: "Invalid date." };
  const ahead = daysBetween(now.date, date);
  if (ahead < 0) return { ok: false, error: "That date is in the past." };
  if (ahead > MAX_DAYS_AHEAD)
    return { ok: false, error: `Bookings open ${MAX_DAYS_AHEAD} days ahead.` };
  if (
    !Number.isInteger(hours) ||
    hours < room.minHours ||
    hours > room.maxHours
  ) {
    return {
      ok: false,
      error: `${room.name} books for ${room.minHours}–${room.maxHours} hours.`,
    };
  }
  if (startMinute % SLOT_STEP_MINUTES !== 0)
    return { ok: false, error: "Invalid start time." };
  if (
    startMinute < room.openMinute ||
    startMinute + hours * 60 > room.closeMinute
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

/** Server-side price calculation — never trust prices sent by the browser. */
export function quote(room: Room, hours: number, addons: Addon[]): Quote {
  const lines = [
    {
      label: `${room.name} · ${hours} hr × $${(room.hourlyRateCents / 100).toFixed(2)}`,
      amountCents: room.hourlyRateCents * hours,
    },
  ];
  for (const a of addons) {
    const amount =
      a.pricing === "per_hour" ? a.priceCents * hours : a.priceCents;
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
