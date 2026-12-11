KYYBA — STRIPE PAYMENT & BOOKING DEVELOPER HANDOFF

START HERE

This package turns the supplied Monday Madness page into an API-backed booking
and payment flow. The artwork, fonts, colors and layout are retained. Native phone-link styling
extends the existing CSS without changing the CTA appearance.
It is a Node.js 24 application, not a static-only page or a Cloudflare Worker.
The original hosted preview remains a sample. This package must be deployed by
the website developer with the studio's own Stripe account and credentials.

WHAT IS INCLUDED

public/                 Original page design with Stripe payment integration
src/                    Booking API, SQLite store, Stripe Checkout/webhooks
.env.example            Configuration names and placeholders only
package-lock.json       Locked production dependencies
payment-gateway.patch   Apply-able code patch from the original page source
original-page/          Original static HTML/CSS/JS/assets for reference
Dockerfile              Optional Node 24 container deployment
SETUP.txt               Local testing and live deployment instructions
SECURITY-PATCH.txt      Protections, boundaries and operational decisions
API.txt                 Endpoint contract for another developer/framework
TEST-REPORT.txt         Checks actually run and remaining external verification
SOURCES.txt             Official Stripe references
CONTACT.txt             Studio phone, address and click-to-call integration

BOOKING RULES

Atlanta time (America/New_York), future Mondays only, maximum one year ahead.
$50 USD/hour, 2–8 whole hours, $100 minimum. Starts on half-hour boundaries
from 09:00; sessions finish by 22:00. One studio resource is reserved.
Change these server-side rules if the studio's operations differ.

HOW IT WORKS

1. Page reads server availability and collects session/contact details.
2. Server validates the input and calculates the amount in integer cents.
3. A transaction reserves every occupied half-hour before contacting Stripe.
4. Server creates hosted Stripe Checkout; card details stay with Stripe.
5. Verified Stripe payment produces one persisted confirmed booking.
6. The return page displays the server status and offers a confirmed calendar
   event only after server verification. Opening a success URL is not proof
   of payment. Pending payments remain pending.

Payments can be verified by the signed webhook and by the server retrieving the
Checkout Session during reconciliation. Both paths share the same idempotent
transition and verify the amount, currency, booking reference and payment mode.

QUICK START

Install Node.js 24. In this directory:

  npm ci
  cp .env.example .env

Enter the studio's Stripe TEST secret key, the webhook signing secret and
APP_ORIGIN in .env. Follow SETUP.txt to forward webhooks, then:

  npm test
  npm start

Do not place secret keys in HTML, browser JavaScript, email, or this ZIP.
Never send card numbers to this booking API.

IMPORTANT LIMITS

The database is the source of availability for this one studio resource.
Existing reservations from other calendars must be imported/synchronized before
launch. This handoff does not automatically connect the studio's other systems.

Use one deployed instance with a persistent local disk and backups. Do not use
SQLite on an ephemeral function filesystem or a shared network drive. For
multiple replicas, replace this store with a transactional shared database and
preserve the unique occupancy and idempotency guarantees.

Confirmation is shown on the booking page and stored in the database. An email
notification outbox is included, but an email sender is not configured. No
confirmation emails or SMS are sent by this package.

Refunds, disputes, cancellations, applicable taxes and privacy/retention policies
need the studio's operating decisions. There is no public refund/admin API.
Use the Stripe Dashboard and an authenticated staff workflow; do not simply
clear reservations after a refund event.

Only card Checkout and eligible supported wallets are enabled. Delayed payment
methods are intentionally excluded. Wallet display depends on account, country,
device and customer eligibility.

No live payment was run: this session did not have merchant credentials. Review
TEST-REPORT.txt for the exact verification scope. This is implementation code
and a reviewed security patch, not a claim of independent security certification.
