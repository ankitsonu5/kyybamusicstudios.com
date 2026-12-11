// Import from a tiny fake Payload schema: runs automatically at startup (content
// empty + Payload schema present), keeps ids, is idempotent, and the migrated
// user signs in with their Payload password (then re-hashed to scrypt).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import type pg from "pg";
import { TEST_DATABASE_URL, newSchema } from "../monday/pg.mjs";
import { Client, publicGet, startBackend, type Harness } from "./harness.ts";

const P = newSchema();
const PAYLOAD_PW = "Old-Payload-Pass-1";
const LEGACY_PW = "Very-Old-Pass-25k";

/** Payload 3: pbkdf2-sha256, 600k iterations, 32-byte key, hex salt used as a string. */
function payloadHash(pw: string) {
  const salt = randomBytes(32).toString("hex");
  return {
    salt,
    hash:
      "pbkdf2-sha256-v1:" +
      pbkdf2Sync(pw, salt, 600_000, 32, "sha256").toString("hex"),
  };
}
/** Older Payload: 25k iterations, 512-byte key, no prefix. */
function legacyHash(pw: string) {
  const salt = randomBytes(32).toString("hex");
  return {
    salt,
    hash: pbkdf2Sync(pw, salt, 25_000, 512, "sha256").toString("hex"),
  };
}

async function fakePayload(db: pg.Pool) {
  const u1 = payloadHash(PAYLOAD_PW);
  const u2 = legacyHash(LEGACY_PW);
  await db.query(`
    CREATE SCHEMA ${P};
    CREATE TYPE ${P}.enum_posts_status AS ENUM ('draft', 'published');
    CREATE TYPE ${P}.enum_redirects_type AS ENUM ('301', '302');
    CREATE TABLE ${P}.media (id serial PRIMARY KEY, alt varchar NOT NULL, filename varchar, mime_type varchar, filesize numeric,
      width numeric, height numeric, sizes_thumbnail_filename varchar, sizes_thumbnail_width numeric, sizes_thumbnail_height numeric,
      sizes_card_filename varchar, sizes_card_width numeric, sizes_card_height numeric,
      sizes_large_filename varchar, sizes_large_width numeric, sizes_large_height numeric,
      updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO ${P}.media VALUES (7, 'A mic', 'mic.webp', 'image/webp', 1234, 1600, 900, 'mic-400x225.webp', 400, 225, NULL, NULL, NULL, NULL, NULL, NULL);
    CREATE TABLE ${P}.categories (id serial PRIMARY KEY, name varchar NOT NULL, slug varchar NOT NULL, seo_title varchar,
      seo_description varchar, seo_image_id integer, seo_noindex boolean DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO ${P}.categories (id, name, slug, seo_title) VALUES (3, 'Recording', 'recording', 'Recording - Kyyba'), (5, 'Podcasts', 'podcasts', NULL);
    CREATE TABLE ${P}.posts (id serial PRIMARY KEY, title varchar, slug varchar, published_at timestamptz, author varchar,
      read_time numeric, image_id integer, image_url varchar, image_alt varchar, image_meta jsonb, legacy_assets jsonb,
      modified_at timestamptz, read_time_auto numeric, content_html varchar, excerpt_auto varchar, excerpt varchar, content jsonb,
      legacy_html varchar, seo_title varchar, seo_description varchar, seo_keyword varchar, seo_image_id integer,
      seo_noindex boolean DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      _status ${P}.enum_posts_status DEFAULT 'draft');
    INSERT INTO ${P}.posts (id, title, slug, published_at, author, read_time, image_url, image_alt, image_meta, legacy_assets, modified_at,
        excerpt, legacy_html, seo_title, seo_keyword, _status)
      VALUES (11, 'WordPress post', 'wp-post', '2026-01-02T03:04:05Z', 'admin', 4, '/wp-content/uploads/a.webp', 'A',
        '{"width":1024}', '{"styles":["/x.css"],"bodyClass":"single"}', '2026-02-02T00:00:00Z', 'Hand excerpt', '<p>legacy</p>',
        'SEO', 'kw', 'published');
    INSERT INTO ${P}.posts (id, title, slug, published_at, image_id, content_html, _status)
      VALUES (12, 'Rich text post', 'rich-post', '2026-03-01T00:00:00Z', 7, '<p>from lexical</p>', 'draft');
    CREATE TABLE ${P}.posts_rels (id serial PRIMARY KEY, "order" integer, parent_id integer NOT NULL, path varchar NOT NULL, categories_id integer);
    INSERT INTO ${P}.posts_rels ("order", parent_id, path, categories_id) VALUES (1, 11, 'categories', 5), (2, 11, 'categories', 3), (1, 12, 'categories', 3);
    CREATE TABLE ${P}.posts_texts (id serial PRIMARY KEY, "order" integer NOT NULL, parent_id integer NOT NULL, path varchar NOT NULL, text varchar);
    INSERT INTO ${P}.posts_texts ("order", parent_id, path, text) VALUES (2, 11, 'tags', 'beta'), (1, 11, 'tags', 'alpha');
    CREATE TABLE ${P}.posts_faq (_order integer NOT NULL, _parent_id integer NOT NULL, id varchar NOT NULL, question varchar, answer varchar);
    INSERT INTO ${P}.posts_faq VALUES (2, 11, 'f2', 'Q2', 'A2'), (1, 11, 'f1', 'Q1', 'A1');
    CREATE TABLE ${P}.pages (id serial PRIMARY KEY, title varchar NOT NULL, route varchar, seo_title varchar, seo_description varchar,
      seo_image_id integer, seo_noindex boolean DEFAULT false, html varchar NOT NULL, schema varchar, styles jsonb, scripts jsonb,
      body_class varchar, meta jsonb, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO ${P}.pages (id, title, route, html, schema, styles, scripts, body_class, meta, seo_image_id)
      VALUES (20, 'Home', '', '<p>home</p>', '[{"@type":"Organization"}]', '["/a.css"]', '["/a.js"]', 'home', '{"canonical":"https://x/"}', 7),
             (21, 'About', 'about', '<p>about</p>', NULL, NULL, NULL, NULL, NULL, NULL);
    CREATE TABLE ${P}.redirects (id serial PRIMARY KEY, "from" varchar NOT NULL, "to" varchar NOT NULL,
      type ${P}.enum_redirects_type NOT NULL DEFAULT '301', updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO ${P}.redirects (id, "from", "to", type) VALUES (4, '/old/', '/about/', '302');
    CREATE TABLE ${P}.site_layout (id serial PRIMARY KEY, header varchar NOT NULL, footer varchar NOT NULL, updated_at timestamptz, created_at timestamptz);
    INSERT INTO ${P}.site_layout (header, footer, updated_at) VALUES ('<header/>', '<footer/>', now());
    CREATE TABLE ${P}.blog_settings (id serial PRIMARY KEY, meta_title varchar NOT NULL, meta_description varchar NOT NULL,
      posts_per_page numeric NOT NULL DEFAULT 10, cta_heading varchar, updated_at timestamptz, created_at timestamptz);
    INSERT INTO ${P}.blog_settings (meta_title, meta_description, posts_per_page, cta_heading) VALUES ('Blog', 'All posts', 9, 'Come by');
    CREATE TABLE ${P}.users (id serial PRIMARY KEY, name varchar, email varchar NOT NULL, salt varchar, hash varchar,
      login_attempts numeric DEFAULT 0, lock_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO ${P}.users (id, name, email, salt, hash) VALUES (3, 'Ankit', 'Owner@Example.test', '${u1.salt}', '${u1.hash}'),
      (4, 'Old', 'old@example.test', '${u2.salt}', '${u2.hash}');
  `);
}

let h: Harness;
before(async () => {
  h = await startBackend({ payloadSchema: P, beforeStart: fakePayload });
});
after(() => h.stop());

test("startup imports everything with the same ids and shapes", async () => {
  const C = h.schemas.content;
  const counts = (
    await h.db
      .query(`SELECT (SELECT count(*) FROM ${C}.posts) posts, (SELECT count(*) FROM ${C}.pages) pages,
    (SELECT count(*) FROM ${C}.categories) categories, (SELECT count(*) FROM ${C}.media) media,
    (SELECT count(*) FROM ${C}.redirects) redirects, (SELECT count(*) FROM ${C}.users) users, (SELECT count(*) FROM ${C}.settings) settings`)
  ).rows[0];
  assert.deepEqual(counts, {
    posts: 2,
    pages: 2,
    categories: 2,
    media: 1,
    redirects: 1,
    users: 2,
    settings: 2,
  });

  const wp = (await publicGet(h, "/posts/wp-post")).json;
  assert.equal(wp.id, 11);
  assert.equal(wp.html, "<p>legacy</p>");
  assert.deepEqual(wp.tags, ["alpha", "beta"]);
  assert.deepEqual(
    wp.faq.map((f: { id: string }) => f.id),
    ["f1", "f2"],
  );
  assert.deepEqual(
    wp.categories.map((c: { id: number }) => c.id),
    [5, 3],
  );
  assert.equal(wp.readTime, 4);
  assert.equal(wp.excerpt, "Hand excerpt");
  assert.equal(wp.publishedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(wp.modifiedAt, "2026-02-02T00:00:00.000Z");
  assert.deepEqual(wp.legacyAssets, {
    styles: ["/x.css"],
    bodyClass: "single",
  });
  assert.deepEqual(wp.imageMeta, { width: 1024 });
  assert.equal(wp.seo.keyword, "kw");
  assert.equal(wp.author, "admin");
  // Draft stays a draft (not public); its body came from content_html.
  assert.equal((await publicGet(h, "/posts/rich-post")).status, 404);
  const draft = (
    await h.db.query(
      `SELECT status, html, image_id FROM ${C}.posts WHERE id = 12`,
    )
  ).rows[0];
  assert.deepEqual(draft, {
    status: "draft",
    html: "<p>from lexical</p>",
    image_id: 7,
  });

  const home = (await publicGet(h, "/pages?route=")).json;
  assert.equal(home.id, 20);
  assert.deepEqual(
    [home.styles, home.scripts, home.bodyClass],
    [["/a.css"], ["/a.js"], "home"],
  );
  assert.deepEqual(home.meta, { canonical: "https://x/" });
  assert.equal(home.seo.image.filename, "mic.webp");
  assert.deepEqual(home.seo.image.sizes, {
    thumbnail: { filename: "mic-400x225.webp", width: 400, height: 225 },
  });
  assert.deepEqual((await publicGet(h, "/redirects")).json, [
    { from: "/old/", to: "/about/", type: 302 },
  ]);
  assert.deepEqual((await publicGet(h, "/layout")).json, {
    header: "<header/>",
    footer: "<footer/>",
  });
  assert.deepEqual((await publicGet(h, "/blog-settings")).json, {
    metaTitle: "Blog",
    metaDescription: "All posts",
    postsPerPage: 9,
    ctaHeading: "Come by",
  });
  // Booking emails were never saved in Payload → defaults.
  assert.match(
    (await publicGet(h, "/booking-emails")).json.studio.subject,
    /\{reference\}/,
  );
});

test("migrated Payload users sign in with their old password, then move to scrypt", async () => {
  const C = h.schemas.content;
  const c = new Client(h);
  assert.equal(
    (await c.login("owner@example.test", "Wrong-Password-1")).status,
    401,
  );
  const r = await c.login("OWNER@example.test", PAYLOAD_PW);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.role, "admin");
  assert.equal(r.json.user.name, "Ankit");
  const u = (
    await h.db.query(
      `SELECT password_hash, legacy_pbkdf2 FROM ${C}.users WHERE email = 'owner@example.test'`,
    )
  ).rows[0];
  assert.match(u.password_hash, /^scrypt\$65536\$8\$1\$/);
  assert.equal(u.legacy_pbkdf2, null);
  assert.equal(
    (await new Client(h).login("owner@example.test", PAYLOAD_PW)).status,
    200,
    "works again via scrypt",
  );
  assert.equal(
    (await new Client(h).login("old@example.test", LEGACY_PW)).status,
    200,
    "25k-iteration Payload hashes too",
  );
});

test("re-running the import adds nothing and keeps edits; new rows get ids after imported ones", async () => {
  const c = new Client(h);
  await c.login("owner@example.test", PAYLOAD_PW);
  assert.equal(
    (
      await c.patch("/posts/11", {
        title: "Edited after import",
        categoryIds: [3],
      })
    ).status,
    200,
  );
  const run = spawnSync(
    process.execPath,
    [new URL("../../src/scripts/import-payload.ts", import.meta.url).pathname],
    {
      env: {
        PATH: process.env.PATH,
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) => k === "USER" || k.startsWith("PG"),
          ),
        ),
        DATABASE_URL: TEST_DATABASE_URL,
        DATABASE_SCHEMA: h.schemas.main,
        MONDAY_DATABASE_SCHEMA: h.schemas.monday,
        CONTENT_DATABASE_SCHEMA: h.schemas.content,
        PAYLOAD_DATABASE_SCHEMA: P,
      },
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /posts\s+0/);
  assert.match(run.stdout, /users\s+0/);
  const post = (await c.get("/posts/11")).json;
  assert.equal(post.title, "Edited after import");
  assert.deepEqual(post.categoryIds, [3]);
  const created = await c.post("/posts", { title: "Brand new" });
  assert.equal(created.json.id, 13);
  assert.equal(
    (await c.post("/pages", { title: "New", route: "new" })).json.id,
    22,
  );
  assert.equal((await c.post("/categories", { name: "New cat" })).json.id, 6);
  assert.equal(
    (await c.post("/redirects", { from: "/a/", to: "/b/" })).json.id,
    5,
  );
  // The source schema is never modified.
  const src = (await h.db.query(`SELECT title FROM ${P}.posts WHERE id = 11`))
    .rows[0];
  assert.equal(src.title, "WordPress post");
});
