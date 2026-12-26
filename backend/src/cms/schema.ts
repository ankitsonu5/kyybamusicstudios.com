// Schema "content": everything the CMS stores (see docs/ADMIN_API.md).
// Idempotent; runs at every startup before requests are accepted.
import { config } from "../config.ts";
import { tx } from "../db.ts";
import { splitHtml } from "./sections/split.ts";

export const C = config.contentSchema;
if (!/^[a-z_][a-z0-9_]*$/.test(C))
  throw new Error(
    "CONTENT_DATABASE_SCHEMA must be a plain lowercase identifier",
  );

export async function migrateContent(): Promise<void> {
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${C}:migrate`,
    ]);
    await c.query(`
CREATE SCHEMA IF NOT EXISTS ${C};

CREATE TABLE IF NOT EXISTS ${C}.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('admin','editor')),
  password_hash text,
  legacy_pbkdf2 jsonb,
  active boolean NOT NULL DEFAULT true,
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES ${C}.users(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON ${C}.sessions(user_id);

CREATE TABLE IF NOT EXISTS ${C}.password_resets (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES ${C}.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.media (
  id serial PRIMARY KEY,
  filename text NOT NULL UNIQUE,
  alt text NOT NULL DEFAULT '',
  mime text NOT NULL,
  filesize integer NOT NULL DEFAULT 0,
  width integer,
  height integer,
  sizes jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.categories (
  id serial PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  seo_title text,
  seo_description text,
  seo_image_id integer REFERENCES ${C}.media(id) ON DELETE SET NULL,
  seo_noindex boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.posts (
  id serial PRIMARY KEY,
  title text NOT NULL,
  slug text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at timestamptz NOT NULL DEFAULT now(),
  modified_at timestamptz NOT NULL DEFAULT now(),
  author text NOT NULL DEFAULT 'Kyyba Music Studios',
  tags text[] NOT NULL DEFAULT '{}',
  read_time integer,
  excerpt text,
  image_id integer REFERENCES ${C}.media(id) ON DELETE SET NULL,
  image_url text,
  image_alt text,
  image_meta jsonb,
  legacy_assets jsonb,
  html text NOT NULL DEFAULT '',
  faq jsonb NOT NULL DEFAULT '[]',
  seo_title text,
  seo_description text,
  seo_keyword text,
  seo_image_id integer REFERENCES ${C}.media(id) ON DELETE SET NULL,
  seo_noindex boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posts_status_published ON ${C}.posts(status, published_at DESC);

CREATE TABLE IF NOT EXISTS ${C}.post_categories (
  post_id integer NOT NULL REFERENCES ${C}.posts(id) ON DELETE CASCADE,
  category_id integer NOT NULL REFERENCES ${C}.categories(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, category_id)
);
CREATE INDEX IF NOT EXISTS post_categories_category ON ${C}.post_categories(category_id);

CREATE TABLE IF NOT EXISTS ${C}.pages (
  id serial PRIMARY KEY,
  title text NOT NULL,
  route text NOT NULL UNIQUE,
  html text NOT NULL DEFAULT '',
  schema text,
  styles jsonb NOT NULL DEFAULT '[]',
  scripts jsonb NOT NULL DEFAULT '[]',
  body_class text NOT NULL DEFAULT '',
  meta jsonb,
  seo_title text,
  seo_description text,
  seo_image_id integer REFERENCES ${C}.media(id) ON DELETE SET NULL,
  seo_noindex boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.redirects (
  id serial PRIMARY KEY,
  from_path text NOT NULL UNIQUE,
  to_path text NOT NULL,
  type integer NOT NULL DEFAULT 301 CHECK (type IN (301, 302)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${C}.settings (
  key text PRIMARY KEY CHECK (key IN ('site-layout','blog-settings','booking-emails')),
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES ${C}.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS ${C}.revisions (
  id bigserial PRIMARY KEY,
  entity text NOT NULL,
  entity_id text NOT NULL,
  data jsonb NOT NULL,
  user_id uuid REFERENCES ${C}.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS revisions_entity ON ${C}.revisions(entity, entity_id, id DESC);

CREATE TABLE IF NOT EXISTS ${C}.audit_log (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES ${C}.users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity text NOT NULL DEFAULT '',
  entity_id text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_created ON ${C}.audit_log(created_at DESC);`);
    // Page builder (docs/PAGE_SECTIONS.md): pages are lists of sections.
    await c.query(`ALTER TABLE ${C}.pages ADD COLUMN IF NOT EXISTS sections jsonb;
      ALTER TABLE ${C}.pages ADD COLUMN IF NOT EXISTS shell jsonb;`);
    // Pages that have no sections yet (migrated or imported HTML) are split
    // into "html" sections; the rendered page stays byte-for-byte the same.
    const { rows } = await c.query(
      `SELECT id, html FROM ${C}.pages WHERE sections IS NULL`,
    );
    for (const r of rows) {
      const { shell, sections } = splitHtml(r.html);
      await c.query(
        `UPDATE ${C}.pages SET sections = $1, shell = $2 WHERE id = $3`,
        [JSON.stringify(sections), JSON.stringify(shell), r.id],
      );
    }
  });
}

/**
 * Monday Madness bookings can be cancelled from the admin. The ledger's status
 * check (store.mjs, kept as-is) predates that, so widen it here (idempotent).
 */
export async function allowMondayCancel(): Promise<void> {
  const M = config.mondaySchema;
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${M}:migrate`,
    ]);
    const { rows } = await c.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = $1::regclass AND conname = 'bookings_status_check'`,
      [`${M}.bookings`],
    );
    if (rows[0] && String(rows[0].def).includes("cancelled")) return;
    await c.query(`ALTER TABLE ${M}.bookings DROP CONSTRAINT IF EXISTS bookings_status_check;
      ALTER TABLE ${M}.bookings ADD CONSTRAINT bookings_status_check
        CHECK (status IN ('creating','pending','confirmed','expired','payment_review','cancelled'))`);
  });
}

/** Settings keys added after the first release (booking reminders). Idempotent. */
export async function allowBookingSettings(): Promise<void> {
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${C}:migrate`]);
    const { rows } = await c.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = $1::regclass AND conname = 'settings_key_check'`,
      [`${C}.settings`],
    );
    if (rows[0] && String(rows[0].def).includes("booking-reminders")) return;
    await c.query(`ALTER TABLE ${C}.settings DROP CONSTRAINT IF EXISTS settings_key_check;
      ALTER TABLE ${C}.settings ADD CONSTRAINT settings_key_check
        CHECK (key IN ('site-layout','blog-settings','booking-emails','booking-reminders'))`);
  });
}
