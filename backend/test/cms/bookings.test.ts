// Admin bookings: one list over both systems, detail, cancel frees the slot.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { nextMonday } from "../../src/monday/booking-core.mjs";
import {
  Client,
  ORIGIN,
  addUser,
  startBackend,
  type Harness,
} from "./harness.ts";

let h: Harness;
let admin: Client;
const date: string = nextMonday(nextMonday()); // a Monday at least a week out
const studioId = randomUUID();
let mondayId = "";

const studioSlotFree = async (start: number) => {
  const r = await (
    await fetch(
      `${h.base}/api/booking/availability?room=b-room&date=${date}&hours=2`,
    )
  ).json();
  return r.slots.find((s: { start: number }) => s.start === start)
    ?.available as boolean;
};
const mondaySlotFree = async (start: number) => {
  const r = await (
    await fetch(`${h.base}/api/monday/availability?date=${date}&hours=2`, {
      headers: { origin: ORIGIN },
    })
  ).json();
  return r.slots.find((s: { start: number }) => s.start === start)
    ?.available as boolean;
};

before(async () => {
  h = await startBackend();
  await addUser(h, "admin@example.test", "Admin-Pass-1234", "admin");
  admin = new Client(h);
  await admin.login("admin@example.test", "Admin-Pass-1234");
  // A paid studio booking (b-room, 10:00–12:00).
  await h.db.query(
    `INSERT INTO ${h.schemas.main}.bookings (id, reference, room_id, date, start_minute, end_minute, hours, addons, customer_name,
       customer_email, customer_phone, notes, subtotal_cents, amount_due_cents, currency, status, payment_provider, payment_session_id)
     VALUES ($1, 'KM-TEST01', 'b-room', $2, 600, 720, 2, '[]', 'Studio Customer', 'studio@example.test', '+1 555', 'bring mics',
       12000, 12000, 'usd', 'confirmed', 'mock', 'mock_x')`,
    [studioId, date],
  );
  // A Monday Madness booking through its real API (mock payments confirm immediately).
  const boot = await fetch(`${h.base}/api/monday/bootstrap`, {
    headers: { origin: ORIGIN },
  });
  const cookie = (boot.headers.get("set-cookie") ?? "").split(";")[0]!;
  const res = await fetch(`${h.base}/api/monday/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({
      date,
      start: 900,
      hours: 2,
      name: "Monday Artist",
      email: "monday@example.test",
      requestId: randomUUID(),
    }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  mondayId = (await res.json()).bookingId;
});
after(() => h.stop());

test("lists both systems in one shape, with filters", async () => {
  const all = await admin.get("/bookings");
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 2);
  const studio = all.json.items.find(
    (b: { source: string }) => b.source === "studio",
  );
  assert.deepEqual(studio, {
    source: "studio",
    id: studioId,
    reference: "KM-TEST01",
    status: "confirmed",
    date,
    startTime: "10:00",
    endTime: "12:00",
    hours: 2,
    room: studio.room,
    name: "Studio Customer",
    email: "studio@example.test",
    phone: "+1 555",
    total: 12000,
    currency: "usd",
    paidAt: studio.paidAt,
    createdAt: studio.createdAt,
  });
  assert.ok(studio.paidAt && studio.room);
  const monday = all.json.items.find(
    (b: { source: string }) => b.source === "monday",
  );
  assert.equal(monday.id, mondayId);
  assert.equal(monday.reference, `MM-${mondayId.slice(0, 8).toUpperCase()}`);
  assert.equal(monday.status, "confirmed");
  assert.deepEqual(
    [monday.startTime, monday.endTime, monday.total, monday.room],
    ["15:00", "17:00", 10000, "Monday Madness"],
  );
  assert.equal((await admin.get("/bookings?source=monday")).json.total, 1);
  assert.equal((await admin.get("/bookings?q=studio%40example")).json.total, 1);
  assert.equal(
    (await admin.get(`/bookings?from=${date}&to=${date}&status=confirmed`)).json
      .total,
    2,
  );
  assert.equal((await admin.get("/bookings?to=2000-01-01")).json.total, 0);

  const detail = await admin.get(`/bookings/studio/${studioId}`);
  assert.equal(detail.json.notes, "bring mics");
  assert.deepEqual(detail.json.payment, {
    provider: "mock",
    sessionId: "mock_x",
    amountPaid: 12000,
  });
  const md = await admin.get(`/bookings/monday/${mondayId}`);
  assert.equal(md.json.payment.amountPaid, 10000);
  assert.equal(
    (await admin.get(`/bookings/studio/${randomUUID()}`)).status,
    404,
  );
  assert.equal((await admin.get(`/bookings/other/${studioId}`)).status, 404);
});

test("cancel frees the slot in both systems (and the shared room), once", async () => {
  assert.equal(await studioSlotFree(600), false);
  assert.equal(await mondaySlotFree(900), false);

  const s = await admin.post(`/bookings/studio/${studioId}/cancel`);
  assert.equal(s.status, 200);
  assert.equal(s.json.status, "cancelled");
  assert.equal(await studioSlotFree(600), true);
  assert.equal(
    (await admin.post(`/bookings/studio/${studioId}/cancel`)).status,
    400,
  );

  const m = await admin.post(`/bookings/monday/${mondayId}/cancel`);
  assert.equal(m.status, 200, JSON.stringify(m.json));
  assert.equal(m.json.status, "cancelled");
  assert.equal(await mondaySlotFree(900), true);
  const occ = await h.db.query(
    `SELECT count(*)::int AS n FROM ${h.schemas.monday}.occupancy WHERE booking_id = $1`,
    [mondayId],
  );
  assert.equal(occ.rows[0].n, 0);
  assert.equal(
    (await admin.post(`/bookings/monday/${mondayId}/cancel`)).status,
    400,
  );

  const audit = (await admin.get("/audit")).json.items.filter(
    (a: { action: string }) => a.action === "booking.cancel",
  );
  assert.equal(audit.length, 2);
});

test("form submissions are listed for admins", async () => {
  await fetch(`${h.base}/api/forms/contact`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      page: "/contact/",
      fields: { name: "Jo", message: "Hello there" },
    }),
  });
  const r = await admin.get("/form-submissions?q=hello");
  assert.equal(r.json.total, 1);
  assert.deepEqual(Object.keys(r.json.items[0]).sort(), [
    "createdAt",
    "data",
    "form",
    "id",
    "page",
  ]);
  assert.equal(r.json.items[0].form, "contact");
});
