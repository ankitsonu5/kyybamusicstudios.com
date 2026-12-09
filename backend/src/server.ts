import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { config } from "./config.ts";
import "./db.ts";
import { booking } from "./routes/booking.ts";
import { webhooks } from "./routes/webhooks.ts";
import { forms } from "./routes/forms.ts";
import { admin } from "./routes/admin.ts";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(cors({ origin: config.frontendUrl }));

// Must come before express.json() — Stripe signature check needs the raw body.
app.use("/api/webhooks", webhooks);

app.use(express.json({ limit: "100kb" }));

const writeLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });

app.get("/api/health", (_req, res) => res.json({ ok: true, payments: config.paymentsMode }));
app.use("/api/booking", (req, res, next) => (req.method === "POST" ? writeLimiter(req, res, next) : next()), booking);
app.use("/api/forms", writeLimiter, forms);
app.use("/api/admin", admin);

app.use((_req, res) => res.status(404).json({ error: "Not found" }));
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again or contact us." });
});

app.listen(config.port, () => {
  console.log(`kyyba backend on http://localhost:${config.port} (payments: ${config.paymentsMode})`);
});
