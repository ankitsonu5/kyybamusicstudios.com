const env = process.env;

function num(name: string, fallback: number): number {
  const v = env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n))
    throw new Error(`Env ${name} must be a number, got "${v}"`);
  return n;
}

const paymentsMode = (env.PAYMENTS_MODE ?? "stripe") as "stripe" | "mock";
if (paymentsMode !== "stripe" && paymentsMode !== "mock") {
  throw new Error(`PAYMENTS_MODE must be "stripe" or "mock"`);
}
if (paymentsMode === "mock" && env.NODE_ENV === "production") {
  throw new Error("PAYMENTS_MODE=mock is not allowed in production");
}

function sessionSecret(): string {
  const v = env.SESSION_SECRET ?? "";
  if (v.length >= 32) return v;
  if (env.NODE_ENV === "production")
    throw new Error("SESSION_SECRET must be set (32+ characters; generate: openssl rand -hex 32)");
  // Development only: stable across restarts, never used in production.
  return `kyyba-dev-session-secret:${env.DATABASE_URL ?? ""}`;
}

export const config = {
  port: num("API_PORT", num("PORT", 4000)),
  frontendUrl: (env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  /** PostgreSQL connection (bookings, Monday Madness, forms). CMS content: same database, schema "content". */
  databaseUrl: env.DATABASE_URL ?? "",
  bookingSchema: env.DATABASE_SCHEMA ?? "booking",
  paymentsMode,
  stripeSecretKey: env.STRIPE_SECRET_KEY ?? "",
  stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
  currency: (env.CURRENCY ?? "usd").toLowerCase(),
  depositPercent: Math.min(100, Math.max(1, num("DEPOSIT_PERCENT", 100))),
  timezone: env.TIMEZONE ?? "America/New_York",
  holdMinutes: Math.max(30, num("HOLD_MINUTES", 30)),
  adminToken: env.ADMIN_TOKEN ?? "",
  /** Monday Madness keeps its own ledger: separate schema in the same database. */
  mondaySchema: env.MONDAY_DATABASE_SCHEMA ?? "monday",
  /**
   * Room that Monday Madness sessions occupy. Bookings in either system block
   * the other for this room. Set to "" only if Monday Madness uses no bookable room.
   */
  mondayRoomId: env.MONDAY_ROOM_ID ?? "a-room",
  /** CMS content (posts, pages, media, admin users): schema in the same database. */
  contentSchema: env.CONTENT_DATABASE_SCHEMA ?? "content",
  /** Old Payload CMS schema, imported once into contentSchema (never modified). */
  payloadSchema: env.PAYLOAD_DATABASE_SCHEMA ?? "cms",
  /** HMAC key for admin session tokens (required in production). */
  sessionSecret: sessionSecret(),
  /** Shared secret for POST {FRONTEND_URL}/cms-revalidate/ (clears the website cache). */
  revalidateSecret: env.REVALIDATE_SECRET ?? "",
  /** Optional: where to send that request (default {FRONTEND_URL}/cms-revalidate/). */
  revalidateUrl: env.REVALIDATE_URL ?? "",
  /** Sign-in attempts per IP per 15 minutes. */
  loginRateLimit: Math.max(1, num("LOGIN_RATE_LIMIT", 20)),
  isProduction: env.NODE_ENV === "production",
  email: {
    /** Without SMTP_HOST, emails are saved as files in backend/mail-preview/ (development only). */
    host: env.SMTP_HOST ?? "",
    port: num("SMTP_PORT", 587),
    secure: (env.SMTP_SECURE ?? (env.SMTP_PORT === "465" ? "true" : "false")) === "true",
    user: env.SMTP_USER ?? "",
    pass: env.SMTP_PASS ?? "",
    from: env.MAIL_FROM ?? '"KYYBA Music Studios" <bookings@kyybamusicstudios.com>',
    replyTo: env.MAIL_REPLY_TO ?? "",
    /** Studio inbox that gets a copy of every confirmed booking ("" = none). */
    notify: env.STUDIO_NOTIFY_EMAIL ?? "",
    /** Inbox for website form messages (contact, podcast…); defaults to STUDIO_NOTIFY_EMAIL. */
    formsNotify: env.FORMS_NOTIFY_EMAIL || env.STUDIO_NOTIFY_EMAIL || "",
  },
  studio: {
    name: "KYYBA Music Studios",
    address: "112 Centennial Olympic Park Dr SW, Atlanta, GA 30313",
    phone: "+1 (404) 623-5439",
    tel: "+14046235439",
  },
};
