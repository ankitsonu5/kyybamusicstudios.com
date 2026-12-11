// Small helpers shared by the CMS routes: errors in the contract's shape
// ({ error, fields? }), zod → field errors, paging and sorting.
import type { ErrorRequestHandler, Request } from "express";
import { z, ZodError } from "zod";

export class HttpError extends Error {
  status: number;
  fields?: Record<string, string>;
  extra?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    fields?: Record<string, string>,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.fields = fields;
    this.extra = extra;
  }
}

export const notFound = (what = "Item") =>
  new HttpError(404, `${what} not found.`);
export const forbidden = () =>
  new HttpError(403, "You do not have permission to do this.");
export const fieldError = (field: string, message: string) =>
  new HttpError(400, "Please correct the highlighted fields.", {
    [field]: message,
  });

/** Parse a body with zod; failures become 400 { error, fields }. */
export function parse<T extends z.ZodType>(
  schema: T,
  data: unknown,
): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  throw zodToHttp(r.error);
}

function zodToHttp(err: ZodError): HttpError {
  const fields: Record<string, string> = {};
  for (const i of err.issues) {
    const key = i.path.join(".") || "_";
    fields[key] ??= i.message;
  }
  return new HttpError(400, "Please correct the highlighted fields.", fields);
}

export const cmsErrorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) err = zodToHttp(err);
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.fields ? { fields: err.fields } : {}),
      ...(err.extra ?? {}),
    });
    return;
  }
  const e = err as {
    type?: string;
    status?: number;
    code?: string;
    constraint?: string;
  };
  if (e?.type === "entity.too.large")
    return void res.status(413).json({ error: "Request is too large." });
  if (e?.type === "entity.parse.failed")
    return void res.status(400).json({ error: "Malformed JSON body." });
  if (e?.code === "LIMIT_FILE_SIZE")
    return void res
      .status(413)
      .json({ error: "File is too large (max 15 MB)." });
  if (typeof e?.code === "string" && e.code.startsWith("LIMIT_"))
    return void res
      .status(400)
      .json({ error: "Upload one file in the “file” field." });
  if (e?.code === "23505")
    return void res
      .status(409)
      .json({ error: "That value is already in use." });
  console.error(`[cms] ${req.method} ${req.originalUrl}:`, err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
};

// ── query helpers ───────────────────────────────────────────────────────────
export function str(req: Request, key: string, max = 200): string | undefined {
  const v = req.query[key];
  if (typeof v !== "string") return undefined;
  const t = v.trim().slice(0, max);
  return t || undefined;
}

export function paging(req: Request, defaultSize = 25, maxSize = 100) {
  const int = (v: unknown, d: number) => {
    const n = Number.parseInt(String(v ?? ""), 10);
    return Number.isFinite(n) ? n : d;
  };
  const page = Math.min(100_000, Math.max(1, int(req.query.page, 1)));
  const pageSize = Math.min(
    maxSize,
    Math.max(1, int(req.query.pageSize, defaultSize)),
  );
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** `sort=-updatedAt` → "updated_at DESC" (only whitelisted fields). */
export function sortSql(
  req: Request,
  allowed: Record<string, string>,
  fallback: string,
): string {
  const s = str(req, "sort", 40);
  if (!s) return fallback;
  const desc = s.startsWith("-");
  const col = allowed[desc ? s.slice(1) : s];
  return col ? `${col} ${desc ? "DESC" : "ASC"}, id DESC` : fallback;
}

export const list = <T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
) => ({ items, total, page, pageSize });

/** Numeric :id route params. */
export function intId(req: Request, key = "id"): number {
  const v = String(req.params[key] ?? "");
  if (!/^\d{1,9}$/.test(v)) throw notFound();
  return Number(v);
}

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidId(req: Request, key = "id"): string {
  const v = String(req.params[key] ?? "");
  if (!UUID.test(v)) throw notFound();
  return v.toLowerCase();
}

/** LIKE pattern for a user search string. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");

export const iso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : v == null ? null : String(v);
