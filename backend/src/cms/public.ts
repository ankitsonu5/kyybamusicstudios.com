// /api/content — read-only content for the website's server (frontend/lib/cms.ts).
// No auth; only published posts. The website caches these responses itself.
import { Router } from "express";
import { pool } from "../db.ts";
import { wording } from "../lib/mailer.ts";
import { C } from "./schema.ts";
import { cmsErrorHandler, notFound } from "./http.ts";
import {
  autoExcerpt,
  autoReadTime,
  BLOG_SETTINGS_DEFAULT,
  getSetting,
  loadPost,
  publicPage,
  publicPost,
} from "./content.ts";
import { mediaById, publicMedia } from "./media.ts";

export const publicContent = Router();
publicContent.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  next();
});

publicContent.get("/pages", async (req, res) => {
  const route = req.query.route;
  if (typeof route === "string") {
    if (!/^[a-z0-9_/-]*$/.test(route)) throw notFound("Page");
    const r = (
      await pool.query(`SELECT * FROM ${C}.pages WHERE route = $1`, [route])
    ).rows[0];
    if (!r) throw notFound("Page");
    return void res.json(await publicPage(r));
  }
  const { rows } = await pool.query(
    `SELECT route, seo_noindex, updated_at FROM ${C}.pages ORDER BY route`,
  );
  res.json(
    rows.map((r) => ({
      route: r.route,
      noindex: r.seo_noindex,
      updatedAt: r.updated_at,
    })),
  );
});

publicContent.get("/layout", async (_req, res) => {
  const s = await getSetting("site-layout", { header: "", footer: "" });
  res.json({ header: s.header, footer: s.footer });
});

publicContent.get("/blog-settings", async (_req, res) => {
  const s = await getSetting("blog-settings", BLOG_SETTINGS_DEFAULT);
  res.json({
    metaTitle: s.metaTitle,
    metaDescription: s.metaDescription,
    postsPerPage: s.postsPerPage,
    ctaHeading: s.ctaHeading,
  });
});

publicContent.get("/booking-emails", async (_req, res) => {
  res.json(await wording());
});

publicContent.get("/categories", async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM ${C}.categories ORDER BY name`,
  );
  const media = await mediaById(rows.map((r) => r.seo_image_id));
  res.json(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      seo: {
        title: r.seo_title,
        description: r.seo_description,
        image: publicMedia(media.get(r.seo_image_id)),
        noindex: r.seo_noindex,
      },
    })),
  );
});

/** Published post cards, newest first. */
publicContent.get("/posts", async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id, p.slug, p.title, p.published_at, p.modified_at, p.updated_at, p.read_time, p.excerpt,
       p.image_id, p.image_url, p.image_alt, p.image_meta,
       CASE WHEN p.read_time IS NULL OR p.excerpt IS NULL OR p.excerpt = '' THEN p.html END AS html,
       COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'slug', c.slug) ORDER BY pc.position)
         FROM ${C}.post_categories pc JOIN ${C}.categories c ON c.id = pc.category_id WHERE pc.post_id = p.id), '[]') AS categories
     FROM ${C}.posts p WHERE p.status = 'published' ORDER BY p.published_at DESC, p.id DESC`,
  );
  const media = await mediaById(rows.map((r) => r.image_id));
  res.json(
    rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      publishedAt: r.published_at,
      modifiedAt: r.modified_at,
      updatedAt: r.updated_at,
      categories: r.categories,
      readTime: r.read_time ?? autoReadTime(r.html ?? ""),
      excerpt: r.excerpt || autoExcerpt(r.html ?? ""),
      image: publicMedia(media.get(r.image_id)),
      imageUrl: r.image_url,
      imageAlt: r.image_alt,
      imageMeta: r.image_meta,
    })),
  );
});

publicContent.get("/posts/:slug", async (req, res) => {
  const slug = String(req.params.slug);
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) throw notFound("Post");
  const id = (
    await pool.query(
      `SELECT id FROM ${C}.posts WHERE slug = $1 AND status = 'published'`,
      [slug],
    )
  ).rows[0]?.id;
  const r = id ? await loadPost(id) : undefined;
  if (!r) throw notFound("Post");
  res.json(await publicPost(r));
});

publicContent.get("/redirects", async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT from_path, to_path, type FROM ${C}.redirects ORDER BY from_path`,
  );
  res.json(
    rows.map((r) => ({ from: r.from_path, to: r.to_path, type: r.type })),
  );
});

publicContent.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});
publicContent.use(cmsErrorHandler);
