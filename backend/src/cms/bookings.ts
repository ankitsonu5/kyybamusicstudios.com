// Admin view over both booking systems: studio rooms (schema booking) and
// Monday Madness (schema monday). Read-only except cancel, which frees the slot
// under the same locks the booking code takes.
import { config } from "../config.ts";
import { lockRoomDay, pool, tx, type Queryable } from "../db.ts";
import { HttpError, UUID, iso } from "./http.ts";

const S = config.bookingSchema;
const M = config.mondaySchema;
type Row = Record<string, any>;

const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;

// One row shape for both systems. Amounts are in cents.
// Monday statuses are mapped: creating/pending → pending_payment. A confirmed
// booking marked completed / no-show by staff shows that outcome as its status.
export const UNION = `
  SELECT 'studio' AS source, b.id, b.reference,
    CASE WHEN b.status = 'confirmed' AND bm.outcome IS NOT NULL THEN bm.outcome
         WHEN b.status = 'pending_payment' AND (b.hold_expires_at IS NULL OR b.hold_expires_at < now()) THEN 'expired' ELSE b.status END AS status,
    b.date, b.start_minute, b.end_minute, b.hours, r.name AS room, b.customer_name AS name, b.customer_email AS email,
    b.customer_phone AS phone, b.subtotal_cents AS total, b.currency,
    CASE WHEN b.amount_due_cents > 0 THEN COALESCE(b.paid_at, CASE WHEN b.status = 'confirmed' THEN b.updated_at END) END AS paid_at,
    b.created_at, b.room_id, r.kind AS resource_kind, b.attendees, b.payment_provider AS provider, b.origin,
    CASE WHEN b.paid_at IS NOT NULL OR b.status = 'confirmed' THEN b.amount_due_cents ELSE 0 END AS amount_paid
  FROM ${S}.bookings b JOIN ${S}.rooms r ON r.id = b.room_id
  LEFT JOIN ${S}.booking_meta bm ON bm.source = 'studio' AND bm.booking_id = b.id
  UNION ALL
  SELECT 'monday', m.id, 'MM-' || upper(left(m.id::text, 8)),
    CASE WHEN m.status = 'confirmed' AND mm.outcome IS NOT NULL THEN mm.outcome
         WHEN m.status IN ('creating','pending') THEN 'pending_payment' ELSE m.status END,
    m.date, m.start, m.start + m.hours * 60, m.hours, 'Monday Madness', m.name, m.email, '', m.amount, m.currency,
    CASE WHEN m.confirmed_at IS NOT NULL THEN to_timestamp(m.confirmed_at / 1000.0) END, to_timestamp(m.created_at / 1000.0),
    ${lit(config.mondayRoomId)}, 'monday', 1, 'stripe', 'web',
    CASE WHEN m.confirmed_at IS NOT NULL THEN m.amount ELSE 0 END
  FROM ${M}.bookings m
  LEFT JOIN ${S}.booking_meta mm ON mm.source = 'monday' AND mm.booking_id = m.id`;

export function toBookingRow(r: Row) {
  return {
    source: r.source as "studio" | "monday",
    id: r.id as string,
    reference: r.reference as string,
    status: r.status as string,
    date: r.date as string,
    startTime: hhmm(Number(r.start_minute)),
    endTime: hhmm(Number(r.end_minute)),
    hours: Number(r.hours),
    room: r.room as string,
    name: r.name as string,
    email: r.email as string,
    phone: r.phone as string,
    total: Number(r.total),
    currency: r.currency as string,
    paidAt: iso(r.paid_at),
    createdAt: iso(r.created_at),
  };
}

export type BookingFilter = {
  source?: "studio" | "monday";
  status?: string;
  from?: string;
  to?: string;
  q?: string;
  limit: number;
  offset: number;
  order?: "asc" | "desc";
};

export async function listBookingRows(f: BookingFilter) {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replaceAll("?", `$${params.length}`));
  };
  if (f.source) add("source = ?", f.source);
  if (f.status) add("status = ?", f.status);
  if (f.from) add("date >= ?::date", f.from);
  if (f.to) add("date <= ?::date", f.to);
  if (f.q)
    add(
      "(name ILIKE ? OR email ILIKE ? OR reference ILIKE ? OR phone ILIKE ?)",
      `%${f.q.replace(/[\\%_]/g, (m) => "\\" + m)}%`,
    );
  const dir = f.order === "asc" ? "ASC" : "DESC";
  params.push(f.limit, f.offset);
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER () AS total_count FROM (${UNION}) x
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY date ${dir}, start_minute ${dir}, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return {
    items: rows.map(toBookingRow),
    total: rows[0] ? Number(rows[0].total_count) : 0,
  };
}

async function oneRow(source: string, id: string, q: Queryable = pool) {
  const { rows } = await q.query(
    `SELECT * FROM (${UNION}) x WHERE source = $1 AND id = $2`,
    [source, id],
  );
  return rows[0] ? toBookingRow(rows[0]) : null;
}

/** Extra fields of the internal row (calendar, detail, customers). */
export const toFullRow = (r: Row) => ({
  ...toBookingRow(r),
  roomId: r.room_id as string,
  kind: r.resource_kind as "room" | "service" | "monday",
  attendees: Number(r.attendees),
  provider: r.provider as string,
  origin: r.origin as string,
  amountPaid: Number(r.amount_paid),
});

export async function fullRow(source: string, id: string, q: Queryable = pool) {
  if (!UUID.test(id) || (source !== "studio" && source !== "monday")) return null;
  const { rows } = await q.query(
    `SELECT * FROM (${UNION}) x WHERE source = $1 AND id = $2`,
    [source, id],
  );
  return rows[0] ? toFullRow(rows[0]) : null;
}

/** Refunds of a booking (newest first) and how much is refunded so far. */
export async function refundsOf(source: string, id: string, q: Queryable = pool) {
  const { rows } = await q.query(
    `SELECT f.*, u.name AS user_name FROM ${S}.refunds f LEFT JOIN ${config.contentSchema}.users u ON u.id = f.created_by
     WHERE f.source = $1 AND f.booking_id = $2 ORDER BY f.created_at DESC`,
    [source, id],
  );
  const items = rows.map((r) => ({
    id: r.id as string,
    amount: Number(r.amount_cents),
    method: r.method as string,
    status: r.status as string,
    reason: r.reason as string,
    error: (r.error as string | null) ?? null,
    providerRefundId: (r.provider_refund_id as string | null) ?? null,
    user: r.user_name ? { name: r.user_name as string } : null,
    createdAt: iso(r.created_at),
  }));
  const refunded = items.filter((r) => r.status !== "failed").reduce((t, r) => t + r.amount, 0);
  return { items, refunded };
}

/** Staff notes on a booking / customer / lead, oldest first. */
export async function notesOf(entity: "booking" | "customer" | "lead", entityId: string, q: Queryable = pool) {
  const { rows } = await q.query(
    `SELECT n.*, u.name AS user_name FROM ${S}.notes n LEFT JOIN ${config.contentSchema}.users u ON u.id = n.user_id
     WHERE n.entity = $1 AND n.entity_id = $2 ORDER BY n.created_at, n.id`,
    [entity, entityId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    body: r.body as string,
    user: r.user_name ? { name: r.user_name as string } : null,
    userId: (r.user_id as string | null) ?? null,
    createdAt: iso(r.created_at),
  }));
}

export async function bookingDetail(source: string, id: string) {
  if (!UUID.test(id) || (source !== "studio" && source !== "monday"))
    return null;
  const full = await fullRow(source, id);
  if (!full) return null;
  const row = full;
  const refunds = await refundsOf(source, id);
  const meta = (
    await pool.query(`SELECT * FROM ${S}.booking_meta WHERE source = $1 AND booking_id = $2`, [source, id])
  ).rows[0];
  const extra = {
    roomId: full.roomId,
    kind: full.kind,
    attendees: full.attendees,
    origin: full.origin,
    staffNotes: await notesOf("booking", `${source}:${id}`),
    refunds: refunds.items,
    refunded: refunds.refunded,
    refundable: Math.max(0, full.amountPaid - refunds.refunded),
    reminderSentAt: iso(meta?.reminder_sent_at),
    outcomeAt: iso(meta?.outcome_at),
  };
  if (source === "studio") {
    const { rows } = await pool.query(
      `SELECT * FROM ${S}.bookings WHERE id = $1`,
      [id],
    );
    const b = rows[0];
    const names = new Map(
      (await pool.query(`SELECT id, name FROM ${S}.addons`)).rows.map((a) => [
        a.id as string,
        a.name as string,
      ]),
    );
    return {
      ...row,
      ...extra,
      notes: b.notes,
      addons: ((b.addons ?? []) as string[]).map((a) => names.get(a) ?? a),
      payment: {
        provider: b.payment_provider,
        sessionId: b.payment_session_id,
        amountPaid: full.amountPaid,
      },
      balanceDue: Math.max(0, Number(b.subtotal_cents) - full.amountPaid),
      emailSentAt: iso(b.email_sent_at),
    };
  }
  const { rows } = await pool.query(
    `SELECT m.*, o.delivered_at FROM ${M}.bookings m LEFT JOIN ${M}.notification_outbox o ON o.booking_id = m.id WHERE m.id = $1`,
    [id],
  );
  const m = rows[0];
  return {
    ...row,
    ...extra,
    notes: m.notes,
    addons: [],
    payment: {
      provider: "stripe",
      sessionId: m.stripe_session_id,
      amountPaid: full.amountPaid,
    },
    balanceDue: 0,
    emailSentAt: m.delivered_at
      ? new Date(Number(m.delivered_at)).toISOString()
      : null,
  };
}

/**
 * Cancel a booking and free its slot (no refund — that is done in Stripe).
 * Studio: status 'cancelled' (only confirmed / held bookings block a slot), under
 * the room+day lock. Monday: occupancy rows deleted (what expiry does) under the
 * ledger's date lock, then the shared room+day lock — the same order reserve()
 * takes them in, so no deadlock.
 */
export async function cancelBooking(
  source: string,
  id: string,
  onCommit: (
    c: Queryable,
    row: ReturnType<typeof toBookingRow>,
  ) => Promise<void>,
) {
  if (!UUID.test(id) || (source !== "studio" && source !== "monday"))
    return null;
  return tx(async (c) => {
    if (source === "studio") {
      const { rows } = await c.query(
        `SELECT room_id, date FROM ${S}.bookings WHERE id = $1`,
        [id],
      );
      if (!rows[0]) return null;
      await lockRoomDay(c, rows[0].room_id, rows[0].date);
      const cur = (
        await c.query(
          `SELECT status FROM ${S}.bookings WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (cur.status === "cancelled" || cur.status === "expired")
        throw new HttpError(
          400,
          "This booking is already cancelled or expired.",
        );
      await c.query(
        `UPDATE ${S}.bookings SET status = 'cancelled', hold_expires_at = NULL, updated_at = now() WHERE id = $1`,
        [id],
      );
    } else {
      const { rows } = await c.query(
        `SELECT date FROM ${M}.bookings WHERE id = $1`,
        [id],
      );
      if (!rows[0]) return null;
      const date = rows[0].date as string;
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `${M}:${date}`,
      ]);
      if (config.mondayRoomId) await lockRoomDay(c, config.mondayRoomId, date);
      const cur = (
        await c.query(
          `SELECT status FROM ${M}.bookings WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (cur.status === "cancelled" || cur.status === "expired")
        throw new HttpError(
          400,
          "This booking is already cancelled or expired.",
        );
      await c.query(`DELETE FROM ${M}.occupancy WHERE booking_id = $1`, [id]);
      await c.query(
        `DELETE FROM ${M}.notification_outbox WHERE booking_id = $1 AND delivered_at IS NULL`,
        [id],
      );
      await c.query(
        `UPDATE ${M}.bookings SET status = 'cancelled' WHERE id = $1`,
        [id],
      );
    }
    const row = (await oneRow(source, id, c))!;
    await onCommit(c, row);
    return row;
  });
}
