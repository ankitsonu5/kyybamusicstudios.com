// One-time copy of the Payload CMS data (schema "cms") into schema "content".
// Keeps ids, never modifies the source, and is idempotent: rows that already
// exist (same id / email / key) are skipped, so a re-run only adds what's missing.
import type { PoolClient } from "pg";
import { config } from "../config.ts";
import { pool, tx } from "../db.ts";
import { C } from "./schema.ts";

const P = config.payloadSchema;
if (!/^[a-z_][a-z0-9_]*$/.test(P))
  throw new Error(
    "PAYLOAD_DATABASE_SCHEMA must be a plain lowercase identifier",
  );

export type ImportResult = Record<string, number>;

async function tableExists(
  c: Pick<PoolClient, "query">,
  table: string,
): Promise<boolean> {
  const { rows } = await c.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [
    `${P}.${table}`,
  ]);
  return rows[0].ok === true;
}

export async function payloadSchemaExists(): Promise<boolean> {
  return tableExists(pool, "posts");
}

/** True when content has no posts yet but a Payload schema with posts exists. */
export async function shouldAutoImport(): Promise<boolean> {
  const empty = (
    await pool.query(`SELECT NOT EXISTS (SELECT 1 FROM ${C}.posts) AS empty`)
  ).rows[0].empty;
  return empty && (await payloadSchemaExists());
}

export async function importPayload(): Promise<ImportResult> {
  return tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${C}:import-payload`,
    ]);
    if (!(await tableExists(c, "posts")))
      throw new Error(`Schema "${P}" has no Payload tables to import`);
    const out: ImportResult = {};
    const count = (k: string, r: { rowCount: number | null }) =>
      (out[k] = r.rowCount ?? 0);

    if (await tableExists(c, "media")) {
      const size = (
        n: string,
      ) => `CASE WHEN sizes_${n}_filename IS NOT NULL THEN jsonb_build_object('${n}',
        jsonb_build_object('filename', sizes_${n}_filename, 'width', sizes_${n}_width::int, 'height', sizes_${n}_height::int)) ELSE '{}'::jsonb END`;
      count(
        "media",
        await c.query(`
        INSERT INTO ${C}.media (id, filename, alt, mime, filesize, width, height, sizes, created_at, updated_at)
        SELECT id, filename, COALESCE(alt, ''), COALESCE(mime_type, 'image/webp'), COALESCE(filesize, 0)::int,
          width::int, height::int, ${size("thumbnail")} || ${size("card")} || ${size("large")}, created_at, updated_at
        FROM ${P}.media WHERE filename IS NOT NULL
        ON CONFLICT DO NOTHING`),
      );
    }

    if (await tableExists(c, "categories"))
      count(
        "categories",
        await c.query(`
        INSERT INTO ${C}.categories (id, name, slug, seo_title, seo_description, seo_image_id, seo_noindex, created_at, updated_at)
        SELECT id, name, slug, seo_title, seo_description,
          (SELECT m.id FROM ${C}.media m WHERE m.id = s.seo_image_id), COALESCE(seo_noindex, false), created_at, updated_at
        FROM ${P}.categories s ON CONFLICT DO NOTHING`),
      );

    const hasFaq = await tableExists(c, "posts_faq");
    const hasTexts = await tableExists(c, "posts_texts");
    const posts = await c.query(`
      INSERT INTO ${C}.posts (id, title, slug, status, published_at, modified_at, author, tags, read_time, excerpt,
        image_id, image_url, image_alt, image_meta, legacy_assets, html, faq,
        seo_title, seo_description, seo_keyword, seo_image_id, seo_noindex, created_at, updated_at)
      SELECT p.id, COALESCE(p.title, 'Untitled'), COALESCE(NULLIF(p.slug, ''), 'post-' || p.id),
        CASE WHEN p._status::text = 'published' THEN 'published' ELSE 'draft' END,
        COALESCE(p.published_at, p.created_at), COALESCE(p.modified_at, p.updated_at),
        COALESCE(NULLIF(p.author, ''), 'Kyyba Music Studios'),
        ${hasTexts ? `COALESCE((SELECT array_agg(t.text ORDER BY t."order") FROM ${P}.posts_texts t WHERE t.parent_id = p.id AND t.path = 'tags' AND t.text IS NOT NULL), '{}')` : `'{}'`},
        round(p.read_time)::int, NULLIF(p.excerpt, ''),
        (SELECT m.id FROM ${C}.media m WHERE m.id = p.image_id), p.image_url, p.image_alt, p.image_meta, p.legacy_assets,
        COALESCE(p.legacy_html, p.content_html, ''),
        ${hasFaq ? `COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'question', f.question, 'answer', f.answer) ORDER BY f._order) FROM ${P}.posts_faq f WHERE f._parent_id = p.id), '[]')` : `'[]'`},
        p.seo_title, p.seo_description, p.seo_keyword, (SELECT m.id FROM ${C}.media m WHERE m.id = p.seo_image_id),
        COALESCE(p.seo_noindex, false), p.created_at, p.updated_at
      FROM ${P}.posts p ON CONFLICT DO NOTHING RETURNING id`);
    count("posts", posts);
    const newPostIds = posts.rows.map((r) => r.id as number);
    if (newPostIds.length && (await tableExists(c, "posts_rels")))
      count(
        "postCategories",
        await c.query(
          `INSERT INTO ${C}.post_categories (post_id, category_id, position)
           SELECT r.parent_id, r.categories_id, (row_number() OVER (PARTITION BY r.parent_id ORDER BY r."order", r.id)) - 1
           FROM ${P}.posts_rels r JOIN ${C}.categories cat ON cat.id = r.categories_id
           WHERE r.path = 'categories' AND r.parent_id = ANY($1::int[]) ON CONFLICT DO NOTHING`,
          [newPostIds],
        ),
      );

    if (await tableExists(c, "pages"))
      count(
        "pages",
        await c.query(`
        INSERT INTO ${C}.pages (id, title, route, html, schema, styles, scripts, body_class, meta,
          seo_title, seo_description, seo_image_id, seo_noindex, created_at, updated_at)
        SELECT id, title, COALESCE(route, ''), html, NULLIF(schema, ''), COALESCE(styles, '[]'), COALESCE(scripts, '[]'),
          COALESCE(body_class, ''), meta, seo_title, seo_description, (SELECT m.id FROM ${C}.media m WHERE m.id = s.seo_image_id),
          COALESCE(seo_noindex, false), created_at, updated_at
        FROM ${P}.pages s ON CONFLICT DO NOTHING`),
      );

    if (await tableExists(c, "redirects"))
      count(
        "redirects",
        await c.query(`
        INSERT INTO ${C}.redirects (id, from_path, to_path, type, created_at, updated_at)
        SELECT id, "from", "to", type::text::int, created_at, updated_at FROM ${P}.redirects ON CONFLICT DO NOTHING`),
      );

    out.settings = 0;
    const setting = async (table: string, key: string, json: string) => {
      if (!(await tableExists(c, table))) return;
      const r =
        await c.query(`INSERT INTO ${C}.settings (key, value, updated_at)
        SELECT '${key}', ${json}, COALESCE(updated_at, now()) FROM ${P}.${table} ORDER BY id LIMIT 1 ON CONFLICT DO NOTHING`);
      out.settings! += r.rowCount ?? 0;
    };
    await setting(
      "site_layout",
      "site-layout",
      `jsonb_build_object('header', header, 'footer', footer)`,
    );
    await setting(
      "blog_settings",
      "blog-settings",
      `jsonb_build_object('metaTitle', meta_title, 'metaDescription', meta_description, 'postsPerPage', posts_per_page::int,
        'ctaHeading', COALESCE(cta_heading, ''))`,
    );
    // Booking email wording only counts as saved once it was saved in Payload.
    await setting(
      "booking_emails",
      "booking-emails",
      `jsonb_build_object(
        'studio', jsonb_build_object('subject', studio_subject, 'heading', studio_heading, 'intro', studio_intro,
          'beforeYouCome', COALESCE(studio_before_you_come, ''), 'signOff', studio_sign_off),
        'monday', jsonb_build_object('subject', monday_subject, 'heading', monday_heading, 'intro', monday_intro,
          'beforeYouCome', COALESCE(monday_before_you_come, ''), 'signOff', monday_sign_off))`,
    );

    if (await tableExists(c, "users"))
      count(
        "users",
        await c.query(`
        INSERT INTO ${C}.users (email, name, role, legacy_pbkdf2, created_at, updated_at)
        SELECT lower(email), COALESCE(name, ''), 'admin',
          CASE WHEN salt IS NOT NULL AND hash IS NOT NULL THEN jsonb_build_object('salt', salt, 'hash', hash) END,
          created_at, updated_at
        FROM ${P}.users ON CONFLICT DO NOTHING`),
      );

    // New rows get ids after the imported ones.
    for (const t of ["media", "categories", "posts", "pages", "redirects"])
      await c.query(
        `SELECT setval(pg_get_serial_sequence('${C}.${t}', 'id'), GREATEST((SELECT max(id) FROM ${C}.${t}), 1), (SELECT max(id) FROM ${C}.${t}) IS NOT NULL)`,
      );
    return out;
  });
}
