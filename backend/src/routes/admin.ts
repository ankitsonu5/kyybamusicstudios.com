import { Router, type NextFunction, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import { db, getBooking, listAddons, listRooms, setBookingStatus, toBooking } from "../db.ts";

export const admin = Router();

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const token = (req.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const expected = config.adminToken;
  const ok =
    expected.length >= 16 && expected !== "change-me" && token.length === expected.length && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  if (!ok) return res.status(401).json({ error: "Unauthorized" });
  next();
}
admin.use(requireAdmin);

// GET /api/admin/bookings?status=confirmed&from=2026-12-01
admin.get("/bookings", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const from = typeof req.query.from === "string" ? req.query.from : "0000-00-00";
  const rows = db
    .prepare(`SELECT * FROM bookings WHERE date >= ? AND (? IS NULL OR status = ?) ORDER BY date, start_minute LIMIT 500`)
    .all(from, status, status);
  res.json(rows.map(toBooking));
});

admin.post("/bookings/:id/cancel", (req, res) => {
  const b = getBooking(req.params.id);
  if (!b) return res.status(404).json({ error: "Not found" });
  setBookingStatus(b.id, "cancelled");
  // Refunds are issued from the Stripe dashboard (keeps money movement manual & auditable).
  res.json(getBooking(b.id));
});

admin.get("/submissions", (req, res) => {
  const form = typeof req.query.form === "string" ? req.query.form : null;
  const rows = db
    .prepare(`SELECT * FROM form_submissions WHERE (? IS NULL OR form = ?) ORDER BY id DESC LIMIT 500`)
    .all(form, form)
    .map((r) => ({ ...r, data: JSON.parse(r.data as string) }));
  res.json(rows);
});

admin.get("/rooms", (_req, res) => res.json({ rooms: listRooms(true), addons: listAddons(true) }));

const roomPatch = z
  .object({
    name: z.string().min(1),
    subtitle: z.string(),
    description: z.string(),
    image: z.string(),
    hourlyRateCents: z.number().int().min(0),
    minHours: z.number().int().min(1),
    maxHours: z.number().int().min(1),
    openMinute: z.number().int().min(0).max(1440),
    closeMinute: z.number().int().min(0).max(1440),
    capacity: z.string(),
    active: z.boolean(),
  })
  .partial();

const COLS: Record<string, string> = {
  name: "name",
  subtitle: "subtitle",
  description: "description",
  image: "image",
  hourlyRateCents: "hourly_rate_cents",
  minHours: "min_hours",
  maxHours: "max_hours",
  openMinute: "open_minute",
  closeMinute: "close_minute",
  capacity: "capacity",
  active: "active",
};

admin.patch("/rooms/:id", (req, res) => {
  const parsed = roomPatch.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid body" });
  const entries = Object.entries(parsed.data);
  if (!entries.length) return res.status(400).json({ error: "Nothing to update" });
  const sets = entries.map(([k]) => `${COLS[k]} = ?`).join(", ");
  const values = entries.map(([, v]) => (typeof v === "boolean" ? (v ? 1 : 0) : v)) as (string | number)[];
  const r = db.prepare(`UPDATE rooms SET ${sets} WHERE id = ?`).run(...values, req.params.id);
  if (r.changes === 0) return res.status(404).json({ error: "Not found" });
  res.json(listRooms(true).find((x) => x.id === req.params.id));
});
