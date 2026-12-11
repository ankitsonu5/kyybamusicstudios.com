import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "../../config.ts";
import { pool, tx } from "../../db.ts";
import { sendMail } from "../../lib/mailer.ts";
import { C } from "../schema.ts";
import { HttpError, fieldError, parse } from "../http.ts";
import {
  audit,
  clearSessionCookie,
  createSession,
  hmac,
  permissionsFor,
  randomToken,
  requireAuth,
  type AuthUser,
} from "../auth.ts";
import {
  DUMMY_HASH,
  hashPassword,
  needsRehash,
  passwordProblem,
  verifyPassword,
  verifyPayloadPassword,
} from "../password.ts";

export const authRoutes = Router();

const MAX_FAILURES = 8;
const LOCK_MINUTES = 15;
const RESET_MINUTES = 30;

const limiterOptions = {
  standardHeaders: "draft-8" as const,
  legacyHeaders: false,
};
const loginLimiter = rateLimit({
  ...limiterOptions,
  windowMs: 15 * 60_000,
  limit: config.loginRateLimit,
  message: {
    error: "Too many sign-in attempts. Please wait 15 minutes and try again.",
  },
});
const resetLimiter = rateLimit({
  ...limiterOptions,
  windowMs: 60 * 60_000,
  limit: Math.max(5, Math.ceil(config.loginRateLimit / 2)),
  message: { error: "Too many requests. Please try again later." },
});

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email("Enter a valid email address."));
const newPassword = z
  .string()
  .max(200)
  .superRefine((v, ctx) => {
    const p = passwordProblem(v);
    if (p) ctx.addIssue({ code: "custom", message: p });
  });

export const me = (u: AuthUser, csrfToken: string) => ({
  user: { id: u.id, email: u.email, name: u.name, role: u.role },
  csrfToken,
  permissions: permissionsFor(u.role),
});

authRoutes.post("/login", loginLimiter, async (req, res) => {
  const body = parse(
    z.object({ email: z.string().max(254), password: z.string().max(200) }),
    req.body,
  );
  const generic = new HttpError(401, "Email or password is incorrect");
  const { rows } = await pool.query(
    `SELECT * FROM ${C}.users WHERE email = $1`,
    [body.email.trim().toLowerCase()],
  );
  const u = rows[0];
  // Unknown, inactive and locked accounts answer exactly like a wrong password.
  if (!u || !u.active || (u.locked_until && u.locked_until > new Date())) {
    await verifyPassword(body.password, DUMMY_HASH);
    throw generic;
  }
  let ok = false;
  let rehash = false;
  if (u.password_hash) {
    ok = await verifyPassword(body.password, u.password_hash);
    rehash = ok && needsRehash(u.password_hash);
  } else if (u.legacy_pbkdf2) {
    ok = await verifyPayloadPassword(body.password, u.legacy_pbkdf2);
    rehash = ok; // migrated Payload user: move to scrypt now
  }
  if (!ok) {
    await pool.query(
      `WITH n AS (SELECT CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_logins + 1 END AS failures
                 FROM ${C}.users WHERE id = $1)
       UPDATE ${C}.users SET failed_logins = n.failures,
         locked_until = CASE WHEN n.failures >= $2 THEN now() + $3 * interval '1 minute' END
       FROM n WHERE id = $1`,
      [u.id, MAX_FAILURES, LOCK_MINUTES],
    );
    await audit(pool, u.id, "login.failed", "user", u.id);
    throw generic;
  }
  const hash = rehash ? await hashPassword(body.password) : null;
  const csrfToken = await tx(async (c) => {
    await c.query(
      `UPDATE ${C}.users SET failed_logins = 0, locked_until = NULL, last_login_at = now(),
         password_hash = COALESCE($2, password_hash), legacy_pbkdf2 = CASE WHEN $2::text IS NULL THEN legacy_pbkdf2 END
       WHERE id = $1`,
      [u.id, hash],
    );
    await c.query(
      `DELETE FROM ${C}.sessions WHERE user_id = $1 AND (expires_at < now() OR last_seen_at < now() - interval '2 hours')`,
      [u.id],
    );
    const token = await createSession(res, u.id, c);
    await audit(c, u.id, "login", "user", u.id);
    return token;
  });
  res.json(
    me({ id: u.id, email: u.email, name: u.name, role: u.role }, csrfToken),
  );
});

authRoutes.post("/logout", async (req, res) => {
  if (req.adminSession) {
    await pool.query(`DELETE FROM ${C}.sessions WHERE token_hash = $1`, [
      req.adminSession.tokenHash,
    ]);
    await audit(
      pool,
      req.adminUser?.id,
      "logout",
      "user",
      req.adminUser?.id ?? "",
    );
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRoutes.get("/me", requireAuth, (req, res) => {
  res.json(me(req.adminUser!, req.adminSession!.csrfToken));
});

authRoutes.post("/change-password", requireAuth, async (req, res) => {
  const body = parse(
    z.object({ currentPassword: z.string().max(200), newPassword }),
    req.body,
  );
  const u = (
    await pool.query(`SELECT * FROM ${C}.users WHERE id = $1`, [
      req.adminUser!.id,
    ])
  ).rows[0];
  const ok = u.password_hash
    ? await verifyPassword(body.currentPassword, u.password_hash)
    : u.legacy_pbkdf2
      ? await verifyPayloadPassword(body.currentPassword, u.legacy_pbkdf2)
      : false;
  if (!ok)
    throw fieldError("currentPassword", "Current password is incorrect.");
  if (body.currentPassword === body.newPassword)
    throw fieldError("newPassword", "Choose a password you haven't used here.");
  const hash = await hashPassword(body.newPassword);
  await tx(async (c) => {
    await c.query(
      `UPDATE ${C}.users SET password_hash = $2, legacy_pbkdf2 = NULL, updated_at = now() WHERE id = $1`,
      [u.id, hash],
    );
    // Other sessions end; this one stays signed in.
    await c.query(
      `DELETE FROM ${C}.sessions WHERE user_id = $1 AND token_hash <> $2`,
      [u.id, req.adminSession!.tokenHash],
    );
    await audit(c, u.id, "password.change", "user", u.id);
  });
  res.json({ ok: true });
});

authRoutes.post("/forgot-password", resetLimiter, async (req, res) => {
  const r = z.object({ email }).safeParse(req.body ?? {});
  if (r.success) {
    const u = (
      await pool.query(
        `SELECT id, email FROM ${C}.users WHERE email = $1 AND active`,
        [r.data.email],
      )
    ).rows[0];
    if (u) {
      const token = randomToken(32);
      await tx(async (c) => {
        await c.query(
          `UPDATE ${C}.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
          [u.id],
        );
        await c.query(
          `INSERT INTO ${C}.password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 minute')`,
          [hmac(token), u.id, RESET_MINUTES],
        );
        await audit(c, u.id, "password.reset-requested", "user", u.id);
      });
      const link = `${config.frontendUrl}/admin/reset-password/?token=${token}`;
      sendMail(
        u.email,
        "Reset your KYYBA admin password",
        `A password reset was requested for your KYYBA website admin account.\n\nOpen this link within ${RESET_MINUTES} minutes to choose a new password:\n${link}\n\nIf you didn't ask for this, ignore this email; your password stays the same.`,
      ).catch((e: Error) =>
        console.error("[cms] password reset email failed:", e.message),
      );
    }
  }
  // Same answer whether or not the account exists.
  res.json({ ok: true });
});

authRoutes.post("/reset-password", resetLimiter, async (req, res) => {
  const body = parse(
    z.object({ token: z.string().min(20).max(200), newPassword }),
    req.body,
  );
  const row = (
    await pool.query(
      `SELECT * FROM ${C}.password_resets WHERE token_hash = $1`,
      [hmac(body.token)],
    )
  ).rows[0];
  if (!row || row.used_at || row.expires_at < new Date())
    throw new HttpError(
      400,
      "This reset link is invalid or has expired. Request a new one.",
    );
  const hash = await hashPassword(body.newPassword);
  await tx(async (c) => {
    const used = await c.query(
      `UPDATE ${C}.password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL`,
      [row.token_hash],
    );
    if (used.rowCount !== 1)
      throw new HttpError(
        400,
        "This reset link is invalid or has expired. Request a new one.",
      );
    await c.query(
      `UPDATE ${C}.users SET password_hash = $2, legacy_pbkdf2 = NULL, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1`,
      [row.user_id, hash],
    );
    await c.query(`DELETE FROM ${C}.sessions WHERE user_id = $1`, [
      row.user_id,
    ]);
    await audit(c, row.user_id, "password.reset", "user", row.user_id);
  });
  res.json({ ok: true });
});
