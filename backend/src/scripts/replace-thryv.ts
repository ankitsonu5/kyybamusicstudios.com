// npm run migrate:thryv [-- --dry]
// One-off content migration: the studio no longer uses Thryv (scheduling, contact
// form, event RSVPs). Replaces every Thryv embed / link in pages, posts and the
// site header/footer with our own booking (/booking/), forms (/api/forms/*) and
// Monday Madness page. Idempotent — safe to run again. Each changed page/post
// gets two revisions (before, after), so any change can be restored in /admin.
import { pool, tx } from "../db.ts";
import { C, migrateContent } from "../cms/schema.ts";
import { saveRevision, audit } from "../cms/auth.ts";
import {
  loadPost,
  mergePageInput,
  mergePostInput,
  pageInputOf,
  postInputOf,
  savePage,
  savePost,
} from "../cms/content.ts";
import { revalidateSite } from "../cms/revalidate.ts";

const dry = process.argv.includes("--dry");
const THRYV = /https?:\/\/go\.thryv\.com\/site\/LOC493B33DF\/[^"'\s<>]*/;

// Thryv service id → what to book on our site.
type Bookable = { href: string; name: string; meta: string; blurb: string };
const consult = (
  slug: string,
  name: string,
  meta: string,
  blurb: string,
): Bookable => ({ href: `/booking/?service=${slug}`, name, meta, blurb });
const SERVICES: Record<string, Bookable> = {
  lio1m4sx7xpqwv9h: {
    href: "/booking/?room=a-room",
    name: "A Room w/Private Lounge",
    meta: "Includes engineer · 3 hour minimum · $125/hr",
    blurb:
      "Track in a pro-grade room with your own private lounge for breaks, playback and client comfort.",
  },
  xivdcnwo8rnoxms8: {
    href: "/booking/?room=b-room",
    name: "B Room",
    meta: "Includes engineer · 2 hour minimum · $135/hr",
    blurb:
      "A focused, acoustically treated recording space built for clean takes, tight performances and fast sessions.",
  },
  o9bv7cdmnvf3d2p8: {
    href: "/monday-madness/",
    name: "Monday Madness",
    meta: "Mondays only · $50/hr · 2 hour minimum",
    blurb:
      "Discounted studio sessions every Monday — first come, first served.",
  },
  u5y9iv335jq2i0qw: consult(
    "artist-strategy",
    "Artist Strategy Consultation",
    "90 minutes · $125",
    "A one-on-one strategy session on your releases, brand and next moves.",
  ),
  wumn0bwpkc7ymkmt: consult(
    "ai-workshop",
    "AI & ChatGPT for Artists (Group)",
    "30 minutes · $99",
    "A practical group session on using ChatGPT and AI tools for content, release planning and daily workflows.",
  ),
  tt8tci3sjkb7axig: consult(
    "collect-the-bag",
    "Collect The Bag™ — VIP Small Group",
    "30 minutes · $83",
    "How music royalties work and where artists commonly lose money — clarity and next steps without overwhelm.",
  ),
  in9jptw8yk1xwaly: consult(
    "distribution",
    "Artist Distribution Setup",
    "1 hour",
    "Account creation, profile optimization, payout/tax settings and DSP delivery preferences, dialed in.",
  ),
  sxu019we3czktftv: consult(
    "label-advisory",
    "Label / Sublabel Advisory",
    "30 minutes",
    "For independent labels, sublabels and collectives: distribution structure, royalty workflows and operational clarity.",
  ),
  vllkstx8agrmue49: consult(
    "live-performance",
    "KYYLIVE — In-Studio Filmed Performance",
    "2 hours · $25",
    "An intimate, filmed in-studio performance experience. Attendance is limited.",
  ),
  "31uwemooaw0crhhy": consult(
    "royalty-audit",
    "Royalty Audit & Cleanup",
    "1 hour · $300",
    "Confirm you're properly registered and collecting royalties — we identify gaps, missing registrations and next steps.",
  ),
};
const EVENT_SPACE: Bookable = {
  href: "/booking/?room=event-space",
  name: "Event Space",
  meta: "$200/hr · 1 hour minimum",
  blurb:
    "A flexible space for listening parties, showcases, shoots and private events.",
};
const STUDIO: Bookable = {
  href: "/booking/",
  name: "a studio session",
  meta: "Pick a room, date and time",
  blurb: "Choose your room, pick a time and pay securely online.",
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

function bookingCta(b: Bookable): string {
  return `<div class="kf-cta">
				<span class="kf-meta">${esc(b.meta)}</span>
				<h3>Book ${esc(b.name)}</h3>
				<p>${esc(b.blurb)}</p>
				<a href="${b.href}" class="btn btn-primary btn-lg">Choose a date &amp; time</a>
			</div>`;
}

const CONTACT_FORM = `<form data-kyyba-form="contact" class="kf" style="padding:32px;">
				<div class="kf-grid">
					<label>Full Name<input name="name" required maxlength="120" autocomplete="name"></label>
					<label>Email<input name="email" type="email" required maxlength="200" autocomplete="email"></label>
					<label>Phone<input name="phone" type="tel" maxlength="40" autocomplete="tel"></label>
					<label>Topic<select name="topic"><option>Recording session</option><option>Podcast</option><option>Event space</option><option>Consulting</option><option>Music distribution</option><option>Something else</option></select></label>
					<label class="kf-wide">Message<textarea name="message" required maxlength="5000"></textarea></label>
				</div>
				<input name="website" tabindex="-1" autocomplete="off" class="kf-hp" aria-hidden="true">
				<button type="submit" class="btn btn-primary">Send message</button>
				<p class="kf-status" data-form-status aria-live="polite"></p>
			</form>`;

const ROOM_ALIAS: Record<string, string> = {
  a: "a-room",
  b: "b-room",
  event: "event-space",
};

/** Rewrite one chunk of HTML. `route` picks the fallback for the room pages. */
export function rewrite(html: string, route = ""): string {
  let out = html;
  // Scheduling embeds → a booking card.
  out = out.replace(
    /<iframe\b[^>]*go\.thryv\.com\/site\/LOC493B33DF\/online-scheduling[^>]*>\s*<\/iframe>/gi,
    (tag) => {
      const id = /[?&]service=([a-z0-9]+)/i.exec(tag)?.[1] ?? "";
      const b =
        SERVICES[id] ?? (route.endsWith("_room/event") ? EVENT_SPACE : STUDIO);
      return bookingCta(b);
    },
  );
  // Contact form embed → our form.
  out = out.replace(
    /<iframe\b[^>]*go\.thryv\.com\/site\/LOC493B33DF\/contact-us[^>]*>\s*<\/iframe>/gi,
    CONTACT_FORM,
  );
  // Event RSVP buttons (Game Day Mixer): Eventbrite stays, Thryv goes.
  out = out.replace(
    /\s*<a\b[^>]*class="[^"]*gdm-btn-thryv[^"]*"[^>]*>[\s\S]*?<\/a>/gi,
    "",
  );
  // Any other Thryv link → the matching page on our site, same tab.
  out = out.replace(/<a\b[^>]*>/gi, (tag) => {
    const m = /href="([^"]*)"/i.exec(tag);
    if (!m || !THRYV.test(m[1])) return tag;
    const id = /[?&]service=([a-z0-9]+)/i.exec(m[1])?.[1] ?? "";
    const href = /contact-us/.test(m[1])
      ? "/contact/"
      : (SERVICES[id]?.href ?? "/booking/");
    return tag
      .replace(m[0], `href="${href}"`)
      .replace(/\s+target="_blank"/i, "")
      .replace(/\s+rel="noopener noreferrer"/i, "");
  });
  // Old booking page links.
  out = out.replace(
    /href="\/book\/(?:\?room=([a-z-]+))?"/g,
    (_m, room?: string) =>
      room
        ? `href="/booking/?room=${ROOM_ALIAS[room] ?? room}"`
        : 'href="/booking/"',
  );
  // Comments that described the embeds.
  out = out
    .replace(/(<!--[^>]*?)Thryv scheduling embed/g, "$1Booking")
    .replace(/(<!--[^>]*?)Thryv contact form embed/g, "$1Contact form")
    .replace(/(<!--[^>]*?)Thryv form/g, "$1form");
  return out;
}

const fixLabel = (l: string) =>
  l
    .replace(/Thryv scheduling embed/i, "Booking")
    .replace(/Thryv contact form embed/i, "Contact form")
    .replace(/\s*\+?\s*Thryv form/i, " + form")
    .trim();

type Section = { type: string; label?: string; html?: string } & Record<
  string,
  unknown
>;

let changedPages = 0;
let changedPosts = 0;
await migrateContent();

// ── pages ──────────────────────────────────────────────────────────────────
const pages = (await pool.query(`SELECT id FROM ${C}.pages ORDER BY route`))
  .rows;
for (const { id } of pages) {
  await tx(async (c) => {
    const prev = (
      await c.query(`SELECT * FROM ${C}.pages WHERE id = $1 FOR UPDATE`, [id])
    ).rows[0];
    const sections = (prev.sections ?? []) as Section[];
    let touched = false;
    const next = sections.map((s) => {
      if (s.type !== "html" || typeof s.html !== "string") return s;
      const html = rewrite(s.html, prev.route);
      const label = s.label ? fixLabel(s.label) : s.label;
      if (html === s.html && label === s.label) return s;
      touched = true;
      return { ...s, html, label };
    });
    // The old /book/ pages now redirect to /booking/ (next.config.ts).
    const retire = /^book(\/|$)/.test(prev.route) && !prev.seo_noindex;
    if (!touched && !retire) return;
    changedPages++;
    console.log(`page  /${prev.route}${prev.route ? "/" : ""}`);
    if (dry) return;
    await saveRevision(c, "page", id, pageInputOf(prev), null);
    const patch: Record<string, unknown> = { sections: next };
    if (retire) patch.seo = { noindex: true };
    const { input } = await savePage(c, prev, mergePageInput(prev, patch));
    await saveRevision(c, "page", id, input, null);
    await audit(
      c,
      null,
      "page.update",
      "page",
      id,
      `${input.title} (Thryv removed)`,
    );
  });
}

// ── posts ──────────────────────────────────────────────────────────────────
const posts = (
  await pool.query(
    `SELECT id FROM ${C}.posts WHERE html ~* 'thryv|href="/book/' ORDER BY id`,
  )
).rows;
for (const { id } of posts) {
  await tx(async (c) => {
    await c.query(`SELECT 1 FROM ${C}.posts WHERE id = $1 FOR UPDATE`, [id]);
    const prev = await loadPost(id, c);
    if (!prev) return;
    const html = rewrite(prev.html);
    if (html === prev.html) return;
    changedPosts++;
    console.log(`post  /blog/${prev.slug}/`);
    if (dry) return;
    await saveRevision(c, "post", id, postInputOf(prev), null);
    const { input } = await savePost(c, prev, mergePostInput(prev, { html }));
    await saveRevision(c, "post", id, input, null);
    await audit(
      c,
      null,
      "post.update",
      "post",
      id,
      `${input.title} (Thryv removed)`,
    );
  });
}

// ── header / footer ────────────────────────────────────────────────────────
let changedLayout = false;
await tx(async (c) => {
  const row = (
    await c.query(
      `SELECT value FROM ${C}.settings WHERE key = 'site-layout' FOR UPDATE`,
    )
  ).rows[0];
  if (!row) return;
  const v = row.value as Record<string, unknown>;
  const next: Record<string, unknown> = { ...v };
  for (const k of Object.keys(v))
    if (typeof v[k] === "string") next[k] = rewrite(v[k] as string);
  if (JSON.stringify(next) === JSON.stringify(v)) return;
  changedLayout = true;
  console.log("setting  site-layout (header/footer)");
  if (dry) return;
  await saveRevision(c, "site-layout", "site-layout", v, null);
  await c.query(
    `UPDATE ${C}.settings SET value = $1, updated_at = now() WHERE key = 'site-layout'`,
    [JSON.stringify(next)],
  );
  await saveRevision(c, "site-layout", "site-layout", next, null);
  await audit(
    c,
    null,
    "settings.update",
    "settings",
    "site-layout",
    "Thryv removed",
  );
});

const left = (
  await pool.query(
    `SELECT 'page /' || route AS what FROM ${C}.pages WHERE html ~* 'go\\.thryv\\.com'
     UNION ALL SELECT 'post ' || slug FROM ${C}.posts WHERE html ~* 'go\\.thryv\\.com'
     UNION ALL SELECT 'setting ' || key FROM ${C}.settings WHERE value::text ~* 'go\\.thryv\\.com'`,
  )
).rows.map((r) => r.what);
console.log(
  `${dry ? "[dry run] would change" : "changed"}: ${changedPages} pages, ${changedPosts} posts, layout ${changedLayout ? "yes" : "no"}`,
);
if (!dry) {
  console.log(
    left.length
      ? `Thryv links still in: ${left.join(", ")}`
      : "No Thryv links left.",
  );
  if (changedPages || changedPosts || changedLayout) revalidateSite();
}
await new Promise((r) => setTimeout(r, 500));
await pool.end();
