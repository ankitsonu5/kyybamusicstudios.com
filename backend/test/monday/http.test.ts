// End-to-end tests for /api/monday on the real backend process (mock payments).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_DATABASE_URL, newSchema, dropSchema } from "./pg.mjs";
import { nextMonday } from "../../src/monday/booking-core.mjs";

const PORT = 4600 + Math.floor(Math.random() * 300);
const BASE = `http://localhost:${PORT}`;
const ORIGIN = "http://localhost:3000";
const schemas = { main: newSchema(), monday: newSchema() };
const mailDir = mkdtempSync(join(tmpdir(), "kyyba-mail-"));
let server: ChildProcess;
let cookie = "";

before(async () => {
  server = spawn(
    process.execPath,
    [new URL("../../src/server.ts", import.meta.url).pathname],
    {
      env: {
        PATH: process.env.PATH,
        // libpq-style defaults (local socket user, PGHOST/PGPASSWORD…) for the test database
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k === "USER" || k.startsWith("PG"))),
        PORT: String(PORT),
        FRONTEND_URL: ORIGIN,
        PAYMENTS_MODE: "mock",
        DATABASE_URL: TEST_DATABASE_URL,
        DATABASE_SCHEMA: schemas.main,
        MONDAY_DATABASE_SCHEMA: schemas.monday,
        MONDAY_ROOM_ID: "a-room",
        MAIL_PREVIEW_DIR: mailDir,
        STUDIO_NOTIFY_EMAIL: "studio@example.test",
      },
      stdio: "ignore",
    },
  );
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const res = await fetch(`${BASE}/api/monday/bootstrap`);
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
});
after(async () => {
  server.kill();
  await new Promise((r) => server.once("exit", r));
  await dropSchema(schemas.main);
  await dropSchema(schemas.monday);
  rmSync(mailDir, { recursive: true, force: true });
});

const date = nextMonday(nextMonday()); // a Monday at least a week out
const api = (path: string, init: RequestInit = {}) =>
  fetch(`${BASE}/api/monday${path}`, {
    ...init,
    headers: { cookie, origin: ORIGIN, ...(init.headers ?? {}) },
  });
const checkout = (body: object) =>
  api("/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      date,
      name: "Test Artist",
      email: "test@example.com",
      requestId: randomUUID(),
      ...body,
    }),
  });
const slot = async (hours: number, start: number) => {
  const r = await (
    await api(`/availability?date=${date}&hours=${hours}`)
  ).json();
  return r.slots.find((s: { start: number }) => s.start === start)?.available;
};

test("bootstrap issues an HttpOnly owner cookie and test-mode config", async () => {
  assert.match(cookie, /^kyyba_owner=[A-Za-z0-9_-]{43}$/);
  const body = await (await api("/bootstrap")).json();
  assert.deepEqual(body, {
    testMode: true,
    currency: "usd",
    rate: 50,
    minHours: 2,
    maxHours: 8,
    bookingHorizonDays: 365,
  });
});

test("cross-site requests and non-Mondays are refused", async () => {
  assert.equal(
    (
      await fetch(`${BASE}/api/monday/bootstrap`, {
        headers: { origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await checkout({ start: 600, hours: 2 }).then((r) => r)).status === 201,
    true,
  ); // sanity: valid works
  const res = await api("/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example",
    },
    body: JSON.stringify({
      date,
      start: 900,
      hours: 2,
      name: "x",
      email: "x@example.com",
      requestId: randomUUID(),
    }),
  });
  assert.equal(res.status, 403);
  const tuesday = new Date(date + "T12:00:00Z");
  tuesday.setUTCDate(tuesday.getUTCDate() + 1);
  assert.equal(
    (
      await api(
        `/availability?date=${tuesday.toISOString().slice(0, 10)}&hours=2`,
      )
    ).status,
    400,
  );
});

test("server prices the session, confirms (mock) and blocks the time", async () => {
  assert.equal(await slot(3, 780), true);
  const res = await checkout({ start: 780, hours: 3, amount: 1 });
  assert.equal(res.status, 400, "client-sent price fields are rejected");
  const ok = await checkout({ start: 780, hours: 3 });
  assert.equal(ok.status, 201);
  const result = await ok.json();
  assert.equal(result.status, "confirmed");
  assert.equal(result.total, 15000);
  const booking = await (await api(`/bookings/${result.bookingId}`)).json();
  assert.equal(booking.status, "confirmed");
  assert.equal(await slot(2, 780), false);
  assert.equal(await slot(2, 660), false, "overlapping start is unavailable");
  assert.equal((await checkout({ start: 840, hours: 2 })).status, 409);
  // Another browser cannot read it.
  const other = await fetch(`${BASE}/api/monday/bookings/${result.bookingId}`);
  assert.equal(other.status, 404);
});

test("Monday sessions block the shared room on /booking, and vice versa", async () => {
  const main = await (
    await fetch(
      `${BASE}/api/booking/availability?room=a-room&date=${date}&hours=4`,
    )
  ).json();
  const at = (start: number) =>
    main.slots.find((s: { start: number }) => s.start === start)?.available;
  assert.equal(at(780), false, "13:00 taken by the Monday session");
  assert.equal(at(1020), true, "17:00 still free");

  // Main-site booking of a-room 18:00–22:00 makes Monday 19:00 unavailable.
  const cfg = await (await fetch(`${BASE}/api/booking/config`)).json();
  assert.ok(cfg.rooms.some((r: { id: string }) => r.id === "a-room"));
  const made = await fetch(`${BASE}/api/booking`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      roomId: "a-room",
      date,
      startMinute: 1080,
      hours: 4,
      name: "Main",
      email: "main@example.com",
      phone: "4045550100", agree: true,
      addons: [],
    }),
  });
  assert.equal(made.status, 201, await made.clone().text());
  assert.equal(await slot(2, 1140), false);
  assert.equal((await checkout({ start: 1140, hours: 2 })).status, 409);
});

test("paid bookings send a confirmation (with calendar invite) and a studio copy", async () => {
  const mails = async (n: number) => {
    for (let i = 0; i < 50; i++) {
      const files = readdirSync(mailDir).filter((f) => f.endsWith(".eml"));
      if (files.length >= n) return files.sort();
      await new Promise((r) => setTimeout(r, 100));
    }
    return readdirSync(mailDir).filter((f) => f.endsWith(".eml")).sort();
  };
  // A paid /booking/ session in another room (mock payment confirms on the status check).
  const cfg = await (await fetch(`${BASE}/api/booking/config`)).json();
  const room = cfg.rooms.find((r: { id: string }) => r.id !== "a-room");
  const made = await fetch(`${BASE}/api/booking`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ roomId: room.id, date, startMinute: room.openMinute, hours: room.minHours, name: "Main Mail", email: "main-mail@example.com", phone: "", agree: true, addons: [] }),
  });
  assert.equal(made.status, 201, await made.clone().text());
  const { bookingId } = await made.json();
  assert.equal((await (await fetch(`${BASE}/api/booking/${bookingId}`)).json()).status, "confirmed");
  // Two confirmed Monday sessions (earlier tests) + this one, each = customer email + studio copy.
  const files = await mails(6);
  assert.equal(files.length, 6, files.join(", "));
  const room1 = readFileSync(join(mailDir, files.find((f) => f.includes("studio-customer"))!), "utf8");
  assert.match(room1, /^To: main-mail@example\.com$/m);
  assert.match(room1, /^Subject: You're booked: /m);
  const monday = readFileSync(join(mailDir, files.find((f) => f.includes("monday-customer"))!), "utf8");
  assert.match(monday, /^To: test@example\.com$/m);
  assert.match(monday, /^Subject: (=\?UTF-8\?Q\?)?Monday[ _]Madness[ _]confirmed/im); // en dash → MIME-encoded
  // .ics attachment (base64 in the raw message)
  const part = monday.split(/\n--/).find((p) => /Content-Type: text\/calendar/i.test(p) && /filename=kyyba-booking\.ics/.test(p));
  assert.ok(part, "calendar attachment present");
  const ics = Buffer.from(part!.split(/\n\n/)[1].replace(/\s+/g, ""), "base64").toString("utf8");
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /DTSTART;TZID=America\/New_York:\d{8}T(10|13)0000/);
  const studio = readFileSync(join(mailDir, files.find((f) => f.includes("studio-studio"))!), "utf8");
  assert.match(studio, /^To: studio@example\.test$/m);
  assert.match(studio, /^Reply-To: main-mail@example\.com$/m);
  // Each confirmation is sent once, even though the queue keeps running.
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await mails(7)).length, 6);
});
