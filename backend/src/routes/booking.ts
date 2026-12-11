import { Router } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import {
  blockingBookings,
  getBooking,
  getRoom,
  insertBooking,
  listAddons,
  listRooms,
  lockRoomDay,
  setBookingStatus,
  setPaymentSession,
  tx,
  type Booking,
} from "../db.ts";
import {
  computeSlots,
  formatMinute,
  isValidDate,
  quote,
  studioNow,
  validateRequest,
  MAX_DAYS_AHEAD,
} from "../lib/booking-rules.ts";
import { createCheckout, reconcile } from "../lib/payments.ts";
import { kickMailer } from "../lib/mailer.ts";

export const booking = Router();

// GET /api/booking/config — rooms, add-ons and rules for the booking UI
booking.get("/config", async (_req, res) => {
  const now = studioNow();
  res.json({
    rooms: await listRooms(),
    addons: await listAddons(),
    currency: config.currency,
    depositPercent: config.depositPercent,
    timezone: config.timezone,
    today: now.date,
    maxDaysAhead: MAX_DAYS_AHEAD,
  });
});

// GET /api/booking/availability?room=a-room&date=2026-12-20&hours=4
booking.get("/availability", async (req, res) => {
  const room = await getRoom(String(req.query.room ?? ""));
  const date = String(req.query.date ?? "");
  if (!room || !room.active)
    return res.status(404).json({ error: "Unknown room" });
  if (!isValidDate(date))
    return res.status(400).json({ error: "Invalid date" });
  const hours = Math.max(
    room.minHours,
    Math.min(room.maxHours, Number(req.query.hours) || room.minHours),
  );
  res.json({
    room: room.id,
    date,
    hours,
    slots: computeSlots(room, date, hours, await blockingBookings(room.id, date)),
  });
});

// POST /api/booking/quote — price preview (same maths as checkout)
const quoteBody = z.object({
  roomId: z.string(),
  hours: z.number().int().positive(),
  addons: z.array(z.string()).max(10).default([]),
});
booking.post("/quote", async (req, res) => {
  const parsed = quoteBody.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Invalid request" });
  const room = await getRoom(parsed.data.roomId);
  if (!room) return res.status(404).json({ error: "Unknown room" });
  res.json(
    quote(room, parsed.data.hours, await resolveAddons(room.id, parsed.data.addons)),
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
  hours: z.number().int().positive(),
  addons: z.array(z.string()).max(10).default([]),
  name: z.string().trim().min(2).max(120),
  email: z.email().max(200),
  phone: z.string().trim().max(40).default(""),
  notes: z.string().trim().max(2000).default(""),
  agree: z.literal(true),
});

function newReference(): string {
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
    const room = await getRoom(b.roomId);
    if (!room) return res.status(404).json({ error: "Unknown room" });

    const check = validateRequest(room, b.date, b.startMinute, b.hours);
    if (!check.ok) return res.status(422).json({ error: check.error });

    const addons = await resolveAddons(room.id, b.addons);
    const q = quote(room, b.hours, addons);
    const holdExpiresAt = new Date(Date.now() + config.holdMinutes * 60_000);
    const id = randomUUID();
    const endMinute = b.startMinute + b.hours * 60;

    // Atomic: lock this room+day, re-check the slot and insert the hold in one transaction.
    const created = await tx(async (c) => {
      await lockRoomDay(c, room.id, b.date);
      const clash = (await blockingBookings(room.id, b.date, c)).some(
        (x) => b.startMinute < x.endMinute && x.startMinute < endMinute,
      );
      if (clash) return null;
      await insertBooking(c, {
        id,
        reference: newReference(),
        roomId: room.id,
        date: b.date,
        startMinute: b.startMinute,
        endMinute,
        hours: b.hours,
        addons: addons.map((a) => a.id),
        name: b.name,
        email: b.email.toLowerCase(),
        phone: b.phone,
        notes: b.notes,
        subtotalCents: q.subtotalCents,
        amountDueCents: q.amountDueCents,
        currency: q.currency,
        provider: config.paymentsMode,
        holdExpiresAt,
      });
      return (await getBooking(id, c))!;
    });
    if (!created)
      return res
        .status(409)
        .json({
          error: "Sorry — that time was just taken. Please pick another slot.",
        });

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
    room: room ? { id: room.id, name: room.name, image: room.image } : null,
    date: b.date,
    start: formatMinute(b.startMinute),
    end: formatMinute(b.endMinute),
    hours: b.hours,
    addons: b.addons,
    name: b.customerName,
    email: b.customerEmail,
    subtotalCents: b.subtotalCents,
    amountPaidCents: b.status === "confirmed" ? b.amountDueCents : 0,
    balanceDueCents:
      b.subtotalCents - (b.status === "confirmed" ? b.amountDueCents : 0),
    currency: b.currency,
  };
}
