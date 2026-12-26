// Sends booking confirmation emails for both booking systems.
//
// Reliable by design: a confirmed booking is the "to do" item (booking.bookings
// rows with email_sent_at NULL, monday.notification_outbox rows with delivered_at
// NULL). Each run claims a few rows (FOR UPDATE SKIP LOCKED, so several backend
// processes never send the same email), sends, and marks them sent. A failed send
// is retried after 10 minutes, up to 10 times. Bookings older than 7 days are
// never emailed (so turning SMTP on later doesn't email old customers).
import nodemailer, { type Transporter } from "nodemailer";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { pool } from "../db.ts";
import { orderedEntries } from "../cms/customers.ts";
import {
  customerEmail,
  formNotificationEmail,
  icsFile,
  paymentLinkEmail,
  reminderEmail,
  studioEmail,
  type ConfirmationInput,
  type Email,
  type ReminderWording,
  type Wording,
} from "../emails/confirmation.ts";

// Used until the wording is saved in the admin (Settings → Booking emails).
export const DEFAULT_WORDING: Record<"studio" | "monday", Wording> = {
  studio: {
    subject: "You're booked: {room}, {date} ({reference})",
    heading: "Your session is booked",
    intro:
      "Hi {name},\n\nThanks for booking with KYYBA Music Studios. Your payment went through and {room} is reserved for you.",
    beforeYouCome:
      "Please arrive 10–15 minutes early so we can set up and start on time.\nBring your files (stems, beats, session files) on a USB drive or have them ready in the cloud.\nNeed to change something? Call us at +1 (404) 623-5439 and give your booking reference.",
    signOff: "See you in the studio,\nKYYBA Music Studios",
  },
  monday: {
    subject: "Monday Madness confirmed: {date}, {time}",
    heading: "Monday Madness is booked",
    intro:
      "Hi {name},\n\nYou're in! Your Monday Madness session is paid and confirmed: recording with engineer support at $50/hr.",
    beforeYouCome:
      "Please arrive 10–15 minutes early.\nBring your beats and lyrics ready to go, on a USB drive or in the cloud.\nNeed to change something? Call us at +1 (404) 623-5439 and give your booking reference.",
    signOff: "See you Monday,\nKYYBA Music Studios",
  },
};

const S = config.bookingSchema;
const M = config.mondaySchema;
const PREVIEW_DIR = process.env.MAIL_PREVIEW_DIR || path.join(import.meta.dirname, "..", "..", "mail-preview");
const RETRY_MS = 10 * 60_000;
const MAX_ATTEMPTS = 10;

// ── transport ───────────────────────────────────────────────────────────────
let transport: Transporter | null = null;
const smtpReady = () => Boolean(config.email.host);
const previewMode = () => !smtpReady() && process.env.NODE_ENV !== "production";

function getTransport(): Transporter {
  transport ??= smtpReady()
    ? nodemailer.createTransport({
        host: config.email.host,
        port: config.email.port,
        secure: config.email.secure,
        auth: config.email.user
          ? { user: config.email.user, pass: config.email.pass }
          : undefined,
      })
    : nodemailer.createTransport({
        streamTransport: true,
        buffer: true,
        newline: "unix",
      });
  return transport;
}

async function send(
  to: string,
  email: Email,
  extra: { ics?: string; replyTo?: string; tag: string },
) {
  if (!smtpReady() && !previewMode())
    throw new Error("SMTP_HOST is not set; email not sent");
  const info = await getTransport().sendMail({
    from: config.email.from,
    to,
    replyTo: extra.replyTo || config.email.replyTo || undefined,
    subject: email.subject,
    text: email.text,
    html: email.html,
    attachments: extra.ics
      ? [
          {
            filename: "kyyba-booking.ics",
            content: extra.ics,
            contentType: "text/calendar; charset=utf-8; method=PUBLISH",
          },
        ]
      : [],
  });
  if (previewMode()) {
    mkdirSync(PREVIEW_DIR, { recursive: true });
    const base = path.join(
      PREVIEW_DIR,
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${extra.tag}`,
    );
    writeFileSync(`${base}.html`, email.html);
    writeFileSync(
      `${base}.eml`,
      (info as unknown as { message: Buffer }).message,
    );
    console.log(`[mail] no SMTP_HOST — saved preview ${base}.html (to: ${to})`);
  }
}

// ── wording from the CMS (content.settings "booking-emails"; cached for a minute) ─
let wordingCache: { at: number; value: typeof DEFAULT_WORDING } | null = null;

/** Forget the cached wording (called after it is saved in the admin). */
export function clearWordingCache() {
  wordingCache = null;
}

type SavedWording = Record<string, Partial<Record<keyof Wording, string | null>> | undefined>;

/** Saved wording merged over the defaults (an empty "before you come" hides that list). */
export function mergeWording(saved: SavedWording | null | undefined): typeof DEFAULT_WORDING {
  const pick = (kind: "studio" | "monday"): Wording => {
    const s = saved?.[kind];
    const d = DEFAULT_WORDING[kind];
    const v = (k: keyof Wording) =>
      s && typeof s[k] === "string" ? (s[k] as string) : s && k === "beforeYouCome" ? "" : d[k];
    return {
      subject: v("subject") || d.subject,
      heading: v("heading") || d.heading,
      intro: v("intro") || d.intro,
      beforeYouCome: v("beforeYouCome"),
      signOff: v("signOff") || d.signOff,
    };
  };
  return { studio: pick("studio"), monday: pick("monday") };
}

export async function wording(): Promise<typeof DEFAULT_WORDING> {
  if (wordingCache && Date.now() - wordingCache.at < 60_000)
    return wordingCache.value;
  let value = DEFAULT_WORDING;
  try {
    const { rows } = await pool.query(
      `SELECT value FROM ${config.contentSchema}.settings WHERE key = 'booking-emails'`,
    );
    if (rows[0]) value = mergeWording(rows[0].value as SavedWording); // never saved → defaults
  } catch (e) {
    console.warn(
      "[mail] saved wording unavailable, using defaults:",
      (e as Error).message,
    );
  }
  wordingCache = { at: Date.now(), value };
  return value;
}

/** Plain-text email (admin password reset). Same transport and preview mode as confirmations. */
export async function sendMail(to: string, subject: string, text: string) {
  if (!smtpReady() && !previewMode())
    throw new Error("SMTP_HOST is not set; email not sent");
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${esc(text)
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>").replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>`)
    .join("")}</div>`;
  await send(to, { subject, text, html }, { tag: "admin" });
}

// ── one confirmation ────────────────────────────────────────────────────────
async function deliver(b: ConfirmationInput) {
  const w = (await wording())[b.kind];
  await send(b.email, customerEmail(b, w), {
    ics: icsFile(b),
    tag: `${b.kind}-customer`,
  });
  if (config.email.notify) {
    try {
      await send(config.email.notify, studioEmail(b), {
        replyTo: b.email,
        tag: `${b.kind}-studio`,
      });
    } catch (e) {
      console.error(
        `[mail] studio copy failed for ${b.reference}:`,
        (e as Error).message,
      );
    }
  }
}

async function runStudio() {
  const { rows } = await pool.query(
    `UPDATE ${S}.bookings b SET email_claimed_at = now(), email_attempts = b.email_attempts + 1
     FROM ${S}.rooms r
     WHERE r.id = b.room_id AND b.id IN (
       SELECT id FROM ${S}.bookings
       WHERE status = 'confirmed' AND email_sent_at IS NULL AND email_attempts < $1
         AND NOT email_suppressed AND customer_email <> ''
         AND COALESCE(email_requested_at, updated_at) > now() - interval '7 days'
         AND (email_claimed_at IS NULL OR email_claimed_at < now() - $2 * interval '1 millisecond')
       ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED)
     RETURNING b.*, r.name AS room_name`,
    [MAX_ATTEMPTS, RETRY_MS],
  );
  for (const r of rows) {
    const input = studioInput(r);
    try {
      await deliver(input);
      await pool.query(
        `UPDATE ${S}.bookings SET email_sent_at = now() WHERE id = $1`,
        [r.id],
      );
      console.log(`[mail] confirmation sent for ${r.reference}`);
    } catch (e) {
      console.error(
        `[mail] confirmation for ${r.reference} failed (attempt ${r.email_attempts}), will retry:`,
        (e as Error).message,
      );
    }
  }
}

async function runMonday() {
  const now = Date.now();
  const { rows } = await pool.query(
    `WITH claimed AS (
       UPDATE ${M}.notification_outbox SET claimed_at = $1::bigint, attempts = attempts + 1
       WHERE booking_id IN (
         SELECT booking_id FROM ${M}.notification_outbox
         WHERE delivered_at IS NULL AND attempts < $2 AND created_at > $1::bigint - 604800000
           AND (claimed_at IS NULL OR claimed_at < $1::bigint - $3::bigint)
         ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED)
       RETURNING booking_id, attempts)
     SELECT b.*, claimed.attempts FROM ${M}.bookings b JOIN claimed ON claimed.booking_id = b.id`,
    [now, MAX_ATTEMPTS, RETRY_MS],
  );
  for (const r of rows) {
    const input = mondayInput(r);
    const reference = input.reference;
    try {
      await deliver(input);
      await pool.query(
        `UPDATE ${M}.notification_outbox SET delivered_at = $1 WHERE booking_id = $2`,
        [Date.now(), r.id],
      );
      console.log(`[mail] Monday Madness confirmation sent for ${reference}`);
    } catch (e) {
      console.error(
        `[mail] Monday confirmation for ${reference} failed (attempt ${r.attempts}), will retry:`,
        (e as Error).message,
      );
    }
  }
}

type Row = Record<string, any>;
/** A studio/service booking row (+ room_name) as email input. */
function studioInput(r: Row): ConfirmationInput {
  const paid = r.paid_at || r.status === "confirmed" ? Number(r.amount_due_cents) : 0;
  return {
    kind: "studio",
    id: r.id,
    reference: r.reference,
    name: r.customer_name,
    email: r.customer_email,
    phone: r.customer_phone,
    notes: r.notes,
    title: r.room_name,
    date: r.date,
    startMinute: Number(r.start_minute),
    endMinute: Number(r.end_minute),
    hours: Number(r.hours),
    attendees: Number(r.attendees ?? 1),
    paidCents: paid,
    balanceCents: Number(r.subtotal_cents) - paid,
    currency: r.currency,
    bookingUrl: `${config.frontendUrl}/booking/success/?booking=${r.id}`,
  };
}
function mondayInput(r: Row): ConfirmationInput {
  return {
    kind: "monday",
    id: r.id,
    reference: `MM-${String(r.id).slice(0, 8).toUpperCase()}`,
    name: r.name,
    email: r.email,
    notes: r.notes,
    title: "Monday Madness",
    date: r.date,
    startMinute: Number(r.start),
    endMinute: Number(r.start) + Number(r.hours) * 60,
    hours: Number(r.hours),
    paidCents: Number(r.amount),
    balanceCents: 0,
    currency: r.currency,
    bookingUrl: `${config.frontendUrl}/monday-madness/?booking=${r.id}`,
  };
}

// ── reminders (~24 h before a confirmed session; once) ──────────────────────
export const DEFAULT_REMINDERS: ReminderWording & { enabled: boolean; hoursBefore: number } = {
  enabled: true,
  hoursBefore: 24,
  subject: "Reminder: {room}, {date} at {time}",
  intro:
    "Hi {name},\n\nThis is a friendly reminder of your booking at KYYBA Music Studios. We're looking forward to seeing you.",
};
export type ReminderSettings = typeof DEFAULT_REMINDERS;

export async function reminderSettings(): Promise<ReminderSettings> {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM ${config.contentSchema}.settings WHERE key = 'booking-reminders'`,
    );
    return { ...DEFAULT_REMINDERS, ...((rows[0]?.value as Partial<ReminderSettings>) ?? {}) };
  } catch {
    return DEFAULT_REMINDERS;
  }
}

const REMINDER_ATTEMPTS = 5;
async function runReminders() {
  const set = await reminderSettings();
  if (!set.enabled) return;
  const due = await pool.query(
    `SELECT * FROM (
       SELECT 'studio' AS source, b.id, b.created_at,
         (b.date + make_interval(mins => b.start_minute)) AT TIME ZONE $1 AS starts_at
       FROM ${S}.bookings b WHERE b.status = 'confirmed' AND b.customer_email <> ''
       UNION ALL
       SELECT 'monday', m.id, to_timestamp(m.created_at / 1000.0),
         (m.date + make_interval(mins => m.start)) AT TIME ZONE $1
       FROM ${M}.bookings m WHERE m.status = 'confirmed'
     ) x
     WHERE starts_at > now() AND starts_at <= now() + $2 * interval '1 hour'
       AND created_at < now() - interval '2 hours'
       AND NOT EXISTS (SELECT 1 FROM ${S}.booking_meta bm WHERE bm.source = x.source AND bm.booking_id = x.id
         AND (bm.reminder_sent_at IS NOT NULL OR bm.outcome IS NOT NULL OR bm.reminder_attempts >= $3))
     ORDER BY starts_at LIMIT 20`,
    [config.timezone, set.hoursBefore, REMINDER_ATTEMPTS],
  );
  for (const d of due.rows) {
    // Claim it (atomic per row: several backend processes never send it twice).
    const claim = await pool.query(
      `INSERT INTO ${S}.booking_meta AS bm (source, booking_id, reminder_claimed_at, reminder_attempts) VALUES ($1, $2, now(), 1)
       ON CONFLICT (source, booking_id) DO UPDATE SET reminder_claimed_at = now(), reminder_attempts = bm.reminder_attempts + 1
       WHERE bm.reminder_sent_at IS NULL AND bm.reminder_attempts < $3
         AND (bm.reminder_claimed_at IS NULL OR bm.reminder_claimed_at < now() - $4 * interval '1 millisecond')
       RETURNING bm.reminder_attempts`,
      [d.source, d.id, REMINDER_ATTEMPTS, RETRY_MS],
    );
    if (!claim.rowCount) continue;
    try {
      const input =
        d.source === "studio"
          ? studioInput(
              (
                await pool.query(
                  `SELECT b.*, r.name AS room_name FROM ${S}.bookings b JOIN ${S}.rooms r ON r.id = b.room_id WHERE b.id = $1`,
                  [d.id],
                )
              ).rows[0],
            )
          : mondayInput((await pool.query(`SELECT * FROM ${M}.bookings WHERE id = $1`, [d.id])).rows[0]);
      await send(input.email, reminderEmail(input, set), { ics: icsFile(input), tag: `${input.kind}-reminder` });
      await pool.query(`UPDATE ${S}.booking_meta SET reminder_sent_at = now() WHERE source = $1 AND booking_id = $2`, [
        d.source,
        d.id,
      ]);
      console.log(`[mail] reminder sent for ${input.reference}`);
    } catch (e) {
      console.error(`[mail] reminder for ${d.source}:${d.id} failed, will retry:`, (e as Error).message);
    }
  }
}

// ── payment link (staff booking paid online) ────────────────────────────────
/** Sent right away; throws if it could not be sent (the admin shows the link to copy). */
export async function sendPaymentLink(bookingId: string, checkoutUrl: string, expiresAt: Date) {
  const r = (
    await pool.query(
      `SELECT b.*, r.name AS room_name FROM ${S}.bookings b JOIN ${S}.rooms r ON r.id = b.room_id WHERE b.id = $1`,
      [bookingId],
    )
  ).rows[0];
  const input = studioInput(r);
  await send(input.email, paymentLinkEmail(input, checkoutUrl, Number(r.amount_due_cents), expiresAt), {
    tag: "studio-payment-link",
  });
}

// ── website form notifications (to the studio inbox) ────────────────────────
/** Forms that are newsletter sign-ups: stored as leads, no email to the studio. */
export const isNewsletterForm = (form: string) => /newsletter|subscribe|sign-?up|mailing/i.test(form);

async function runForms() {
  if (!config.email.formsNotify) return;
  const { rows } = await pool.query(
    `UPDATE ${S}.form_submissions f SET notify_claimed_at = now(), notify_attempts = f.notify_attempts + 1
     WHERE f.id IN (
       SELECT id FROM ${S}.form_submissions
       WHERE notify_pending AND notified_at IS NULL AND notify_attempts < $1 AND created_at > now() - interval '7 days'
         AND (notify_claimed_at IS NULL OR notify_claimed_at < now() - $2 * interval '1 millisecond')
       ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED)
     RETURNING f.*`,
    [MAX_ATTEMPTS, RETRY_MS],
  );
  for (const r of rows) {
    try {
      await send(
        config.email.formsNotify,
        formNotificationEmail({
          id: Number(r.id),
          form: r.form,
          page: r.page,
          data: Object.fromEntries(orderedEntries(r)),
          name: r.name,
          email: r.email,
          adminUrl: `${config.frontendUrl}/admin/form-submissions/?id=${r.id}`,
        }),
        { replyTo: r.email || undefined, tag: "form" },
      );
      await pool.query(`UPDATE ${S}.form_submissions SET notified_at = now() WHERE id = $1`, [r.id]);
    } catch (e) {
      console.error(`[mail] form notification ${r.id} failed, will retry:`, (e as Error).message);
    }
  }
}

// ── scheduling ──────────────────────────────────────────────────────────────
let running = false;
let again = false;

async function run() {
  if (!smtpReady() && !previewMode()) return; // production without SMTP: keep everything queued
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await runStudio();
      await runMonday();
      await runForms();
      await runReminders();
    } while (again);
  } catch (e) {
    console.error("[mail] queue error:", (e as Error).message);
  } finally {
    running = false;
  }
}

/** Send any waiting confirmations now (called right after a payment is confirmed). */
export function kickMailer() {
  setImmediate(() => void run());
}

export async function migrateMailer() {
  await pool.query(`
    ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS email_sent_at timestamptz;
    ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS email_claimed_at timestamptz;
    ALTER TABLE ${S}.bookings ADD COLUMN IF NOT EXISTS email_attempts integer NOT NULL DEFAULT 0;
    ALTER TABLE ${M}.notification_outbox ADD COLUMN IF NOT EXISTS claimed_at bigint;
    ALTER TABLE ${M}.notification_outbox ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
    ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS notify_pending boolean NOT NULL DEFAULT false;
    ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS notified_at timestamptz;
    ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS notify_claimed_at timestamptz;
    ALTER TABLE ${S}.form_submissions ADD COLUMN IF NOT EXISTS notify_attempts integer NOT NULL DEFAULT 0;
  `);
}

export function startMailer() {
  if (!smtpReady())
    console.warn(
      process.env.NODE_ENV === "production"
        ? "[mail] SMTP_HOST is not set — booking confirmation emails are queued, not sent. Set SMTP_* in .env and restart."
        : `[mail] SMTP_HOST is not set — confirmation emails are saved to ${PREVIEW_DIR}/ instead of being sent.`,
    );
  const timer = setInterval(() => void run(), 30_000);
  timer.unref();
  kickMailer();
}
