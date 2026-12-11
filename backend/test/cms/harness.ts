// Test harness for the CMS: a real backend process on its own schemas, upload
// dir and mail dir, plus a stand-in website that records revalidate calls.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { TEST_DATABASE_URL, newSchema, dropSchema } from "../monday/pg.mjs";
import { hashPassword } from "../../src/cms/password.ts";

export const ORIGIN = "http://localhost:3000";
export const REVALIDATE_SECRET = "test-revalidate-secret";

export type Harness = {
  base: string;
  schemas: { main: string; monday: string; content: string; payload: string };
  uploadDir: string;
  mailDir: string;
  db: pg.Pool;
  revalidations: () => number;
  waitForRevalidations: (n: number) => Promise<void>;
  stop: () => Promise<void>;
};

export async function startBackend(
  opts: {
    payloadSchema?: string;
    beforeStart?: (db: pg.Pool) => Promise<void>;
    env?: Record<string, string>;
  } = {},
): Promise<Harness> {
  const schemas = {
    main: newSchema(),
    monday: newSchema(),
    content: newSchema(),
    payload: opts.payloadSchema ?? newSchema(),
  };
  const uploadDir = mkdtempSync(join(tmpdir(), "kyyba-uploads-"));
  const mailDir = mkdtempSync(join(tmpdir(), "kyyba-mail-"));
  const db = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 3 });
  if (opts.beforeStart) await opts.beforeStart(db);

  // Stand-in for the website's /cms-revalidate/ route.
  let calls = 0;
  const site: Server = createServer((req, res) => {
    if (
      req.method === "POST" &&
      req.url === "/cms-revalidate/" &&
      req.headers["x-revalidate-secret"] === REVALIDATE_SECRET
    )
      calls++;
    res.end("{}");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
  const sitePort = (site.address() as { port: number }).port;

  const port = 5000 + Math.floor(Math.random() * 900);
  const server: ChildProcess = spawn(
    process.execPath,
    [new URL("../../src/server.ts", import.meta.url).pathname],
    {
      env: {
        PATH: process.env.PATH,
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) => k === "USER" || k.startsWith("PG"),
          ),
        ),
        PORT: String(port),
        FRONTEND_URL: ORIGIN,
        REVALIDATE_URL: `http://127.0.0.1:${sitePort}/cms-revalidate/`,
        PAYMENTS_MODE: "mock",
        DATABASE_URL: TEST_DATABASE_URL,
        DATABASE_SCHEMA: schemas.main,
        MONDAY_DATABASE_SCHEMA: schemas.monday,
        CONTENT_DATABASE_SCHEMA: schemas.content,
        PAYLOAD_DATABASE_SCHEMA: schemas.payload,
        MONDAY_ROOM_ID: "a-room",
        MEDIA_UPLOAD_DIR: uploadDir,
        MAIL_PREVIEW_DIR: mailDir,
        REVALIDATE_SECRET,
        LOGIN_RATE_LIMIT: "1000",
        ...(opts.env ?? {}),
      },
      stdio: [
        "ignore",
        "ignore",
        process.env.TEST_SERVER_LOGS ? "inherit" : "ignore",
      ],
    },
  );
  const base = `http://localhost:${port}`;
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    try {
      up = (await fetch(`${base}/api/health`)).ok;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!up) throw new Error("backend did not start");

  return {
    base,
    schemas,
    uploadDir,
    mailDir,
    db,
    revalidations: () => calls,
    waitForRevalidations: async (n) => {
      for (let i = 0; i < 50 && calls < n; i++)
        await new Promise((r) => setTimeout(r, 50));
    },
    stop: async () => {
      server.kill();
      await new Promise((r) => server.once("exit", r));
      await new Promise((r) => site.close(() => r(undefined)));
      await db.end();
      for (const s of Object.values(schemas)) await dropSchema(s);
      rmSync(uploadDir, { recursive: true, force: true });
      rmSync(mailDir, { recursive: true, force: true });
    },
  };
}

/** Insert a user straight into the content schema. */
export async function addUser(
  h: Harness,
  email: string,
  password: string,
  role: "admin" | "editor" = "admin",
) {
  const { rows } = await h.db.query(
    `INSERT INTO ${h.schemas.content}.users (email, name, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING id`,
    [email, email.split("@")[0], role, await hashPassword(password)],
  );
  return rows[0].id as string;
}

/** A signed-in admin-API client (cookie + CSRF token handled). */
export class Client {
  cookie = "";
  csrf = "";
  h: Harness;
  constructor(h: Harness) {
    this.h = h;
  }
  async req(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const isForm = body instanceof FormData;
    const res = await fetch(`${this.h.base}/api/admin${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf && method !== "GET" ? { "x-csrf-token": this.csrf } : {}),
        ...(body !== undefined && !isForm
          ? { "content-type": "application/json" }
          : {}),
        ...headers,
      },
      body:
        body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie?.startsWith("kyyba_admin="))
      this.cookie = setCookie.split(";")[0]!;
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, headers: res.headers };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: unknown) => this.req("POST", p, b ?? {});
  patch = (p: string, b: unknown) => this.req("PATCH", p, b);
  put = (p: string, b: unknown) => this.req("PUT", p, b);
  del = (p: string) => this.req("DELETE", p);
  async login(email: string, password: string) {
    const r = await this.post("/auth/login", { email, password });
    if (r.status === 200) this.csrf = r.json.csrfToken;
    return r;
  }
}

export const publicGet = async (h: Harness, path: string) => {
  const res = await fetch(`${h.base}/api/content${path}`);
  return { status: res.status, json: (await res.json()) as any };
};
