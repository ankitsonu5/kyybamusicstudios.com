import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { BookingStore } from '../src/store.mjs';

function input(overrides = {}) {
  return {
    id: randomUUID(), ownerHash: 'owner-a', requestId: randomUUID(),
    payloadHash: 'payload-a', date: '2030-01-07', start: 540, hours: 2,
    name: 'Test Artist', email: 'artist@example.test', notes: '', amount: 10000,
    currency: 'usd', createdAt: 1700000000000,
    checkoutParams: { mode: 'payment', expires_at: 1700001860 }, ...overrides,
  };
}
function storeFor(t) {
  const store = new BookingStore();
  t.after(() => store.close());
  return store;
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

test('overlaps fail atomically; adjacent sessions and another date succeed', t => {
  const store = storeFor(t);
  const first = input();
  assert.equal(store.reserve(first).created, true);
  const overlap = input({ start: 600 });
  assert.throws(() => store.reserve(overlap), { code: 'SLOT_UNAVAILABLE' });
  assert.equal(store.get(overlap.id), null);
  assert.equal(store.reserve(input({ start: 660 })).created, true);
  assert.equal(store.reserve(input({ date: '2030-01-14' })).created, true);
  assert.equal(store.listActive(first.date).length, 2);
});

test('request retries return the original booking and reject changed payload', t => {
  const store = storeFor(t);
  const first = input();
  store.reserve(first);
  const retry = store.reserve({ ...first, id: randomUUID() });
  assert.equal(retry.created, false);
  assert.equal(retry.booking.id, first.id);
  assert.deepEqual(retry.booking.checkoutParams, first.checkoutParams);
  assert.throws(() => store.reserve({ ...first, payloadHash: 'different' }), { code: 'REQUEST_CONFLICT' });
  assert.equal(store.getOwned(first.id, 'another-owner'), null);
  assert.equal(store.getOwned(first.id, first.ownerHash).id, first.id);
  assert.equal(store.findByRequest(first.ownerHash, first.requestId).id, first.id);
});

test('server price/time invariants reject malformed reservations without partial records', t => {
  const store = storeFor(t);
  for (const overrides of [{ amount: 1 }, { currency: 'eur' }, { hours: 1 },
    { hours: 2.5 }, { start: 541 }, { start: 510 }, { start: 1230 }]) {
    const bad = input(overrides);
    assert.throws(() => store.reserve(bad), { code: 'INVALID_BOOKING' });
    assert.equal(store.get(bad.id), null);
  }
  assert.equal(store.listActive('2030-01-07').length, 0);
});

test('only verified expired and unpaid state releases blocks, never a local timer', t => {
  const store = storeFor(t);
  const first = store.reserve(input({ createdAt: 1 })).booking;
  store.attachSession(first.id, { id: `cs_test_${first.id}`, url: 'https://checkout.stripe.com/test' });
  store.applySession(unpaid(first, { sessionStatus: 'complete', now: Date.now() + 86400000 }));
  assert.equal(store.get(first.id).status, 'pending');
  assert.throws(() => store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_expired' }));
  assert.equal(store.get(first.id).status, 'expired');
  assert.equal(store.listActive(first.date).length, 0);
  assert.equal(store.reserve(input()).created, true);
});

test('paid webhook before attach confirms exactly once; late expiry cannot release booking', t => {
  const store = storeFor(t);
  const first = store.reserve(input()).booking;
  assert.equal(store.applySession(paid(first, { now: 1700000001000 })).booking.status, 'confirmed');
  assert.equal(store.applySession(paid(first)).duplicate, true);
  assert.equal(store.applySession(paid(first, { eventId: 'evt_other_for_same_session' })).booking.status, 'confirmed');
  assert.equal(store.attachSession(first.id, { id: `cs_test_${first.id}`, url: 'https://checkout.stripe.com/test' }).status, 'confirmed');
  store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_out_of_order' }));
  assert.equal(store.get(first.id).status, 'confirmed');
  assert.equal(store.get(first.id).confirmedAt, 1700000001000);
  assert.equal(store.listOutbox().length, 1);
  assert.deepEqual(store.listOutbox()[0].payload, { id: first.id, date: first.date,
    start: first.start, hours: first.hours, email: first.email });
  assert.throws(() => store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
});

test('wrong amounts and currency enter payment review and retain occupied blocks', t => {
  for (const overrides of [{ amount: 9999 }, { currency: 'eur' }]) {
    const store = new BookingStore();
    t.after(() => store.close());
    const first = store.reserve(input()).booking;
    assert.equal(store.applySession(paid(first, overrides)).booking.status, 'payment_review');
    store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: randomUUID() }));
    assert.equal(store.get(first.id).status, 'payment_review');
    assert.equal(store.listOutbox().length, 0);
    assert.throws(() => store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  }
});

test('a late payment after released inventory is never silently confirmed', t => {
  const store = storeFor(t);
  const first = store.reserve(input()).booking;
  store.applySession(unpaid(first, { sessionStatus: 'expired', eventId: 'evt_expiry' }));
  const second = store.reserve(input()).booking;
  assert.equal(store.applySession(paid(first)).booking.status, 'payment_review');
  assert.equal(store.get(second.id).status, 'creating');
  assert.equal(store.listActive(first.date).length, 1);
  assert.equal(store.listOutbox().length, 0);
});

test('session and event mismatch fail without mutating bookings or releasing inventory', t => {
  const store = storeFor(t);
  const first = store.reserve(input()).booking;
  const second = store.reserve(input({ start: 660 })).booking;
  store.attachSession(first.id, { id: 'cs_original', url: null });
  assert.throws(() => store.attachSession(first.id, { id: 'cs_foreign' }), { code: 'SESSION_CONFLICT' });
  assert.throws(() => store.applySession(paid(first)), { code: 'SESSION_CONFLICT' });
  store.applySession(paid(first, { sessionId: 'cs_original', eventId: 'evt_shared' }));
  assert.throws(() => store.applySession(paid(second, { eventId: 'evt_shared' })), { code: 'EVENT_CONFLICT' });
  assert.equal(store.get(second.id).stripeSessionId, null);
  assert.throws(() => store.applySession(paid({ ...first, id: 'missing' })), { code: 'NOT_FOUND' });
});

test('bookings and occupancy persist after reopening; recovery contains pending work only', t => {
  const directory = mkdtempSync(join(tmpdir(), 'kyyba-store-'));
  const file = join(directory, 'bookings.sqlite');
  let store = new BookingStore(file);
  const creating = store.reserve(input()).booking;
  const pending = store.reserve(input({ start: 660, createdAt: 1700000000001 })).booking;
  store.attachSession(pending.id, { id: `cs_test_${pending.id}` });
  const confirmed = store.reserve(input({ start: 780 })).booking;
  store.applySession(paid(confirmed));
  store.close();
  store = new BookingStore(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(store.get(confirmed.id).status, 'confirmed');
  assert.deepEqual(store.pendingRecovery().map(b => b.id), [creating.id, pending.id]);
  assert.equal(store.listActive(creating.date).length, 3);
  assert.throws(() => store.reserve(input({ start: 810 })), { code: 'SLOT_UNAVAILABLE' });
});

test('unresolved creation moves to manual review without starving recovery or freeing inventory', t => {
  const store = storeFor(t);
  const old = store.reserve(input({ createdAt: 1 })).booking;
  const newer = store.reserve(input({ start: 660, createdAt: 2 })).booking;
  const confirmed = store.reserve(input({ start: 780, createdAt: 3 })).booking;
  store.applySession(paid(confirmed));
  assert.deepEqual(store.pendingRecovery(1).map(b => b.id), [old.id]);
  assert.equal(store.markForReview(old.id).status, 'payment_review');
  assert.deepEqual(store.pendingRecovery(1).map(b => b.id), [newer.id]);
  assert.throws(() => store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  assert.equal(store.listActive(old.date).length, 3);
  assert.equal(store.markForReview(confirmed.id).status, 'confirmed');
  assert.equal(store.markForReview(old.id).status, 'payment_review');
  assert.throws(() => store.attachSession(old.id, { id: 'cs_late_session' }), { code: 'SESSION_CONFLICT' });
  assert.throws(() => store.markForReview('missing'), { code: 'NOT_FOUND' });
});

test('pending payment verification failures move to review while terminal bookings are preserved', t => {
  const store = storeFor(t);
  const pending = store.reserve(input()).booking;
  store.attachSession(pending.id, { id: `cs_test_${pending.id}`, url: 'https://checkout.stripe.com/test' });
  assert.equal(store.markForReview(pending.id).status, 'payment_review');
  assert.equal(store.pendingRecovery().length, 0);
  assert.throws(() => store.reserve(input()), { code: 'SLOT_UNAVAILABLE' });
  assert.equal(store.listActive(pending.date).length, 1);
  const confirmed = store.reserve(input({ start: 660 })).booking;
  store.applySession(paid(confirmed));
  assert.equal(store.markForReview(confirmed.id).status, 'confirmed');
  const expired = store.reserve(input({ start: 780 })).booking;
  store.applySession(unpaid(expired, { sessionStatus: 'expired' }));
  assert.equal(store.markForReview(expired.id).status, 'expired');
  assert.equal(store.listActive(pending.date).length, 2);
});

function childReservation(file, booking) {
  const code = `
    import { BookingStore } from ${JSON.stringify(new URL('../src/store.mjs', import.meta.url).href)};
    const store = new BookingStore(process.env.TEST_DATABASE);
    process.send({ready:true});
    process.on('message', () => {
      try { const r = store.reserve(JSON.parse(process.env.TEST_BOOKING)); process.send({ok:true,id:r.booking.id}); }
      catch(e) { process.send({ok:false,code:e.code}); }
      finally { store.close(); process.disconnect(); }
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', code], {
    env: { ...process.env, TEST_DATABASE: file, TEST_BOOKING: JSON.stringify(booking) },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  return child;
}

test('two independent processes racing for overlapping inventory reserve exactly one session', { timeout: 5000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'kyyba-race-'));
  const file = join(directory, 'bookings.sqlite');
  const setup = new BookingStore(file); setup.close();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Use an actual file-backed DB and two Node processes, not a mocked store.
  const children = [childReservation(file, input()), childReservation(file, input({ start: 570 }))];
  t.after(() => children.forEach(child => { if (child.connected) child.kill(); }));
  const results = await new Promise((resolve, reject) => {
    let ready = 0, finished = 0;
    const replies = [];
    children.forEach((child, index) => {
      child.once('error', reject);
      child.on('message', message => {
        if (message.ready) {
          ready++;
          // Both databases are open before either transaction starts.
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
  const store = new BookingStore(file);
  assert.equal(store.listActive('2030-01-07').length, 1);
  store.close();
});
