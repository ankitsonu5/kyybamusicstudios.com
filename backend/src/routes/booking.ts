import { Router } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import {
  getBooking,
  getRoom,
  insertBooking,
  listAddons,
  listRooms,
  setBookingStatus,
  setPaymentSession,
  tx,
  type Booking,
} from "../db.ts";
import {
  computeSlots,
  durationFor,
  formatMinute,
  isFree,
  isValidDate,
  quote,
  seatsFree,
  studioNow,
  validateRequest,
  MAX_DAYS_AHEAD,
} from "../lib/booking-rules.ts";
import { busyFor, lockBooking } from "../lib/schedule.ts";
import { createCheckout, reconcile } from "../lib/payments.ts";
import { kickMailer } from "../lib/mailer.ts";

export const booking = Router();

/**
 * Old links and short names → resource id: /booking/?room=a, ?room=podcast,
 * ?room=consultation, ?service=<slug>…
 */
export const RESOURCE_ALIASES: Record<string, string> = {
  a: "a-room",
  "studio-a": "a-room",
  b: "b-room",
  podcast: "b-room",
  event: "event-space",
  "event-loft": "event-space",
  consultation: "artist-strategy",
};
export const resolveResource = (id: string) => {
  const k = id.trim().toLowerCase();
  return RESOURCE_ALIASES[k] ?? k;
};
async function findResource(id: unknown) {
  return getRoom(resolveResource(String(id ?? "")));
}

/** Public shape of a room/service (no internal fields). */
const publicResource = (r: Awaited<ReturnType<typeof listRooms>>[number]) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  subtitle: r.subtitle,
  description: r.description,
  image: r.image,
  hourlyRateCents: r.hourlyRateCents,
  minHours: r.minHours,
  maxHours: r.maxHours,
  openMinute: r.openMinute,
  closeMinute: r.closeMinute,
  openDays: r.openDays,
  capacity: r.capacity,
  durationMinutes: r.durationMinutes,
  priceCents: r.priceCents,
  seats: r.seats,
  free: isFree(r),
});

// GET /api/booking/config — rooms, services, add-ons and rules for the booking UI
booking.get("/config", async (_req, res) => {
  const now = studioNow();
  const all = await listRooms();
  res.json({
    rooms: all.filter((r) => r.kind === "room").map(publicResource),
    services: all.filter((r) => r.kind === "service").map(publicResource),
    aliases: RESOURCE_ALIASES,
    addons: await listAddons(),
    currency: config.currency,
    depositPercent: config.depositPercent,
    timezone: config.timezone,
    today: now.date,
    maxDaysAhead: MAX_DAYS_AHEAD,
  });
});

// GET /api/booking/availability?room=a-room&date=2026-12-20&hours=4
//     (services: ?room=ai-workshop&date=…&attendees=2 — length is fixed)
booking.get("/availability", async (req, res) => {
  const room = await findResource(req.query.room ?? req.query.service);
  const date = String(req.query.date ?? "");
  if (!room || !room.active)
    return res.status(404).json({ error: "Unknown room" });
  if (!isValidDate(date))
    return res.status(400).json({ error: "Invalid date" });
  const hours = Math.max(
    room.minHours,
    Math.min(room.maxHours, Number(req.query.hours) || room.minHours),
  );
  const attendees = Math.max(1, Math.min(room.seats, Number(req.query.attendees) || 1));
  const duration = durationFor(room, hours);
  res.json({
    room: room.id,
    date,
    hours: duration / 60,
    durationMinutes: duration,
    attendees,
    slots: computeSlots(room, date, duration, await busyFor(room, date), undefined, { attendees }),
  });
});

// POST /api/booking/quote — price preview (same maths as checkout)
const quoteBody = z.object({
  roomId: z.string(),
  hours: z.number().int().positive().default(1),
  attendees: z.number().int().min(1).max(500).default(1),
  addons: z.array(z.string()).max(10).default([]),
});
booking.post("/quote", async (req, res) => {
  const parsed = quoteBody.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Invalid request" });
  const room = await findResource(parsed.data.roomId);
  if (!room) return res.status(404).json({ error: "Unknown room" });
  res.json(
    quote(
      room,
      durationFor(room, parsed.data.hours),
      await resolveAddons(room.id, parsed.data.addons),
      Math.min(room.seats, parsed.data.attendees),
    ),
  );
});

async function resolveAddons(roomId: string, ids: string[]) {
  const wanted = new Set(ids);
  return (await listAddons()).filter(
    (a) =>
      wanted.has(a.id) && (a.rooms.length === 0 || a.rooms.includes(roomId)),
  );
}

// POST /api/booking — create a booking hold + payment session
const createBody = z.object({
  roomId: z.string().min(1),
  date: z.string(),
  startMinute: z.number().int().min(0).max(1440),
  /** Rooms only (services have a fixed length) */
  hours: z.number().int().positive().default(1),
  attendees: z.number().int().min(1).max(500).default(1),
  addons: z.array(z.string()).max(10).default([]),
  name: z.string().trim().min(2).max(120),
  email: z.email().max(200),
  phone: z.string().trim().max(40).default(""),
  notes: z.string().trim().max(2000).default(""),
  agree: z.literal(true),
});

export function newReference(): string {
  return "KM-" + randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
}

booking.post("/", async (req, res, next) => {
  try {
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({
          error: "Please check the form.",
          fields: z.flattenError(parsed.error).fieldErrors,
        });
    }
    const b = parsed.data;
    const room = await findResource(b.roomId);
    if (!room) return res.status(404).json({ error: "Unknown room" });

    const duration = durationFor(room, b.hours);
    const check = validateRequest(room, b.date, b.startMinute, duration, undefined, {
      attendees: b.attendees,
    });
    if (!check.ok) return res.status(422).json({ error: check.error });

    const addons = room.kind === "service" ? [] : await resolveAddons(room.id, b.addons);
    const q = quote(room, duration, addons, b.attendees);
    // Free / price-on-request services are confirmed straight away (no payment).
    const free = q.amountDueCents === 0;
    const holdExpiresAt = new Date(Date.now() + config.holdMinutes * 60_000);
    const id = randomUUID();
    const endMinute = b.startMinute + duration;

    // Atomic: lock the room/service (and a room it occupies) for the day, re-check, insert.
    const created = await tx(async (c) => {
      await lockBooking(c, room, b.date);
      const busy = await busyFor(room, b.date, c);
      if (seatsFree(room, b.startMinute, endMinute, busy) < b.attendees) return null;
      await insertBooking(c, {
        id,
        reference: newReference(),
        roomId: room.id,
        date: b.date,
        startMinute: b.startMinute,
        endMinute,
        hours: duration / 60,
        addons: addons.map((a) => a.id),
        name: b.name,
        email: b.email.toLowerCase(),
        phone: b.phone,
        notes: b.notes,
        subtotalCents: q.subtotalCents,
        amountDueCents: q.amountDueCents,
        currency: q.currency,
        provider: free ? "free" : config.paymentsMode,
        holdExpiresAt: free ? null : holdExpiresAt,
        status: free ? "confirmed" : "pending_payment",
        attendees: b.attendees,
      });
      return (await getBooking(id, c))!;
    });
    if (!created)
      return res
        .status(409)
        .json({
          error: "Sorry — that time was just taken. Please pick another slot.",
        });

    if (free) {
      kickMailer();
      return res.status(201).json({
        bookingId: created.id,
        reference: created.reference,
        checkoutUrl: `${config.frontendUrl}/booking/success/?booking=${created.id}`,
        free: true,
      });
    }
    try {
      const checkout = await createCheckout(created, room, q, holdExpiresAt);
      await setPaymentSession(created.id, checkout.sessionId);
      res
        .status(201)
        .json({
          bookingId: created.id,
          reference: created.reference,
          checkoutUrl: checkout.url,
        });
    } catch (err) {
      await setBookingStatus(created.id, "cancelled"); // release the slot
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

// GET /api/booking/:id — status for the success page (id is an unguessable UUID)
booking.get("/:id", async (req, res, next) => {
  try {
    let bk = await getBooking(req.params.id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const before = bk.status;
    bk = await reconcile(bk);
    if (bk.status === "confirmed" && before !== "confirmed") kickMailer();
    res.json(await publicBooking(bk));
  } catch (err) {
    next(err);
  }
});

async function publicBooking(b: Booking) {
  const room = await getRoom(b.roomId);
  return {
    id: b.id,
    reference: b.reference,
    status: b.status,
    room: room ? { id: room.id, kind: room.kind, name: room.name, image: room.image } : null,
    date: b.date,
    start: formatMinute(b.startMinute),
    end: formatMinute(b.endMinute),
    hours: b.hours,
    durationMinutes: b.endMinute - b.startMinute,
    attendees: b.attendees,
    addons: b.addons,
    name: b.customerName,
    email: b.customerEmail,
    subtotalCents: b.subtotalCents,
    amountPaidCents: b.status === "confirmed" || b.paidAt ? b.amountDueCents : 0,
    balanceDueCents:
      b.subtotalCents - (b.status === "confirmed" || b.paidAt ? b.amountDueCents : 0),
    currency: b.currency,
  };
}
