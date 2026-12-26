// Posts, pages, categories and redirects: validation, writes and the JSON
// shapes of docs/ADMIN_API.md. Used by the admin routes and the public API.
import { z } from "zod";
import { pool, type Queryable } from "../db.ts";
import { C } from "./schema.ts";
import { HttpError, slugify } from "./http.ts";
import { adminMedia, mediaById, mediaExists, publicMedia } from "./media.ts";
import {
  renderSections,
  sectionImageIds,
  sectionsSchema,
  type Section,
} from "./sections/index.ts";
import { splitHtml, type Shell } from "./sections/split.ts";

type Row = Record<string, any>;
const FIELDS_MSG = "Please correct the highlighted fields.";
const invalid = (fields: Record<string, string>) =>
  new HttpError(400, FIELDS_MSG, fields);

// ── text helpers ────────────────────────────────────────────────────────────
const WPM = 225;
function words(html: string): string[] {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .split(/\s+/)
    .filter(Boolean);
}
export const autoReadTime = (html: string) =>
  Math.max(1, Math.ceil(words(html).length / WPM));
export function autoExcerpt(html: string): string {
  const w = words(html);
  return w.slice(0, 55).join(" ") + (w.length > 55 ? " […]" : "");
}

// ── redirects ───────────────────────────────────────────────────────────────
export const SITE_HOSTS = ["kyybamusicstudios.com"];

/** Leading "/", trailing "/" unless it has a file extension; own-domain URLs → path. */
export function normalisePath(v: string): string {
  let s = v.trim();
  if (/^https?:\/\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return s;
    }
    if (!SITE_HOSTS.includes(u.hostname.replace(/^www\./, ""))) return s; // external target
    s = u.pathname + u.search;
  }
  if (!s.startsWith("/")) s = "/" + s;
  const [p, qs] = s.split(/(?=\?)/);
  let pathname = p!.replace(/\/{2,}/g, "/");
  if (!/\.[a-z0-9]+$/i.test(pathname) && !pathname.endsWith("/"))
    pathname += "/";
  return pathname + (qs ?? "");
}

/** A post moved from oldPath to newPath: 301 there, re-point chains, unshadow the new URL. */
export async function movedRedirect(
  c: Queryable,
  oldPath: string,
  newPath: string,
) {
  await c.query(`DELETE FROM ${C}.redirects WHERE from_path = $1`, [newPath]);
  await c.query(
    `UPDATE ${C}.redirects SET to_path = $2, updated_at = now() WHERE to_path = $1`,
    [oldPath, newPath],
  );
  await c.query(
    `INSERT INTO ${C}.redirects (from_path, to_path, type) VALUES ($1, $2, 301)
     ON CONFLICT (from_path) DO UPDATE SET to_path = EXCLUDED.to_path, updated_at = now()`,
    [oldPath, newPath],
  );
  await c.query(`DELETE FROM ${C}.redirects WHERE from_path = to_path`);
}

export const toRedirect = (r: Row) => ({
  id: r.id,
  from: r.from_path,
  to: r.to_path,
  type: r.type,
  updatedAt: r.updated_at,
});

// ── posts ───────────────────────────────────────────────────────────────────
const optText = (max: number) =>
  z
    .string()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v && v.trim() ? v : null));
const mediaId = z
  .number()
  .int()
  .positive()
  .nullish()
  .transform((v) => v ?? null);
const dateString = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date.")
  .transform((v) => new Date(v).toISOString());

const postSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(300),
  slug: z.string().trim().max(120).nullish(),
  status: z.enum(["draft", "published"]).default("draft"),
  publishedAt: dateString.nullish(),
  author: z.string().trim().max(200).nullish(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  readTime: z
    .number()
    .int()
    .min(1)
    .max(600)
    .nullish()
    .transform((v) => v ?? null),
  excerpt: optText(2000),
  imageId: mediaId,
  imageUrl: optText(2000),
  imageAlt: optText(500),
  html: z.string().max(3_000_000).default(""),
  faq: z
    .array(
      z.object({
        id: z.string().max(100).nullish(),
        question: z.string().trim().min(1, "Enter the question.").max(500),
        answer: z.string().trim().min(1, "Enter the answer.").max(5000),
      }),
    )
    .max(100)
    .default([]),
  categoryIds: z.array(z.number().int().positive()).max(50).default([]),
  seo: z
    .object({
      title: optText(300),
      description: optText(1000),
      keyword: optText(200),
      imageId: mediaId,
      noindex: z.boolean().default(false),
    })
    .default({
      title: null,
      description: null,
      keyword: null,
      imageId: null,
      noindex: false,
    }),
});
export type PostInput = z.input<typeof postSchema>;

const POST_SELECT = `p.*, COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'slug', c.slug,
    'seo', json_build_object('title', c.seo_title, 'description', c.seo_description, 'noindex', c.seo_noindex)) ORDER BY pc.position)
  FROM ${C}.post_categories pc JOIN ${C}.categories c ON c.id = pc.category_id WHERE pc.post_id = p.id), '[]') AS categories`;

export async function loadPost(
  id: number,
  q: Queryable = pool,
): Promise<Row | undefined> {
  const { rows } = await q.query(
    `SELECT ${POST_SELECT} FROM ${C}.posts p WHERE p.id = $1`,
    [id],
  );
  return rows[0];
}

/** The editable fields of a post (what a revision stores). */
export function postInputOf(r: Row): PostInput {
  return {
    title: r.title,
    slug: r.slug,
    status: r.status,
    publishedAt: r.published_at.toISOString(),
    author: r.author,
    tags: r.tags ?? [],
    readTime: r.read_time,
    excerpt: r.excerpt,
    imageId: r.image_id,
    imageUrl: r.image_url,
    imageAlt: r.image_alt,
    html: r.html,
    faq: r.faq ?? [],
    categoryIds: (r.categories ?? []).map((c: Row) => c.id),
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      keyword: r.seo_keyword,
      imageId: r.seo_image_id,
      noindex: r.seo_noindex,
    },
  };
}

/** Merge a partial update into the current post (seo merged one level deep). */
export function mergePostInput(
  prev: Row | null,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const base = prev ? (postInputOf(prev) as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...base, ...patch };
  if (prev && patch.seo && typeof patch.seo === "object")
    out.seo = { ...(base.seo as object), ...(patch.seo as object) };
  return out;
}

/**
 * Create (prev = null) or update a post inside transaction c. Returns its id.
 * Handles slug normalisation/uniqueness, the publish-needs-image rule, categories
 * and the 301 when a published post's slug changes.
 */
export async function savePost(
  c: Queryable,
  prev: Row | null,
  raw: Record<string, unknown>,
): Promise<{ id: number; input: PostInput }> {
  const r = postSchema.safeParse(raw);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues)
      fields[i.path.join(".") || "_"] ??= i.message;
    throw invalid(fields);
  }
  const d = r.data;
  const slug = slugify(d.slug || d.title);
  const fields: Record<string, string> = {};
  if (!slug) fields.slug = "Enter a URL slug (letters or numbers).";
  else if (
    (
      await c.query(`SELECT 1 FROM ${C}.posts WHERE slug = $1 AND id <> $2`, [
        slug,
        prev?.id ?? 0,
      ])
    ).rowCount
  )
    fields.slug = "Another post already uses this URL slug.";
  if (d.status === "published" && !d.imageId && !d.imageUrl)
    fields.imageId = "Add a featured image before publishing.";
  if (!(await mediaExists(c, d.imageId)))
    fields.imageId = "That image no longer exists.";
  if (!(await mediaExists(c, d.seo.imageId)))
    fields["seo.imageId"] = "That image no longer exists.";
  const catIds = [...new Set(d.categoryIds)];
  if (catIds.length) {
    const { rowCount } = await c.query(
      `SELECT 1 FROM ${C}.categories WHERE id = ANY($1::int[])`,
      [catIds],
    );
    if (rowCount !== catIds.length)
      fields.categoryIds = "One of the categories no longer exists.";
  }
  if (Object.keys(fields).length) throw invalid(fields);

  const faq = d.faq.map((f) => ({
    id: f.id || crypto.randomUUID().replace(/-/g, "").slice(0, 24),
    question: f.question,
    answer: f.answer,
  }));
  const imageMeta =
    prev && prev.image_url === d.imageUrl ? prev.image_meta : null;
  const values = [
    d.title,
    slug,
    d.status,
    d.publishedAt ?? prev?.published_at ?? new Date(),
    d.author || "Kyyba Music Studios",
    d.tags,
    d.readTime,
    d.excerpt,
    d.imageId,
    d.imageUrl,
    d.imageAlt,
    imageMeta ? JSON.stringify(imageMeta) : null,
    d.html,
    JSON.stringify(faq),
    d.seo.title,
    d.seo.description,
    d.seo.keyword,
    d.seo.imageId,
    d.seo.noindex,
  ];
  let id: number;
  if (prev) {
    id = prev.id;
    await c.query(
      `UPDATE ${C}.posts SET title=$1, slug=$2, status=$3, published_at=$4, author=$5, tags=$6, read_time=$7, excerpt=$8,
         image_id=$9, image_url=$10, image_alt=$11, image_meta=$12, html=$13, faq=$14, seo_title=$15, seo_description=$16,
         seo_keyword=$17, seo_image_id=$18, seo_noindex=$19, modified_at=now(), updated_at=now() WHERE id=$20`,
      [...values, id],
    );
  } else {
    const ins = await c.query(
      `INSERT INTO ${C}.posts (title, slug, status, published_at, author, tags, read_time, excerpt, image_id, image_url,
         image_alt, image_meta, html, faq, seo_title, seo_description, seo_keyword, seo_image_id, seo_noindex)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      values,
    );
    id = ins.rows[0].id;
  }
  await c.query(`DELETE FROM ${C}.post_categories WHERE post_id = $1`, [id]);
  for (const [i, cat] of catIds.entries())
    await c.query(
      `INSERT INTO ${C}.post_categories (post_id, category_id, position) VALUES ($1, $2, $3)`,
      [id, cat, i],
    );
  if (prev && prev.status === "published" && prev.slug !== slug)
    await movedRedirect(c, `/blog/${prev.slug}/`, `/blog/${slug}/`);
  return { id, input: { ...d, slug, faq, categoryIds: catIds } };
}

export async function adminPost(r: Row) {
  const media = await mediaById([r.image_id, r.seo_image_id]);
  return {
    id: r.id,
    title: r.title,
    slug: r.slug,
    status: r.status,
    publishedAt: r.published_at,
    modifiedAt: r.modified_at,
    author: r.author,
    tags: r.tags ?? [],
    readTime: r.read_time,
    excerpt: r.excerpt,
    image: adminMedia(media.get(r.image_id)),
    imageUrl: r.image_url,
    imageAlt: r.image_alt,
    html: r.html,
    faq: r.faq ?? [],
    categoryIds: (r.categories ?? []).map((c: Row) => c.id),
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      keyword: r.seo_keyword,
      image: adminMedia(media.get(r.seo_image_id)),
      noindex: r.seo_noindex,
    },
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    url: `/blog/${r.slug}/`,
  };
}

/** Full published post for the website (lib/cms.ts → getPost). */
export async function publicPost(r: Row) {
  const media = await mediaById([r.image_id, r.seo_image_id]);
  return {
    id: r.id,
    title: r.title,
    slug: r.slug,
    publishedAt: r.published_at,
    modifiedAt: r.modified_at,
    updatedAt: r.updated_at,
    author: r.author,
    tags: r.tags ?? [],
    readTime: r.read_time ?? autoReadTime(r.html),
    excerpt: r.excerpt || autoExcerpt(r.html),
    image: publicMedia(media.get(r.image_id)),
    imageUrl: r.image_url,
    imageAlt: r.image_alt,
    imageMeta: r.image_meta,
    legacyAssets: r.legacy_assets,
    html: r.html,
    faq: r.faq ?? [],
    categories: r.categories ?? [],
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      keyword: r.seo_keyword,
      image: publicMedia(media.get(r.seo_image_id)),
      noindex: r.seo_noindex,
    },
  };
}

// ── pages ───────────────────────────────────────────────────────────────────
export const RESERVED_ROUTES = [
  "blog",
  "booking",
  "monday-madness",
  "admin",
  "api",
  "uploads",
  "wp-content",
];

const pageSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(300),
  route: z
    .string()
    .max(200)
    .transform((v) =>
      v
        .trim()
        .replace(/^\/+|\/+$/g, "")
        .toLowerCase(),
    )
    .refine(
      (v) => /^[a-z0-9_/-]*$/.test(v) && !v.includes("//"),
      "Use lowercase letters, numbers, - and / only (empty = home page).",
    )
    .refine(
      (v) => !RESERVED_ROUTES.includes(v.split("/")[0]!),
      "This URL is reserved by the website.",
    ),
  html: z.string().max(3_000_000).default(""),
  /** When given, the page html is rendered from these (docs/PAGE_SECTIONS.md). */
  sections: sectionsSchema.nullish(),
  schema: z
    .string()
    .max(200_000)
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine((v) => {
      if (v === null) return true;
      try {
        return Array.isArray(JSON.parse(v));
      } catch {
        return false;
      }
    }, "Must be a JSON array of schema.org objects."),
  seo: z
    .object({
      title: optText(300),
      description: optText(1000),
      imageId: mediaId,
      noindex: z.boolean().default(false),
    })
    .default({ title: null, description: null, imageId: null, noindex: false }),
});

export function pageInputOf(r: Row) {
  return {
    title: r.title,
    route: r.route,
    html: r.html,
    sections: (r.sections ?? null) as Section[] | null,
    schema: r.schema,
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      imageId: r.seo_image_id,
      noindex: r.seo_noindex,
    },
  };
}

export function mergePageInput(
  prev: Row | null,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const base = prev ? (pageInputOf(prev) as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...base, ...patch };
  // Raw html without sections (old revisions, API clients): re-split it.
  if ("html" in patch && !("sections" in patch)) out.sections = null;
  if (prev && patch.seo && typeof patch.seo === "object")
    out.seo = { ...(base.seo as object), ...(patch.seo as object) };
  return out;
}

export async function savePage(
  c: Queryable,
  prev: Row | null,
  raw: Record<string, unknown>,
  extra: {
    styles?: unknown;
    scripts?: unknown;
    bodyClass?: string;
    meta?: unknown;
    shell?: Shell | null;
  } = {},
): Promise<{ id: number; input: ReturnType<typeof pageInputOf> }> {
  const r = pageSchema.safeParse(raw);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues)
      fields[i.path.join(".") || "_"] ??= i.message;
    throw invalid(fields);
  }
  const d = r.data;
  const fields: Record<string, string> = {};
  if (prev && prev.route === "" && d.route !== "")
    fields.route = "The home page's URL can't be changed.";
  else if (
    (
      await c.query(`SELECT 1 FROM ${C}.pages WHERE route = $1 AND id <> $2`, [
        d.route,
        prev?.id ?? 0,
      ])
    ).rowCount
  )
    fields.route = "Another page already uses this URL.";
  if (!(await mediaExists(c, d.seo.imageId)))
    fields["seo.imageId"] = "That image no longer exists.";
  // Sections are the source of truth; html is rendered from them.
  let sections: Section[];
  let shell: Shell;
  if (d.sections) {
    sections = d.sections;
    shell = ((prev ? prev.shell : extra.shell) as Shell | null) ?? {
      before: "",
      after: "",
    };
  } else ({ sections, shell } = splitHtml(d.html));
  const media = await mediaById(sectionImageIds(sections), c);
  sections.forEach((s, i) => {
    const missing = (id: number | null, path: string) => {
      if (id && !media.has(id))
        fields[`sections.${i}.${path}`] = "That image no longer exists.";
    };
    if ("imageId" in s) missing(s.imageId, "imageId");
    if (s.type === "cards")
      s.items.forEach((it, j) => missing(it.imageId, `items.${j}.imageId`));
    if (s.type === "gallery")
      s.images.forEach((im, j) => missing(im.imageId, `images.${j}.imageId`));
  });
  if (Object.keys(fields).length) throw invalid(fields);
  const html = renderSections(sections, shell, media);
  const values = [
    d.title,
    d.route,
    html,
    d.schema,
    d.seo.title,
    d.seo.description,
    d.seo.imageId,
    d.seo.noindex,
  ];
  let id: number;
  if (prev) {
    id = prev.id;
    await c.query(
      `UPDATE ${C}.pages SET title=$1, route=$2, html=$3, schema=$4, seo_title=$5, seo_description=$6, seo_image_id=$7,
         seo_noindex=$8, sections=$9, shell=$10, updated_at=now() WHERE id=$11`,
      [...values, JSON.stringify(sections), JSON.stringify(shell), id],
    );
  } else {
    const ins = await c.query(
      `INSERT INTO ${C}.pages (title, route, html, schema, seo_title, seo_description, seo_image_id, seo_noindex, styles, scripts, body_class, meta, sections, shell)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [
        ...values,
        JSON.stringify(extra.styles ?? []),
        JSON.stringify(extra.scripts ?? []),
        extra.bodyClass ?? "",
        extra.meta == null ? null : JSON.stringify(extra.meta),
        JSON.stringify(sections),
        JSON.stringify(shell),
      ],
    );
    id = ins.rows[0].id;
  }
  return {
    id,
    input: {
      title: d.title,
      route: d.route,
      html,
      sections,
      schema: d.schema,
      seo: d.seo,
    },
  };
}

export const pageUrl = (route: string) => "/" + (route ? route + "/" : "");

export async function adminPage(r: Row) {
  const sections = (r.sections ?? []) as Section[];
  const media = await mediaById([r.seo_image_id, ...sectionImageIds(sections)]);
  return {
    id: r.id,
    title: r.title,
    route: r.route,
    url: pageUrl(r.route),
    html: r.html,
    sections,
    media: Object.fromEntries(
      sectionImageIds(sections)
        .filter((id) => media.has(id))
        .map((id) => [String(id), adminMedia(media.get(id))]),
    ),
    styles: r.styles ?? [],
    bodyClass: r.body_class ?? "",
    schema: r.schema,
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      image: adminMedia(media.get(r.seo_image_id)),
      noindex: r.seo_noindex,
    },
    updatedAt: r.updated_at,
  };
}

export async function publicPage(r: Row) {
  const media = await mediaById([r.seo_image_id]);
  return {
    id: r.id,
    title: r.title,
    route: r.route,
    url: pageUrl(r.route),
    html: r.html,
    schema: r.schema,
    styles: r.styles ?? [],
    scripts: r.scripts ?? [],
    bodyClass: r.body_class ?? "",
    meta: r.meta,
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      image: publicMedia(media.get(r.seo_image_id)),
      noindex: r.seo_noindex,
    },
    updatedAt: r.updated_at,
  };
}

// ── settings ────────────────────────────────────────────────────────────────
export const BLOG_SETTINGS_DEFAULT = {
  metaTitle: "Blog | Kyyba Music Studios",
  metaDescription: "",
  postsPerPage: 10,
  ctaHeading: "Come make something in the rooms we write about.",
};

export async function getSetting<T>(
  key: string,
  fallback: T,
  q: Queryable = pool,
): Promise<T & { updatedAt: Date | null }> {
  const { rows } = await q.query(
    `SELECT value, updated_at FROM ${C}.settings WHERE key = $1`,
    [key],
  );
  return rows[0]
    ? { ...fallback, ...rows[0].value, updatedAt: rows[0].updated_at }
    : { ...fallback, updatedAt: null };
}
