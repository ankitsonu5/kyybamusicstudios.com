// Users (admin only), bookings + form submissions (admin only) and the activity log.
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config.ts";
import { pool, tx } from "../../db.ts";
import { C } from "../schema.ts";
import {
  HttpError,
  fieldError,
  like,
  list,
  notFound,
  paging,
  parse,
  str,
  uuidId,
} from "../http.ts";
import { audit, requirePermission } from "../auth.ts";
import { hashPassword, passwordProblem } from "../password.ts";
import { bookingDetail, cancelBooking, listBookingRows } from "../bookings.ts";
import { auditRows } from "./content.ts";

export const adminOnlyRoutes = Router();

// ── users ───────────────────────────────────────────────────────────────────
const users = requirePermission("users");
type Row = Record<string, any>;
const toUser = (r: Row) => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role,
  active: r.active,
  lastLoginAt: r.last_login_at,
  createdAt: r.created_at,
});

adminOnlyRoutes.get("/users", users, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM ${C}.users ORDER BY lower(name), email`,
  );
  res.json(rows.map(toUser));
});

const roleSchema = z.enum(["admin", "editor"], "Choose admin or editor.");

adminOnlyRoutes.post("/users", users, async (req, res) => {
  const d = parse(
    z.object({
      email: z
        .string()
        .trim()
        .toLowerCase()
        .max(254)
        .pipe(z.email("Enter a valid email address.")),
      name: z.string().trim().min(1, "Enter a name.").max(200),
      role: roleSchema,
      password: z.string().max(200),
    }),
    req.body,
  );
  const problem = passwordProblem(d.password);
  if (problem) throw fieldError("password", problem);
  const hash = await hashPassword(d.password);
  const row = await tx(async (c) => {
    if (
      (await c.query(`SELECT 1 FROM ${C}.users WHERE email = $1`, [d.email]))
        .rowCount
    )
      throw fieldError("email", "A user with this email already exists.");
    const r = (
      await c.query(
        `INSERT INTO ${C}.users (email, name, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING *`,
        [d.email, d.name, d.role, hash],
      )
    ).rows[0];
    await audit(
      c,
      req.adminUser!.id,
      "user.create",
      "user",
      r.id,
      `${d.email} (${d.role})`,
    );
    return r;
  });
  res.status(201).json(toUser(row));
});

adminOnlyRoutes.patch("/users/:id", users, async (req, res) => {
  const id = uuidId(req);
  const d = parse(
    z
      .object({
        name: z.string().trim().min(1, "Enter a name.").max(200),
        role: roleSchema,
        active: z.boolean(),
      })
      .partial(),
    req.body,
  );
  const row = await tx(async (c) => {
    // Serialise admin changes so two admins can't demote each other at once.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${C}:users`,
    ]);
    const prev = (
      await c.query(`SELECT * FROM ${C}.users WHERE id = $1 FOR UPDATE`, [id])
    ).rows[0];
    if (!prev) throw notFound("User");
    const role = d.role ?? prev.role;
    const active = d.active ?? prev.active;
    const losesAdmin =
      prev.role === "admin" && prev.active && (role !== "admin" || !active);
    if (losesAdmin && id === req.adminUser!.id)
      throw new HttpError(
        400,
        "You can't remove your own admin access or deactivate yourself.",
      );
    if (losesAdmin) {
      const n = Number(
        (
          await c.query(
            `SELECT count(*) AS n FROM ${C}.users WHERE role = 'admin' AND active AND id <> $1`,
            [id],
          )
        ).rows[0].n,
      );
      if (n === 0)
        throw new HttpError(
          400,
          "There must always be at least one active admin.",
        );
    }
    const r = (
      await c.query(
        `UPDATE ${C}.users SET name = $1, role = $2, active = $3, updated_at = now() WHERE id = $4 RETURNING *`,
        [d.name ?? prev.name, role, active, id],
      )
    ).rows[0];
    if (role !== prev.role || active !== prev.active)
      await c.query(`DELETE FROM ${C}.sessions WHERE user_id = $1`, [id]);
    const changes = [
      d.name !== undefined && d.name !== prev.name ? `name` : "",
      role !== prev.role ? `role ${prev.role} → ${role}` : "",
      active !== prev.active ? (active ? "activated" : "deactivated") : "",
    ].filter(Boolean);
    await audit(
      c,
      req.adminUser!.id,
      "user.update",
      "user",
      id,
      `${prev.email}: ${changes.join(", ") || "no change"}`,
    );
    return r;
  });
  res.json(toUser(row));
});

adminOnlyRoutes.post("/users/:id/sign-out", users, async (req, res) => {
  const id = uuidId(req);
  await tx(async (c) => {
    const u = (
      await c.query(`SELECT email FROM ${C}.users WHERE id = $1`, [id])
    ).rows[0];
    if (!u) throw notFound("User");
    await c.query(`DELETE FROM ${C}.sessions WHERE user_id = $1`, [id]);
    await audit(c, req.adminUser!.id, "user.sign-out", "user", id, u.email);
  });
  res.json({ ok: true });
});

// ── activity ────────────────────────────────────────────────────────────────
adminOnlyRoutes.get("/audit", requirePermission("audit"), async (req, res) => {
  const { page, pageSize, offset } = paging(req, 50, 200);
  const { items, total } = await auditRows(pageSize, offset);
  res.json(list(items, total, page, pageSize));
});

// ── bookings ────────────────────────────────────────────────────────────────
const bookings = requirePermission("bookings");
const DATE = /^\d{4}-\d{2}-\d{2}$/;

adminOnlyRoutes.get("/bookings", bookings, async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const source = str(req, "source");
  const from = str(req, "from");
  const to = str(req, "to");
  const r = await listBookingRows({
    source: source === "studio" || source === "monday" ? source : undefined,
    status: str(req, "status", 40),
    from: from && DATE.test(from) ? from : undefined,
    to: to && DATE.test(to) ? to : undefined,
    q: str(req, "q", 200),
    limit: pageSize,
    offset,
    order: str(req, "sort") === "date" ? "asc" : "desc",
  });
  res.json(list(r.items, r.total, page, pageSize));
});

adminOnlyRoutes.get("/bookings/:source/:id", bookings, async (req, res) => {
  const b = await bookingDetail(
    String(req.params.source),
    String(req.params.id),
  );
  if (!b) throw notFound("Booking");
  res.json(b);
});

adminOnlyRoutes.post(
  "/bookings/:source/:id/cancel",
  bookings,
  async (req, res) => {
    const row = await cancelBooking(
      String(req.params.source),
      String(req.params.id),
      (c, b) =>
        audit(
          c,
          req.adminUser!.id,
          "booking.cancel",
          `booking:${b.source}`,
          b.id,
          `${b.reference} ${b.date} ${b.startTime} ${b.name}`,
        ),
    );
    if (!row) throw notFound("Booking");
    res.json(row);
  },
);

adminOnlyRoutes.get("/form-submissions", bookings, async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const q = str(req, "q");
  const { rows } = await pool.query(
    `SELECT id, form, page, data, created_at, count(*) OVER () AS total_count FROM ${config.bookingSchema}.form_submissions
     WHERE ($1::text IS NULL OR form ILIKE $1 OR data::text ILIKE $1) ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [q ? like(q) : null, pageSize, offset],
  );
  const items = rows.map((r) => ({
    id: Number(r.id),
    form: r.form,
    page: r.page,
    data: r.data,
    createdAt: r.created_at,
  }));
  res.json(
    list(items, rows[0] ? Number(rows[0].total_count) : 0, page, pageSize),
  );
});
