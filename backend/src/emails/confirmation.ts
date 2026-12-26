// Booking confirmation emails: the customer's email (HTML + plain text + .ics
// calendar invite) and the studio's copy. Wording comes from the CMS
// (Settings → Booking emails); booking facts are always filled in here.
import { config } from "../config.ts";
import { formatMinute } from "../lib/booking-rules.ts";

export type Wording = {
  subject: string;
  heading: string;
  intro: string;
  beforeYouCome: string;
  signOff: string;
};

export type ConfirmationInput = {
  kind: "studio" | "monday";
  id: string;
  reference: string;
  name: string;
  email: string;
  phone?: string;
  notes?: string;
  /** Room name, or "Monday Madness" */
  title: string;
  date: string; // YYYY-MM-DD, studio time
  startMinute: number;
  endMinute: number;
  hours: number;
  /** Group services: number of attendees booked */
  attendees?: number;
  paidCents: number;
  balanceCents: number;
  currency: string;
  /** Page where the customer can see this booking */
  bookingUrl: string;
};

export type Email = { subject: string; html: string; text: string };

const TZ = "America/New_York";
const RED = "#ff2b20";
const INK = "#080808";

export const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const longDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

export const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);

const timeRange = (b: ConfirmationInput) =>
  `${formatMinute(b.startMinute)} – ${formatMinute(b.endMinute)}`;

/** {name} {reference} {date} {time} {room} → booking values (plain text; escaped later). */
function fill(template: string, b: ConfirmationInput) {
  const values: Record<string, string> = {
    name: b.name.split(/\s+/)[0] || b.name,
    reference: b.reference,
    date: longDate(b.date),
    time: timeRange(b),
    room: b.title,
  };
  return template.replace(
    /\{(name|reference|date|time|room)\}/g,
    (_, k: string) => values[k],
  );
}

// ── Calendar ────────────────────────────────────────────────────────────────
const icsLocal = (date: string, minute: number) =>
  `${date.replaceAll("-", "")}T${String(Math.floor(minute / 60)).padStart(2, "0")}${String(minute % 60).padStart(2, "0")}00`;
const icsText = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/([,;])/g, "\\$1");
const eventTitle = (b: ConfirmationInput) =>
  b.kind === "monday"
    ? "KYYBA Monday Madness"
    : `${b.title} · ${config.studio.name}`;

export function googleCalendarUrl(b: ConfirmationInput) {
  const url = new URL("https://calendar.google.com/calendar/render");
  url.searchParams.set("action", "TEMPLATE");
  url.searchParams.set("text", eventTitle(b));
  url.searchParams.set(
    "dates",
    `${icsLocal(b.date, b.startMinute)}/${icsLocal(b.date, b.endMinute)}`,
  );
  url.searchParams.set("ctz", TZ);
  url.searchParams.set(
    "location",
    `${config.studio.name}, ${config.studio.address}`,
  );
  url.searchParams.set(
    "details",
    `Booking reference ${b.reference}. Questions: ${config.studio.phone}`,
  );
  return url.href;
}

/** iCalendar file (same format as the Monday Madness page's "Add to calendar"). */
export function icsFile(b: ConfirmationInput, now = new Date()) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//KYYBA//Booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VTIMEZONE",
    `TZID:${TZ}`,
    "BEGIN:STANDARD",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "TZNAME:EST",
    "END:STANDARD",
    "BEGIN:DAYLIGHT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "TZNAME:EDT",
    "END:DAYLIGHT",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    `UID:${b.id}@kyybamusicstudios.com`,
    `DTSTAMP:${now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "")}`,
    `DTSTART;TZID=${TZ}:${icsLocal(b.date, b.startMinute)}`,
    `DTEND;TZID=${TZ}:${icsLocal(b.date, b.endMinute)}`,
    `SUMMARY:${icsText(eventTitle(b))}`,
    `LOCATION:${icsText(config.studio.address)}`,
    `DESCRIPTION:${icsText(`Booking reference ${b.reference}. Questions: ${config.studio.phone}`)}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

// ── HTML pieces ─────────────────────────────────────────────────────────────
const paragraphs = (s: string) =>
  s
    .trim()
    .split(/\n{2,}/)
    .map(
      (p) => `<p style="margin:0 0 16px;">${esc(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");

const rows = (items: [string, string][]) =>
  items
    .map(
      ([k, v]) =>
        `<tr><td style="padding:10px 0;border-bottom:1px solid #ecebe6;color:#6b6b63;font-size:14px;width:38%;vertical-align:top;">${esc(k)}</td>` +
        `<td style="padding:10px 0;border-bottom:1px solid #ecebe6;color:${INK};font-size:15px;font-weight:600;vertical-align:top;">${esc(v)}</td></tr>`,
    )
    .join("");

const button = (href: string, label: string, primary: boolean) =>
  `<a href="${esc(href)}" style="display:inline-block;margin:0 8px 10px 0;padding:13px 22px;border-radius:999px;font-weight:700;font-size:15px;text-decoration:none;` +
  (primary
    ? `background:${RED};color:#ffffff;`
    : `background:#ffffff;color:${INK};border:1px solid ${INK};`) +
  `">${esc(label)}</a>`;

function layout(preheader: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(config.studio.name)}</title></head>
<body style="margin:0;padding:0;background:#f4f3ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:${INK};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f3ee;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:${INK};padding:22px 28px;border-bottom:4px solid ${RED};">
<span style="color:#ffffff;font-size:15px;font-weight:800;letter-spacing:3px;">KYYBA</span><span style="color:${RED};font-size:15px;font-weight:800;letter-spacing:3px;"> MUSIC STUDIOS</span>
</td></tr>
<tr><td style="padding:30px 28px 10px;font-size:16px;line-height:1.55;">${body}</td></tr>
<tr><td style="padding:20px 28px 28px;border-top:1px solid #ecebe6;color:#6b6b63;font-size:13px;line-height:1.6;">
${esc(config.studio.name)} · ${esc(config.studio.address)}<br>
<a href="tel:${config.studio.tel}" style="color:#6b6b63;">${esc(config.studio.phone)}</a> · <a href="${esc(config.frontendUrl)}/" style="color:#6b6b63;">kyybamusicstudios.com</a>
</td></tr>
</table></td></tr></table></body></html>`;
}

const lengthLabel = (b: ConfirmationInput) => {
  const min = b.endMinute - b.startMinute;
  return min % 60 === 0 ? `${min / 60} hr` : `${min} min`;
};
/** Nothing to pay (free / price-on-request service). */
const isFreeBooking = (b: ConfirmationInput) => b.paidCents === 0 && b.balanceCents === 0;

function detailItems(b: ConfirmationInput): [string, string][] {
  const items: [string, string][] = [
    ["Booking reference", b.reference],
    [b.kind === "monday" ? "Session" : "Booking", b.title],
    ["Date", longDate(b.date)],
    ["Time (Atlanta)", `${timeRange(b)} (${lengthLabel(b)})`],
  ];
  if (b.attendees && b.attendees > 1) items.push(["Attendees", String(b.attendees)]);
  items.push(isFreeBooking(b) ? ["Price", "No payment needed"] : ["Paid", money(b.paidCents, b.currency)]);
  if (b.balanceCents > 0)
    items.push([
      "Balance due at the studio",
      money(b.balanceCents, b.currency),
    ]);
  items.push(["Where", config.studio.address]);
  return items;
}

// ── Customer email ──────────────────────────────────────────────────────────
/** Default intro for bookings that needed no payment (the saved intro talks about payment). */
const FREE_INTRO = "Hi {name},\n\nThanks for booking with KYYBA Music Studios. Your {room} booking is confirmed.";

export function customerEmail(b: ConfirmationInput, w: Wording): Email {
  if (isFreeBooking(b) && /payment|paid/i.test(w.intro)) w = { ...w, intro: FREE_INTRO };
  const tips = w.beforeYouCome
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean);
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${config.studio.name}, ${config.studio.address}`)}`;
  const html = layout(
    `${longDate(b.date)}, ${timeRange(b)} · Ref ${b.reference}`,
    `<h1 style="margin:0 0 18px;font-size:26px;line-height:1.2;color:${INK};">${esc(fill(w.heading, b))}</h1>
${paragraphs(fill(w.intro, b))}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:8px 0 22px;">${rows(detailItems(b))}</table>
<div style="margin:0 0 14px;">${button(googleCalendarUrl(b), "Add to Google Calendar", true)}${button(maps, "Get directions", false)}</div>
<p style="margin:0 0 22px;font-size:14px;color:#6b6b63;">Apple Calendar or Outlook: open the attached <strong>kyyba-booking.ics</strong>. <a href="${esc(b.bookingUrl)}" style="color:${INK};">View your booking</a></p>
${tips.length ? `<h2 style="margin:0 0 10px;font-size:17px;">Before you come</h2><ul style="margin:0 0 20px;padding-left:20px;">${tips.map((t) => `<li style="margin:0 0 6px;">${esc(fill(t, b))}</li>`).join("")}</ul>` : ""}
${paragraphs(fill(w.signOff, b))}`,
  );
  const text = [
    fill(w.heading, b),
    "",
    fill(w.intro, b).trim(),
    "",
    ...detailItems(b).map(([k, v]) => `${k}: ${v}`),
    "",
    `Add to Google Calendar: ${googleCalendarUrl(b)}`,
    "Apple Calendar / Outlook: open the attached kyyba-booking.ics",
    `View your booking: ${b.bookingUrl}`,
    ...(tips.length
      ? ["", "Before you come:", ...tips.map((t) => `- ${fill(t, b)}`)]
      : []),
    "",
    fill(w.signOff, b).trim(),
    "",
    `${config.studio.name} · ${config.studio.address} · ${config.studio.phone}`,
  ].join("\n");
  return { subject: fill(w.subject, b).replace(/[\r\n]+/g, " "), html, text };
}

// ── Studio copy ─────────────────────────────────────────────────────────────
export function studioEmail(b: ConfirmationInput): Email {
  const items: [string, string][] = [
    ...detailItems(b).filter(([k]) => k !== "Where"),
    ["Customer", b.name],
    ["Email", b.email],
  ];
  if (b.kind === "monday") items.push(["Booking ID (Stripe reference)", b.id]);
  if (b.phone) items.push(["Phone", b.phone]);
  if (b.notes) items.push(["Notes", b.notes]);
  const what = b.kind === "monday" ? "Monday Madness" : b.title;
  const subject = `New booking: ${what}, ${longDate(b.date)} ${formatMinute(b.startMinute)} (${b.reference})`;
  const html = layout(
    `${b.name} · ${longDate(b.date)} ${timeRange(b)}`,
    `<h1 style="margin:0 0 18px;font-size:22px;">${isFreeBooking(b) ? "New booking" : "New paid booking"}</h1>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px;">${rows(items)}</table>
<p style="margin:0;font-size:14px;color:#6b6b63;">The customer was sent a confirmation with a calendar invite. Booking details, refunds and notes: admin → Bookings.</p>`,
  );
  const text = [
    "New paid booking",
    "",
    ...items.map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
  return { subject, html, text };
}

// ── Reminder (~24 h before) ─────────────────────────────────────────────────
export type ReminderWording = { subject: string; intro: string };

export function reminderEmail(b: ConfirmationInput, w: ReminderWording): Email {
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${config.studio.name}, ${config.studio.address}`)}`;
  const items = detailItems(b).filter(([k]) => k !== "Paid" && k !== "Price");
  const html = layout(
    `${longDate(b.date)}, ${timeRange(b)} · Ref ${b.reference}`,
    `<h1 style="margin:0 0 18px;font-size:26px;line-height:1.2;color:${INK};">See you soon</h1>
${paragraphs(fill(w.intro, b))}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:8px 0 22px;">${rows(items)}</table>
<div style="margin:0 0 14px;">${button(googleCalendarUrl(b), "Add to Google Calendar", true)}${button(maps, "Get directions", false)}</div>
<p style="margin:0 0 22px;font-size:14px;color:#6b6b63;">Need to change something? Call us at <a href="tel:${config.studio.tel}" style="color:${INK};">${esc(config.studio.phone)}</a> and give your booking reference.</p>`,
  );
  const text = [
    "See you soon",
    "",
    fill(w.intro, b).trim(),
    "",
    ...items.map(([k, v]) => `${k}: ${v}`),
    "",
    `Add to Google Calendar: ${googleCalendarUrl(b)}`,
    `Need to change something? Call ${config.studio.phone}.`,
  ].join("\n");
  return { subject: fill(w.subject, b).replace(/[\r\n]+/g, " "), html, text };
}

// ── Payment link (booking made by staff, paid online) ───────────────────────
export function paymentLinkEmail(b: ConfirmationInput, url: string, amountCents: number, expiresAt: Date): Email {
  const until = expiresAt.toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const items = detailItems(b).filter(([k]) => k !== "Paid" && k !== "Price");
  items.push(["Amount", money(amountCents, b.currency)]);
  const html = layout(
    `Complete your booking ${b.reference}`,
    `<h1 style="margin:0 0 18px;font-size:26px;line-height:1.2;color:${INK};">Complete your booking</h1>
${paragraphs(`Hi ${b.name.split(/\s+/)[0] || b.name},\n\nWe've reserved ${b.title} for you. Please pay securely online to confirm it — the time is held until ${until} (Atlanta time).`)}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:8px 0 22px;">${rows(items)}</table>
<div style="margin:0 0 14px;">${button(url, `Pay ${money(amountCents, b.currency)} securely`, true)}</div>
<p style="margin:0 0 22px;font-size:14px;color:#6b6b63;">Payments are processed by Stripe. You'll get a confirmation with a calendar invite once it's paid.</p>`,
  );
  const text = [
    "Complete your booking",
    "",
    `We've reserved ${b.title} for you. Pay online to confirm it (held until ${until}, Atlanta time):`,
    url,
    "",
    ...items.map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
  return { subject: `Complete your booking: ${b.title}, ${longDate(b.date)} (${b.reference})`, html, text };
}

// ── Website form → studio inbox ─────────────────────────────────────────────
/** Readable names of the website's forms and fields (others: "your-email" → "Your email"). */
export const FORM_LABELS: Record<string, string> = {
  contact: "Contact",
  "podcast-booking": "Podcast booking",
};
export const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  email: "Email",
  phone: "Phone",
  topic: "Topic",
  message: "Message",
  format: "Format",
  duration: "Duration",
  brand: "Brand / show",
  date: "Preferred date",
  guests: "Guests",
};
const humanize = (k: string) => {
  const t = k.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1).toLowerCase() : k;
};
export const formLabel = (form: string) => FORM_LABELS[form] ?? humanize(form);
export const fieldLabel = (key: string) => FIELD_LABELS[key.toLowerCase()] ?? humanize(key);

export function formNotificationEmail(f: {
  id: number;
  form: string;
  page: string;
  data: Record<string, unknown>;
  name: string;
  email: string;
  adminUrl: string;
}): Email {
  const items: [string, string][] = Object.entries(f.data ?? {}).map(([k, v]) => [
    fieldLabel(k),
    Array.isArray(v) ? v.join(", ") : String(v ?? ""),
  ]);
  const from = f.name || f.email || "someone";
  const html = layout(
    `${formLabel(f.form)} from ${from}`,
    `<h1 style="margin:0 0 18px;font-size:22px;">New ${esc(formLabel(f.form).toLowerCase())} message</h1>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px;">${rows([...items, ["Sent from", f.page || "—"]])}</table>
<p style="margin:0 0 10px;">${button(f.adminUrl, "Open in admin (Leads)", true)}</p>
<p style="margin:0;font-size:14px;color:#6b6b63;">${f.email ? "Reply to this email to answer the sender directly." : "The sender left no email address."}</p>`,
  );
  const text = [
    `New ${formLabel(f.form)} message`,
    "",
    ...items.map(([k, v]) => `${k}: ${v}`),
    `Sent from: ${f.page || "—"}`,
    "",
    `Admin: ${f.adminUrl}`,
  ].join("\n");
  return { subject: `${formLabel(f.form)}: ${from}`.replace(/[\r\n]+/g, " ").slice(0, 200), html, text };
}
