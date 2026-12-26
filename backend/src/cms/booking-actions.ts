// Staff actions on bookings (admin panel): manual bookings, reschedule, outcome
// (completed / no-show), refunds, resending the confirmation, and calendar
// blocks. Every write takes the same room+day locks as the public booking code
// (lib/schedule.ts) and Monday Madness, so nothing can be double-booked.
import { randomUUID } from "node:crypto";
import { config } from "../config.ts";
import {
  getBooking,
  getRoom,
  insertBooking,
  lockRoomDay,
  pool,
  setPaymentSession,
  tx,
  type Queryable,
  type Room,
} from "../db.ts";
import {
  daysBetween,
  isValidDate,
  overlaps,
  quote,
  seatsFree,
  studioNow,
  validateRequest,
  weekday,
} from "../lib/booking-rules.ts";
import {
  allResourceIds,
  busyFor,
  lockAll,
  lockIdsFor,
} from "../lib/schedule.ts";
import { createCheckout, refundPayment } from "../lib/payments.ts";
import { newReference } from "../routes/booking.ts";
import { mondayStore } from "../monday/service.ts";
import { HttpError } from "./http.ts";
import { UNION, fullRow, refundsOf } from "./bookings.ts";

const S = config.bookingSchema;
const M = config.mondaySchema;
type Source = "studio" | "monday";

export const toMinute = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return NaN;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 24 || mm > 59 || (h === 24 && mm > 0)) return NaN;
  return h * 60 + mm;
};

const lockMondayDay = (c: Queryable, date: string) =>
  c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `${M}:${date}`,
  ]);

const taken = () =>
  new HttpError(
    409,
    "That time is not available — it overlaps another booking or a block.",
  );

// ── manual booking (phone / walk-in) ─────────────────────────────────────────
export type PaymentChoice =
  "cash" | "offline" | "other" | "pay_later" | "payment_link";
/** How long a payment link (Stripe Checkout) stays open; Stripe allows at most 24 h. */
export const PAYMENT_LINK_HOURS = 23;

export async function createManualBooking(
  d: {
    roomId: string;
    date: string;
    startTime: string;
    durationMinutes?: number;
    attendees: number;
    name: string;
    email: string;
    phone: string;
    notes: string;
    payment: PaymentChoice;
    amountCents?: number;
    sendConfirmation: boolean;
  },
  userId: string,
) {
  const room = await getRoom(d.roomId);
  if (!room)
    throw new HttpError(400, "Choose a room or service.", {
      roomId: "Unknown room or service.",
    });
  const start = toMinute(d.startTime);
  const duration =
    d.durationMinutes ??
    (room.kind === "service"
      ? (room.durationMinutes ?? 60)
      : room.minHours * 60);
  const check = validateRequest(room, d.date, start, duration, undefined, {
    staff: true,
    attendees: d.attendees,
  });
  if (!check.ok) throw new HttpError(422, check.error);
  const q = quote(room, duration, [], d.attendees);
  const price = d.amountCents ?? q.subtotalCents;
  const link = d.payment === "payment_link";
  if (link && price <= 0)
    throw new HttpError(400, "A payment link needs an amount above $0.", {
      payment: "Nothing to pay.",
    });
  if (link && !d.email)
    throw new HttpError(400, "A payment link is sent by email.", {
      email: "Enter the customer's email.",
    });
  const paidNow =
    d.payment === "cash" || d.payment === "offline" || d.payment === "other";
  const holdExpiresAt = link
    ? new Date(Date.now() + PAYMENT_LINK_HOURS * 3600_000)
    : null;
  const id = randomUUID();
  const end = start + duration;

  const created = await tx(async (c) => {
    await lockAll(
      c,
      lockIdsFor(room).map((r) => [r, d.date] as [string, string]),
    );
    if (
      seatsFree(room, start, end, await busyFor(room, d.date, c)) < d.attendees
    )
      throw taken();
    await insertBooking(c, {
      id,
      reference: newReference(),
      roomId: room.id,
      date: d.date,
      startMinute: start,
      endMinute: end,
      hours: duration / 60,
      addons: [],
      name: d.name,
      email: d.email.toLowerCase(),
      phone: d.phone,
      notes: d.notes,
      subtotalCents: price,
      // pay_later: the full price is the balance due at the studio
      amountDueCents: d.payment === "pay_later" ? 0 : price,
      currency: config.currency,
      provider: link
        ? config.paymentsMode
        : price === 0
          ? "free"
          : d.payment === "pay_later"
            ? "offline"
            : d.payment,
      holdExpiresAt,
      status: link ? "pending_payment" : "confirmed",
      origin: "admin",
      createdBy: userId,
      attendees: d.attendees,
    });
    if (!paidNow && !link)
      await c.query(`UPDATE ${S}.bookings SET paid_at = NULL WHERE id = $1`, [
        id,
      ]);
    if (!d.sendConfirmation || !d.email)
      await c.query(
        `UPDATE ${S}.bookings SET email_suppressed = true WHERE id = $1`,
        [id],
      );
    return (await getBooking(id, c))!;
  });

  let checkoutUrl: string | null = null;
  if (link) {
    try {
      const checkout = await createCheckout(
        created,
        room,
        { ...q, amountDueCents: price, subtotalCents: price },
        holdExpiresAt!,
      );
      await setPaymentSession(created.id, checkout.sessionId);
      checkoutUrl = checkout.url;
    } catch (e) {
      await pool.query(
        `UPDATE ${S}.bookings SET status = 'cancelled', hold_expires_at = NULL WHERE id = $1`,
        [id],
      );
      throw new HttpError(
        502,
        `Could not create the payment link: ${(e as Error).message}`,
      );
    }
  }
  return { booking: created, room, checkoutUrl };
}

// ── reschedule ───────────────────────────────────────────────────────────────
export async function rescheduleBooking(
  source: Source,
  id: string,
  d: {
    date: string;
    startTime: string;
    roomId?: string;
    durationMinutes?: number;
    notify: boolean;
  },
) {
  const start = toMinute(d.startTime);
  if (!isValidDate(d.date) || !Number.isInteger(start))
    throw new HttpError(400, "Choose a valid date and time.");
  if (daysBetween(studioNow().date, d.date) < 0)
    throw new HttpError(422, "That date is in the past.");
  const before = await fullRow(source, id);
  if (!before) return null;
  if (before.status !== "confirmed" && before.status !== "pending_payment")
    throw new HttpError(
      400,
      "Only upcoming confirmed or pending bookings can be moved.",
    );
  return source === "studio"
    ? rescheduleStudio(id, before, d, start)
    : rescheduleMonday(id, before, d, start);
}

async function rescheduleStudio(
  id: string,
  before: NonNullable<Awaited<ReturnType<typeof fullRow>>>,
  d: {
    date: string;
    roomId?: string;
    durationMinutes?: number;
    notify: boolean;
  },
  start: number,
) {
  const oldRoom = (await getRoom(before.roomId))!;
  const room = d.roomId ? await getRoom(d.roomId) : oldRoom;
  if (!room)
    throw new HttpError(400, "Unknown room.", { roomId: "Unknown room." });
  if (
    room.kind !== oldRoom.kind ||
    (room.kind === "service" && room.id !== oldRoom.id)
  )
    throw new HttpError(
      400,
      "A service booking can only be moved to another time of the same service.",
    );
  const oldLen =
    toMinute(before.endTime === "00:00" ? "24:00" : before.endTime) -
    toMinute(before.startTime);
  const duration = d.durationMinutes ?? oldLen;
  const check = validateRequest(room, d.date, start, duration, undefined, {
    staff: true,
    attendees: before.attendees,
  });
  if (!check.ok) throw new HttpError(422, check.error);
  await tx(async (c) => {
    await lockAll(c, [
      ...lockIdsFor(oldRoom).map((r) => [r, before.date] as [string, string]),
      ...lockIdsFor(room).map((r) => [r, d.date] as [string, string]),
    ]);
    const cur = (
      await c.query(
        `SELECT status FROM ${S}.bookings WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (cur.status !== "confirmed" && cur.status !== "pending_payment")
      throw new HttpError(400, "This booking can no longer be moved.");
    const busy = await busyFor(room, d.date, c, { source: "studio", id });
    if (seatsFree(room, start, start + duration, busy) < before.attendees)
      throw taken();
    await c.query(
      `UPDATE ${S}.bookings SET room_id = $1, date = $2, start_minute = $3, end_minute = $4, hours = $5, updated_at = now(),
         email_sent_at = CASE WHEN $6 AND status = 'confirmed' THEN NULL ELSE email_sent_at END,
         email_attempts = CASE WHEN $6 AND status = 'confirmed' THEN 0 ELSE email_attempts END,
         email_claimed_at = CASE WHEN $6 AND status = 'confirmed' THEN NULL ELSE email_claimed_at END,
         email_requested_at = CASE WHEN $6 THEN now() ELSE email_requested_at END,
         email_suppressed = CASE WHEN $6 THEN false ELSE email_suppressed END
       WHERE id = $7`,
      [room.id, d.date, start, start + duration, duration / 60, d.notify, id],
    );
    await c.query(
      `UPDATE ${S}.booking_meta SET reminder_sent_at = NULL, reminder_attempts = 0 WHERE source = 'studio' AND booking_id = $1`,
      [id],
    );
  });
  return { before, after: (await fullRow("studio", id))! };
}

async function rescheduleMonday(
  id: string,
  before: NonNullable<Awaited<ReturnType<typeof fullRow>>>,
  d: { date: string; notify: boolean },
  start: number,
) {
  const hours = before.hours;
  if (weekday(d.date) !== 1)
    throw new HttpError(422, "Monday Madness sessions are on Mondays.");
  if (start < 540 || start % 30 !== 0 || start + hours * 60 > 1320)
    throw new HttpError(
      422,
      "Monday Madness runs 9:00 AM – 10:00 PM, on the half hour.",
    );
  await tx(async (c) => {
    for (const day of [...new Set([before.date, d.date])].sort())
      await lockMondayDay(c, day);
    if (config.mondayRoomId)
      await lockAll(c, [
        [config.mondayRoomId, before.date],
        [config.mondayRoomId, d.date],
      ]);
    const cur = (
      await c.query(
        `SELECT status FROM ${M}.bookings WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (!["confirmed", "pending", "creating"].includes(cur.status))
      throw new HttpError(400, "This booking can no longer be moved.");
    const end = start + hours * 60;
    const clashMonday = await c.query(
      `SELECT 1 FROM ${M}.occupancy WHERE date = $1 AND minute >= $2 AND minute < $3 AND booking_id <> $4 LIMIT 1`,
      [d.date, start, end, id],
    );
    if (clashMonday.rowCount) throw taken();
    if (config.mondayRoomId) {
      const room = await getRoom(config.mondayRoomId);
      if (room) {
        const busy = await busyFor(room, d.date, c, { source: "monday", id });
        if (busy.some((b) => overlaps(start, end, b.startMinute, b.endMinute)))
          throw taken();
      }
    }
    await c.query(`DELETE FROM ${M}.occupancy WHERE booking_id = $1`, [id]);
    await c.query(
      `UPDATE ${M}.bookings SET date = $1, start = $2 WHERE id = $3`,
      [d.date, start, id],
    );
    await c.query(
      `INSERT INTO ${M}.occupancy(date, minute, booking_id) SELECT $1, m, $2 FROM generate_series($3::int, $4::int - 30, 30) AS m`,
      [d.date, id, start, end],
    );
    if (d.notify && cur.status === "confirmed") await requeueMonday(c, id);
    await c.query(
      `UPDATE ${S}.booking_meta SET reminder_sent_at = NULL, reminder_attempts = 0 WHERE source = 'monday' AND booking_id = $1`,
      [id],
    );
  });
  return { before, after: (await fullRow("monday", id))! };
}

async function requeueMonday(c: Queryable, id: string) {
  await c.query(
    `INSERT INTO ${M}.notification_outbox (booking_id, type, payload, created_at) VALUES ($1, 'booking_confirmed', '{}', $2)
     ON CONFLICT (booking_id) DO UPDATE SET delivered_at = NULL, attempts = 0, claimed_at = NULL, created_at = $2`,
    [id, Date.now()],
  );
}

// ── resend confirmation ──────────────────────────────────────────────────────
/** Puts the confirmation email back in the queue (sent within seconds by the mailer). */
export async function resendConfirmation(source: Source, id: string) {
  const row = await fullRow(source, id);
  if (!row) return null;
  if (!["confirmed", "completed", "no_show"].includes(row.status))
    throw new HttpError(
      400,
      "Only confirmed bookings have a confirmation email.",
    );
  if (!row.email)
    throw new HttpError(400, "This booking has no email address.");
  if (source === "studio")
    await pool.query(
      `UPDATE ${S}.bookings SET email_sent_at = NULL, email_attempts = 0, email_claimed_at = NULL, email_suppressed = false,
         email_requested_at = now() WHERE id = $1`,
      [id],
    );
  else await requeueMonday(pool, id);
  return row;
}

// ── outcome (completed / no-show) ────────────────────────────────────────────
export async function setOutcome(
  source: Source,
  id: string,
  outcome: "completed" | "no_show" | null,
  userId: string,
) {
  const row = await fullRow(source, id);
  if (!row) return null;
  if (!["confirmed", "completed", "no_show"].includes(row.status))
    throw new HttpError(
      400,
      "Only confirmed bookings can be marked completed or no-show.",
    );
  await pool.query(
    `INSERT INTO ${S}.booking_meta (source, booking_id, outcome, outcome_at, outcome_by) VALUES ($1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, $4)
     ON CONFLICT (source, booking_id) DO UPDATE SET outcome = EXCLUDED.outcome, outcome_at = EXCLUDED.outcome_at, outcome_by = EXCLUDED.outcome_by`,
    [source, id, outcome, userId],
  );
  return (await fullRow(source, id))!;
}

// ── refunds ──────────────────────────────────────────────────────────────────
export async function refundBooking(
  source: Source,
  id: string,
  d: { amountCents: number; reason: string },
  userId: string,
) {
  const row = await fullRow(source, id);
  if (!row) return null;
  if (!Number.isInteger(d.amountCents) || d.amountCents <= 0)
    throw new HttpError(400, "Enter an amount to refund.", {
      amountCents: "Enter an amount above $0.",
    });
  let sessionId: string | null = null;
  let paymentIntentId: string | null = null;
  let provider = row.provider;
  if (source === "studio") {
    const b = (
      await pool.query(
        `SELECT payment_session_id, payment_intent_id, payment_provider FROM ${S}.bookings WHERE id = $1`,
        [id],
      )
    ).rows[0];
    sessionId = b.payment_session_id;
    paymentIntentId = b.payment_intent_id;
    provider = b.payment_provider;
  } else {
    sessionId = (await mondayStore.get(id))?.stripeSessionId ?? null;
    if (config.paymentsMode === "mock" || sessionId?.startsWith("cs_mock_"))
      provider = "mock";
  }
  const method =
    provider === "stripe" ? "stripe" : provider === "mock" ? "mock" : "offline";
  const refundId = randomUUID();
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `refund:${source}:${id}`,
    ]);
    const { refunded } = await refundsOf(source, id, c);
    const left = row.amountPaid - refunded;
    if (left <= 0)
      throw new HttpError(400, "Nothing left to refund on this booking.");
    if (d.amountCents > left)
      throw new HttpError(400, "That is more than was paid.", {
        amountCents: `At most ${(left / 100).toFixed(2)}.`,
      });
    await c.query(
      `INSERT INTO ${S}.refunds (id, source, booking_id, amount_cents, currency, method, status, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        refundId,
        source,
        id,
        d.amountCents,
        row.currency,
        method,
        method === "offline" ? "succeeded" : "pending",
        d.reason,
        userId,
      ],
    );
  });
  if (method !== "offline") {
    try {
      const r = await refundPayment({
        mock: method === "mock",
        paymentIntentId,
        sessionId,
        amountCents: d.amountCents,
        idempotencyKey: refundId,
        metadata: { booking_id: id, reference: row.reference },
      });
      await pool.query(
        `UPDATE ${S}.refunds SET status = 'succeeded', provider_refund_id = $1, updated_at = now() WHERE id = $2`,
        [r.id, refundId],
      );
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      await pool.query(
        `UPDATE ${S}.refunds SET status = 'failed', error = $1, updated_at = now() WHERE id = $2`,
        [msg, refundId],
      );
      throw new HttpError(502, `Stripe refused the refund: ${msg}`);
    }
  }
  return { row, refundId, method };
}

// ── blocks (closures, maintenance, private holds) ────────────────────────────
export type BlockInput = {
  roomId: string | null;
  date: string;
  dateTo?: string;
  startTime: string;
  endTime: string;
  kind: "closure" | "maintenance" | "hold" | "other";
  reason: string;
  force: boolean;
};

export async function createBlocks(d: BlockInput, userId: string) {
  const start = toMinute(d.startTime);
  const end = toMinute(d.endTime);
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start)
    throw new HttpError(400, "The end time must be after the start time.", {
      endTime: "Must be after the start.",
    });
  const to = d.dateTo || d.date;
  if (!isValidDate(d.date) || !isValidDate(to) || daysBetween(d.date, to) < 0)
    throw new HttpError(400, "Choose valid dates.", {
      dateTo: "Must be on or after the first day.",
    });
  const days = daysBetween(d.date, to) + 1;
  if (days > 62)
    throw new HttpError(400, "Block at most 62 days at a time.", {
      dateTo: "At most 62 days.",
    });
  let room: Room | undefined;
  if (d.roomId) {
    room = await getRoom(d.roomId);
    if (!room)
      throw new HttpError(400, "Unknown room.", {
        roomId: "Unknown room or service.",
      });
  }
  const ids = room ? [room.id] : await allResourceIds();
  const dates = Array.from({ length: days }, (_, i) => {
    const x = new Date(`${d.date}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + i);
    return x.toISOString().slice(0, 10);
  });
  return tx(async (c) => {
    await lockAll(
      c,
      dates.flatMap((day) => ids.map((r) => [r, day] as [string, string])),
    );
    // Bookings already in that time (a closure for everything also stops Monday Madness).
    const conflicts = (
      await c.query(
        `SELECT source, id, reference, date, start_minute, end_minute, name, room FROM (${UNION}) x
         WHERE date = ANY($1::date[]) AND start_minute < $3 AND end_minute > $2
           AND status IN ('confirmed','pending_payment','payment_review')
           AND ($4::text IS NULL OR room_id = $4 OR room_id IN (SELECT id FROM ${S}.rooms WHERE occupies_room_id = $4))
           AND NOT (status = 'pending_payment' AND source = 'studio' AND id IN (
             SELECT id FROM ${S}.bookings WHERE hold_expires_at IS NULL OR hold_expires_at < now()))`,
        [dates, start, end, d.roomId],
      )
    ).rows;
    if (conflicts.length && !d.force)
      throw new HttpError(
        409,
        `${conflicts.length} booking${conflicts.length === 1 ? "" : "s"} already in that time. Move or cancel them first, or block anyway.`,
        undefined,
        {
          conflicts: conflicts.map((r) => ({
            source: r.source,
            id: r.id,
            reference: r.reference,
            date: r.date,
            name: r.name,
            room: r.room,
          })),
        },
      );
    const created: string[] = [];
    for (const day of dates) {
      const bid = randomUUID();
      await c.query(
        `INSERT INTO ${S}.blocks (id, room_id, date, start_minute, end_minute, kind, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [bid, d.roomId, day, start, end, d.kind, d.reason, userId],
      );
      created.push(bid);
    }
    return { ids: created, days, conflicts: conflicts.length };
  });
}

export async function deleteBlock(id: string) {
  const { rows } = await pool.query(
    `DELETE FROM ${S}.blocks WHERE id = $1 RETURNING *`,
    [id],
  );
  return rows[0] ?? null;
}

/** Monday lock helper re-exported for tests of lock ordering. */
export { lockRoomDay };
