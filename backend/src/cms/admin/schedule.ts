// Scheduling admin API (replaces Thryv): calendar, blocks, staff bookings and
// booking actions, rooms & services, customers, leads, reminders settings.
// Permissions: "bookings" (admins + editors) for the front desk; "payments"
// (admins) for refunds, prices and price overrides; "settings" for reminders.
import { Router, type Request } from "express";
import { z } from "zod";
import { config } from "../../config.ts";
import { getRoom, listRooms, pool, toRoom, tx } from "../../db.ts";
import {
  computeSlots,
  isValidDate,
  studioNow,
  daysBetween,
} from "../../lib/booking-rules.ts";
import { busyFor } from "../../lib/schedule.ts";
import { expireCheckout } from "../../lib/payments.ts";
import {
  DEFAULT_REMINDERS,
  kickMailer,
  reminderSettings,
  sendPaymentLink,
} from "../../lib/mailer.ts";
import { audit, permissionsFor, requirePermission } from "../auth.ts";
import { C } from "../schema.ts";
import {
  HttpError,
  UUID,
  forbidden,
  iso,
  list,
  notFound,
  paging,
  parse,
  str,
} from "../http.ts";
import { UNION, bookingDetail, cancelBooking, toFullRow } from "../bookings.ts";
import {
  PAYMENT_LINK_HOURS,
  createBlocks,
  createManualBooking,
  deleteBlock,
  refundBooking,
  rescheduleBooking,
  resendConfirmation,
  setOutcome,
} from "../booking-actions.ts";
import {
  LEAD_STATUSES,
  allTags,
  csv,
  getCustomer,
  getLead,
  listCustomers,
  listLeads,
  upsertCustomer,
} from "../customers.ts";

export const scheduleRoutes = Router();
const S = config.bookingSchema;
const bookings = requirePermission("bookings");
const payments = requirePermission("payments");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{1,2}:\d{2}$/;
const uid = (req: Request) => req.adminUser!.id;
const can = (req: Request, p: "payments" | "settings") =>
  permissionsFor(req.adminUser!.role).includes(p);

function sourceId(req: Request): { source: "studio" | "monday"; id: string } {
  const source = String(req.params.source);
  const id = String(req.params.id);
  if ((source !== "studio" && source !== "monday") || !UUID.test(id))
    throw notFound("Booking");
  return { source, id: id.toLowerCase() };
}
const describe = (b: {
  reference: string;
  date: string;
  startTime: string;
  name: string;
}) => `${b.reference} ${b.date} ${b.startTime} ${b.name}`;

// ── calendar ────────────────────────────────────────────────────────────────
// GET /calendar?from=YYYY-MM-DD&to=YYYY-MM-DD (≤ 62 days) → resources, events, blocks
scheduleRoutes.get("/calendar", bookings, async (req, res) => {
  const today = studioNow().date;
  const from = str(req, "from") ?? today;
  const to = str(req, "to") ?? from;
  if (
    !DATE.test(from) ||
    !DATE.test(to) ||
    !isValidDate(from) ||
    !isValidDate(to) ||
    daysBetween(from, to) < 0
  )
    throw new HttpError(400, "Choose a valid date range.");
  if (daysBetween(from, to) > 62)
    throw new HttpError(400, "Show at most 62 days at a time.");
  const withCancelled = str(req, "cancelled") === "1";
  const rooms = await listRooms(true);
  const events = (
    await pool.query(
      `SELECT * FROM (${UNION}) x WHERE date BETWEEN $1::date AND $2::date
         AND status IN ('confirmed','completed','no_show','pending_payment','payment_review'${withCancelled ? ",'cancelled'" : ""})
       ORDER BY date, start_minute`,
      [from, to],
    )
  ).rows.map((r) => {
    const b = toFullRow(r);
    return {
      ...b,
      resourceId: b.kind === "monday" ? "monday-madness" : b.roomId,
    };
  });
  const blocks = (
    await pool.query(
      `SELECT k.*, u.name AS user_name FROM ${S}.blocks k LEFT JOIN ${C}.users u ON u.id = k.created_by
       WHERE k.date BETWEEN $1::date AND $2::date ORDER BY k.date, k.start_minute`,
      [from, to],
    )
  ).rows.map(toBlock);
  res.json({
    from,
    to,
    today,
    timezone: config.timezone,
    mondayRoomId: config.mondayRoomId || null,
    resources: [
      ...rooms.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        color: r.color || "#52525b",
        active: r.active,
        seats: r.seats,
        occupiesRoomId: r.occupiesRoomId,
        openMinute: r.openMinute,
        closeMinute: r.closeMinute,
      })),
      ...(config.mondayRoomId
        ? [
            {
              id: "monday-madness",
              name: "Monday Madness",
              kind: "monday",
              color: "#ca8a04",
              active: true,
              seats: 1,
              occupiesRoomId: config.mondayRoomId,
              openMinute: 540,
              closeMinute: 1320,
            },
          ]
        : []),
    ],
    events,
    blocks,
  });
});

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const toBlock = (r: Record<string, any>) => ({
  id: r.id as string,
  roomId: (r.room_id as string | null) ?? null,
  date: r.date as string,
  startTime: hhmm(Number(r.start_minute)),
  endTime: hhmm(Number(r.end_minute)),
  kind: r.kind as string,
  reason: r.reason as string,
  user: r.user_name ? { name: r.user_name as string } : null,
  createdAt: iso(r.created_at),
});

// ── blocks ──────────────────────────────────────────────────────────────────
const blockBody = z.object({
  roomId: z.string().trim().max(60).nullable().default(null),
  date: z.string().regex(DATE, "Choose a date."),
  dateTo: z.string().regex(DATE).optional().or(z.literal("")),
  startTime: z.string().regex(TIME, "Choose a start time.").default("00:00"),
  endTime: z.string().regex(TIME, "Choose an end time.").default("24:00"),
  kind: z.enum(["closure", "maintenance", "hold", "other"]).default("closure"),
  reason: z.string().trim().max(300).default(""),
  force: z.boolean().default(false),
});
scheduleRoutes.post("/blocks", bookings, async (req, res) => {
  const d = parse(blockBody, req.body);
  const r = await createBlocks(
    { ...d, roomId: d.roomId || null, dateTo: d.dateTo || undefined },
    uid(req),
  );
  const where = d.roomId
    ? ((await getRoom(d.roomId))?.name ?? d.roomId)
    : "everything";
  await audit(
    pool,
    uid(req),
    "block.create",
    "block",
    r.ids[0] ?? "",
    `${where}: ${d.date}${r.days > 1 ? `…${d.dateTo}` : ""} ${d.startTime}–${d.endTime} ${d.kind}${d.reason ? ` (${d.reason})` : ""}${r.conflicts ? `, over ${r.conflicts} booking(s)` : ""}`,
  );
  res.status(201).json(r);
});
scheduleRoutes.delete("/blocks/:id", bookings, async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) throw notFound("Block");
  const b = await deleteBlock(id);
  if (!b) throw notFound("Block");
  await audit(
    pool,
    uid(req),
    "block.delete",
    "block",
    id,
    `${b.room_id ?? "everything"} ${b.date} ${hhmm(b.start_minute)}–${hhmm(b.end_minute)}`,
  );
  res.json({ ok: true });
});

// ── availability for staff (manual booking, reschedule) ─────────────────────
// GET /schedule/availability?room=&date=&duration=&attendees=&exclude=studio:<id>
scheduleRoutes.get("/schedule/availability", bookings, async (req, res) => {
  const room = await getRoom(str(req, "room") ?? "");
  const date = str(req, "date") ?? "";
  if (!room) throw notFound("Room");
  if (!isValidDate(date)) throw new HttpError(400, "Choose a valid date.");
  const duration =
    Number(str(req, "duration")) ||
    (room.kind === "service"
      ? (room.durationMinutes ?? 60)
      : room.minHours * 60);
  if (!Number.isInteger(duration) || duration < 15 || duration > 1440)
    throw new HttpError(400, "Invalid length.");
  const attendees = Math.max(1, Number(str(req, "attendees")) || 1);
  const [xs, xi] = (str(req, "exclude") ?? "").split(":");
  const exclude =
    (xs === "studio" || xs === "monday") && xi && UUID.test(xi)
      ? ({ source: xs, id: xi } as const)
      : undefined;
  const slots = computeSlots(
    room,
    date,
    duration,
    await busyFor(room, date, pool, exclude),
    undefined,
    { staff: true, attendees },
  );
  res.json({
    room: room.id,
    date,
    durationMinutes: duration,
    attendees,
    slots,
  });
});

// ── manual booking (phone / walk-in) ────────────────────────────────────────
const manualBody = z.object({
  roomId: z.string().trim().min(1, "Choose a room or service."),
  date: z.string().regex(DATE, "Choose a date."),
  startTime: z.string().regex(TIME, "Choose a start time."),
  durationMinutes: z.number().int().min(15).max(1440).optional(),
  attendees: z.number().int().min(1).max(500).default(1),
  name: z.string().trim().min(1, "Enter the customer's name.").max(120),
  email: z
    .union([z.literal(""), z.email("Enter a valid email address.").max(200)])
    .default(""),
  phone: z.string().trim().max(40).default(""),
  notes: z.string().trim().max(2000).default(""),
  payment: z.enum(["cash", "offline", "other", "pay_later", "payment_link"]),
  amountCents: z.number().int().min(0).max(10_000_000).optional(),
  sendConfirmation: z.boolean().default(true),
});
scheduleRoutes.post("/bookings/manual", bookings, async (req, res) => {
  const d = parse(manualBody, req.body);
  if (d.amountCents !== undefined && !can(req, "payments"))
    throw new HttpError(403, "Only admins can change the price.");
  const r = await createManualBooking(d, uid(req));
  await audit(
    pool,
    uid(req),
    "booking.create",
    "booking:studio",
    r.booking.id,
    `${r.booking.reference} ${r.room.name} ${r.booking.date} ${hhmm(r.booking.startMinute)} ${r.booking.customerName} (${d.payment}${d.amountCents !== undefined ? `, price ${(d.amountCents / 100).toFixed(2)}` : ""})`,
  );
  let emailError: string | null = null;
  if (r.checkoutUrl) {
    try {
      await sendPaymentLink(
        r.booking.id,
        r.checkoutUrl,
        new Date(Date.now() + PAYMENT_LINK_HOURS * 3600_000),
      );
    } catch (e) {
      emailError = (e as Error).message;
    }
  } else kickMailer();
  res
    .status(201)
    .json({
      booking: await bookingDetail("studio", r.booking.id),
      checkoutUrl: r.checkoutUrl,
      emailError,
    });
});

// ── booking actions ─────────────────────────────────────────────────────────
const rescheduleBody = z.object({
  date: z.string().regex(DATE, "Choose a date."),
  startTime: z.string().regex(TIME, "Choose a start time."),
  roomId: z.string().trim().max(60).optional(),
  durationMinutes: z.number().int().min(15).max(1440).optional(),
  notify: z.boolean().default(true),
});
scheduleRoutes.post(
  "/bookings/:source/:id/reschedule",
  bookings,
  async (req, res) => {
    const { source, id } = sourceId(req);
    const d = parse(rescheduleBody, req.body);
    if (source === "monday" && (d.roomId || d.durationMinutes))
      throw new HttpError(
        400,
        "Monday Madness sessions keep their room and length.",
      );
    const r = await rescheduleBooking(source, id, d);
    if (!r) throw notFound("Booking");
    await audit(
      pool,
      uid(req),
      "booking.reschedule",
      `booking:${source}`,
      id,
      `${r.before.reference} ${r.before.date} ${r.before.startTime} ${r.before.room} → ${r.after.date} ${r.after.startTime} ${r.after.room}`,
    );
    if (d.notify) kickMailer();
    res.json(await bookingDetail(source, id));
  },
);

scheduleRoutes.post(
  "/bookings/:source/:id/outcome",
  bookings,
  async (req, res) => {
    const { source, id } = sourceId(req);
    const d = parse(
      z.object({ outcome: z.enum(["completed", "no_show"]).nullable() }),
      req.body,
    );
    const r = await setOutcome(source, id, d.outcome, uid(req));
    if (!r) throw notFound("Booking");
    await audit(
      pool,
      uid(req),
      "booking.outcome",
      `booking:${source}`,
      id,
      `${describe(r)}: ${d.outcome ?? "cleared"}`,
    );
    res.json(await bookingDetail(source, id));
  },
);

scheduleRoutes.post(
  "/bookings/:source/:id/resend-confirmation",
  bookings,
  async (req, res) => {
    const { source, id } = sourceId(req);
    const r = await resendConfirmation(source, id);
    if (!r) throw notFound("Booking");
    await audit(
      pool,
      uid(req),
      "booking.resend",
      `booking:${source}`,
      id,
      `${describe(r)} → ${r.email}`,
    );
    kickMailer();
    res.json({ ok: true, queued: true });
  },
);

scheduleRoutes.post(
  "/bookings/:source/:id/refund",
  payments,
  async (req, res) => {
    const { source, id } = sourceId(req);
    const d = parse(
      z.object({
        amountCents: z.number().int().positive("Enter an amount above $0."),
        reason: z.string().trim().max(500).default(""),
        cancel: z.boolean().default(false),
      }),
      req.body,
    );
    const r = await refundBooking(source, id, d, uid(req));
    if (!r) throw notFound("Booking");
    await audit(
      pool,
      uid(req),
      "booking.refund",
      `booking:${source}`,
      id,
      `${describe(r.row)}: ${(d.amountCents / 100).toFixed(2)} ${r.row.currency.toUpperCase()} via ${r.method}${d.reason ? ` (${d.reason})` : ""}`,
    );
    if (
      d.cancel &&
      ["confirmed", "completed", "no_show", "pending_payment"].includes(
        r.row.status,
      )
    )
      await cancelBooking(source, id, (c, b) =>
        audit(
          c,
          uid(req),
          "booking.cancel",
          `booking:${source}`,
          id,
          describe(b),
        ),
      );
    res.json(await bookingDetail(source, id));
  },
);

// Cancel with Stripe clean-up (the original cancel route stays for compatibility).
scheduleRoutes.post(
  "/bookings/:source/:id/cancel",
  bookings,
  async (req, res, next) => {
    const { source, id } = sourceId(req);
    if (source === "studio") {
      const b = (
        await pool.query(
          `SELECT status, payment_session_id FROM ${S}.bookings WHERE id = $1`,
          [id],
        )
      ).rows[0];
      if (b?.status === "pending_payment")
        void expireCheckout(b.payment_session_id);
    }
    next();
  },
);

// ── notes ───────────────────────────────────────────────────────────────────
const noteBody = z.object({
  body: z.string().trim().min(1, "Write a note.").max(5000),
});
async function addNote(
  req: Request,
  entity: "booking" | "customer" | "lead",
  entityId: string,
  label: string,
) {
  const d = parse(noteBody, req.body);
  const r = (
    await pool.query(
      `INSERT INTO ${S}.notes (entity, entity_id, body, user_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [entity, entityId, d.body, uid(req)],
    )
  ).rows[0];
  await audit(
    pool,
    uid(req),
    "note.create",
    entity,
    entityId,
    `${label}: ${d.body.slice(0, 120)}`,
  );
  return Number(r.id);
}
scheduleRoutes.post(
  "/bookings/:source/:id/notes",
  bookings,
  async (req, res) => {
    const { source, id } = sourceId(req);
    const b = await bookingDetail(source, id);
    if (!b) throw notFound("Booking");
    await addNote(req, "booking", `${source}:${id}`, b.reference);
    res.status(201).json((await bookingDetail(source, id))!.staffNotes);
  },
);
scheduleRoutes.delete("/notes/:id", bookings, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw notFound("Note");
  const n = (await pool.query(`SELECT * FROM ${S}.notes WHERE id = $1`, [id]))
    .rows[0];
  if (!n) throw notFound("Note");
  if (n.user_id !== uid(req) && req.adminUser!.role !== "admin")
    throw forbidden();
  await pool.query(`DELETE FROM ${S}.notes WHERE id = $1`, [id]);
  await audit(
    pool,
    uid(req),
    "note.delete",
    n.entity,
    n.entity_id,
    String(n.body).slice(0, 120),
  );
  res.json({ ok: true });
});

// ── rooms & services ────────────────────────────────────────────────────────
scheduleRoutes.get("/resources", bookings, async (_req, res) => {
  res.json(await listRooms(true));
});

const resourceFields = {
  name: z.string().trim().min(1, "Enter a name.").max(200),
  subtitle: z.string().trim().max(200),
  description: z.string().trim().max(2000),
  image: z.string().trim().max(500),
  capacity: z.string().trim().max(100),
  color: z.string().regex(/^#[0-9a-f]{6}$/i, "Use a colour like #c81e15."),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
  hourlyRateCents: z.number().int().min(0).max(10_000_000),
  priceCents: z.number().int().min(0).max(10_000_000).nullable(),
  minHours: z.number().int().min(1).max(24),
  maxHours: z.number().int().min(1).max(24),
  durationMinutes: z.number().int().min(15).max(1440).nullable(),
  slotStepMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  openMinute: z.number().int().min(0).max(1440),
  closeMinute: z.number().int().min(0).max(1440),
  openDays: z.array(z.number().int().min(0).max(6)).max(7),
  seats: z.number().int().min(1).max(500),
  occupiesRoomId: z.string().trim().max(60).nullable(),
};
const COLS: Record<string, string> = {
  name: "name",
  subtitle: "subtitle",
  description: "description",
  image: "image",
  capacity: "capacity",
  color: "color",
  active: "active",
  sortOrder: "sort_order",
  hourlyRateCents: "hourly_rate_cents",
  priceCents: "price_cents",
  minHours: "min_hours",
  maxHours: "max_hours",
  durationMinutes: "duration_minutes",
  slotStepMinutes: "slot_step_minutes",
  openMinute: "open_minute",
  closeMinute: "close_minute",
  openDays: "open_days",
  seats: "seats",
  occupiesRoomId: "occupies_room_id",
};
/** Fields only admins may change. */
const MONEY_FIELDS = ["hourlyRateCents", "priceCents"];

async function checkResource(r: ReturnType<typeof toRoom>) {
  const fields: Record<string, string> = {};
  if (r.closeMinute <= r.openMinute)
    fields.closeMinute = "Closing time must be after opening time.";
  if (r.maxHours < r.minHours)
    fields.maxHours = "Must be at least the minimum.";
  if (r.kind === "service" && !r.durationMinutes)
    fields.durationMinutes = "Enter the length of one appointment.";
  if (r.kind === "room" && r.seats !== 1)
    fields.seats = "A room is booked by one party at a time.";
  if (r.occupiesRoomId) {
    const o = await getRoom(r.occupiesRoomId);
    if (r.kind !== "service" || !o || o.kind !== "room" || o.id === r.id)
      fields.occupiesRoomId = "Choose a studio room (services only).";
  }
  if (Object.keys(fields).length)
    throw new HttpError(400, "Please correct the highlighted fields.", fields);
}

scheduleRoutes.patch("/resources/:id", bookings, async (req, res) => {
  const d = parse(z.object(resourceFields).partial(), req.body);
  const entries = Object.entries(d).filter(([, v]) => v !== undefined);
  if (!entries.length) throw new HttpError(400, "Nothing to update.");
  if (entries.some(([k]) => MONEY_FIELDS.includes(k)) && !can(req, "payments"))
    throw new HttpError(403, "Only admins can change prices.");
  const id = String(req.params.id);
  const updated = await tx(async (c) => {
    const prev = (
      await c.query(`SELECT * FROM ${S}.rooms WHERE id = $1 FOR UPDATE`, [id])
    ).rows[0];
    if (!prev) throw notFound("Room");
    const sets = entries.map(([k], i) => `${COLS[k]} = $${i + 1}`).join(", ");
    const row = (
      await c.query(
        `UPDATE ${S}.rooms SET ${sets} WHERE id = $${entries.length + 1} RETURNING *`,
        [
          ...entries.map(([k, v]) => (k === "occupiesRoomId" ? v || null : v)),
          id,
        ],
      )
    ).rows[0];
    const r = toRoom(row);
    await checkResource(r);
    const before = toRoom(prev);
    const changed = entries
      .filter(
        ([k]) =>
          JSON.stringify((before as Record<string, unknown>)[k]) !==
          JSON.stringify((r as Record<string, unknown>)[k]),
      )
      .map(
        ([k]) =>
          `${k}: ${JSON.stringify((before as Record<string, unknown>)[k])} → ${JSON.stringify((r as Record<string, unknown>)[k])}`,
      );
    await audit(
      c,
      uid(req),
      "resource.update",
      "resource",
      id,
      `${r.name}: ${changed.join(", ") || "no change"}`,
    );
    return r;
  });
  res.json(updated);
});

scheduleRoutes.post("/resources", payments, async (req, res) => {
  const d = parse(
    z
      .object({
        id: z
          .string()
          .trim()
          .toLowerCase()
          .regex(
            /^[a-z0-9][a-z0-9-]{1,58}$/,
            "Use lower-case letters, numbers and dashes.",
          ),
        kind: z.enum(["room", "service"]).default("service"),
        ...resourceFields,
      })
      .partial({
        subtitle: true,
        description: true,
        image: true,
        capacity: true,
        color: true,
        active: true,
        sortOrder: true,
        hourlyRateCents: true,
        priceCents: true,
        minHours: true,
        maxHours: true,
        durationMinutes: true,
        slotStepMinutes: true,
        openMinute: true,
        closeMinute: true,
        openDays: true,
        seats: true,
        occupiesRoomId: true,
      }),
    req.body,
  );
  const r = await tx(async (c) => {
    if (
      (await c.query(`SELECT 1 FROM ${S}.rooms WHERE id = $1`, [d.id])).rowCount
    )
      throw new HttpError(400, "Please correct the highlighted fields.", {
        id: "This id is already used.",
      });
    const row = (
      await c.query(
        `INSERT INTO ${S}.rooms (id, kind, name, subtitle, description, image, hourly_rate_cents, min_hours, max_hours,
           open_minute, close_minute, capacity, active, sort_order, duration_minutes, price_cents, slot_step_minutes, open_days, color, seats, occupies_room_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
        [
          d.id,
          d.kind,
          d.name,
          d.subtitle ?? "",
          d.description ?? "",
          d.image ?? "",
          d.hourlyRateCents ?? 0,
          d.minHours ?? 1,
          d.maxHours ?? (d.kind === "room" ? 12 : 1),
          d.openMinute ?? 600,
          d.closeMinute ?? 1200,
          d.capacity ?? "",
          d.active ?? false,
          d.sortOrder ?? 50,
          d.kind === "service" ? (d.durationMinutes ?? 60) : null,
          d.priceCents ?? null,
          d.slotStepMinutes ?? (d.kind === "service" ? 30 : 60),
          d.openDays ?? [1, 2, 3, 4, 5, 6],
          d.color ?? "#52525b",
          d.seats ?? 1,
          d.occupiesRoomId || null,
        ],
      )
    ).rows[0];
    const room = toRoom(row);
    await checkResource(room);
    await audit(c, uid(req), "resource.create", "resource", room.id, room.name);
    return room;
  });
  res.status(201).json(r);
});

// ── customers ───────────────────────────────────────────────────────────────
scheduleRoutes.get("/customers", bookings, async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const r = await listCustomers({
    q: str(req, "q"),
    tag: str(req, "tag", 60),
    sort: str(req, "sort", 40),
    limit: pageSize,
    offset,
  });
  res.json({
    ...list(r.items, r.total, page, pageSize),
    tags: await allTags(),
  });
});
scheduleRoutes.get("/customers/export.csv", bookings, async (req, res) => {
  const r = await listCustomers({
    q: str(req, "q"),
    tag: str(req, "tag", 60),
    sort: "name",
    limit: 100_000,
    offset: 0,
  });
  await audit(
    pool,
    uid(req),
    "customer.export",
    "customer",
    "",
    `${r.total} customers`,
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="kyyba-customers-${studioNow().date}.csv"`,
  );
  res.send(
    csv(
      [
        "Name",
        "Email",
        "Phone",
        "Tags",
        "Bookings",
        "Total paid (USD)",
        "Last visit",
        "Next booking",
        "Form messages",
        "First seen",
      ],
      r.items.map((c) => [
        c.name,
        c.email,
        c.phone,
        c.tags,
        c.bookingCount,
        (c.totalPaid / 100).toFixed(2),
        c.lastVisit ?? "",
        c.nextVisit ?? "",
        c.leadCount,
        c.firstSeen?.slice(0, 10) ?? "",
      ]),
    ),
  );
});
const emailParam = (req: Request) => {
  const e = String(req.params.email ?? "")
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(e) || e.length > 254)
    throw notFound("Customer");
  return e;
};
scheduleRoutes.get("/customers/:email", bookings, async (req, res) => {
  const c = await getCustomer(emailParam(req));
  if (!c) throw notFound("Customer");
  res.json(c);
});
scheduleRoutes.patch("/customers/:email", bookings, async (req, res) => {
  const email = emailParam(req);
  const d = parse(
    z
      .object({
        name: z.string().trim().max(200),
        phone: z.string().trim().max(40),
        tags: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(30),
      })
      .partial(),
    req.body,
  );
  if (!(await getCustomer(email))) throw notFound("Customer");
  const c = await upsertCustomer(email, {
    ...d,
    tags: d.tags ? [...new Set(d.tags)] : undefined,
  });
  await audit(
    pool,
    uid(req),
    "customer.update",
    "customer",
    email,
    Object.keys(d).join(", "),
  );
  res.json(c);
});
scheduleRoutes.post("/customers/:email/notes", bookings, async (req, res) => {
  const email = emailParam(req);
  if (!(await getCustomer(email))) throw notFound("Customer");
  await addNote(req, "customer", email, email);
  res.status(201).json((await getCustomer(email))!.notes);
});

// ── leads (website form submissions) ────────────────────────────────────────
scheduleRoutes.get("/leads", bookings, async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const status = str(req, "status", 20);
  const r = await listLeads({
    q: str(req, "q"),
    status:
      status && (LEAD_STATUSES as readonly string[]).includes(status)
        ? status
        : undefined,
    form: str(req, "form", 60),
    limit: pageSize,
    offset,
  });
  res.json({ ...list(r.items, r.total, page, pageSize), forms: r.forms });
});
scheduleRoutes.get("/leads/export.csv", bookings, async (req, res) => {
  const r = await listLeads({
    q: str(req, "q"),
    status: str(req, "status", 20),
    form: str(req, "form", 60),
    limit: 100_000,
    offset: 0,
  });
  const keys = [...new Set(r.items.flatMap((l) => l.fields.map((f) => f.key)))];
  await audit(pool, uid(req), "lead.export", "lead", "", `${r.total} leads`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="kyyba-leads-${studioNow().date}.csv"`,
  );
  res.send(
    csv(
      [
        "Received",
        "Form",
        "Status",
        "Name",
        "Email",
        "Phone",
        "Page",
        ...keys.map(
          (k) =>
            r.items.flatMap((l) => l.fields).find((f) => f.key === k)!.label,
        ),
      ],
      r.items.map((l) => [
        l.createdAt ?? "",
        l.formLabel,
        l.status,
        l.name,
        l.email,
        l.phone,
        l.page,
        ...keys.map((k) => l.fields.find((f) => f.key === k)?.value ?? ""),
      ]),
    ),
  );
});
const leadId = (req: Request) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw notFound("Lead");
  return id;
};
scheduleRoutes.get("/leads/:id", bookings, async (req, res) => {
  const l = await getLead(leadId(req));
  if (!l) throw notFound("Lead");
  res.json(l);
});
scheduleRoutes.patch("/leads/:id", bookings, async (req, res) => {
  const id = leadId(req);
  const d = parse(z.object({ status: z.enum(LEAD_STATUSES) }), req.body);
  const prev = await getLead(id);
  if (!prev) throw notFound("Lead");
  await pool.query(
    `UPDATE ${S}.form_submissions SET status = $1, updated_at = now() WHERE id = $2`,
    [d.status, id],
  );
  await audit(
    pool,
    uid(req),
    "lead.update",
    "lead",
    id,
    `${prev.formLabel} ${prev.email || prev.name}: ${prev.status} → ${d.status}`,
  );
  res.json(await getLead(id));
});
scheduleRoutes.post("/leads/:id/notes", bookings, async (req, res) => {
  const id = leadId(req);
  if (!(await getLead(id))) throw notFound("Lead");
  await addNote(req, "lead", String(id), `lead ${id}`);
  res.status(201).json((await getLead(id))!.notes);
});

// ── today / upcoming (dashboard) ────────────────────────────────────────────
scheduleRoutes.get("/schedule/today", bookings, async (_req, res) => {
  const today = studioNow().date;
  const rows = (
    await pool.query(
      `SELECT * FROM (${UNION}) x WHERE date BETWEEN $1::date AND $1::date + 7
         AND status IN ('confirmed','completed','no_show','pending_payment','payment_review')
       ORDER BY date, start_minute LIMIT 200`,
      [today],
    )
  ).rows.map(toFullRow);
  const leads = Number(
    (
      await pool.query(
        `SELECT count(*) AS n FROM ${S}.form_submissions WHERE status = 'new'`,
      )
    ).rows[0].n,
  );
  res.json({
    today,
    sessions: rows.filter((r) => r.date === today),
    upcoming: rows.filter((r) => r.date !== today),
    newLeads: leads,
  });
});

// ── reminder settings ───────────────────────────────────────────────────────
const settings = requirePermission("settings");
scheduleRoutes.get(
  "/settings/booking-reminders",
  settings,
  async (_req, res) => {
    res.json(await reminderSettings());
  },
);
scheduleRoutes.put(
  "/settings/booking-reminders",
  settings,
  async (req, res) => {
    const d = parse(
      z.object({
        enabled: z.boolean(),
        hoursBefore: z.number().int().min(1).max(168),
        subject: z
          .string()
          .trim()
          .min(1, "Enter a subject.")
          .max(200)
          .default(DEFAULT_REMINDERS.subject),
        intro: z
          .string()
          .trim()
          .min(1, "Enter the message.")
          .max(3000)
          .default(DEFAULT_REMINDERS.intro),
      }),
      req.body,
    );
    await tx(async (c) => {
      await c.query(
        `INSERT INTO ${C}.settings (key, value, updated_by) VALUES ('booking-reminders', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [JSON.stringify(d), uid(req)],
      );
      await audit(
        c,
        uid(req),
        "settings.update",
        "settings",
        "booking-reminders",
        d.enabled ? `on, ${d.hoursBefore} h before` : "off",
      );
    });
    res.json(d);
  },
);
