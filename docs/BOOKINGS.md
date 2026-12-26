# Bookings: our own system, replacing Thryv

Customers book studio rooms and services on `/booking/`. Monday Madness is booked on `/monday-madness/`. Staff
run everything from the admin at `/admin`: calendar, bookings, customers, leads, rooms & services and reminders.
All of it shares one calendar, so a time can only be booked once.

Code: `backend/src/routes/booking.ts` (public API), `backend/src/lib/{booking-rules,schedule,payments,mailer}.ts`,
`backend/src/cms/{bookings,booking-actions,customers}.ts`, `backend/src/cms/admin/schedule.ts` (admin API),
`frontend/app/(site)/booking/` (wizard), `frontend/app/admin/(panel)/{calendar,bookings,customers,form-submissions,rooms}`.
Tests: `backend/test/cms/schedule.test.ts`.

## What can be booked

| Kind                             | Examples                              | Length                                       | Price                                                                                                     |
| -------------------------------- | ------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Room** (`kind = 'room'`)       | `a-room`, `b-room`, `event-space`     | customer picks hours (`minHours`–`maxHours`) | `hourlyRateCents` × hours, plus add-ons                                                                   |
| **Service** (`kind = 'service'`) | 7 consultations / sessions, see below | fixed `durationMinutes`                      | `priceCents` × attendees; `0`/`null` = free or on request, which skips payment and confirms straight away |

Seeded services (`backend/src/catalog.ts`). After the first start they live in the database and are edited in
**Admin → Rooms & services**.

| Slug (deep link `/booking/?service=<slug>`) | Length  | Price          | Seats                                                       |
| ------------------------------------------- | ------- | -------------- | ----------------------------------------------------------- |
| `artist-strategy`                           | 90 min  | $125           | 1                                                           |
| `ai-workshop`                               | 30 min  | $99 per person | 10 (group)                                                  |
| `collect-the-bag`                           | 30 min  | $83 per person | 10 (group)                                                  |
| `distribution`                              | 60 min  | free           | 1                                                           |
| `label-advisory`                            | 30 min  | free           | 1                                                           |
| `live-performance` (KYYLIVE)                | 120 min | $25 per person | 10 (group). **Occupies A Room** (`occupiesRoomId = a-room`) |
| `royalty-audit`                             | 60 min  | $300           | 1                                                           |

Services are open Mon–Sat, 10:00–20:00, with start times every 30 minutes (`openDays`, `openMinute`/`closeMinute`,
`slotStepMinutes`). Rooms are open every day, 10:00–24:00. Change either in the admin.

**Deep links:** `/booking/?room=<id>` or `?service=<id>`. These aliases also work: `a`, `studio-a` → `a-room`;
`b`, `podcast` → `b-room`; `event`, `event-loft` → `event-space`; `consultation` → `artist-strategy`. A valid
link jumps straight to the date step.

## One calendar, no double booking

- Every resource (room or service) has its own calendar. A service does **not** block the rooms, unless it is
  linked to one (`occupies_room_id`). KYYLIVE, for example, blocks A Room for its 2 hours, and an A Room booking
  blocks KYYLIVE.
- Monday Madness occupies `MONDAY_ROOM_ID` (default `a-room`). It and that room block each other both ways.
- **Blocks** (closures, maintenance, private holds) stop everything they cover: one room or service, or with
  `room_id NULL` the whole studio, Monday Madness included.
- **Group services:** each slot takes up to `seats` people. A slot is full when the attendees of its overlapping
  bookings reach `seats`. The wizard shows how many places are left.
- **Race safety:** every write takes Postgres transaction-scoped advisory locks `room-day:<id>:<date>`. It locks
  the resource, the room it occupies, and any service that occupies that room, always in sorted order. It then
  re-checks availability and inserts. Monday writes also take `monday:<date>`. This holds with several backend
  processes.
- **Staff vs customers:**
  - Customers must book at least 1 hour ahead, within the booking window, and inside opening hours and days.
  - Staff (manual booking, reschedule) may book any half hour from 08:00 to midnight, with no notice period.
  - Overlaps and blocks are still refused for staff. A block can be saved over existing bookings only with
    "Block anyway" (`force`).

## Statuses

`pending_payment` → `confirmed` (paid or free) → optional outcome `completed` / `no_show` (stored in
`booking_meta`, can be undone). `cancelled` / `expired` free the slot. If a payment arrives after a booking was
cancelled, the booking stays cancelled and the payment is recorded (`paid_at`) so it can be refunded.

## Data model (schema `booking`, created and upgraded by `migrate()` at startup, idempotent)

| Table              | Purpose                                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rooms`            | rooms and services: `kind`, `duration_minutes`, `price_cents`, `slot_step_minutes`, `open_days int[]` (0 = Sunday), `color`, `seats`, `occupies_room_id`                          |
| `bookings`         | studio and service bookings. New columns: `attendees`, `paid_at`, `origin` (`web`/`admin`), `created_by`, `email_suppressed`, `email_requested_at`; `hours` is now `numeric(6,2)` |
| `blocks`           | blocked time: `room_id` (NULL = everything), `date`, `start_minute`, `end_minute`, `kind`, `reason`, `created_by`                                                                 |
| `refunds`          | one row per refund: `source`, `booking_id`, `amount_cents`, `method` (`stripe`/`mock`/`offline`), `status`, `provider_refund_id`, `reason`, `created_by`                          |
| `booking_meta`     | per booking (studio or Monday): outcome, reminder sent/claimed/attempts                                                                                                           |
| `notes`            | internal staff notes on a `booking`, `customer` or `lead`                                                                                                                         |
| `customers`        | CRM profile per email: name, phone, tags. Booking and lead history is merged by email at query time                                                                               |
| `form_submissions` | website forms. New columns: `email`, `name`, `phone`, `status` (`new`/`contacted`/`booked`/`closed`), `field_order`, `notify_*` (email queue)                                     |

Monday Madness keeps its own ledger (schema `monday`). The admin reads it through a UNION in
`backend/src/cms/bookings.ts`.

## Emails (Postgres-backed queue in `backend/src/lib/mailer.ts`, retried up to 5 times)

- **Confirmation** and studio copy when a booking confirms. Free bookings say "No payment needed".
- **Reminder** before each confirmed session (studio, services, Monday), once per booking, with the `.ics`
  invite.
  - Settings: **Admin → Site → Booking reminders** (`booking-reminders` setting): on/off, hours before (default
    24), subject, intro.
  - Bookings created less than 2 hours ago are skipped (they have just had their confirmation).
- **Payment link:** a manual booking can be paid later with a Stripe Checkout link. The time is held for 23
  hours.
- **Reschedule notice:** optional. Untick "Email the customer the new time" to skip it.
- **Form notifications:**
  - Every stored form submission is emailed to `FORMS_NOTIFY_EMAIL` (default `STUDIO_NOTIFY_EMAIL`), except newsletter sign-ups.
  - The email has the form name, the page and every field with readable labels. Reply-To is the submitter.
  - Bot submissions that fill the `website` honeypot get a 201 and are not stored.

Without `SMTP_HOST`, and outside production, emails are written to `backend/mail-preview/` instead of being sent.
In production, missing SMTP is an error.

## Admin

| Screen                | What it does                                                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**         | today's sessions, the next 7 days, new leads                                                                                                                                                              |
| **Calendar**          | day (a column per room or service), week and month views, room colours, filter chips. Click a booking to open it. Drag across empty time to start a booking there or block it. Click a block to remove it |
| **Bookings**          | list (Studio & services / Monday Madness). The detail page offers reschedule, cancel, refund, completed / no-show / undo, resend confirmation and staff notes                                             |
| **New booking**       | for phone and walk-in bookings: paid cash/offline/other, pay later, or a Stripe payment link by email. Admins can override the price                                                                      |
| **Customers**         | one row per email across all bookings and messages: search, tags, sort, CSV export. The detail page has history, profile and notes                                                                        |
| **Leads**             | website form messages with readable labels: status, notes, link to the customer, CSV                                                                                                                      |
| **Rooms & services**  | names, text, images, hours, days, lengths, seats and colours. Prices and new services are admin only                                                                                                      |
| **Booking reminders** | the reminder settings                                                                                                                                                                                     |

**Refunds** (admins only):

- Full or partial refunds go through Stripe, with idempotency key `refund-<refundRowId>`.
- Cash and offline bookings are recorded as refunded without calling Stripe.
- A refund can also cancel the booking.
- In `PAYMENTS_MODE=mock` no Stripe calls are made.

**Roles:**

| Role   | Permissions                                                                                                                 |
| ------ | --------------------------------------------------------------------------------------------------------------------------- |
| Editor | `content`, `bookings`: calendar, bookings, customers, leads, blocks, manual bookings at the list price, rescheduling, notes |
| Admin  | everything, plus `payments` (refunds, price changes, price overrides, new services), `settings`, `users` and `audit`        |

Every change is written to the activity log.

## Admin API (`/api/admin`, session cookie + CSRF, see `ADMIN_API.md` for conventions)

| Method    | Path                                                                                                                                 | Permission                                    |                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------- |
| GET       | `/calendar?from=&to=` (≤ 62 days)                                                                                                    | bookings                                      | `{resources, events, blocks}`; resources include the virtual `monday-madness` |
| POST      | `/blocks` `{roomId\|null,date,dateTo?,startTime,endTime,kind,reason,force}`                                                          | bookings                                      | 409 + `conflicts` unless `force`                                              |
| DELETE    | `/blocks/:id`                                                                                                                        | bookings                                      |                                                                               |
| GET       | `/schedule/availability?room=&date=&duration=&attendees=&exclude=source:id`                                                          | bookings                                      | staff slots                                                                   |
| GET       | `/schedule/today`                                                                                                                    | bookings                                      | dashboard data                                                                |
| POST      | `/bookings/manual` `{roomId,date,startTime,durationMinutes?,attendees,name,email,phone,notes,payment,amountCents?,sendConfirmation}` | bookings (`amountCents` needs payments)       | `payment`: `cash\|offline\|other\|pay_later\|payment_link`                    |
| POST      | `/bookings/:source/:id/reschedule` `{date,startTime,roomId?,durationMinutes?,notify}`                                                | bookings                                      | studio: any room of the same kind; Monday: its own times                      |
| POST      | `/bookings/:source/:id/outcome` `{outcome: "completed"\|"no_show"\|null}`                                                            | bookings                                      |                                                                               |
| POST      | `/bookings/:source/:id/resend-confirmation`                                                                                          | bookings                                      |                                                                               |
| POST      | `/bookings/:source/:id/refund` `{amountCents,reason,cancel}`                                                                         | payments                                      |                                                                               |
| POST      | `/bookings/:source/:id/cancel`                                                                                                       | bookings                                      | also expires an open Stripe checkout                                          |
| POST      | `/bookings/:source/:id/notes` `{body}`; DELETE `/notes/:id`                                                                          | bookings                                      | delete: author or admin                                                       |
| GET/PATCH | `/resources`, `/resources/:id`; POST `/resources`                                                                                    | bookings; price fields and POST need payments | rooms & services                                                              |
| GET       | `/customers?q=&tag=&sort=&page`, `/customers/export.csv`                                                                             | bookings                                      |                                                                               |
| GET/PATCH | `/customers/:email` `{name,phone,tags}`; POST `/customers/:email/notes`                                                              | bookings                                      |                                                                               |
| GET       | `/leads?q=&status=&form=&page`, `/leads/export.csv`                                                                                  | bookings                                      |                                                                               |
| GET/PATCH | `/leads/:id` `{status}`; POST `/leads/:id/notes`                                                                                     | bookings                                      |                                                                               |
| GET/PUT   | `/settings/booking-reminders` `{enabled,hoursBefore,subject,intro}`                                                                  | settings                                      |                                                                               |

CSV exports are UTF-8 with a BOM, CRLF line ends, and are formula-safe: cells starting with `= + - @` get a `'`
in front.

## Public API (`/api/booking`)

| Method | Path                                                                               |                                                                                                    |
| ------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| GET    | `/config`                                                                          | `{rooms, services, aliases, addons, currency, depositPercent, timezone, today, maxDaysAhead}`      |
| GET    | `/availability?room=<id or alias>&date=&hours=&attendees=` (`service=` also works) | slots, with `seatsLeft` for groups                                                                 |
| POST   | `/quote`                                                                           | price preview                                                                                      |
| POST   | `/` `{roomId,date,startMinute,hours,attendees,addons,name,email,phone,notes}`      | paid: `{checkoutUrl}` (Stripe); free: `{free:true, checkoutUrl: success page}` (already confirmed) |
| GET    | `/:id`                                                                             | status for the success page                                                                        |

## Environment

No new variables are required.

| Variable                                                        |                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `STUDIO_NOTIFY_EMAIL`                                           | studio inbox for booking copies and form notifications (set it in production)      |
| `FORMS_NOTIFY_EMAIL` | inbox for website form messages (contact, podcast); empty = `STUDIO_NOTIFY_EMAIL` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | email delivery; must be set in production                                          |
| `PAYMENTS_MODE`                                                 | `stripe` (live) or `mock` (local/tests: no Stripe calls)                           |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                    | unchanged. The key needs permission to create refunds and expire Checkout Sessions |
| `TIMEZONE`                                                      | studio time zone (default `America/New_York`)                                      |
| `MONDAY_ROOM_ID`                                                | room Monday Madness occupies (default `a-room`)                                    |
| `WRITE_RATE_LIMIT`                                              | optional: public write requests per IP per window (default 30)                     |
