// Own scheduling system (replaces Thryv): one calendar for rooms, services and
// Monday Madness, admin blocks, staff bookings + actions, customers, leads,
// reminders. Real backend process, mock payments, emails saved to a folder.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
let editor: Client;
const PW = "Admin-Pass-1234";
const monday: string = nextMonday(nextMonday()); // a Monday at least a week out
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const tuesday = addDays(monday, 1);
const wednesday = addDays(monday, 2);
const thursday = addDays(monday, 3);
const friday = addDays(monday, 4);
const saturday = addDays(monday, 5);

let mondayCookie = "";
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${h.base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      cookie: mondayCookie,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
};
const slots = async (room: string, date: string, extra = "") =>
  (
    await api(
      "GET",
      `/api/booking/availability?room=${room}&date=${date}${extra}`,
    )
  ).json;
const free = async (room: string, date: string, start: number, extra = "") =>
  (await slots(room, date, extra)).slots.find(
    (s: { start: number }) => s.start === start,
  )?.available as boolean | undefined;
const mondayFree = async (date: string, start: number, hours = 2) =>
  (
    await api("GET", `/api/monday/availability?date=${date}&hours=${hours}`)
  ).json.slots.find((s: { start: number }) => s.start === start)
    ?.available as boolean;
const person = (n: string) => ({
  name: `Test ${n}`,
  email: `${n}@example.test`,
  phone: "+1 404 555 0100",
  notes: "",
  agree: true,
});
const studioBook = (
  roomId: string,
  date: string,
  startMinute: number,
  hours: number,
  who = "studio",
  extra = {},
) =>
  api("POST", "/api/booking", {
    roomId,
    date,
    startMinute,
    hours,
    ...person(who),
    ...extra,
  });
const mondayBook = (date: string, start: number, hours = 2, who = "monday") =>
  api("POST", "/api/monday/checkout", {
    date,
    start,
    hours,
    name: `Test ${who}`,
    email: `${who}@example.test`,
    requestId: randomUUID(),
  });
const mail = () =>
  readdirSync(h.mailDir)
    .filter((f) => f.endsWith(".eml"))
    .sort();
const mailText = (f: string) => readFileSync(join(h.mailDir, f), "utf8");
async function waitFor<T>(fn: () => T | Promise<T>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  h = await startBackend({
    env: { STUDIO_NOTIFY_EMAIL: "studio-inbox@example.test" },
  });
  await addUser(h, "admin@example.test", PW, "admin");
  await addUser(h, "editor@example.test", PW, "editor");
  admin = new Client(h);
  editor = new Client(h);
  assert.equal((await admin.login("admin@example.test", PW)).status, 200);
  const ed = await editor.login("editor@example.test", PW);
  assert.deepEqual(ed.json.permissions, ["content", "bookings"]);
  mondayCookie = (
    (await api("GET", "/api/monday/bootstrap")).headers.get("set-cookie") ?? ""
  ).split(";")[0]!;
});
after(() => h.stop());

// ── services catalogue + deep links ─────────────────────────────────────────
test("config lists rooms and the 7 services; aliases resolve", async () => {
  const c = (await api("GET", "/api/booking/config")).json;
  assert.deepEqual(
    c.rooms.map((r: { id: string }) => r.id),
    ["a-room", "b-room", "event-space"],
  );
  assert.deepEqual(
    c.services.map((s: { id: string }) => s.id),
    [
      "artist-strategy",
      "ai-workshop",
      "collect-the-bag",
      "distribution",
      "label-advisory",
      "live-performance",
      "royalty-audit",
    ],
  );
  const by = Object.fromEntries(c.services.map((s: any) => [s.id, s]));
  assert.deepEqual(
    [
      by["artist-strategy"].durationMinutes,
      by["artist-strategy"].priceCents,
      by["artist-strategy"].seats,
    ],
    [90, 12500, 1],
  );
  assert.deepEqual(
    [
      by["ai-workshop"].durationMinutes,
      by["ai-workshop"].priceCents,
      by["ai-workshop"].seats,
    ],
    [30, 9900, 10],
  );
  assert.deepEqual(
    [by["collect-the-bag"].priceCents, by["collect-the-bag"].seats],
    [8300, 10],
  );
  assert.deepEqual(
    [by.distribution.durationMinutes, by.distribution.free],
    [60, true],
  );
  assert.deepEqual(
    [by["label-advisory"].durationMinutes, by["label-advisory"].free],
    [30, true],
  );
  assert.deepEqual(
    [
      by["live-performance"].durationMinutes,
      by["live-performance"].priceCents,
      by["live-performance"].seats,
    ],
    [120, 2500, 10],
  );
  assert.deepEqual(
    [by["royalty-audit"].durationMinutes, by["royalty-audit"].priceCents],
    [60, 30000],
  );
  assert.equal(c.aliases.consultation, "artist-strategy");
  assert.equal(c.aliases.podcast, "b-room");
  assert.equal(c.aliases["studio-a"], "a-room");
  assert.equal(c.aliases["event-loft"], "event-space");
  // aliases work on the API too
  assert.equal((await slots("consultation", tuesday)).room, "artist-strategy");
  assert.equal((await slots("podcast", tuesday, "&hours=2")).room, "b-room");
  const s = await api(
    "GET",
    `/api/booking/availability?service=artist-strategy&date=${tuesday}`,
  );
  assert.equal(s.json.durationMinutes, 90);
  assert.equal(s.json.slots[0].end - s.json.slots[0].start, 90);
  assert.equal(s.json.slots[1].start - s.json.slots[0].start, 30);
  // services are closed on Sundays (open days Mon–Sat)
  assert.equal(
    (await slots("artist-strategy", addDays(monday, 6))).slots.length,
    0,
  );
});

test("a 1:1 service books one at a time and never blocks a studio room", async () => {
  const r = await studioBook("consultation", tuesday, 600, 1, "consult");
  assert.equal(r.status, 201, r.text);
  assert.equal(await free("artist-strategy", tuesday, 600), false);
  assert.equal(await free("artist-strategy", tuesday, 660), false); // overlaps 10:00–11:30
  assert.equal(await free("artist-strategy", tuesday, 690), true); // 11:30 starts right after
  assert.equal(await free("a-room", tuesday, 600, "&hours=3"), true);
  assert.equal(await free("royalty-audit", tuesday, 600), true); // other services: own calendars
  const again = await studioBook(
    "artist-strategy",
    tuesday,
    630,
    1,
    "consult2",
  );
  assert.equal(again.status, 409);
  const st = await api("GET", `/api/booking/${r.json.bookingId}`);
  assert.equal(st.json.durationMinutes, 90);
  assert.equal(st.json.subtotalCents, 12500);
});

test("group services sell seats; free services confirm without payment", async () => {
  const nine = await studioBook("ai-workshop", wednesday, 600, 1, "group9", {
    attendees: 9,
  });
  assert.equal(nine.status, 201, nine.text);
  const sl = (await slots("ai-workshop", wednesday)).slots.find(
    (s: any) => s.start === 600,
  );
  assert.equal(sl.seatsLeft, 1);
  assert.equal(
    await free("ai-workshop", wednesday, 600, "&attendees=2"),
    false,
  );
  assert.equal(
    (
      await studioBook("ai-workshop", wednesday, 600, 1, "group2", {
        attendees: 2,
      })
    ).status,
    409,
  );
  assert.equal(
    (await studioBook("ai-workshop", wednesday, 600, 1, "group1")).status,
    201,
  );
  assert.equal(await free("ai-workshop", wednesday, 600), false);
  assert.equal(
    (
      await studioBook("ai-workshop", wednesday, 600, 1, "toomany", {
        attendees: 11,
      })
    ).status,
    422,
  );
  const q = await api("POST", "/api/booking/quote", {
    roomId: "ai-workshop",
    attendees: 3,
  });
  assert.equal(q.json.subtotalCents, 3 * 9900);

  const f = await studioBook("distribution", wednesday, 600, 1, "free");
  assert.equal(f.status, 201, f.text);
  assert.equal(f.json.free, true);
  assert.match(f.json.checkoutUrl, /\/booking\/success\/\?booking=/);
  const row = (
    await h.db.query(
      `SELECT status, payment_provider, amount_due_cents, paid_at FROM ${h.schemas.main}.bookings WHERE id = $1`,
      [f.json.bookingId],
    )
  ).rows[0];
  assert.deepEqual(
    [row.status, row.payment_provider, row.amount_due_cents, row.paid_at],
    ["confirmed", "free", 0, null],
  );
  // its confirmation email says no payment is needed
  const sent = await waitFor(() =>
    mail().find((m) => mailText(m).includes("free@example.test")),
  );
  assert.ok(sent);
  assert.match(mailText(sent!), /No payment needed/);
});

test("KYYLIVE occupies Studio A: blocks the room, Monday Madness, and is blocked by them", async () => {
  // A KYYLIVE session on Monday 14:00–16:00 …
  const k = await studioBook("live-performance", monday, 840, 1, "kyylive", {
    attendees: 3,
  });
  assert.equal(k.status, 201, k.text);
  assert.equal(k.json.checkoutUrl.includes("mock=1"), true);
  assert.equal(await free("a-room", monday, 780, "&hours=3"), false); // 13:00–16:00 overlaps
  assert.equal(await mondayFree(monday, 900), false); // Monday Madness 15:00–17:00 overlaps
  assert.equal((await mondayBook(monday, 900)).status, 409);
  assert.equal(await free("live-performance", monday, 840), true); // more seats left
  assert.equal(
    (
      await studioBook("live-performance", monday, 840, 1, "kyylive2", {
        attendees: 7,
      })
    ).status,
    201,
  );
  assert.equal(await free("live-performance", monday, 840), false); // 10/10
  // … and Studio A bookings block KYYLIVE.
  assert.equal(
    (await studioBook("a-room", saturday, 600, 3, "arooms")).status,
    201,
  );
  assert.equal(await free("live-performance", saturday, 660), false);
  assert.equal(await free("live-performance", saturday, 780), true);
});

// ── one calendar, no double booking ─────────────────────────────────────────
test("studio and Monday Madness block each other; concurrent writes sell the time once", async () => {
  const s = await studioBook("a-room", monday, 600, 3, "mondaystudio"); // 10–13
  assert.equal(s.status, 201, s.text);
  assert.equal(await mondayFree(monday, 660), false);
  const m = await mondayBook(monday, 1200, 2, "mm1"); // 20–22
  assert.equal(m.status, 201, m.text);
  assert.equal(await free("a-room", monday, 1140, "&hours=3"), false);

  const nextMon = addDays(monday, 7);
  for (let round = 0; round < 3; round++) {
    const start = 600 + round * 180;
    const results = await Promise.all([
      studioBook("a-room", nextMon, start, 3, `race-s${round}`),
      mondayBook(nextMon, start + 60, 2, `race-m${round}`),
      studioBook("live-performance", nextMon, start + 30, 1, `race-k${round}`),
    ]);
    assert.equal(
      results.filter((r) => r.status === 201).length,
      1,
      results.map((r) => r.status).join(","),
    );
  }
});

test("admin blocks stop studio, services and Monday Madness; conflicts are reported", async () => {
  // closure for everything on Thursday afternoon
  const b = await admin.post("/blocks", {
    roomId: null,
    date: thursday,
    startTime: "14:00",
    endTime: "18:00",
    kind: "closure",
    reason: "Staff training",
  });
  assert.equal(b.status, 201, JSON.stringify(b.json));
  assert.equal(await free("b-room", thursday, 840, "&hours=2"), false);
  assert.equal(await free("royalty-audit", thursday, 900), false);
  assert.equal(await free("b-room", thursday, 600, "&hours=2"), true);
  // a hold on Studio A only, on a Monday: Monday Madness can't sell it either
  const nm = addDays(monday, 14);
  const hold = await editor.post("/blocks", {
    roomId: "a-room",
    date: nm,
    startTime: "09:00",
    endTime: "12:00",
    kind: "hold",
    reason: "Private",
  });
  assert.equal(hold.status, 201);
  assert.equal(await mondayFree(nm, 600), false);
  assert.equal((await mondayBook(nm, 600)).status, 409);
  assert.equal(await mondayFree(nm, 720), true);
  // blocking over an existing booking needs force
  const over = await admin.post("/blocks", {
    roomId: "a-room",
    date: saturday,
    startTime: "10:00",
    endTime: "11:00",
  });
  assert.equal(over.status, 409);
  assert.equal(over.json.conflicts.length, 1);
  assert.equal(
    (
      await admin.post("/blocks", {
        roomId: "a-room",
        date: saturday,
        startTime: "10:00",
        endTime: "11:00",
        force: true,
      })
    ).status,
    201,
  );
  // multi-day closure + delete
  const many = await admin.post("/blocks", {
    roomId: "event-space",
    date: addDays(monday, 20),
    dateTo: addDays(monday, 22),
    kind: "maintenance",
  });
  assert.equal(many.json.days, 3);
  const cal = await admin.get(
    `/calendar?from=${addDays(monday, 20)}&to=${addDays(monday, 22)}`,
  );
  assert.equal(cal.json.blocks.length, 3);
  assert.equal(cal.json.blocks[0].startTime, "00:00");
  assert.equal(cal.json.blocks[0].endTime, "24:00");
  assert.equal((await admin.del(`/blocks/${many.json.ids[0]}`)).status, 200);
  assert.equal(
    (
      await admin.get(
        `/calendar?from=${addDays(monday, 20)}&to=${addDays(monday, 22)}`,
      )
    ).json.blocks.length,
    2,
  );
  assert.equal(
    (await admin.get(`/calendar?from=${monday}&to=${addDays(monday, 90)}`))
      .status,
    400,
  );
});

test("calendar shows studio, service and Monday bookings with resources", async () => {
  const cal = await editor.get(`/calendar?from=${monday}&to=${saturday}`);
  assert.equal(cal.status, 200);
  const ids = cal.json.resources.map((r: { id: string }) => r.id);
  assert.ok(
    ids.includes("a-room") &&
      ids.includes("artist-strategy") &&
      ids.includes("monday-madness"),
  );
  const kinds = new Set(cal.json.events.map((e: { kind: string }) => e.kind));
  assert.deepEqual([...kinds].sort(), ["monday", "room", "service"]);
  const mm = cal.json.events.find((e: { kind: string }) => e.kind === "monday");
  assert.equal(mm.resourceId, "monday-madness");
  assert.ok(
    cal.json.events.every(
      (e: { color?: string; resourceId: string }) => e.resourceId,
    ),
  );
});

// ── staff bookings ──────────────────────────────────────────────────────────
let manualId = "";
test("manual booking: offline payment confirms, respects availability; editors can't set a price", async () => {
  const body = {
    roomId: "b-room",
    date: friday,
    startTime: "12:00",
    durationMinutes: 90,
    name: "Walk In",
    email: "walkin@example.test",
    phone: "404",
    payment: "cash",
  };
  const r = await editor.post("/bookings/manual", body);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  manualId = r.json.booking.id;
  assert.equal(r.json.booking.status, "confirmed");
  assert.equal(r.json.booking.total, 13500 * 1.5);
  assert.equal(r.json.booking.payment.amountPaid, 13500 * 1.5);
  assert.equal(r.json.booking.origin, "admin");
  assert.equal(r.json.checkoutUrl, null);
  assert.equal(await free("b-room", friday, 720, "&hours=2"), false);
  assert.equal(
    (await editor.post("/bookings/manual", { ...body, startTime: "13:00" }))
      .status,
    409,
  );
  assert.equal(
    (
      await editor.post("/bookings/manual", {
        ...body,
        startTime: "16:00",
        amountCents: 100,
      })
    ).status,
    403,
  );
  const priced = await admin.post("/bookings/manual", {
    ...body,
    startTime: "16:00",
    amountCents: 5000,
    payment: "pay_later",
    sendConfirmation: false,
  });
  assert.equal(priced.status, 201);
  assert.equal(priced.json.booking.total, 5000);
  assert.equal(priced.json.booking.payment.amountPaid, 0);
  assert.equal(priced.json.booking.balanceDue, 5000);
  // walk-in outside public hours/lead time is allowed for staff (8:00 AM)
  assert.equal(
    (
      await editor.post("/bookings/manual", {
        ...body,
        startTime: "08:00",
        durationMinutes: 60,
      })
    ).status,
    201,
  );
  const audit = (await admin.get("/audit")).json.items.filter(
    (a: { action: string }) => a.action === "booking.create",
  );
  assert.equal(audit.length, 3);
});

test("manual booking with a payment link emails the customer; paying confirms it", async () => {
  const r = await admin.post("/bookings/manual", {
    roomId: "royalty-audit",
    date: friday,
    startTime: "11:00",
    name: "Link Payer",
    email: "link@example.test",
    payment: "payment_link",
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.booking.status, "pending_payment");
  assert.equal(r.json.emailError, null);
  assert.match(r.json.checkoutUrl, /mock=1/);
  const sent = mail().find(
    (m) =>
      mailText(m).includes("link@example.test") &&
      mailText(m).includes("Complete your booking"),
  );
  assert.ok(sent, "payment link email");
  assert.equal(await free("royalty-audit", friday, 660), false); // held while unpaid
  const paid = await api("GET", `/api/booking/${r.json.booking.id}`); // what the success page does
  assert.equal(paid.json.status, "confirmed");
});

test("reschedule respects availability, moves Monday sessions, and re-sends the confirmation", async () => {
  const blocked = await editor.post(`/bookings/studio/${manualId}/reschedule`, {
    date: saturday,
    startTime: "10:00",
    roomId: "a-room",
  });
  assert.equal(blocked.status, 409); // a-room is booked 10–13 Saturday
  const before = mail().length;
  const ok = await editor.post(`/bookings/studio/${manualId}/reschedule`, {
    date: saturday,
    startTime: "14:00",
    roomId: "a-room",
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(
    [ok.json.date, ok.json.startTime, ok.json.endTime, ok.json.roomId],
    [saturday, "14:00", "15:30", "a-room"],
  );
  assert.equal(await free("b-room", friday, 720, "&hours=2"), true);
  assert.equal(await free("live-performance", saturday, 840), false); // a-room now busy 14–15:30
  assert.ok(
    await waitFor(() => mail().length > before),
    "updated confirmation queued",
  );
  // Moving to its own time (overlapping itself) is fine.
  assert.equal(
    (
      await editor.post(`/bookings/studio/${manualId}/reschedule`, {
        date: saturday,
        startTime: "14:30",
        notify: false,
      })
    ).status,
    200,
  );
  // A service can't move to a room.
  const svc = (
    await admin.get(`/calendar?from=${tuesday}&to=${tuesday}`)
  ).json.events.find((e: { roomId: string }) => e.roomId === "artist-strategy");
  assert.equal(
    (
      await editor.post(`/bookings/studio/${svc.id}/reschedule`, {
        date: tuesday,
        startTime: "14:00",
        roomId: "a-room",
      })
    ).status,
    400,
  );

  // Monday Madness: to another Monday; the old time is free again, the new one taken (both systems).
  const m = await mondayBook(addDays(monday, 21), 600, 2, "mmmove");
  assert.equal(m.status, 201);
  const target = addDays(monday, 28);
  const mv = await editor.post(
    `/bookings/monday/${m.json.bookingId}/reschedule`,
    { date: target, startTime: "12:00" },
  );
  assert.equal(mv.status, 200, JSON.stringify(mv.json));
  assert.equal(await mondayFree(addDays(monday, 21), 600), true);
  assert.equal(await mondayFree(target, 720), false);
  assert.equal(await free("a-room", target, 660, "&hours=3"), false);
  assert.equal(
    (
      await editor.post(`/bookings/monday/${m.json.bookingId}/reschedule`, {
        date: addDays(target, 1),
        startTime: "12:00",
      })
    ).status,
    422,
  );
});

test("outcome, notes and resend confirmation", async () => {
  const done = await editor.post(`/bookings/studio/${manualId}/outcome`, {
    outcome: "completed",
  });
  assert.equal(done.json.status, "completed");
  assert.equal((await admin.get(`/bookings?status=completed`)).json.total, 1);
  assert.equal(await free("a-room", saturday, 840, "&hours=3"), false); // still holds the time
  const ns = await editor.post(`/bookings/studio/${manualId}/outcome`, {
    outcome: "no_show",
  });
  assert.equal(ns.json.status, "no_show");
  assert.equal(
    (
      await editor.post(`/bookings/studio/${manualId}/outcome`, {
        outcome: null,
      })
    ).json.status,
    "confirmed",
  );

  const n = await editor.post(`/bookings/studio/${manualId}/notes`, {
    body: "Prefers the SM7B",
  });
  assert.equal(n.status, 201);
  assert.equal(n.json[0].body, "Prefers the SM7B");
  assert.equal(n.json[0].user.name, "editor");
  assert.equal(
    (await editor.post(`/bookings/studio/${manualId}/notes`, { body: " " }))
      .status,
    400,
  );
  const other = await admin.post(`/bookings/studio/${manualId}/notes`, {
    body: "Admin note",
  });
  assert.equal((await editor.del(`/notes/${other.json[1].id}`)).status, 403);
  assert.equal((await admin.del(`/notes/${n.json[0].id}`)).status, 200);

  const before = mail().filter((m) =>
    mailText(m).includes("walkin@example.test"),
  ).length;
  assert.equal(
    (await editor.post(`/bookings/studio/${manualId}/resend-confirmation`))
      .status,
    200,
  );
  assert.ok(
    await waitFor(
      () =>
        mail().filter((m) => mailText(m).includes("walkin@example.test"))
          .length > before,
    ),
  );
});

test("refunds: admin only, partial then full, never more than paid; mock Stripe", async () => {
  const b = await studioBook("event-space", friday, 600, 2, "refundme");
  await api("GET", `/api/booking/${b.json.bookingId}`); // confirm (mock)
  const path = `/bookings/studio/${b.json.bookingId}/refund`;
  assert.equal((await editor.post(path, { amountCents: 100 })).status, 403);
  const p = await admin.post(path, {
    amountCents: 15000,
    reason: "Ended early",
  });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(p.json.refunded, 15000);
  assert.equal(p.json.refundable, 25000);
  assert.equal(p.json.refunds[0].method, "mock");
  assert.equal(p.json.refunds[0].status, "succeeded");
  assert.equal((await admin.post(path, { amountCents: 25001 })).status, 400);
  const full = await admin.post(path, { amountCents: 25000, cancel: true });
  assert.equal(full.json.refundable, 0);
  assert.equal(full.json.status, "cancelled");
  assert.equal(await free("event-space", friday, 600, "&hours=2"), true);
  assert.equal((await admin.post(path, { amountCents: 1 })).status, 400);
  // Monday Madness refund
  const m = await mondayBook(addDays(monday, 35), 600, 2, "mmrefund");
  const mr = await admin.post(`/bookings/monday/${m.json.bookingId}/refund`, {
    amountCents: 10000,
  });
  assert.equal(mr.status, 200, JSON.stringify(mr.json));
  assert.equal(mr.json.refundable, 0);
  // cash bookings: the refund is recorded (offline)
  const cash = await admin.post("/bookings/manual", {
    roomId: "b-room",
    date: thursday,
    startTime: "10:00",
    durationMinutes: 120,
    name: "Cash",
    email: "cash@example.test",
    payment: "cash",
  });
  const cr = await admin.post(
    `/bookings/studio/${cash.json.booking.id}/refund`,
    { amountCents: 1000 },
  );
  assert.equal(cr.json.refunds[0].method, "offline");
  const audit = (await admin.get("/audit")).json.items.filter(
    (a: { action: string }) => a.action === "booking.refund",
  );
  assert.equal(audit.length, 4);
});

// ── rooms & services ────────────────────────────────────────────────────────
test("rooms & services: editors edit details, only admins change prices; validation", async () => {
  assert.equal(
    (
      await editor.patch("/resources/ai-workshop", {
        seats: 12,
        description: "Updated",
      })
    ).status,
    200,
  );
  assert.equal(
    (await editor.patch("/resources/ai-workshop", { priceCents: 1 })).status,
    403,
  );
  assert.equal(
    (await editor.patch("/resources/a-room", { hourlyRateCents: 1 })).status,
    403,
  );
  const p = await admin.patch("/resources/distribution", { priceCents: 5000 });
  assert.equal(p.json.priceCents, 5000);
  const c = (await api("GET", "/api/booking/config")).json.services.find(
    (s: { id: string }) => s.id === "distribution",
  );
  assert.equal(c.free, false);
  assert.equal(
    (await admin.patch("/resources/distribution", { priceCents: null })).json
      .priceCents,
    null,
  );
  assert.equal(
    (
      await admin.patch("/resources/a-room", {
        openMinute: 900,
        closeMinute: 600,
      })
    ).status,
    400,
  );
  assert.equal(
    (await admin.patch("/resources/a-room", { seats: 3 })).status,
    400,
  );
  assert.equal(
    (
      await admin.patch("/resources/ai-workshop", {
        occupiesRoomId: "royalty-audit",
      })
    ).status,
    400,
  );
  const created = await admin.post("/resources", {
    id: "mix-review",
    name: "Mix Review",
    durationMinutes: 45,
    priceCents: 7500,
    slotStepMinutes: 15,
    active: true,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(
    (await editor.post("/resources", { id: "x-y", name: "X" })).status,
    403,
  );
  assert.equal((await slots("mix-review", tuesday)).durationMinutes, 45);
  const audit = (await admin.get("/audit")).json.items.filter(
    (a: { action: string }) => a.action.startsWith("resource."),
  );
  assert.ok(audit.length >= 3);
});

// ── leads + customers ───────────────────────────────────────────────────────
test("website forms: stored as leads with readable labels, studio inbox notified, newsletter skipped", async () => {
  const send = (
    form: string,
    fields: Record<string, string>,
    website?: string,
  ) =>
    api("POST", `/api/forms/${form}`, {
      page: "/contact/",
      fields,
      ...(website !== undefined ? { website } : {}),
    });
  assert.equal(
    (
      await send(
        "contact",
        {
          name: "Ana Lee",
          email: "Ana@Example.test",
          phone: "404-1",
          topic: "Mixing",
          message: "Hi there",
        },
        "",
      )
    ).status,
    201,
  );
  assert.equal(
    (
      await send("podcast-booking", {
        name: "Pod Cast",
        phone: "404-2",
        format: "Video",
        duration: "2 hours",
        email: "pod@example.test",
        brand: "The Show",
        date: "2027-01-10",
        guests: "3",
      })
    ).status,
    201,
  );
  assert.equal(
    (await send("newsletter", { email: "news@example.test" })).status,
    201,
  );
  assert.equal(
    (
      await send("contact", {
        name: "Bot",
        email: "bot@example.test",
        website: "http://spam",
      })
    ).status,
    201,
  ); // honeypot in fields
  const leads = await editor.get("/leads");
  assert.equal(leads.json.total, 3);
  const contact = leads.json.items.find(
    (l: { form: string }) => l.form === "contact",
  );
  assert.deepEqual(
    [
      contact.name,
      contact.email,
      contact.phone,
      contact.status,
      contact.formLabel,
    ],
    ["Ana Lee", "ana@example.test", "404-1", "new", "Contact"],
  );
  const pod = leads.json.items.find(
    (l: { form: string }) => l.form === "podcast-booking",
  );
  assert.equal(pod.formLabel, "Podcast booking");
  assert.deepEqual(
    pod.fields.map((f: { label: string }) => f.label),
    [
      "Name",
      "Phone",
      "Format",
      "Duration",
      "Email",
      "Brand / show",
      "Preferred date",
      "Guests",
    ],
  );
  // studio inbox email with Reply-To = the sender; none for the newsletter
  const notes = await waitFor(() => {
    const m = mail().filter(
      (f) =>
        mailText(f).includes("To: studio-inbox@example.test") &&
        mailText(f).includes("Reply-To"),
    );
    return m.length >= 2 ? m : null;
  });
  assert.ok(notes);
  assert.ok(
    notes!.some(
      (f) =>
        /Reply-To: ana@example.test/i.test(mailText(f)) &&
        mailText(f).includes("Contact"),
    ),
  );
  assert.ok(!mail().some((f) => mailText(f).includes("news@example.test")));

  const upd = await editor.patch(`/leads/${contact.id}`, {
    status: "contacted",
  });
  assert.equal(upd.json.status, "contacted");
  assert.equal(
    (await editor.patch(`/leads/${contact.id}`, { status: "weird" })).status,
    400,
  );
  assert.equal(
    (await editor.post(`/leads/${contact.id}/notes`, { body: "Called back" }))
      .json.length,
    1,
  );
  assert.equal((await editor.get("/leads?status=contacted")).json.total, 1);
  const file = await editor.get("/leads/export.csv");
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-type") ?? "", /text\/csv/);
  // the old list endpoint keeps its shape
  assert.deepEqual(
    Object.keys((await admin.get("/form-submissions")).json.items[0]).sort(),
    ["createdAt", "data", "form", "id", "page"],
  );
});

test("customers merge bookings from every system and form messages; tags, notes, CSV", async () => {
  // same person: a studio booking, a Monday booking and a form message
  await studioBook("b-room", thursday, 1200, 2, "crm");
  await mondayBook(addDays(monday, 42), 600, 2, "crm");
  await api("POST", "/api/forms/contact", {
    page: "/",
    fields: {
      name: "Crm Person",
      email: "CRM@example.test",
      message: "=HYPERLINK(1)",
    },
  });
  const list = await editor.get("/customers?q=crm%40");
  assert.equal(list.json.total, 1);
  const c = list.json.items[0];
  assert.equal(c.email, "crm@example.test");
  assert.equal(c.leadCount, 1);
  const detail = await editor.get(
    `/customers/${encodeURIComponent("crm@example.test")}`,
  );
  assert.equal(detail.status, 200);
  assert.deepEqual(
    detail.json.bookings.map((b: { kind: string }) => b.kind).sort(),
    ["monday", "room"],
  );
  assert.equal(detail.json.leads.length, 1);
  const tagged = await editor.patch(
    `/customers/${encodeURIComponent("crm@example.test")}`,
    { tags: ["VIP", "vip", "podcast"], phone: "555" },
  );
  assert.deepEqual(tagged.json.tags, ["vip", "podcast"]);
  assert.equal(tagged.json.phone, "555");
  assert.equal((await editor.get("/customers?tag=vip")).json.total, 1);
  assert.equal(
    (
      await editor.post(
        `/customers/${encodeURIComponent("crm@example.test")}/notes`,
        { body: "Big fan" },
      )
    ).status,
    201,
  );
  assert.equal(
    (await editor.get("/customers/nobody%40example.test")).status,
    404,
  );
  // the cash refund test customer: total paid is net of refunds
  const cash = (await editor.get("/customers?q=cash%40")).json.items[0];
  assert.equal(cash.totalPaid, 27000 - 1000);
  const file = await editor.get("/customers/export.csv");
  assert.equal(file.status, 200);
  const res = await fetch(`${h.base}/api/admin/leads/export.csv`, {
    headers: { cookie: editor.cookie },
  });
  assert.match(await res.text(), /'=HYPERLINK/); // formula neutralised
});

// ── reminders ───────────────────────────────────────────────────────────────
test("reminder email ~24 h before a confirmed session, once; can be switched off", async () => {
  // A session ~3 h from now (studio time), booked days ago, confirmation already sent.
  const now = new Date(Date.now() + 3 * 3600_000);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  const date = `${p.year}-${p.month}-${p.day}`;
  const start = Math.min(1380, Number(p.hour) * 60);
  const id = randomUUID();
  await h.db.query(
    `INSERT INTO ${h.schemas.main}.bookings (id, reference, room_id, date, start_minute, end_minute, hours, addons, customer_name, customer_email,
       subtotal_cents, amount_due_cents, currency, status, payment_provider, created_at, updated_at, paid_at, email_sent_at)
     VALUES ($1, 'KM-REMIND', 'event-space', $2, $3, $3 + 60, 1, '[]', 'Remind Me', 'remind@example.test', 20000, 20000, 'usd', 'confirmed', 'mock',
       now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', now())`,
    [id, date, start],
  );
  const reminders = () =>
    mail().filter(
      (f) =>
        mailText(f).includes("remind@example.test") &&
        mailText(f).includes("Reminder"),
    );
  assert.equal(reminders().length, 0);
  await api("POST", "/api/forms/contact", {
    fields: { message: "kick the mailer" },
  });
  assert.equal(await waitFor(() => reminders().length === 1, 6000), true);
  assert.match(mailText(reminders()[0]!), /kyyba-booking\.ics/);
  const detail = await admin.get(`/bookings/studio/${id}`);
  assert.ok(detail.json.reminderSentAt);
  await api("POST", "/api/forms/contact", { fields: { message: "again" } });
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(reminders().length, 1);

  // Off: no reminder for another one.
  assert.equal(
    (
      await editor.put("/settings/booking-reminders", {
        enabled: false,
        hoursBefore: 24,
      })
    ).status,
    403,
  );
  const off = await admin.put("/settings/booking-reminders", {
    enabled: false,
    hoursBefore: 24,
  });
  assert.equal(off.status, 200, JSON.stringify(off.json));
  await h.db.query(
    `UPDATE ${h.schemas.main}.bookings SET customer_email = 'remind2@example.test' WHERE id = $1`,
    [id],
  );
  await h.db.query(
    `DELETE FROM ${h.schemas.main}.booking_meta WHERE booking_id = $1`,
    [id],
  );
  await api("POST", "/api/forms/contact", { fields: { message: "kick" } });
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(!mail().some((f) => mailText(f).includes("remind2@example.test")));
  assert.equal(
    (await admin.get("/settings/booking-reminders")).json.enabled,
    false,
  );
});

test("today / upcoming summary for the dashboard", async () => {
  const r = await editor.get("/schedule/today");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.sessions) && Array.isArray(r.json.upcoming));
  assert.equal(typeof r.json.newLeads, "number");
});
