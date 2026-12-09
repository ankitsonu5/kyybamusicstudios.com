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

export const config = {
  port: num("PORT", 4000),
  frontendUrl: (env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  databasePath: env.DATABASE_PATH ?? "./data/kyyba.db",
  paymentsMode,
  stripeSecretKey: env.STRIPE_SECRET_KEY ?? "",
  stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
  currency: (env.CURRENCY ?? "usd").toLowerCase(),
  depositPercent: Math.min(100, Math.max(1, num("DEPOSIT_PERCENT", 100))),
  timezone: env.TIMEZONE ?? "America/New_York",
  holdMinutes: Math.max(30, num("HOLD_MINUTES", 30)),
  adminToken: env.ADMIN_TOKEN ?? "",
};
