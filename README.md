# Kyyba Music Studios — kyybamusicstudios.com

WordPress → **Next.js (frontend)** + **Node.js (backend)** migration, with a new
online booking page that takes payment through **Stripe**.

```
├── frontend/    Next.js 16 (App Router). Every WordPress URL, same design, same slugs.
├── backend/     Node.js 24+ / Express 5 API — bookings, Stripe payments, forms, admin.
├── monday-booking/  Monday Madness booking page + Stripe (designer's handoff package, unmodified).
└── migration/   Crawler that pulled all content + media off the WordPress site.
```

## Quick start (local)

```bash
# 1. Backend  (http://localhost:4000)
cd backend
cp .env.example .env          # PAYMENTS_MODE=mock works without Stripe keys
npm install
npm run dev

# 2. Frontend (http://localhost:3000)
cd ../frontend
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000 — the whole site — and http://localhost:3000/booking/ for the new booking flow.

---

## What was migrated

`migration/crawl.mjs` crawled the live WordPress site (Rank Math sitemaps + archive pagination):

| | |
|---|---|
| Pages, posts, category + paginated archives | **324 URLs**, prerendered as static HTML |
| Blog posts | 225 (index in `frontend/content/posts.json`) |
| Media library + theme images, CSS, fonts | ~2,700 files in `frontend/public/wp-content/` (same paths as WordPress) |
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

### How pages render

`frontend/app/[[...slug]]/page.tsx` reads `content/pages/<route>.json` and renders the migrated HTML with that
page's stylesheets, SEO metadata and inline scripts. Header/footer come from `content/layout/*.html`.
`proxy.ts` returns a real 404 for any URL that didn't exist on WordPress.

To edit a page today: edit its JSON/HTML in `frontend/content/`. Natural next step: convert the most-edited
pages (home, about, pricing) to React components, and/or move the blog to a CMS / Markdown.

---

## Booking + payments

New page: **`/booking/`** (4 steps: Space → Date & time → Details → Review & pay). The existing `/book/` page
(Thryv embed) is untouched; point the "Book Now" buttons at `/booking/` in `content/layout/header.html` when ready.
Old `/book/?room=a|b|event` links map onto `/booking/?room=...`.

Flow:
1. Browser → `POST /api/booking` → backend validates, **re-calculates the price server-side**, and inserts a
   `pending_payment` booking that **holds the slot for 30 min** (atomic check, no double-booking).
2. Backend creates a **Stripe Checkout Session** and the browser is redirected to Stripe.
3. Stripe → `POST /api/webhooks/stripe` (signature verified, idempotent) → booking becomes `confirmed`.
   Expired/cancelled checkouts release the slot.
4. `/booking/success/` polls the booking and also re-checks Stripe directly, so it confirms even if the webhook is late.

### Rooms & prices

Seeded from `backend/src/catalog.ts`, then stored in the database.

> ⚠️ **Prices are placeholders.** The WordPress site says "Pricing on request". Current values come from the old
> theme's booking wizard (A Room $85/hr, 4 hr min; engineer +$35/hr) plus guesses for B Room ($60/hr) and Event
> Space ($150/hr). **Confirm real rates and opening hours (10 AM–midnight assumed) before launch.**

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
| GET | `/api/booking/config` | rooms, add-ons, rules |
| GET | `/api/booking/availability?room=&date=&hours=` | start-time slots |
| POST | `/api/booking/quote` | price preview |
| POST | `/api/booking` | create booking + checkout session |
| GET | `/api/booking/:id` | status (success page) |
| POST | `/api/webhooks/stripe` | Stripe events |
| POST | `/api/forms/:form` | contact/newsletter submissions |
| GET | `/api/admin/bookings`, `/api/admin/submissions`, `/api/admin/rooms` | Bearer `ADMIN_TOKEN` |
| POST | `/api/admin/bookings/:id/cancel` | cancel (refund from Stripe dashboard) |
| PATCH | `/api/admin/rooms/:id` | edit room price/hours/etc. |

Database: SQLite (`node:sqlite`, built into Node — no extra service). Fine for one studio; move to Postgres if you
run multiple backend instances.

---

## Monday Madness booking (`monday-booking/`)

Standalone Node app from the design/developer handoff (Nov 2026). Kept **unmodified** so its 36 automated
tests stay meaningful — read `monday-booking/README.txt`, `SETUP.txt`, `SECURITY-PATCH.txt` first.
Rules: Mondays only, $50/hr, 2–8 hrs ($100 min), 9 AM–10 PM Atlanta time, one studio resource.

```bash
cd monday-booking && npm ci && npm test          # 36 tests
cp .env.example .env   # needs a real Stripe TEST key (sk_test_…) + `stripe listen` whsec_
npm start              # http://localhost:3000 by default (set PORT=3100 to run beside the Next.js site)
```

Deploy it on its own HTTPS subdomain (e.g. `book.kyybamusicstudios.com`) with a persistent disk; Stripe webhook
→ `https://<that-domain>/api/stripe/webhook` (events `checkout.session.completed`, `checkout.session.expired`).
It must run as its own origin (owner cookie + exact-origin checks), not behind the Next.js `/api` proxy.

⚠️ It has its own schedule database. If Monday Madness uses the same room that `/booking/` sells, Mondays must be
blocked for that room in `backend/` (or both moved to one database) — otherwise the same slot can be sold twice.

## Going live checklist

1. **Stripe**: create the account (or use the existing one), then in the backend `.env`:
   `PAYMENTS_MODE=stripe`, `STRIPE_SECRET_KEY=sk_live_…`, `NODE_ENV=production`.
2. **Webhook**: Stripe Dashboard → Developers → Webhooks → endpoint
   `https://<backend-host>/api/webhooks/stripe` with events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.
   Put the signing secret in `STRIPE_WEBHOOK_SECRET`. Point it **directly at the backend**, not through the Next.js
   `/api` proxy (the frontend adds trailing-slash redirects, which Stripe won't follow).
   Local testing: `stripe listen --forward-to localhost:4000/api/webhooks/stripe`.
3. Set `ADMIN_TOKEN` (`openssl rand -hex 32`) and `FRONTEND_URL=https://kyybamusicstudios.com`.
4. Confirm room prices/hours (see above).
5. Deploy backend (any Node 24+ host with a persistent disk for the SQLite file — Render, Railway, Fly.io, a VPS).
6. Deploy frontend (Vercel or any Node host) with `BACKEND_URL` pointing at the backend.
7. Point DNS at the new frontend, then retire WordPress. Keep a WordPress backup.

### Not built yet
- Booking confirmation emails (Stripe can send payment receipts: Dashboard → Settings → Emails).
- Admin UI (the admin API exists; bookings also show up in the Stripe dashboard).
- Contact page still embeds Thryv's contact form, as on WordPress.
