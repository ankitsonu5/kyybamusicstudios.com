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
import {
  customerEmail,
  icsFile,
  studioEmail,
  type ConfirmationInput,
  type Email,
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
         AND updated_at > now() - interval '7 days'
         AND (email_claimed_at IS NULL OR email_claimed_at < now() - $2 * interval '1 millisecond')
       ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED)
     RETURNING b.*, r.name AS room_name`,
    [MAX_ATTEMPTS, RETRY_MS],
  );
  for (const r of rows) {
    const paid = Number(r.amount_due_cents);
    const input: ConfirmationInput = {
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
      paidCents: paid,
      balanceCents: Number(r.subtotal_cents) - paid,
      currency: r.currency,
      bookingUrl: `${config.frontendUrl}/booking/success/?booking=${r.id}`,
    };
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
    const reference = `MM-${String(r.id).slice(0, 8).toUpperCase()}`;
    const input: ConfirmationInput = {
      kind: "monday",
      id: r.id,
      reference,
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
