import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { storeFor } from './pg.mjs';
import { createPaymentService } from '../../src/monday/payments.mjs';

const NOW = Date.parse('2026-11-20T15:00:00Z');
const OWNER = 'a'.repeat(64);
const input = (changes = {}) => ({
  date: '2026-11-23', start: 780, hours: 2,
  name: 'Test Artist', email: 'artist@example.test', notes: '', requestId: randomUUID(),
  ...changes,
});

async function setup(t) {
  const store = await storeFor(t);
  let now = NOW;
  const sessions = new Map();
  const requests = [];
  const savedByKey = new Map();
  let createFailure = false;
  let loseCreateResponse = false;
  let retrieveFailure = false;
  const stripe = { checkout: { sessions: {
    async create(params, options) {
      requests.push({ params: structuredClone(params), options: structuredClone(options) });
      if (createFailure) throw new Error('provider unavailable');
      if (savedByKey.has(options.idempotencyKey)) return structuredClone(savedByKey.get(options.idempotencyKey));
      const id = `cs_test_${randomUUID()}`;
      const session = {
        id, mode: params.mode, client_reference_id: params.client_reference_id,
        metadata: params.metadata, livemode: false,
        amount_total: params.line_items[0].price_data.unit_amount,
        currency: params.line_items[0].price_data.currency,
        url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid',
      };
      sessions.set(id, session); savedByKey.set(options.idempotencyKey, session);
      if (loseCreateResponse) throw new Error('network timeout after provider acceptance');
      return structuredClone(session);
    },
    async retrieve(id) {
      if (retrieveFailure) throw new Error('provider unavailable');
      if (!sessions.has(id)) throw new Error('No such Session');
      return structuredClone(sessions.get(id));
    },
  } } };
  const service = createPaymentService({ stripe, store, origin: 'https://studio.example', liveMode: false, clock: () => now });
  const event = (booking, type = 'checkout.session.completed', id = `evt_${randomUUID()}`) => ({
    id, type, livemode: false,
    data: { object: { id: booking.stripeSessionId, metadata: { booking_id: booking.id } } },
  });
  return {
    store, stripe, service, sessions, requests, event,
    clock: value => { now = value; },
    createFails: value => { createFailure = value; },
    loseResponse: value => { loseCreateResponse = value; },
    retrieveFails: value => { retrieveFailure = value; },
  };
}

test('Checkout amount and return URLs come only from server booking rules', async t => {
  const s = await setup(t);
  const result = await s.service.createCheckout(input({ amount: 1, currency: 'xxx', success_url: 'https://attacker.example' }), OWNER);
  const params = s.requests[0].params;
  assert.equal(result.total, 10000);
  assert.equal(params.line_items[0].price_data.unit_amount, 10000);
  assert.deepEqual(params.allowed_payment_method_types, ['card']);
  assert.equal(params.adaptive_pricing.enabled, false);
  assert.equal(params.automatic_tax.enabled, false);
  assert.equal(params.allow_promotion_codes, false);
  assert.equal(params.expires_at, NOW / 1000 + 3600);
  assert.equal(params.success_url, `https://studio.example/monday-madness/?booking=${result.bookingId}`);
  assert.equal(result.status, 'pending');
  assert.match(result.checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal((await s.store.get(result.bookingId)).status, 'pending');
});

test('successful request replay uses one reservation and one payable Session', async t => {
  const s = await setup(t); const data = input();
  const a = await s.service.createCheckout(data, OWNER);
  const b = await s.service.createCheckout(data, OWNER);
  assert.equal(a.bookingId, b.bookingId);
  assert.equal(a.checkoutUrl, b.checkoutUrl);
  assert.equal(s.requests.length, 1);
  assert.equal((await s.store.listActive(data.date)).length, 1);
  await assert.rejects(s.service.createCheckout({ ...data, hours: 3 }, OWNER), { code: 'REQUEST_CONFLICT' });
});

test('uncertain creation retains its hold and replays identical persisted parameters', async t => {
  const s = await setup(t); const data = input(); s.createFails(true);
  let id;
  await assert.rejects(s.service.createCheckout(data, OWNER), error => {
    assert.equal(error.code, 'GATEWAY_PENDING'); id = error.bookingId; return true;
  });
  assert.equal((await s.store.get(id)).status, 'creating');
  assert.equal((await s.store.listActive(data.date)).length, 1);
  s.clock(NOW + 10 * 60 * 1000); s.createFails(false);
  const recovered = await s.service.createCheckout(data, OWNER);
  assert.equal(recovered.bookingId, id);
  assert.deepEqual(s.requests[0], s.requests[1]);
  assert.equal(recovered.status, 'pending');
});

test('a lost response after Stripe acceptance recovers the existing payable Session', async t => {
  const s = await setup(t); const data = input(); s.loseResponse(true);
  await assert.rejects(s.service.createCheckout(data, OWNER), { code: 'GATEWAY_PENDING' });
  assert.equal(s.sessions.size, 1);
  const originalSession = [...s.sessions.values()][0];
  const recovered = await s.service.createCheckout(data, OWNER);
  assert.equal(s.sessions.size, 1);
  assert.equal((await s.store.get(recovered.bookingId)).stripeSessionId, originalSession.id);
  assert.equal((await s.store.listActive(data.date)).length, 1);
  assert.deepEqual(s.requests[0], s.requests[1]);
});

test('old unresolved creation fails closed instead of recreating a charge or freeing inventory', async t => {
  const s = await setup(t); const data = input(); s.createFails(true);
  await assert.rejects(s.service.createCheckout(data, OWNER), { code: 'GATEWAY_PENDING' });
  const booking = (await s.store.findByRequest(OWNER, data.requestId));
  s.clock(NOW + 21 * 60 * 1000); s.createFails(false);
  await assert.rejects(s.service.reconcileBooking(booking.id), { code: 'PENDING_MANUAL_REVIEW' });
  assert.equal(s.requests.length, 1);
  assert.equal((await s.store.get(booking.id)).status, 'payment_review');
  assert.equal((await s.store.listActive(data.date)).length, 1);
  assert.equal((await s.store.pendingRecovery()).length, 0);
});

test('a backward server clock sends unresolved creation to held manual review', async t => {
  const s = await setup(t); const data = input(); s.createFails(true);
  await assert.rejects(s.service.createCheckout(data, OWNER), { code: 'GATEWAY_PENDING' });
  const booking = (await s.store.findByRequest(OWNER, data.requestId));
  s.clock(NOW - 1000);
  await assert.rejects(s.service.reconcileBooking(booking.id), { code: 'PENDING_MANUAL_REVIEW' });
  assert.equal((await s.store.get(booking.id)).status, 'payment_review');
  assert.equal((await s.store.listActive(data.date)).length, 1);
  assert.equal((await s.store.pendingRecovery()).length, 0);
  assert.equal(s.requests.length, 1);
});

test('only authoritative paid complete Session confirms; duplicate events create one outbox entry', async t => {
  const s = await setup(t); const result = await s.service.createCheckout(input(), OWNER);
  const booking = (await s.store.get(result.bookingId));
  const event = s.event(booking);
  // The event payload alone is deliberately not trusted as proof of payment.
  event.data.object.payment_status = 'paid';
  assert.equal((await s.service.handleWebhook(event)).status, 'pending');
  assert.equal((await s.store.listOutbox()).length, 0);
  const session = s.sessions.get(booking.stripeSessionId); session.status = 'complete'; session.payment_status = 'paid'; session.url = null;
  const paidEvent = s.event(booking);
  assert.equal((await s.service.handleWebhook(paidEvent)).status, 'confirmed');
  await s.service.handleWebhook(paidEvent);
  await s.service.handleWebhook(s.event(booking));
  assert.equal((await s.store.listOutbox()).length, 1);
  assert.equal((await s.store.get(booking.id)).status, 'confirmed');
  assert.equal((await s.service.reconcileBooking(booking.id)).checkoutUrl, null);
});

test('wrong amount, currency, reference, live mode, Session, and redirect address cannot confirm', async t => {
  for (const change of [
    { amount_total: 1 }, { currency: 'eur' }, { client_reference_id: 'another-booking' },
    { metadata: { booking_id: 'another-booking' } }, { livemode: true },
    { id: 'cs_wrong_session' },
  ]) {
    await t.test(JSON.stringify(change), async t => {
      const s = await setup(t); const data = input();
      const result = await s.service.createCheckout(data, OWNER);
      const booking = (await s.store.get(result.bookingId));
      Object.assign(s.sessions.get(booking.stripeSessionId), { status: 'complete', payment_status: 'paid', url: null }, change);
      await assert.rejects(s.service.handleWebhook(s.event(booking)), { code: 'PAYMENT_VERIFICATION_FAILED' });
      assert.equal((await s.store.get(booking.id)).status, 'payment_review');
      assert.equal((await s.store.listActive(booking.date)).length, 1);
      assert.equal((await s.store.listOutbox()).length, 0);
      const replay = await s.service.createCheckout(data, OWNER);
      assert.equal(replay.status, 'payment_review');
      assert.equal(replay.checkoutUrl, null);
    });
  }
  await t.test('untrusted provider URL', async t => {
    const s = await setup(t); const result = await s.service.createCheckout(input(), OWNER);
    const booking = (await s.store.get(result.bookingId));
    s.sessions.get(booking.stripeSessionId).url = 'https://checkout.stripe.com.attacker.example/pay';
    await assert.rejects(s.service.reconcileBooking(booking.id), { code: 'PAYMENT_VERIFICATION_FAILED' });
    assert.equal((await s.store.get(booking.id)).status, 'payment_review');
    assert.equal((await s.service.reconcileBooking(booking.id)).checkoutUrl, null);
  });
});

test('provider-verified unpaid expiry releases inventory; provider outage does not', async t => {
  const s = await setup(t); const result = await s.service.createCheckout(input(), OWNER);
  const booking = (await s.store.get(result.bookingId));
  s.retrieveFails(true);
  await assert.rejects(s.service.reconcileBooking(booking.id), { code: 'GATEWAY_PENDING' });
  assert.equal((await s.store.listActive(booking.date)).length, 1);
  s.retrieveFails(false);
  const session = s.sessions.get(booking.stripeSessionId); session.status = 'expired'; session.url = null;
  assert.equal((await s.service.handleWebhook(s.event(booking, 'checkout.session.expired'))).status, 'expired');
  assert.equal((await s.store.listActive(booking.date)).length, 0);
});

test('forged success return cannot confirm an unpaid Session; unrelated events are ignored', async t => {
  const s = await setup(t); const result = await s.service.createCheckout(input(), OWNER);
  assert.equal((await s.service.reconcileBooking(result.bookingId)).status, 'pending');
  assert.deepEqual(await s.service.handleWebhook({ type: 'charge.refunded' }), { received: true, ignored: true });
  assert.deepEqual(await s.service.handleWebhook({ type: 'checkout.session.completed', data: { object: { metadata: {} } } }), { received: true, ignored: true });
});

test('invalid minimum, weekday, start and closing time never reserve inventory', async t => {
  const s = await setup(t);
  for (const change of [{ hours: 1 }, { hours: 9 }, { date: '2026-11-24' }, { date: '2026-11-16' }, { start: 541 }, { start: 1260 }]) {
    await assert.rejects(s.service.createCheckout(input(change), OWNER), { code: 'INVALID_BOOKING' });
  }
  assert.equal((await s.store.pendingRecovery()).length, 0);
  assert.equal(s.requests.length, 0);
});
