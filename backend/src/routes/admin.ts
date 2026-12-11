import { Router, type NextFunction, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import { getBooking, listAddons, listBookings, listFormSubmissions, listRooms, setBookingStatus, updateRoom } from "../db.ts";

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
admin.get("/bookings", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const from = typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : "1970-01-01";
  res.json(await listBookings(from, status));
});

admin.post("/bookings/:id/cancel", async (req, res) => {
  const b = await getBooking(req.params.id);
  if (!b) return res.status(404).json({ error: "Not found" });
  await setBookingStatus(b.id, "cancelled");
  // Refunds are issued from the Stripe dashboard (keeps money movement manual & auditable).
  res.json(await getBooking(b.id));
});

admin.get("/submissions", async (req, res) => {
  const form = typeof req.query.form === "string" ? req.query.form : null;
  res.json(await listFormSubmissions(form));
});

admin.get("/rooms", async (_req, res) => res.json({ rooms: await listRooms(true), addons: await listAddons(true) }));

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

admin.patch("/rooms/:id", async (req, res) => {
  const parsed = roomPatch.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid body" });
  const entries = Object.entries(parsed.data);
  if (!entries.length) return res.status(400).json({ error: "Nothing to update" });
  const cols = Object.fromEntries(entries.map(([k, v]) => [COLS[k], v as string | number | boolean]));
  if (!(await updateRoom(req.params.id, cols))) return res.status(404).json({ error: "Not found" });
  res.json((await listRooms(true)).find((x) => x.id === req.params.id));
});
