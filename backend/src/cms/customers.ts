// Customers (CRM): one row per email address, merged from studio/service
// bookings, Monday Madness bookings and website form submissions, plus the
// profile staff keep (name, phone, tags) in booking.customers.
import { config } from "../config.ts";
import { pool } from "../db.ts";
import { studioNow } from "../lib/booking-rules.ts";
import { fieldLabel, formLabel } from "../emails/confirmation.ts";
import { UNION, notesOf, toFullRow } from "./bookings.ts";
import { iso, like } from "./http.ts";

const S = config.bookingSchema;
type Row = Record<string, any>;

/** Statuses that count as a real session (not abandoned / cancelled). */
const SESSION = "('confirmed','completed','no_show')";

/** Customer rows (CTE). $1 = today (YYYY-MM-DD, studio time). */
const CUSTOMERS = `
  WITH bk AS (
    SELECT lower(email) AS email, name, phone, status, date, created_at, amount_paid, source, id
    FROM (${UNION}) x WHERE email <> ''
  ),
  rf AS (
    SELECT source, booking_id, sum(amount_cents) AS refunded FROM ${S}.refunds WHERE status <> 'failed' GROUP BY 1, 2
  ),
  fs AS (SELECT email, name, phone, created_at FROM ${S}.form_submissions WHERE email <> ''),
  emails AS (SELECT email FROM bk UNION SELECT email FROM fs UNION SELECT email FROM ${S}.customers)
  SELECT e.email,
    COALESCE(NULLIF(c.name, ''),
      (SELECT name FROM bk WHERE bk.email = e.email AND name <> '' ORDER BY created_at DESC LIMIT 1),
      (SELECT name FROM fs WHERE fs.email = e.email AND name <> '' ORDER BY created_at DESC LIMIT 1), '') AS name,
    COALESCE(NULLIF(c.phone, ''),
      (SELECT phone FROM bk WHERE bk.email = e.email AND phone <> '' ORDER BY created_at DESC LIMIT 1),
      (SELECT phone FROM fs WHERE fs.email = e.email AND phone <> '' ORDER BY created_at DESC LIMIT 1), '') AS phone,
    COALESCE(c.tags, '{}') AS tags,
    (SELECT count(*) FROM bk WHERE bk.email = e.email AND status IN ${SESSION}) AS booking_count,
    (SELECT COALESCE(sum(bk.amount_paid - COALESCE(rf.refunded, 0)), 0) FROM bk
       LEFT JOIN rf ON rf.source = bk.source AND rf.booking_id = bk.id WHERE bk.email = e.email) AS total_paid,
    (SELECT max(date) FROM bk WHERE bk.email = e.email AND status IN ${SESSION} AND date <= $1::date) AS last_visit,
    (SELECT min(date) FROM bk WHERE bk.email = e.email AND status = 'confirmed' AND date >= $1::date) AS next_visit,
    (SELECT count(*) FROM fs WHERE fs.email = e.email) AS lead_count,
    GREATEST(
      (SELECT max(created_at) FROM bk WHERE bk.email = e.email),
      (SELECT max(created_at) FROM fs WHERE fs.email = e.email),
      c.updated_at) AS last_activity,
    LEAST(
      (SELECT min(created_at) FROM bk WHERE bk.email = e.email),
      (SELECT min(created_at) FROM fs WHERE fs.email = e.email),
      c.created_at) AS first_seen
  FROM emails e LEFT JOIN ${S}.customers c ON c.email = e.email`;

export const toCustomer = (r: Row) => ({
  email: r.email as string,
  name: r.name as string,
  phone: r.phone as string,
  tags: (r.tags as string[]) ?? [],
  bookingCount: Number(r.booking_count),
  totalPaid: Number(r.total_paid),
  lastVisit: (r.last_visit as string | null) ?? null,
  nextVisit: (r.next_visit as string | null) ?? null,
  leadCount: Number(r.lead_count),
  lastActivity: iso(r.last_activity),
  firstSeen: iso(r.first_seen),
});

const SORTS: Record<string, string> = {
  name: "lower(name)",
  email: "email",
  bookings: "booking_count",
  totalPaid: "total_paid",
  lastVisit: "last_visit",
  lastActivity: "last_activity",
};

export async function listCustomers(f: {
  q?: string;
  tag?: string;
  sort?: string;
  limit: number;
  offset: number;
}) {
  const where: string[] = [];
  const params: unknown[] = [studioNow().date];
  if (f.q) {
    params.push(like(f.q));
    where.push(
      `(email ILIKE $${params.length} OR name ILIKE $${params.length} OR phone ILIKE $${params.length})`,
    );
  }
  if (f.tag) {
    params.push(f.tag);
    where.push(`$${params.length} = ANY(tags)`);
  }
  const desc = f.sort?.startsWith("-") ?? true;
  const col =
    SORTS[(f.sort ?? "-lastActivity").replace(/^-/, "")] ?? SORTS.lastActivity;
  params.push(f.limit, f.offset);
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER () AS total_count FROM (${CUSTOMERS}) x
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY ${col} ${desc ? "DESC" : "ASC"} NULLS LAST, email
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return {
    items: rows.map(toCustomer),
    total: rows[0] ? Number(rows[0].total_count) : 0,
  };
}

export async function getCustomer(email: string) {
  const e = email.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT * FROM (${CUSTOMERS}) x WHERE email = $2`,
    [studioNow().date, e],
  );
  if (!rows[0]) return null;
  const bookings = (
    await pool.query(
      `SELECT * FROM (${UNION}) x WHERE lower(email) = $1 ORDER BY date DESC, start_minute DESC`,
      [e],
    )
  ).rows.map(toFullRow);
  const leads = (
    await pool.query(
      `SELECT * FROM ${S}.form_submissions WHERE email = $1 ORDER BY id DESC LIMIT 200`,
      [e],
    )
  ).rows.map(toLead);
  return {
    ...toCustomer(rows[0]),
    bookings,
    leads,
    notes: await notesOf("customer", e),
  };
}

export async function upsertCustomer(
  email: string,
  d: { name?: string; phone?: string; tags?: string[] },
) {
  const e = email.trim().toLowerCase();
  await pool.query(
    `INSERT INTO ${S}.customers (email, name, phone, tags) VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4::text[], '{}'))
     ON CONFLICT (email) DO UPDATE SET name = COALESCE($2, ${S}.customers.name), phone = COALESCE($3, ${S}.customers.phone),
       tags = COALESCE($4::text[], ${S}.customers.tags), updated_at = now()`,
    [e, d.name ?? null, d.phone ?? null, d.tags ?? null],
  );
  return getCustomer(e);
}

export async function allTags(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT DISTINCT unnest(tags) AS t FROM ${S}.customers ORDER BY 1`,
  );
  return rows.map((r) => r.t as string);
}

// ── leads (form submissions) ────────────────────────────────────────────────
export const LEAD_STATUSES = ["new", "contacted", "booked", "closed"] as const;

/** Fields in the order the form sent them (field_order), then any others. */
export function orderedEntries(r: Row): [string, unknown][] {
  const data = (r.data ?? {}) as Record<string, unknown>;
  const order = ((r.field_order as string[] | null) ?? []).filter((k) => k in data);
  return [...order, ...Object.keys(data).filter((k) => !order.includes(k))].map((k) => [k, data[k]]);
}

export const toLead = (r: Row) => ({
  id: Number(r.id),
  form: r.form as string,
  formLabel: formLabel(r.form as string),
  page: r.page as string,
  data: r.data as Record<string, unknown>,
  fields: orderedEntries(r).map(
    ([key, v]) => ({
      key,
      label: fieldLabel(key),
      value: Array.isArray(v) ? v.join(", ") : String(v ?? ""),
    }),
  ),
  name: (r.name as string) ?? "",
  email: (r.email as string) ?? "",
  phone: (r.phone as string) ?? "",
  status: r.status as (typeof LEAD_STATUSES)[number],
  noteCount: Number(r.note_count ?? 0),
  notifiedAt: iso(r.notified_at),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export async function listLeads(f: {
  q?: string;
  status?: string;
  form?: string;
  limit: number;
  offset: number;
}) {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replaceAll("?", `$${params.length}`));
  };
  if (f.q)
    add(
      "(f.form ILIKE ? OR f.data::text ILIKE ? OR f.email ILIKE ?)",
      like(f.q),
    );
  if (f.status) add("f.status = ?", f.status);
  if (f.form) add("f.form = ?", f.form);
  params.push(f.limit, f.offset);
  const { rows } = await pool.query(
    `SELECT f.*, (SELECT count(*) FROM ${S}.notes n WHERE n.entity = 'lead' AND n.entity_id = f.id::text) AS note_count,
       count(*) OVER () AS total_count
     FROM ${S}.form_submissions f ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY f.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const forms = (
    await pool.query(
      `SELECT form, count(*) AS n FROM ${S}.form_submissions GROUP BY 1 ORDER BY 1`,
    )
  ).rows.map((r) => ({
    form: r.form as string,
    label: formLabel(r.form as string),
    count: Number(r.n),
  }));
  return {
    items: rows.map(toLead),
    total: rows[0] ? Number(rows[0].total_count) : 0,
    forms,
  };
}

export async function getLead(id: number) {
  const { rows } = await pool.query(
    `SELECT * FROM ${S}.form_submissions WHERE id = $1`,
    [id],
  );
  if (!rows[0]) return null;
  return { ...toLead(rows[0]), notes: await notesOf("lead", String(id)) };
}

// ── CSV ─────────────────────────────────────────────────────────────────────
/** One CSV cell; values that a spreadsheet would run as a formula are prefixed with '. */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : Array.isArray(v) ? v.join("; ") : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csv = (header: string[], rows: unknown[][]) =>
  "\uFEFF" +
  [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") +
  "\r\n";
