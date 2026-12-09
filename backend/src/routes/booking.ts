import { Router } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import {
  blockingBookings,
  db,
  getBooking,
  getRoom,
  listAddons,
  listRooms,
  setBookingStatus,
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

export const booking = Router();

// GET /api/booking/config — rooms, add-ons and rules for the booking UI
booking.get("/config", (_req, res) => {
  const now = studioNow();
  res.json({
    rooms: listRooms(),
    addons: listAddons(),
    currency: config.currency,
    depositPercent: config.depositPercent,
    timezone: config.timezone,
    today: now.date,
    maxDaysAhead: MAX_DAYS_AHEAD,
  });
});

// GET /api/booking/availability?room=a-room&date=2026-12-20&hours=4
booking.get("/availability", (req, res) => {
  const room = getRoom(String(req.query.room ?? ""));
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
    slots: computeSlots(room, date, hours, blockingBookings(room.id, date)),
  });
});

// POST /api/booking/quote — price preview (same maths as checkout)
const quoteBody = z.object({
  roomId: z.string(),
  hours: z.number().int().positive(),
  addons: z.array(z.string()).max(10).default([]),
});
booking.post("/quote", (req, res) => {
  const parsed = quoteBody.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Invalid request" });
  const room = getRoom(parsed.data.roomId);
  if (!room) return res.status(404).json({ error: "Unknown room" });
  res.json(
    quote(room, parsed.data.hours, resolveAddons(room.id, parsed.data.addons)),
  );
});

function resolveAddons(roomId: string, ids: string[]) {
  const wanted = new Set(ids);
  return listAddons().filter(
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
    const room = getRoom(b.roomId);
    if (!room) return res.status(404).json({ error: "Unknown room" });

    const check = validateRequest(room, b.date, b.startMinute, b.hours);
    if (!check.ok) return res.status(422).json({ error: check.error });

    const addons = resolveAddons(room.id, b.addons);
    const q = quote(room, b.hours, addons);
    const holdExpiresAt = new Date(Date.now() + config.holdMinutes * 60_000);
    const id = randomUUID();
    const endMinute = b.startMinute + b.hours * 60;

    // Atomic: re-check the slot and insert the hold in one write transaction.
    const created = tx(() => {
      const clash = blockingBookings(room.id, b.date).some(
        (x) => b.startMinute < x.endMinute && x.startMinute < endMinute,
      );
      if (clash) return null;
      db.prepare(
        `INSERT INTO bookings (id, reference, room_id, date, start_minute, end_minute, hours, addons,
           customer_name, customer_email, customer_phone, notes, subtotal_cents, amount_due_cents, currency,
           status, payment_provider, hold_expires_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending_payment',?,?)`,
      ).run(
        id,
        newReference(),
        room.id,
        b.date,
        b.startMinute,
        endMinute,
        b.hours,
        JSON.stringify(addons.map((a) => a.id)),
        b.name,
        b.email.toLowerCase(),
        b.phone,
        b.notes,
        q.subtotalCents,
        q.amountDueCents,
        q.currency,
        config.paymentsMode,
        holdExpiresAt.toISOString(),
      );
      return getBooking(id)!;
    });
    if (!created)
      return res
        .status(409)
        .json({
          error: "Sorry — that time was just taken. Please pick another slot.",
        });

    try {
      const checkout = await createCheckout(created, room, q, holdExpiresAt);
      db.prepare("UPDATE bookings SET payment_session_id = ? WHERE id = ?").run(
        checkout.sessionId,
        created.id,
      );
      res
        .status(201)
        .json({
          bookingId: created.id,
          reference: created.reference,
          checkoutUrl: checkout.url,
        });
    } catch (err) {
      setBookingStatus(created.id, "cancelled"); // release the slot
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

// GET /api/booking/:id — status for the success page (id is an unguessable UUID)
booking.get("/:id", async (req, res, next) => {
  try {
    let bk = getBooking(req.params.id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    bk = await reconcile(bk);
    res.json(publicBooking(bk));
  } catch (err) {
    next(err);
  }
});

function publicBooking(b: Booking) {
  const room = getRoom(b.roomId);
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
