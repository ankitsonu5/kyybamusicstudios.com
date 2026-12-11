/**
 * Monday Madness API, mounted at /api/monday. Same endpoints and behaviour as
 * the designer's standalone server (src/app.mjs in the handoff), moved under
 * /api/monday so it shares this backend and the site's origin.
 */
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.ts";
import {
  InputError,
  isId,
  validateCheckout,
  validateDate,
  validateHours,
} from "../monday/validation.mjs";
import {
  mondayBlocks,
  mondayLiveMode,
  mondayPayments,
  mondayPaymentsReady,
  mondayStore,
} from "../monday/service.ts";
import { ownBlockingBookings } from "../db.ts";
import { kickMailer } from "../lib/mailer.ts";

export const monday = Router();

const origin = new URL(config.frontendUrl).origin;
const secure = origin.startsWith("https:");
const cookieName = secure ? "__Host-kyyba_owner" : "kyyba_owner";
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function owner(req: Request): string | null {
  const matches = (req.headers.cookie ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(cookieName + "="));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? hash(token) : null;
}

type Booking = NonNullable<Awaited<ReturnType<typeof mondayStore.get>>>;
const publicBooking = (b: Booking) => ({
  id: b.id,
  date: b.date,
  start: b.start,
  hours: b.hours,
  total: b.amount,
  currency: b.currency,
  status: b.status,
  confirmedAt: b.confirmedAt,
  checkoutUrl: b.status === "pending" ? b.checkoutUrl : null,
});

monday.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
monday.use(
  rateLimit({
    windowMs: 60_000,
    limit: 150,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: "RATE_LIMITED",
      message: "Please wait a minute and try again.",
    },
  }),
);

monday.get("/bootstrap", (req, res) => {
  if (
    req.get("Sec-Fetch-Site") === "cross-site" ||
    (req.get("Origin") && req.get("Origin") !== origin)
  )
    return res.status(403).json({ error: "ORIGIN_REJECTED" });
  if (!owner(req))
    res.cookie(cookieName, randomBytes(32).toString("base64url"), {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
  res.json({
    testMode: !mondayLiveMode,
    currency: "usd",
    rate: 50,
    minHours: 2,
    maxHours: 8,
    bookingHorizonDays: 365,
  });
});

monday.get("/availability", async (req, res, next) => {
  try {
    if (
      typeof req.query.date !== "string" ||
      typeof req.query.hours !== "string"
    )
      throw new InputError("Provide a date and hours.");
    const date = validateDate(req.query.date);
    const hours = validateHours(req.query.hours);
    const busy = await mondayBlocks(date);
    // Sessions already sold for the shared room on the main /booking page.
    if (config.mondayRoomId)
      busy.push(...(await ownBlockingBookings(config.mondayRoomId, date)));
    const slots = [];
    for (let start = 540; start + hours * 60 <= 1320; start += 30)
      slots.push({
        start,
        available: !busy.some(
          (b) => start < b.endMinute && start + hours * 60 > b.startMinute,
        ),
      });
    res.json({ date, hours, slots });
  } catch (error) {
    next(error);
  }
});

const checkoutLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "RATE_LIMITED",
    message: "Too many payment attempts. Please wait and try again.",
  },
});

monday.post("/checkout", checkoutLimiter, async (req, res, next) => {
  try {
    if (req.get("Origin") !== origin)
      throw new InputError(
        "Open the booking page on the configured website origin.",
        "ORIGIN_REJECTED",
        403,
      );
    if (!req.is("application/json"))
      throw new InputError(
        "Send application/json.",
        "INVALID_CONTENT_TYPE",
        415,
      );
    const ownerHash = owner(req);
    if (!ownerHash)
      throw new InputError(
        "Reload the booking page to start a secure session.",
        "SESSION_REQUIRED",
        401,
      );
    // Refuse before holding a slot that could never be paid for.
    if (!mondayPaymentsReady)
      throw new InputError(
        "Online payment is not set up yet. Please call the studio to book.",
        "PAYMENTS_UNAVAILABLE",
        503,
      );
    const input = validateCheckout(req.body);
    const result = await mondayPayments.createCheckout(input, ownerHash);
    if (result.status === "confirmed") kickMailer();
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

async function refreshed(
  booking: Booking,
  ownerHash: string,
): Promise<Booking> {
  if (!["creating", "pending"].includes(booking.status)) return booking;
  try {
    const result = await mondayPayments.reconcileBooking(booking.id);
    if (result.status === "confirmed") kickMailer();
  } catch (error) {
    console.warn({
      code: "RECONCILIATION_PENDING",
      bookingId: booking.id,
      reason: (error as { code?: string }).code ?? "INTERNAL",
    });
  }
  return (await mondayStore.getOwned(booking.id, ownerHash)) ?? booking;
}

monday.get("/bookings/:id", async (req, res, next) => {
  try {
    const ownerHash = owner(req);
    const booking =
      isId(req.params.id) && ownerHash
        ? await mondayStore.getOwned(req.params.id, ownerHash)
        : null;
    if (!booking || !ownerHash)
      return res
        .status(404)
        .json({
          error: "NOT_FOUND",
          message: "Booking not found for this browser.",
        });
    res.json(publicBooking(await refreshed(booking, ownerHash)));
  } catch (error) {
    next(error);
  }
});

monday.get("/requests/:id", async (req, res, next) => {
  try {
    const ownerHash = owner(req);
    const booking =
      isId(req.params.id) && ownerHash
        ? await mondayStore.findByRequest(ownerHash, req.params.id)
        : null;
    if (!booking || !ownerHash)
      return res
        .status(404)
        .json({
          error: "NOT_FOUND",
          message: "Booking request not found for this browser.",
        });
    res.json(publicBooking(await refreshed(booking, ownerHash)));
  } catch (error) {
    next(error);
  }
});

monday.use((_req, res) => res.status(404).json({ error: "NOT_FOUND" }));

const CODES: Record<string, [number, string]> = {
  SLOT_UNAVAILABLE: [
    409,
    "That time was just reserved. Choose another start time.",
  ],
  REQUEST_CONFLICT: [
    409,
    "This request ID was already used for different details. Start a new booking.",
  ],
  GATEWAY_PENDING: [
    503,
    "Payment setup is being checked. Do not create another booking; check the existing booking status.",
  ],
  PENDING_MANUAL_REVIEW: [
    503,
    "This payment setup needs studio review. Do not pay again.",
  ],
};

monday.use(
  (
    error: Error & {
      code?: string;
      status?: number;
      type?: string;
      bookingId?: string;
    },
    _req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large")
      return res
        .status(413)
        .json({ error: "REQUEST_TOO_LARGE", message: "Request is too large." });
    if (error instanceof SyntaxError && error.status === 400)
      return res
        .status(400)
        .json({ error: "INVALID_JSON", message: "Send valid JSON." });
    const mapped = error.code ? CODES[error.code] : undefined;
    if (
      error instanceof InputError ||
      mapped ||
      (error.status && error.status < 500) ||
      error.code === "PAYMENTS_UNAVAILABLE"
    )
      return res.status(error.status || mapped?.[0] || 400).json({
        error: error.code || "REQUEST_FAILED",
        message: mapped?.[1] || error.message,
        ...(error.bookingId ? { bookingId: error.bookingId } : {}),
      });
    console.error({
      code: "MONDAY_REQUEST_FAILED",
      reason: error.code || "INTERNAL",
    });
    return res
      .status(503)
      .json({
        error: "SERVICE_UNAVAILABLE",
        message:
          "Booking service is temporarily unavailable. Please try again.",
      });
  },
);
