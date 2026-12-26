// Admin auth: login, lockout, CSRF/Origin, roles, password change/reset, users.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Client,
  ORIGIN,
  addUser,
  startBackend,
  type Harness,
} from "./harness.ts";

let h: Harness;
const PW = "Correct-Horse-42";
before(async () => {
  h = await startBackend();
  await addUser(h, "admin@example.test", PW, "admin");
  await addUser(h, "editor@example.test", PW, "editor");
});
after(() => h.stop());

test("login returns user, csrf token and permissions; sets an HttpOnly cookie; /me and logout", async () => {
  const c = new Client(h);
  assert.equal((await c.get("/auth/me")).status, 401);
  const r = await c.login("Admin@Example.test ", PW);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.email, "admin@example.test");
  assert.equal(r.json.user.role, "admin");
  assert.deepEqual(r.json.permissions, [
    "content",
    "bookings",
    "payments",
    "settings",
    "users",
    "audit",
  ]);
  assert.ok(r.json.csrfToken.length >= 20);
  const cookie = r.headers.get("set-cookie")!;
  assert.match(cookie, /^kyyba_admin=[A-Za-z0-9_-]{43};/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  // Only an HMAC of the token is stored.
  const token = c.cookie.split("=")[1]!;
  const { rows } = await h.db.query(
    `SELECT token_hash FROM ${h.schemas.content}.sessions`,
  );
  assert.ok(
    rows.length >= 1 &&
      rows.every(
        (s) => s.token_hash !== token && /^[0-9a-f]{64}$/.test(s.token_hash),
      ),
  );

  const me = await c.get("/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.json.csrfToken, r.json.csrfToken);
  assert.equal((await c.post("/auth/logout")).status, 200);
  assert.equal((await c.get("/auth/me")).status, 401);
});

test("wrong password and unknown email get the same generic answer", async () => {
  const c = new Client(h);
  const a = await c.login("admin@example.test", "Wrong-Password-1");
  const b = await c.login("nobody@example.test", "Wrong-Password-1");
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(a.json.error, "Email or password is incorrect");
  assert.deepEqual(a.json, b.json);
});

test("account locks after 8 failures (answered like a wrong password), even for the right password", async () => {
  await addUser(h, "lockme@example.test", PW);
  const c = new Client(h);
  for (let i = 0; i < 8; i++)
    assert.equal(
      (await c.login("lockme@example.test", "Nope-Nope-1234")).status,
      401,
    );
  const locked = await c.login("lockme@example.test", PW);
  assert.equal(locked.status, 401);
  assert.equal(locked.json.error, "Email or password is incorrect");
  // After the lock expires, the right password works again.
  await h.db.query(
    `UPDATE ${h.schemas.content}.users SET locked_until = now() - interval '1 second' WHERE email = 'lockme@example.test'`,
  );
  assert.equal((await c.login("lockme@example.test", PW)).status, 200);
  const { rows } = await h.db.query(
    `SELECT failed_logins, locked_until FROM ${h.schemas.content}.users WHERE email = 'lockme@example.test'`,
  );
  assert.deepEqual(rows[0], { failed_logins: 0, locked_until: null });
});

test("writes need the CSRF token and an allowed Origin", async () => {
  const c = new Client(h);
  await c.login("admin@example.test", PW);
  const body = { name: "CSRF test" };
  const noToken = await c.req("POST", "/categories", body, {
    "x-csrf-token": "",
  });
  assert.equal(noToken.status, 403);
  assert.match(noToken.json.error, /security token/);
  assert.equal(
    (
      await c.req("POST", "/categories", body, {
        "x-csrf-token": "x".repeat(32),
      })
    ).status,
    403,
  );
  const evil = await c.req("POST", "/categories", body, {
    origin: "https://evil.example",
  });
  assert.equal(evil.status, 403);
  assert.equal(evil.json.error, "Request origin not allowed.");
  // Login itself is exempt from the token but not from the Origin check.
  const evilLogin = await new Client(h).req(
    "POST",
    "/auth/login",
    { email: "admin@example.test", password: PW },
    { origin: "https://evil.example" },
  );
  assert.equal(evilLogin.status, 403);
  const ok = await c.post("/categories", body);
  assert.equal(ok.status, 201);
  // GETs need no token.
  assert.equal(
    (await c.req("GET", "/categories", undefined, { "x-csrf-token": "" }))
      .status,
    200,
  );
});

test("roles: editors manage content + the front desk (bookings); admins everything", async () => {
  const ed = new Client(h);
  const r = await ed.login("editor@example.test", PW);
  assert.deepEqual(r.json.permissions, ["content", "bookings"]);
  for (const p of [
    "/posts",
    "/pages",
    "/categories",
    "/media",
    "/redirects",
    "/settings/site-layout",
    "/settings/blog-settings",
    "/dashboard",
    "/bookings",
    "/form-submissions",
    "/calendar",
    "/customers",
    "/leads",
  ])
    assert.equal((await ed.get(p)).status, 200, p);
  for (const p of [
    "/users",
    "/audit",
    "/settings/booking-reminders",
    "/settings/booking-emails",
  ])
    assert.equal((await ed.get(p)).status, 403, p);
  assert.equal((await ed.put("/settings/booking-emails", {})).status, 403);
  assert.equal(
    (
      await ed.post("/users", {
        email: "x@example.test",
        name: "x",
        role: "admin",
        password: PW,
      })
    ).status,
    403,
  );
  const dash = await ed.get("/dashboard");
  assert.deepEqual(dash.json.upcomingBookings, []);

  const ad = new Client(h);
  await ad.login("admin@example.test", PW);
  for (const p of [
    "/users",
    "/bookings",
    "/form-submissions",
    "/audit",
    "/settings/booking-emails",
  ])
    assert.equal((await ad.get(p)).status, 200, p);
  // Unauthenticated: 401 everywhere.
  assert.equal((await new Client(h).get("/posts")).status, 401);
});

test("users: create with password policy, no self-demotion, last admin kept, deactivation ends sessions", async () => {
  const ad = new Client(h);
  await ad.login("admin@example.test", PW);
  const weak = await ad.post("/users", {
    email: "new@example.test",
    name: "New",
    role: "editor",
    password: "short",
  });
  assert.equal(weak.status, 400);
  assert.ok(weak.json.fields.password);
  const noDigit = await ad.post("/users", {
    email: "new@example.test",
    name: "New",
    role: "editor",
    password: "NoDigitsHereAtAll",
  });
  assert.equal(noDigit.status, 400);
  const created = await ad.post("/users", {
    email: "New@Example.test",
    name: "New",
    role: "editor",
    password: "Good-Password-99",
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.email, "new@example.test");
  const dup = await ad.post("/users", {
    email: "new@example.test",
    name: "New",
    role: "editor",
    password: "Good-Password-99",
  });
  assert.equal(dup.status, 400);
  assert.ok(dup.json.fields.email);

  const meId = (await ad.get("/auth/me")).json.user.id;
  assert.equal(
    (await ad.patch(`/users/${meId}`, { role: "editor" })).status,
    400,
  );
  assert.equal(
    (await ad.patch(`/users/${meId}`, { active: false })).status,
    400,
  );

  const u = new Client(h);
  assert.equal(
    (await u.login("new@example.test", "Good-Password-99")).status,
    200,
  );
  assert.equal(
    (await ad.patch(`/users/${created.json.id}`, { active: false })).status,
    200,
  );
  assert.equal((await u.get("/auth/me")).status, 401);
  assert.equal(
    (await u.login("new@example.test", "Good-Password-99")).status,
    401,
  );

  // Another admin can be demoted by an admin (never themselves); that ends their sessions.
  const second = await ad.post("/users", {
    email: "admin2@example.test",
    name: "Admin 2",
    role: "admin",
    password: "Good-Password-99",
  });
  const a2 = new Client(h);
  await a2.login("admin2@example.test", "Good-Password-99");
  assert.equal(
    (await a2.patch(`/users/${second.json.id}`, { role: "editor" })).status,
    400,
  ); // self
  // Demote all admins except "admin@" via direct DB so admin@ is the last one (lockme@ is admin too).
  await h.db.query(
    `UPDATE ${h.schemas.content}.users SET role = 'editor' WHERE email NOT IN ('admin@example.test', 'admin2@example.test')`,
  );
  assert.equal(
    (await ad.patch(`/users/${second.json.id}`, { role: "editor" })).status,
    200,
  );
  assert.equal(
    (await a2.get("/auth/me")).status,
    401,
    "role change ends sessions",
  );

  const list = await ad.get("/users");
  assert.ok(Array.isArray(list.json));
  assert.ok(
    list.json.every(
      (x: Record<string, unknown>) =>
        !("password_hash" in x) && !("passwordHash" in x),
    ),
  );

  assert.equal(
    (await ad.post(`/users/${created.json.id}/sign-out`)).status,
    200,
  );
  const audit = await ad.get("/audit?pageSize=50");
  const actions = audit.json.items.map((a: { action: string }) => a.action);
  for (const a of ["user.create", "user.update", "user.sign-out", "login"])
    assert.ok(actions.includes(a), a);
});

test("change password ends other sessions; forgot/reset password via emailed link", async () => {
  await addUser(h, "pw@example.test", PW, "editor");
  const a = new Client(h);
  const b = new Client(h);
  await a.login("pw@example.test", PW);
  await b.login("pw@example.test", PW);
  const wrong = await a.post("/auth/change-password", {
    currentPassword: "Wrong-Password-1",
    newPassword: "New-Password-123",
  });
  assert.equal(wrong.status, 400);
  assert.ok(wrong.json.fields.currentPassword);
  assert.equal(
    (
      await a.post("/auth/change-password", {
        currentPassword: PW,
        newPassword: "weak",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await a.post("/auth/change-password", {
        currentPassword: PW,
        newPassword: "New-Password-123",
      })
    ).status,
    200,
  );
  assert.equal((await a.get("/auth/me")).status, 200, "this session stays");
  assert.equal((await b.get("/auth/me")).status, 401, "other sessions end");

  const anon = new Client(h);
  assert.deepEqual(
    (await anon.post("/auth/forgot-password", { email: "nobody@example.test" }))
      .json,
    { ok: true },
  );
  assert.deepEqual(
    (await anon.post("/auth/forgot-password", { email: "pw@example.test" }))
      .json,
    { ok: true },
  );
  let token = "";
  for (let i = 0; i < 40 && !token; i++) {
    const eml = readdirSync(h.mailDir).find((f) => f.endsWith("-admin.eml"));
    if (eml) {
      const raw = readFileSync(join(h.mailDir, eml), "utf8")
        .replace(/=\r?\n/g, "")
        .replace(/=3D/g, "=");
      token = /reset-password\/\?token=([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? "";
      assert.ok(raw.includes(`${ORIGIN}/admin/reset-password/?token=`));
    }
    if (!token) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(token, "reset email written");
  assert.equal(
    (await anon.post("/auth/reset-password", { token, newPassword: "short" }))
      .status,
    400,
  );
  assert.equal(
    (
      await anon.post("/auth/reset-password", {
        token,
        newPassword: "Reset-Password-77",
      })
    ).status,
    200,
  );
  assert.equal(
    (await a.get("/auth/me")).status,
    401,
    "reset ends all sessions",
  );
  assert.equal(
    (
      await anon.post("/auth/reset-password", {
        token,
        newPassword: "Reset-Password-78",
      })
    ).status,
    400,
    "single use",
  );
  assert.equal(
    (await new Client(h).login("pw@example.test", "Reset-Password-77")).status,
    200,
  );
});

test("sessions expire after 2 h idle", async () => {
  const c = new Client(h);
  await c.login("editor@example.test", PW);
  await h.db.query(
    `UPDATE ${h.schemas.content}.sessions SET last_seen_at = now() - interval '3 hours'`,
  );
  assert.equal((await c.get("/auth/me")).status, 401);
});

test("the old token-based admin API still answers Bearer requests", async () => {
  const res = await fetch(`${h.base}/api/admin/bookings`, {
    headers: { authorization: "Bearer not-the-token" },
  });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Unauthorized" });
});
