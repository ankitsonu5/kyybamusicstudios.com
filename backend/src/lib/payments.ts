import Stripe from "stripe";
import { config } from "../config.ts";
import {
  getBooking,
  getBookingBySession,
  recordLatePayment,
  setBookingStatus,
  type Booking,
  type Room,
} from "../db.ts";
import { formatMinute, type Quote } from "./booking-rules.ts";

let _stripe: Stripe | null = null;
export function stripe(): Stripe {
  if (!config.stripeSecretKey || config.stripeSecretKey.includes("xxx")) {
    throw new Error("STRIPE_SECRET_KEY is not configured");
  }
  _stripe ??= new Stripe(config.stripeSecretKey);
  return _stripe;
}

export type CheckoutResult = { sessionId: string; url: string };

export async function createCheckout(
  booking: Booking,
  room: Room,
  q: Quote,
  holdExpiresAt: Date,
): Promise<CheckoutResult> {
  const successUrl = `${config.frontendUrl}/booking/success/?booking=${booking.id}`;
  const cancelUrl = `${config.frontendUrl}/booking/?cancelled=${booking.id}`;

  if (config.paymentsMode === "mock") {
    // Local development: pretend the payment went through immediately.
    const sessionId = `mock_${booking.id}`;
    return { sessionId, url: `${successUrl}&mock=1` };
  }

  const when = `${booking.date} · ${formatMinute(booking.startMinute)}–${formatMinute(booking.endMinute)}`;
  const isDeposit = q.depositPercent < 100;
  const session = await stripe().checkout.sessions.create(
    {
      mode: "payment",
      customer_email: booking.customerEmail,
      client_reference_id: booking.id,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: q.currency,
            unit_amount: q.amountDueCents,
            product_data: {
              name: `${room.name}${isDeposit ? ` — ${q.depositPercent}% deposit` : ""}`,
              description: `${when} (${booking.hours} hr) · Ref ${booking.reference}`,
            },
          },
        },
      ],
      metadata: { booking_id: booking.id, reference: booking.reference },
      payment_intent_data: {
        description: `Kyyba Music Studios booking ${booking.reference}`,
        metadata: { booking_id: booking.id, reference: booking.reference },
      },
      expires_at: Math.floor(holdExpiresAt.getTime() / 1000),
      success_url: `${successUrl}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancelUrl,
    },
    { idempotencyKey: `checkout-${booking.id}` },
  );
  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  return { sessionId: session.id, url: session.url };
}

/** Apply a Checkout Session's state to its booking. Safe to call repeatedly. */
export async function applySession(
  session: Stripe.Checkout.Session,
): Promise<Booking | undefined> {
  const bookingId =
    session.metadata?.booking_id ?? session.client_reference_id ?? undefined;
  const booking =
    (bookingId && (await getBooking(bookingId))) || (await getBookingBySession(session.id));
  if (!booking) return undefined;
  const pi =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : (session.payment_intent?.id ?? null);

  if (
    session.payment_status === "paid" ||
    session.payment_status === "no_payment_required"
  ) {
    if (booking.status === "cancelled") {
      // Staff cancelled it while the customer was paying: keep the slot free,
      // record the payment so it shows up for a refund.
      if (!booking.paidAt) {
        await recordLatePayment(booking.id, pi);
        console.warn(`[stripe] payment for cancelled booking ${booking.reference} — refund it in the admin`);
      }
    } else if (booking.status !== "confirmed")
      await setBookingStatus(booking.id, "confirmed", { paymentIntentId: pi });
  } else if (
    session.status === "expired" &&
    booking.status === "pending_payment"
  ) {
    await setBookingStatus(booking.id, "expired");
  }
  return getBooking(booking.id);
}

/**
 * Re-check a pending booking against the payment provider. Used by the success
 * page so a booking confirms even if the webhook hasn't arrived yet.
 */
export async function reconcile(booking: Booking): Promise<Booking> {
  if (booking.status !== "pending_payment" || !booking.paymentSessionId)
    return booking;
  if (booking.paymentProvider === "mock") {
    await setBookingStatus(booking.id, "confirmed", { paymentIntentId: "mock" });
    return (await getBooking(booking.id))!;
  }
  const session = await stripe().checkout.sessions.retrieve(
    booking.paymentSessionId,
  );
  return (await applySession(session)) ?? booking;
}

/**
 * Refund (part of) a Stripe payment. `mock` = local development / tests: nothing
 * is sent anywhere. The idempotency key makes a retried request refund once.
 */
export async function refundPayment(opts: {
  mock: boolean;
  paymentIntentId?: string | null;
  sessionId?: string | null;
  amountCents: number;
  idempotencyKey: string;
  metadata?: Record<string, string>;
}): Promise<{ id: string }> {
  if (opts.mock || config.paymentsMode === "mock") return { id: `re_mock_${opts.idempotencyKey.slice(0, 18)}` };
  let pi = opts.paymentIntentId && opts.paymentIntentId !== "mock" ? opts.paymentIntentId : null;
  if (!pi && opts.sessionId) {
    const session = await stripe().checkout.sessions.retrieve(opts.sessionId);
    pi = typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);
  }
  if (!pi) throw new Error("No Stripe payment found for this booking.");
  const refund = await stripe().refunds.create(
    { payment_intent: pi, amount: opts.amountCents, metadata: opts.metadata },
    { idempotencyKey: `refund-${opts.idempotencyKey}` },
  );
  return { id: refund.id };
}

/** Close an unpaid Checkout Session so it can no longer be paid (best effort). */
export async function expireCheckout(sessionId: string | null): Promise<void> {
  if (!sessionId || config.paymentsMode === "mock" || sessionId.startsWith("mock_")) return;
  try {
    await stripe().checkout.sessions.expire(sessionId);
  } catch (e) {
    console.warn(`[stripe] could not expire session ${sessionId}:`, (e as Error).message);
  }
}
