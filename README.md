# Kyyba Music Studios — kyybamusicstudios.com

WordPress → **Next.js (frontend)** + **Node.js (backend)** migration, with our own **CMS admin panel at `/admin`**
(pages, blog posts, SEO, media, bookings, users) and online booking pages that take payment through **Stripe**.

```
├── frontend/       Next.js 16 (App Router) — the website (every WordPress URL, same design, same slugs)
│                   + the admin panel UI (/admin). No data access of its own.
├── backend/        Node.js — everything server-side and all data:
│   ├── src/        Express 5 API (:4000) — CMS content + admin API (src/cms/), bookings, Stripe, forms, media
│   ├── media/      all images: wp-content/uploads/ (migrated) + uploads/ (uploaded in the admin)
│   └── seed/       the WordPress crawl (archive)
├── docs/        ADMIN_API.md (CMS architecture + API), Monday Madness handoff notes.
└── migration/   Crawler that pulled all content + media off the WordPress site.
```

## Quick start (local)

All data is in **one PostgreSQL database** (Postgres 16+), one schema per part:

| Schema | Owner | What |
|---|---|---|
| `content` | `backend/src/cms` | pages, blog posts, categories, SEO, redirects, media records, settings, admin users + sessions, revisions, activity log |
| `booking` | `backend/src` | rooms, add-ons, `/booking/` bookings, form submissions, Stripe events |
| `monday` | `backend/src/monday` | Monday Madness bookings + occupancy |

```bash
createdb kyyba                                    # local Postgres (brew install postgresql@16)
pg_restore -d kyyba kyyba-content.dump           # the content: restore a pg_dump of schema "content"
cp .env.example .env                              # ONE settings file for site + API; set SESSION_SECRET and
                                                  # REVALIDATE_SECRET (openssl rand -hex 32); PAYMENTS_MODE=mock needs no Stripe keys
npm run setup                                     # installs backend, frontend
(cd backend && npm run create-admin -- you@example.com)   # prints a one-time password
npm run dev                                       # API :4000, site + admin :3000
```

All tables are created automatically when the API starts. Open http://localhost:3000 (site),
http://localhost:3000/admin/ (admin — log in with the printed password) and http://localhost:3000/booking/.
Production: `npm run build && npm start` (the build starts the API first, because the site prerenders its pages
from the content it serves).

---

## What was migrated

`migration/crawl.mjs` crawled the live WordPress site (Rank Math sitemaps + archive pagination):

| | |
|---|---|
| Pages, posts, category + paginated archives | **324 URLs**, prerendered as static HTML |
| Blog posts | 225 (now in the CMS; crawl archived in `backend/seed/`) |
| Media library | `backend/media/wp-content/uploads/` (183 MB, same URLs as WordPress, served by the backend) |
| Theme images, CSS, fonts | `frontend/public/wp-content/themes/` |
| SEO | titles, meta descriptions, canonical, Open Graph/Twitter, robots, JSON-LD schema per page |
| Tracking | GTM container + Meta Pixel (production builds only) |

During migration the crawler also:
- replaced EWWW lazy-load placeholders with real `src`/`srcset`,
- decoded Cloudflare-obfuscated email links,
- dropped WordPress plugin scripts (Fluent Forms, Popup Maker, jQuery, LiteSpeed),
- rewrote `https://kyybamusicstudios.com/...` links to root-relative paths.

The theme's JavaScript (reveal animations, parallax, nav, FAQ, gallery lightbox, theme toggle) is ported in
`frontend/components/legacy/theme.js`.

**Known gaps from WordPress itself:** 11 images referenced by 3 blog posts already return 404 on the live site.

Re-running the crawler (only while WordPress is still live): `cd migration && npm i && node crawl.mjs`.

## CMS (admin panel at `/admin`)

Our own CMS, built the same way as the Sudha Surgical Hospital site (no third-party CMS, no monthly fee):
the admin panel UI is part of the Next.js app (`frontend/app/admin/`, Tailwind + Tiptap, `noindex`), and the
backend API owns all data, login and permissions (`backend/src/cms/`). Content lives in PostgreSQL (schema
`content`) and uploaded images in `backend/media/uploads/`. **Back up both** (`pg_dump` + the folder).
Architecture, tables and every endpoint: [`docs/ADMIN_API.md`](docs/ADMIN_API.md).

| In the admin | What it controls |
|---|---|
| Content → **Blog posts** | Write/edit posts: Visual editor (Tiptap) or HTML, featured image, categories, tags, FAQ, SEO + Google preview, draft/published, version history with restore. Migrated WordPress posts open in HTML mode when the visual editor would change their markup. A featured image is required to publish. |
| Content → **Pages** | Page builder: add, reorder, hide, duplicate and delete sections (hero, text, image + text, cards, stats, steps, gallery, video, FAQ, call to action) with a live preview; original WordPress blocks are edited in place (click text or images). SEO fields, JSON-LD schema, duplicate, version history. See [docs/PAGE_SECTIONS.md](docs/PAGE_SECTIONS.md) |
| Content → **Categories**, **Media library**, **Redirects** | Category names/URLs/SEO; image uploads (auto WebP in 3 sizes, alt text required, “used in” check before delete); old URL → new URL (301/302) — changing a published post's URL adds one automatically |
| Site → **Header & footer**, **Blog page**, **Booking emails** | Menu/footer HTML; `/blog/` title, description, posts per page; confirmation email wording |
| Bookings → **Calendar**, **Bookings**, **Customers**, **Leads**, **Rooms & services** | One calendar for rooms, services and Monday Madness (day/week/month, blocked time); booking actions (reschedule, cancel, refund, completed/no-show, notes, resend confirmation); manual bookings with offline payment or a Stripe payment link; customer CRM + CSV; website form leads with status + CSV; prices, hours, lengths and seats. See [docs/BOOKINGS.md](docs/BOOKINGS.md) |
| Site → **Booking reminders** | the reminder email sent before each session (on/off, how many hours before, wording) |
| Admin → **Users & roles**, **Activity log** | Accounts (Admin / Editor); who changed what |

Roles: **Editor** = all content + bookings (no refunds or price changes); **Admin** = also refunds/prices, booking
emails and reminders, users and the activity log.
Security: scrypt passwords, HttpOnly session cookie (12 h, 2 h idle), CSRF token on every change, lockout after
repeated failed logins, password reset by email. **Admins can only be created with `npm run create-admin`** (in
`backend/`) or by a logged-in admin — there is no public sign-up screen.

Every **SEO** group has meta title, meta description, social share image and a “Hide from Google” switch.
Everything else is generated: canonical URL, Open Graph/Twitter tags, `robots`, JSON-LD (BlogPosting + FAQPage from
the FAQ, CollectionPage for lists), sitemap with last-modified dates, real 404s for unknown URLs.

Saving in the admin updates the live site within seconds: pages are cached under the `cms` tag and after every
save the API calls the site's `/cms-revalidate/` with `REVALIDATE_SECRET`.

| Command (in `backend/`) | |
|---|---|
| `npm run create-admin -- you@example.com [--name "Name"]` | add an admin user; prints a one-time password |
| `npm run import:payload` | one-time import from the old Payload CMS tables (schema `cms`), if present |

### How pages render

`frontend/app/(site)/[[...slug]]/page.tsx` → `lib/routes.ts` picks the source: a CMS page (rendered as its HTML
with its stylesheets and scripts), a blog post or a blog list (`lib/blog.ts` reproduces the WordPress theme's
markup, so they look identical). Content comes from the API's public read endpoints (`/api/content/*`, see
`frontend/lib/cms.ts`). Header/footer come from the CMS too. `proxy.ts` reads `/site-index/` (all CMS
URLs + redirects, refreshed every 5 s) to answer unknown URLs with a real 404 and to apply redirects.

---

## Booking + payments

Our own booking system replaces Thryv: **`/booking/`** (4 steps: Space → Date & time → Details → Review & pay)
for the 3 studio rooms and the 7 consultation/session services. Deep links: `/booking/?room=a-room|b-room|event-space`
and `/booking/?service=<slug>` (aliases `a`, `studio-a`, `b`, `podcast`, `event`, `event-loft`, `consultation`).
Free services confirm without payment; group services take several attendees per slot. Staff manage everything
in the admin (calendar, bookings, customers, leads, rooms & services, reminders). Full reference — data model,
locking, emails, roles, API: **[docs/BOOKINGS.md](docs/BOOKINGS.md)**.

Flow:
1. Browser → `POST /api/booking` → backend validates, **re-calculates the price server-side**, and inserts a
   `pending_payment` booking that **holds the slot for 30 min** (atomic check, no double-booking).
2. Backend creates a **Stripe Checkout Session** and the browser is redirected to Stripe.
3. Stripe → `POST /api/webhooks/stripe` (signature verified, idempotent) → booking becomes `confirmed`.
   Expired/cancelled checkouts release the slot.
4. `/booking/success/` polls the booking and also re-checks Stripe directly, so it confirms even if the webhook is late.

### Rooms & prices

Seeded from `backend/src/catalog.ts` on first start, then stored in the database and edited in **Admin → Rooms &
services** (prices: admins only).

Seeded rates: A Room $125/hr (3 hr min), B Room $135/hr (2 hr min), Event Space $200/hr. Rooms are open daily
10 AM–midnight, services Mon–Sat 10 AM–8 PM. Services and their prices are listed in
[docs/BOOKINGS.md](docs/BOOKINGS.md#what-can-be-booked).

Update via API (no redeploy needed):

```bash
curl -X PATCH https://<backend>/api/admin/rooms/b-room \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"hourlyRateCents": 7500, "minHours": 2}'
```

Deposit vs. full payment: `DEPOSIT_PERCENT` (100 = pay in full).

### Backend API

| Method | Path | |
|---|---|---|
| GET | `/api/booking/config` | rooms, services, aliases, add-ons, rules |
| GET | `/api/booking/availability?room=&date=&hours=&attendees=` | start-time slots (`service=` also accepted) |
| POST | `/api/booking/quote` | price preview |
| POST | `/api/booking` | create booking + checkout session (free services: confirmed directly) |
| GET | `/api/booking/:id` | status (success page) |
| POST | `/api/webhooks/stripe` | Stripe events |
| POST | `/api/forms/:form` | contact/podcast/newsletter submissions (emailed to `FORMS_NOTIFY_EMAIL`, default `STUDIO_NOTIFY_EMAIL`; not newsletter) |
| GET | `/api/admin/bookings`, `/api/admin/submissions`, `/api/admin/rooms` | Bearer `ADMIN_TOKEN` |
| POST | `/api/admin/bookings/:id/cancel` | cancel (legacy token API; refunds are in the admin panel) |
| PATCH | `/api/admin/rooms/:id` | edit room price/hours/etc. |

Database: PostgreSQL (`pg`), schema `booking` (`DATABASE_URL`, `DATABASE_SCHEMA`). Tables are created at startup.
No double booking: each booking is inserted inside a transaction holding a room+day lock (`lockRoomDay` in
`backend/src/db.ts`), so this is safe with several backend processes. Tests use the `kyyba_test` database
(`createdb kyyba_test`; `TEST_DATABASE_URL` in `backend/.env.test`) — each test makes and drops its own schema.

---

## Monday Madness booking (`/monday-madness/`)

Part of this project — no separate server. From the design/developer handoff (Nov 2026; notes in
`docs/monday-madness-handoff/`). Rules: Mondays only, $50/hr, 2–8 hrs ($100 min), 9 AM–10 PM Atlanta time.

| Piece | Where |
|---|---|
| Page (designer's UI: HTML template + CSS/JS/artwork) | `frontend/content/monday-madness.html` served by `frontend/app/monday-madness/route.ts` (adds GTM + Meta Pixel in production); assets in `frontend/public/monday-madness/` |
| API `/api/monday/{bootstrap,availability,checkout,bookings/:id,requests/:id}` | `backend/src/routes/monday.ts` |
| Booking ledger, Stripe verification (handoff code, kept as-is) | `backend/src/monday/{store,payments,validation,booking-core}.mjs` |
| Wiring: shared Stripe key, mock mode, reconciler, room blocking | `backend/src/monday/service.ts` |
| Tests (handoff tests + end-to-end API tests) | `backend/test/monday/` — run `npm test` in `backend/` |

- **No double booking:** Monday sessions occupy room `MONDAY_ROOM_ID` (default `a-room`). Monday bookings block that
  room on `/booking/`, and `/booking/` bookings of that room block Monday times.
- **Payments:** same `STRIPE_SECRET_KEY` and the same webhook endpoint as `/booking` — Monday events are routed by
  booking id. With `PAYMENTS_MODE=mock` (local only) a Monday booking confirms instantly without Stripe.
- Its own schema `monday` in the same database (`MONDAY_DATABASE_SCHEMA`). Every booked half-hour is a row with a
  unique key, so Postgres itself refuses an overlap; the shared-room check takes the same room+day lock as `/booking/`.
- Staff: Monday bookings are listed in the admin (Bookings → Monday Madness) and can be cancelled there; refunds are
  made in the Stripe Dashboard.

## Booking confirmation emails

When a booking is paid (`/booking/` or Monday Madness) the customer gets a confirmation email with the details,
an **Add to Google Calendar** button and a `.ics` invite (Apple Calendar/Outlook); `STUDIO_NOTIFY_EMAIL` gets a copy.

- Wording: admin → **Site → Booking emails** (placeholders `{name}`, `{reference}`, `{date}`, `{time}`, `{room}`).
  Booking details, address and the calendar invite are always added by the API (`backend/src/emails/confirmation.ts`).
- Sending: `backend/src/lib/mailer.ts` — a queue in PostgreSQL, so an email is never lost or sent twice; failures retry
  every 10 minutes. Without `SMTP_HOST`, local dev saves each email to `backend/mail-preview/` (open the `.html`).
- SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) go in `.env` (also used for admin
  password-reset emails). Google Workspace/Gmail: `smtp.gmail.com`, port 587, the
  mailbox address as user and a 16-character **App Password** as password.

## Ads tracking

GTM (`GTM-N384RKMJ`) and Meta Pixel (`4444348665809206`) load on every page in production only
(`frontend/lib/tracking.ts`; override with `NEXT_PUBLIC_GTM_ID` / `NEXT_PUBLIC_META_PIXEL_ID`).
Both booking flows send conversions:

| When | dataLayer (GA4 via GTM) | Meta Pixel |
|---|---|---|
| Customer is sent to payment | `begin_checkout` | `InitiateCheckout` |
| Server verified the payment (once per booking) | `purchase` with `transaction_id` = booking id | `Purchase` (eventID `purchase-<id>`) |

Values are in USD with `item_category` `studio` or `monday-madness`. In GTM, add a GA4 Event tag on the
`purchase` / `begin_checkout` custom events (ecommerce data enabled) and mark `purchase` as a key event/conversion.

## Going live checklist

1. **Stripe**: create the account (or use the existing one), then in `.env`:
   `PAYMENTS_MODE=stripe`, `STRIPE_SECRET_KEY=sk_live_…`, `NODE_ENV=production`.
2. **Webhook**: Stripe Dashboard → Developers → Webhooks → endpoint
   `https://<backend-host>/api/webhooks/stripe` with events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.
   Put the signing secret in `STRIPE_WEBHOOK_SECRET`. Point it **directly at the backend**, not through the Next.js
   `/api` proxy (the frontend adds trailing-slash redirects, which Stripe won't follow).
   Local testing: `stripe listen --forward-to localhost:4000/api/webhooks/stripe`.
3. Set `ADMIN_TOKEN` (`openssl rand -hex 32`) and `FRONTEND_URL=https://kyybamusicstudios.com`.
4. Confirm room prices/hours (see above).
5. Database: a PostgreSQL 16+ database (managed — Neon, Supabase, RDS, DigitalOcean — or on the same VPS). Put its
   `DATABASE_URL` in `.env`. Turn on the provider's daily backups (or run
   `pg_dump` daily).
6. Host: one Node 24+ server (VPS, Render, Railway, Fly.io…) with a **persistent disk** for `backend/media/`, running
   `npm run build` then `npm start` (pm2/systemd) — two Node processes: site + admin :3000 (the only public port,
   behind HTTPS) and API :4000. No serverless. Back up `backend/media/uploads/` daily.
7. Settings: copy `.env.example` to `.env` on the server and fill it in (`FRONTEND_URL`, `SESSION_SECRET`,
   `REVALIDATE_SECRET`, Stripe, SMTP — the only settings file; every app reads it). Content: restore a `pg_dump` of
   the database from your machine and copy `backend/media/`. Create admins with `npm run create-admin` in `backend/`
   (the only way besides a logged-in admin — there is no public sign-up screen).
   Re-crawl/import any posts published on WordPress after the crawl.
8. Point DNS at the new server, then retire WordPress. Keep a WordPress backup.

### Not built yet
- Draft preview: a post can be viewed on the site only once it's published.
- Contact page still embeds Thryv's contact form, as on WordPress.
