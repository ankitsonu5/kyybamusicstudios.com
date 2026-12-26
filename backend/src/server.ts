import express, { type NextFunction, type Request, type Response } from "express";
import path from "node:path";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { config } from "./config.ts";
import { migrate, pool } from "./db.ts";
import { booking } from "./routes/booking.ts";
import { webhooks } from "./routes/webhooks.ts";
import { forms } from "./routes/forms.ts";
import { admin } from "./routes/admin.ts";
import { monday } from "./routes/monday.ts";
import { mondayStore, startMondayReconciler } from "./monday/service.ts";
import { migrateMailer, startMailer } from "./lib/mailer.ts";
import { allowBookingSettings, allowMondayCancel, migrateContent } from "./cms/schema.ts";
import { cmsAdmin } from "./cms/admin/index.ts";
import { publicContent } from "./cms/public.ts";
import { UPLOAD_DIR } from "./cms/media.ts";
import { importPayload, shouldAutoImport } from "./cms/import-payload.ts";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(cors({ origin: config.frontendUrl }));

// Must come before express.json() — Stripe signature check needs the raw body.
app.use("/api/webhooks", webhooks);

// ── Media (backend/media/) ───────────────────────────────────────────────────
// /wp-content/uploads/…  the WordPress media library, same URLs as before (SEO)
// /uploads/…             images uploaded in the admin (src/cms/media.ts writes them here)
// The website forwards both paths here. Missing files are real 404s.
const MEDIA_DIR = path.join(import.meta.dirname, "..", "media");
const media = (dir: string) =>
  express.static(path.resolve(MEDIA_DIR, dir), {
    fallthrough: false,
    index: false,
    dotfiles: "deny",
    maxAge: "30d",
    setHeaders: (res, file) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      // SVGs can carry scripts; never let them run.
      if (file.endsWith(".svg")) res.setHeader("Content-Security-Policy", "script-src 'none'; sandbox");
    },
  });
app.use("/wp-content/uploads", media("wp-content/uploads"));
app.use("/uploads", media(UPLOAD_DIR)); // = backend/media/uploads unless MEDIA_UPLOAD_DIR is set

// CMS admin API (session cookie). Its own JSON parser (larger limit for page HTML)
// runs before the global one below.
app.use("/api/admin", (req, res, next) =>
  // Old token-based admin API (Authorization: Bearer ADMIN_TOKEN) keeps working.
  /^Bearer\s/i.test(req.get("authorization") ?? "") ? next() : cmsAdmin(req, res, next),
);

app.use(express.json({ limit: "100kb" }));

// Public booking/form writes per IP per 10 minutes (WRITE_RATE_LIMIT, default 30).
const writeLimiter = rateLimit({ windowMs: 10 * 60_000, limit: Math.max(1, Number(process.env.WRITE_RATE_LIMIT) || 30), standardHeaders: "draft-8", legacyHeaders: false });

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, payments: config.paymentsMode });
  } catch {
    res.status(503).json({ ok: false, error: "database unavailable" });
  }
});
app.use("/api/booking", (req, res, next) => (req.method === "POST" ? writeLimiter(req, res, next) : next()), booking);
app.use("/api/forms", writeLimiter, forms);
app.use("/api/admin", admin);
app.use("/api/monday", monday);
app.use("/api/content", publicContent);

app.use((_req, res) => res.status(404).json({ error: "Not found" }));
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.status === 404 || err.status === 403) return res.status(404).type("text/plain").send("Not found"); // media
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again or contact us." });
});

// Create/upgrade the booking tables before accepting requests.
await migrate();
await mondayStore.migrate();
await migrateMailer();
await migrateContent();
await allowMondayCancel();
await allowBookingSettings();
// Fresh checkout: copy the old Payload CMS content once (schema "cms" is left as is).
if (await shouldAutoImport()) {
  const r = await importPayload();
  console.log("[cms] imported Payload content:", JSON.stringify(r));
}
startMondayReconciler();
startMailer();

const server = app.listen(config.port, () => {
  console.log(`kyyba backend on http://localhost:${config.port} (payments: ${config.paymentsMode}, database: PostgreSQL)`);
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => server.close(() => void pool.end().finally(() => process.exit(0))));
