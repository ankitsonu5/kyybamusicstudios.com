import { createHash, randomUUID } from 'node:crypto';
import { isBookable, todayInAtlanta, sessionEnd, price, timeLabel } from './booking-core.mjs';

const CREATION_REPLAY_WINDOW_MS = 20 * 60 * 1000;
const HANDLED_EVENTS = new Set(['checkout.session.completed', 'checkout.session.expired']);
const TERMINAL = new Set(['confirmed', 'expired', 'payment_review']);

export class PaymentError extends Error {
  constructor(code, message, status = 503, bookingId = null) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
    this.status = status;
    this.bookingId = bookingId;
  }
}

function checkoutUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'checkout.stripe.com' &&
        !url.username && !url.password && !url.port) return url.href;
  } catch { /* A malformed provider URL is never sent to a customer. */ }
  return null;
}

export function createPaymentService({ stripe, store, origin, liveMode, clock = Date.now }) {
  const canonicalOrigin = new URL(origin).origin;
  if (typeof liveMode !== 'boolean') throw new TypeError('liveMode must be explicit.');

  function result(booking, session = null) {
    const canContinue = booking.status === 'pending' && (!session || session.status === 'open');
    return {
      bookingId: booking.id,
      status: booking.status,
      checkoutUrl: canContinue ? checkoutUrl(session?.url ?? booking.checkoutUrl) : null,
      total: booking.amount,
      currency: booking.currency,
    };
  }

  async function validateSession(booking, session) {
    if (!session || typeof session.id !== 'string' ||
        (booking.stripeSessionId && session.id !== booking.stripeSessionId) ||
        session.client_reference_id !== booking.id || session.metadata?.booking_id !== booking.id ||
        session.mode !== 'payment' || session.livemode !== liveMode ||
        session.amount_total !== booking.amount || session.currency !== booking.currency ||
        !['open', 'complete', 'expired'].includes(session.status) ||
        !['paid', 'unpaid'].includes(session.payment_status) ||
        (session.payment_status === 'paid' && session.status !== 'complete')) {
      await store.markForReview(booking.id);
      throw new PaymentError('PAYMENT_VERIFICATION_FAILED',
        'The payment requires manual verification. The reservation remains held.', 409, booking.id);
    }
    if (session.status === 'open' && !checkoutUrl(session.url)) {
      await store.markForReview(booking.id);
      throw new PaymentError('PAYMENT_VERIFICATION_FAILED',
        'The payment provider returned an unexpected checkout address.', 409, booking.id);
    }
    return session;
  }

  async function retrieve(booking) {
    let session;
    try { session = await stripe.checkout.sessions.retrieve(booking.stripeSessionId); }
    catch {
      throw new PaymentError('GATEWAY_PENDING',
        'Payment status is temporarily unavailable. The reservation remains held.', 503, booking.id);
    }
    return validateSession(booking, session);
  }

  async function apply(booking, session, eventId = null) {
    return (await store.applySession({
      bookingId: booking.id, sessionId: session.id,
      paymentStatus: session.payment_status, sessionStatus: session.status,
      amount: session.amount_total, currency: session.currency, eventId, now: clock(),
    })).booking;
  }

  async function createAndAttach(booking) {
    if (TERMINAL.has(booking.status)) return result(booking);
    if (booking.stripeSessionId) {
      const session = await retrieve(booking);
      return result(await apply(booking, session), session);
    }
    if (clock() - booking.createdAt >= CREATION_REPLAY_WINDOW_MS || clock() < booking.createdAt) {
      await store.markForReview(booking.id);
      throw new PaymentError('PENDING_MANUAL_REVIEW',
        'Checkout creation needs staff reconciliation. The reservation remains held.', 409, booking.id);
    }
    let session;
    try {
      session = await stripe.checkout.sessions.create(booking.checkoutParams, {
        idempotencyKey: `kyyba-checkout-${booking.id}`,
      });
    } catch {
      // A timeout does not prove that Stripe failed to create a payable Session.
      throw new PaymentError('GATEWAY_PENDING',
        'Checkout is being reconciled. Retry this booking; do not create another payment.', 503, booking.id);
    }
    await validateSession(booking, session);
    const attached = await store.attachSession(booking.id, session);
    return result(await apply(attached, session), session);
  }

  async function createCheckout(input, ownerHash) {
    const normalized = {
      date: input.date, start: input.start, hours: input.hours,
      name: input.name, email: input.email, notes: input.notes ?? '',
    };
    try {
      if (!isBookable(normalized.date, todayInAtlanta(new Date(clock())))) throw new RangeError();
      sessionEnd(normalized.start, normalized.hours);
      price(normalized.hours);
    } catch {
      throw new PaymentError('INVALID_BOOKING', 'Choose an upcoming Monday and a valid 2–8 hour session.', 400);
    }
    const id = randomUUID();
    const amount = normalized.hours * 5000;
    const now = clock();
    const checkoutParams = {
      mode: 'payment', allowed_payment_method_types: ['card'],
      customer_email: normalized.email,
      client_reference_id: id, metadata: { booking_id: id },
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'usd', unit_amount: amount,
          product_data: {
            name: 'KYYBA Monday Madness',
            description: `${normalized.date} · ${timeLabel(normalized.start)} · ${normalized.hours} hours · Atlanta time · recording with engineer support`,
          },
        },
      }],
      automatic_tax: { enabled: false },
      adaptive_pricing: { enabled: false },
      allow_promotion_codes: false,
      expires_at: Math.floor(now / 1000) + 3600,
      success_url: `${canonicalOrigin}/monday-madness/?booking=${id}`,
      cancel_url: `${canonicalOrigin}/monday-madness/?booking=${id}&checkout=cancelled`,
    };
    const payloadHash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
    const { booking } = await store.reserve({
      id, ownerHash, requestId: input.requestId, payloadHash, ...normalized,
      amount, currency: 'usd', createdAt: now, checkoutParams,
    });
    return createAndAttach(booking);
  }

  async function handleWebhook(event) {
    if (!HANDLED_EVENTS.has(event?.type)) return { received: true, ignored: true };
    const eventSession = event.data?.object;
    const bookingId = eventSession?.metadata?.booking_id;
    if (typeof bookingId !== 'string' || !bookingId) return { received: true, ignored: true };
    const booking = await store.get(bookingId);
    if (!booking) return { received: true, ignored: true };
    if (typeof event.id !== 'string' || !event.id || event.livemode !== liveMode ||
        typeof eventSession.id !== 'string' ||
        (booking.stripeSessionId && booking.stripeSessionId !== eventSession.id)) {
      throw new PaymentError('PAYMENT_VERIFICATION_FAILED',
        'The payment event does not match this reservation.', 409, booking.id);
    }
    let session;
    try { session = await stripe.checkout.sessions.retrieve(eventSession.id); }
    catch {
      throw new PaymentError('GATEWAY_PENDING',
        'The payment provider is temporarily unavailable; retry this event.', 503, booking.id);
    }
    await validateSession(booking, session);
    if (session.id !== eventSession.id) {
      await store.markForReview(booking.id);
      throw new PaymentError('PAYMENT_VERIFICATION_FAILED', 'The payment event has an unexpected Session.', 409, booking.id);
    }
    const updated = await apply(booking, session, event.id);
    return { received: true, bookingId: updated.id, status: updated.status };
  }

  async function reconcileBooking(id) {
    const booking = await store.get(id);
    if (!booking) throw new PaymentError('NOT_FOUND', 'Booking not found.', 404);
    if (TERMINAL.has(booking.status)) return result(booking);
    return createAndAttach(booking);
  }

  return { createCheckout, handleWebhook, reconcileBooking };
}
