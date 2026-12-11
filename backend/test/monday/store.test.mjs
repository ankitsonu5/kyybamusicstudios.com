import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { BookingStore } from '../../src/monday/store.mjs';
import { storeFor, newSchema, dropSchema, TEST_DATABASE_URL } from './pg.mjs';

function input(overrides = {}) {
  return {
    id: randomUUID(), ownerHash: 'owner-a', requestId: randomUUID(),
    payloadHash: 'payload-a', date: '2030-01-07', start: 540, hours: 2,
    name: 'Test Artist', email: 'artist@example.test', notes: '', amount: 10000,
    currency: 'usd', createdAt: 1700000000000,
    checkoutParams: { mode: 'payment', expires_at: 1700001860 }, ...overrides,
  };
}
function paid(booking, overrides = {}) {
  return { bookingId: booking.id, sessionId: `cs_test_${booking.id}`,
    paymentStatus: 'paid', sessionStatus: 'complete', amount: booking.amount,
    currency: booking.currency, eventId: `evt_${booking.id}`, ...overrides };
}
function unpaid(booking, overrides = {}) {
  return { bookingId: booking.id, sessionId: `cs_test_${booking.id}`,
    paymentStatus: 'unpaid', sessionStatus: 'open', amount: booking.amount,
    currency: booking.currency, ...overrides };
}

test('overlaps fail atomically; adjacent sessions and another date succeed', async t => {
  const store = await storeFor(t);
  const first = input();
  assert.equal((await store.reserve(first)).created, true);
  const overlap = input({ start: 600 });
  await assert.rejects(store.reserve(overlap), { code: 'SLOT_UNAVAILABLE' });
  assert.equal((await store.get(overlap.id)), null);
  assert.equal((await store.reserve(input({ start: 660 }))).created, true);
  assert.equal((await store.reserve(input({ date: '2030-01-14' }))).created, true);
  assert.equal((await store.listActive(first.date)).length, 2);
});

test('request retries return the original booking and reject changed payload', async t => {
  const store = await storeFor(t);
  const first = input();
  (await store.reserve(first));
  const retry = (await store.reserve({ ...first, id: randomUUID() }));
  assert.equal(retry.created, false);
  assert.equal(retry.booking.id, first.id);
  assert.deepEqual(retry.booking.checkoutParams, first.checkoutParams);
  await assert.rejects(store.reserve({ ...first, payloadHash: 'different' }), { code: 'REQUEST_CONFLICT' });
  assert.equal((await store.getOwned(first.id, 'another-owner')), null);
  assert.equal((await store.getOwned(first.id, first.ownerHash)).id, first.id);
  assert.equal((await store.findByRequest(first.ownerHash, first.requestId)).id, first.id);
});

test('server price/time invariants reject malformed reservations without partial records', async t => {
  const store = await storeFor(t);
  for (const overrides of [{ amount: 1 }, { currency: 'eur' }, { hours: 1 },
    { hours: 2.5 }, { start: 541 }, { start: 510 }, { start: 1230 }]) {
    const bad = input(overrides);
    await assert.rejects(store.reserve(bad), { code: 'INVALID_BOOKING' });
    assert.equal((await store.get(bad.id)), null);
  }
  assert.equal((await store.listActive('2030-01-07')).length, 0);
});

test('only verified expired and unpaid state releases blocks, never a local timer', async t => {
  const store = await storeFor(t);
  const first = (await store.reserve(input({ createdAt: 1 }))).booking;
  (await store.attachSession(first.id, { id: `cs_test_${first.id}`, url: 'https://checkout.stripe.com/test' }));
  (await store.applySession(unpaid(first, { sessionStatus: 'complete', now: Date.now() + 86400000 })));
  assert.equal((await store.get(first.id)).status, 'pending');
  await assert.rejects(store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  (await store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_expired' })));
  assert.equal((await store.get(first.id)).status, 'expired');
  assert.equal((await store.listActive(first.date)).length, 0);
  assert.equal((await store.reserve(input())).created, true);
});

test('paid webhook before attach confirms exactly once; late expiry cannot release booking', async t => {
  const store = await storeFor(t);
  const first = (await store.reserve(input())).booking;
  assert.equal((await store.applySession(paid(first, { now: 1700000001000 }))).booking.status, 'confirmed');
  assert.equal((await store.applySession(paid(first))).duplicate, true);
  assert.equal((await store.applySession(paid(first, { eventId: 'evt_other_for_same_session' }))).booking.status, 'confirmed');
  assert.equal((await store.attachSession(first.id, { id: `cs_test_${first.id}`, url: 'https://checkout.stripe.com/test' })).status, 'confirmed');
  (await store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_out_of_order' })));
  assert.equal((await store.get(first.id)).status, 'confirmed');
  assert.equal((await store.get(first.id)).confirmedAt, 1700000001000);
  assert.equal((await store.listOutbox()).length, 1);
  assert.deepEqual((await store.listOutbox())[0].payload, { id: first.id, date: first.date,
    start: first.start, hours: first.hours, email: first.email });
  await assert.rejects(store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
});

test('wrong amounts and currency enter payment review and retain occupied blocks', async t => {
  for (const overrides of [{ amount: 9999 }, { currency: 'eur' }]) {
    const store = await storeFor(t);
    const first = (await store.reserve(input())).booking;
    assert.equal((await store.applySession(paid(first, overrides))).booking.status, 'payment_review');
    (await store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: randomUUID() })));
    assert.equal((await store.get(first.id)).status, 'payment_review');
    assert.equal((await store.listOutbox()).length, 0);
    await assert.rejects(store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  }
});

test('a late payment after released inventory is never silently confirmed', async t => {
  const store = await storeFor(t);
  const first = (await store.reserve(input())).booking;
  (await store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_expiry' })));
  const second = (await store.reserve(input())).booking;
  assert.equal((await store.applySession(paid(first))).booking.status, 'payment_review');
  assert.equal((await store.get(second.id)).status, 'creating');
  assert.equal((await store.listActive(first.date)).length, 1);
  assert.equal((await store.listOutbox()).length, 0);
});

test('session and event mismatch fail without mutating bookings or releasing inventory', async t => {
  const store = await storeFor(t);
  const first = (await store.reserve(input())).booking;
  const second = (await store.reserve(input({ start: 660 }))).booking;
  (await store.attachSession(first.id, { id: 'cs_original', url: null }));
  await assert.rejects(store.attachSession(first.id, { id: 'cs_foreign' }), { code: 'SESSION_CONFLICT' });
  await assert.rejects(store.applySession(paid(first)), { code: 'SESSION_CONFLICT' });
  (await store.applySession(paid(first, { sessionId: 'cs_original', eventId: 'evt_shared' })));
  await assert.rejects(store.applySession(paid(second, { eventId: 'evt_shared' })), { code: 'EVENT_CONFLICT' });
  assert.equal((await store.get(second.id)).stripeSessionId, null);
  await assert.rejects(store.applySession(paid({ ...first, id: 'missing' })), { code: 'NOT_FOUND' });
});

test('bookings and occupancy persist after reopening; recovery contains pending work only', async t => {
  const schema = newSchema();
  t.after(() => dropSchema(schema));
  let store = await BookingStore.open({ connectionString: TEST_DATABASE_URL, schema });
  const creating = (await store.reserve(input())).booking;
  const pending = (await store.reserve(input({ start: 660, createdAt: 1700000000001 }))).booking;
  await store.attachSession(pending.id, { id: `cs_test_${pending.id}` });
  const confirmed = (await store.reserve(input({ start: 780 }))).booking;
  await store.applySession(paid(confirmed));
  await store.close();
  // A new connection pool sees exactly what was committed.
  store = await BookingStore.open({ connectionString: TEST_DATABASE_URL, schema });
  t.after(() => store.close());
  assert.equal((await store.get(confirmed.id)).status, 'confirmed');
  assert.deepEqual((await store.pendingRecovery()).map(b => b.id), [creating.id, pending.id]);
  assert.equal((await store.listActive(creating.date)).length, 3);
  await assert.rejects(store.reserve(input({ start: 810 })), { code: 'SLOT_UNAVAILABLE' });
});

test('unresolved creation moves to manual review without starving recovery or freeing inventory', async t => {
  const store = await storeFor(t);
  const old = (await store.reserve(input({ createdAt: 1 }))).booking;
  const newer = (await store.reserve(input({ start: 660, createdAt: 2 }))).booking;
  const confirmed = (await store.reserve(input({ start: 780, createdAt: 3 }))).booking;
  (await store.applySession(paid(confirmed)));
  assert.deepEqual((await store.pendingRecovery(1)).map(b => b.id), [old.id]);
  assert.equal((await store.markForReview(old.id)).status, 'payment_review');
  assert.deepEqual((await store.pendingRecovery(1)).map(b => b.id), [newer.id]);
  await assert.rejects(store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  assert.equal((await store.listActive(old.date)).length, 3);
  assert.equal((await store.markForReview(confirmed.id)).status, 'confirmed');
  assert.equal((await store.markForReview(old.id)).status, 'payment_review');
  await assert.rejects(store.attachSession(old.id, { id: 'cs_late_session' }), { code: 'SESSION_CONFLICT' });
  await assert.rejects(store.markForReview('missing'), { code: 'NOT_FOUND' });
});

test('pending payment verification failures move to review while terminal bookings are preserved', async t => {
  const store = await storeFor(t);
  const pending = (await store.reserve(input())).booking;
  (await store.attachSession(pending.id, { id: `cs_test_${pending.id}`, url: 'https://checkout.stripe.com/test' }));
  assert.equal((await store.markForReview(pending.id)).status, 'payment_review');
  assert.equal((await store.pendingRecovery()).length, 0);
  await assert.rejects(store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  assert.equal((await store.listActive(pending.date)).length, 1);
  const confirmed = (await store.reserve(input({ start: 660 }))).booking;
  (await store.applySession(paid(confirmed)));
  assert.equal((await store.markForReview(confirmed.id)).status, 'confirmed');
  const expired = (await store.reserve(input({ start: 780 }))).booking;
  (await store.applySession(unpaid(expired, { sessionStatus: 'expired' })));
  assert.equal((await store.markForReview(expired.id)).status, 'expired');
  assert.equal((await store.listActive(pending.date)).length, 2);
});

function childReservation(schema, booking) {
  const code = `
    import { BookingStore } from ${JSON.stringify(new URL('../../src/monday/store.mjs', import.meta.url).href)};
    const store = await BookingStore.open({ connectionString: process.env.TEST_DATABASE_URL, schema: process.env.TEST_SCHEMA });
    process.send({ready:true});
    process.on('message', async () => {
      try { const r = await store.reserve(JSON.parse(process.env.TEST_BOOKING)); process.send({ok:true,id:r.booking.id}); }
      catch(e) { process.send({ok:false,code:e.code}); }
      finally { await store.close(); process.disconnect(); }
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', code], {
    env: { ...process.env, TEST_DATABASE_URL, TEST_SCHEMA: schema, TEST_BOOKING: JSON.stringify(booking) },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  return child;
}

test('two independent processes racing for overlapping inventory reserve exactly one session', { timeout: 10000 }, async t => {
  const schema = newSchema();
  await (await BookingStore.open({ connectionString: TEST_DATABASE_URL, schema })).close();
  t.after(() => dropSchema(schema));
  // A real PostgreSQL database and two Node processes, not a mocked store.
  const children = [childReservation(schema, input()), childReservation(schema, input({ start: 570 }))];
  t.after(() => children.forEach(child => { if (child.connected) child.kill(); }));
  const results = await new Promise((resolve, reject) => {
    let ready = 0, finished = 0;
    const replies = [];
    children.forEach((child, index) => {
      child.once('error', reject);
      child.on('message', message => {
        if (message.ready) {
          ready++;
          // Both connections are open before either transaction starts.
          if (ready === children.length) children.forEach(worker => worker.send('reserve'));
        } else {
          replies[index] = message;
          if (++finished === children.length) resolve(replies);
        }
      });
      child.once('exit', code => { if (code) reject(new Error(`Child exited ${code}`)); });
    });
  });
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.find(r => !r.ok).code, 'SLOT_UNAVAILABLE');
  const store = await BookingStore.open({ connectionString: TEST_DATABASE_URL, schema });
  assert.equal((await store.listActive('2030-01-07')).length, 1);
  await store.close();
});
