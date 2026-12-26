// Admin sessions: 256-bit random token in an HttpOnly cookie; only an HMAC of it
// is stored. 12 h absolute, 2 h idle. CSRF: per-session synchronizer token sent
// in X-CSRF-Token + Origin check on every state-changing request.
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.ts";
import { pool, type Queryable } from "../db.ts";
import { C } from "./schema.ts";
import { HttpError, forbidden } from "./http.ts";

export const SESSION_COOKIE = "kyyba_admin";
const ABSOLUTE_MS = 12 * 3600_000;
const IDLE_MS = 2 * 3600_000;

export type Role = "admin" | "editor";
// bookings = calendar, bookings, customers, leads (front desk);
// payments = refunds, prices/rates and price overrides (admin only).
export type Permission =
  "content" | "bookings" | "payments" | "settings" | "users" | "audit";
const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  editor: ["content", "bookings"],
  admin: ["content", "bookings", "payments", "settings", "users", "audit"],
};
export const permissionsFor = (role: Role): Permission[] =>
  ROLE_PERMISSIONS[role] ?? [];

export type AuthUser = { id: string; email: string; name: string; role: Role };

declare module "express-serve-static-core" {
  interface Request {
    adminUser?: AuthUser;
    adminSession?: { tokenHash: string; csrfToken: string };
  }
}

export const randomToken = (bytes = 32) =>
  randomBytes(bytes).toString("base64url");
export const hmac = (value: string) =>
  createHmac("sha256", config.sessionSecret).update(value).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

const cookieOptions = () => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: "lax" as const,
  path: "/",
});

export async function createSession(
  res: Response,
  userId: string,
  q: Queryable = pool,
): Promise<string> {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  await q.query(
    `INSERT INTO ${C}.sessions (token_hash, user_id, csrf_token, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 millisecond')`,
    [hmac(token), userId, csrfToken, ABSOLUTE_MS],
  );
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(),
    maxAge: ABSOLUTE_MS,
  });
  return csrfToken;
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** Loads the signed-in user if the cookie is valid; never rejects by itself. */
export const loadSession: RequestHandler = async (req, _res, next) => {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || token.length < 20 || token.length > 100) return next();
  const tokenHash = hmac(token);
  const { rows } = await pool.query(
    `SELECT s.csrf_token, s.expires_at, s.last_seen_at, u.id, u.email, u.name, u.role, u.active
     FROM ${C}.sessions s JOIN ${C}.users u ON u.id = s.user_id WHERE s.token_hash = $1`,
    [tokenHash],
  );
  const s = rows[0];
  const now = Date.now();
  if (!s) return next();
  if (
    !s.active ||
    s.expires_at.getTime() <= now ||
    now - s.last_seen_at.getTime() > IDLE_MS
  ) {
    await pool.query(`DELETE FROM ${C}.sessions WHERE token_hash = $1`, [
      tokenHash,
    ]);
    return next();
  }
  req.adminUser = { id: s.id, email: s.email, name: s.name, role: s.role };
  req.adminSession = { tokenHash, csrfToken: s.csrf_token };
  if (now - s.last_seen_at.getTime() > 60_000)
    await pool.query(
      `UPDATE ${C}.sessions SET last_seen_at = now() WHERE token_hash = $1`,
      [tokenHash],
    );
  next();
};

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.adminUser)
    return next(new HttpError(401, "Please sign in to continue."));
  next();
};

/** Origins allowed to make admin writes: the website (FRONTEND_URL), and localhost in development. */
function originAllowed(origin: string): boolean {
  const allowed = (process.env.FRONTEND_URL ?? config.frontendUrl)
    .split(",")
    .map((u) => {
      try {
        return new URL(u.trim()).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
  if (allowed.includes(origin)) return true;
  return (
    !config.isProduction &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  );
}

const CSRF_EXEMPT = new Set([
  "/auth/login",
  "/auth/forgot-password",
  "/auth/reset-password",
]);

export const requireCsrf: RequestHandler = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin && !originAllowed(origin))
    return next(new HttpError(403, "Request origin not allowed."));
  if (CSRF_EXEMPT.has(req.path.replace(/\/$/, ""))) return next();
  const header = req.get("x-csrf-token");
  const expected = req.adminSession?.csrfToken;
  if (!expected) return next(new HttpError(401, "Please sign in to continue."));
  if (!header || !safeEqual(header, expected))
    return next(
      new HttpError(
        403,
        "Your security token is missing or expired. Refresh the page and try again.",
      ),
    );
  next();
};

export const requirePermission =
  (permission: Permission): RequestHandler =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.adminUser)
      return next(new HttpError(401, "Please sign in to continue."));
    if (!permissionsFor(req.adminUser.role).includes(permission))
      return next(forbidden());
    next();
  };

// ── audit log + revisions ───────────────────────────────────────────────────
export async function audit(
  q: Queryable,
  userId: string | null | undefined,
  action: string,
  entity = "",
  entityId: string | number = "",
  summary = "",
): Promise<void> {
  await q.query(
    `INSERT INTO ${C}.audit_log (user_id, action, entity, entity_id, summary) VALUES ($1, $2, $3, $4, $5)`,
    [userId ?? null, action, entity, String(entityId), summary.slice(0, 500)],
  );
}

const KEEP_REVISIONS = 30;
export async function saveRevision(
  q: Queryable,
  entity: string,
  entityId: string | number,
  data: unknown,
  userId?: string | null,
) {
  await q.query(
    `INSERT INTO ${C}.revisions (entity, entity_id, data, user_id) VALUES ($1, $2, $3, $4)`,
    [entity, String(entityId), JSON.stringify(data), userId ?? null],
  );
  await q.query(
    `DELETE FROM ${C}.revisions WHERE entity = $1 AND entity_id = $2 AND id NOT IN (
       SELECT id FROM ${C}.revisions WHERE entity = $1 AND entity_id = $2 ORDER BY id DESC LIMIT ${KEEP_REVISIONS})`,
    [entity, String(entityId)],
  );
}

export async function listRevisions(entity: string, entityId: string | number) {
  const { rows } = await pool.query(
    `SELECT r.id, r.created_at, u.name, u.email FROM ${C}.revisions r LEFT JOIN ${C}.users u ON u.id = r.user_id
     WHERE r.entity = $1 AND r.entity_id = $2 ORDER BY r.id DESC LIMIT ${KEEP_REVISIONS}`,
    [entity, String(entityId)],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    createdAt: r.created_at,
    user: r.email ? { name: r.name || r.email } : null,
  }));
}

export async function getRevision(
  entity: string,
  entityId: string | number,
  revId: string,
): Promise<unknown> {
  if (!/^\d{1,15}$/.test(revId)) return undefined;
  const { rows } = await pool.query(
    `SELECT data FROM ${C}.revisions WHERE id = $1 AND entity = $2 AND entity_id = $3`,
    [revId, entity, String(entityId)],
  );
  return rows[0]?.data;
}
