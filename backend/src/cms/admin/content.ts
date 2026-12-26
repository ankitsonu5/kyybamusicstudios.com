import { Router, type Request } from "express";
import { z } from "zod";
import { pool, tx, type Queryable } from "../../db.ts";
import {
  clearWordingCache,
  mergeWording,
  wording,
} from "../../lib/mailer.ts";
import { C } from "../schema.ts";
import {
  HttpError,
  fieldError,
  intId,
  like,
  list,
  notFound,
  paging,
  parse,
  slugify,
  sortSql,
  str,
} from "../http.ts";
import {
  audit,
  getRevision,
  listRevisions,
  permissionsFor,
  requirePermission,
  saveRevision,
} from "../auth.ts";
import { revalidateSite } from "../revalidate.ts";
import { mediaById, uploadUrl } from "../media.ts";
import {
  renderSections,
  sectionImageIds,
  sectionSchema,
} from "../sections/index.ts";
import {
  adminPage,
  adminPost,
  BLOG_SETTINGS_DEFAULT,
  getSetting,
  loadPost,
  mergePageInput,
  mergePostInput,
  normalisePath,
  savePage,
  savePost,
  toRedirect,
} from "../content.ts";
import { listBookingRows } from "../bookings.ts";

export const contentRoutes = Router();
const content = requirePermission("content");
const uid = (req: Request) => req.adminUser!.id;
const body = (req: Request): Record<string, unknown> =>
  req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body
    : {};

/** Run a content write in one transaction, then refresh the website. */
async function write<T>(fn: (c: Queryable) => Promise<T>): Promise<T> {
  const out = await tx(fn);
  revalidateSite();
  return out;
}

// ── dashboard ───────────────────────────────────────────────────────────────
contentRoutes.get("/dashboard", async (req, res) => {
  const counts = (
    await pool.query(`SELECT
      (SELECT count(*) FROM ${C}.posts) AS posts,
      (SELECT count(*) FROM ${C}.posts WHERE status = 'published') AS published,
      (SELECT count(*) FROM ${C}.posts WHERE status = 'draft') AS drafts,
      (SELECT count(*) FROM ${C}.pages) AS pages,
      (SELECT count(*) FROM ${C}.media) AS media,
      (SELECT count(*) FROM ${C}.redirects) AS redirects`)
  ).rows[0];
  const recentPosts = (
    await pool.query(
      `SELECT id, title, slug, status, updated_at FROM ${C}.posts ORDER BY updated_at DESC, id DESC LIMIT 5`,
    )
  ).rows.map((r) => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    status: r.status,
    updatedAt: r.updated_at,
  }));
  const perms = permissionsFor(req.adminUser!.role);
  const isAdmin = perms.includes("bookings");
  const seesAllActivity = perms.includes("audit");
  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: process.env.TIMEZONE ?? "America/New_York",
  });
  const upcomingBookings = isAdmin
    ? (
        await listBookingRows({
          status: "confirmed",
          from: today,
          limit: 5,
          offset: 0,
          order: "asc",
        })
      ).items
    : [];
  const recentActivity = seesAllActivity
    ? (await auditRows(10, 0)).items
    : (await auditRows(10, 0, req.adminUser!.id)).items;
  res.json({
    counts: Object.fromEntries(
      Object.entries(counts).map(([k, v]) => [k, Number(v)]),
    ),
    recentPosts,
    upcomingBookings,
    recentActivity,
  });
});

export async function auditRows(
  limit: number,
  offset: number,
  userId?: string,
) {
  const { rows } = await pool.query(
    `SELECT a.*, u.name, u.email, count(*) OVER () AS total_count FROM ${C}.audit_log a LEFT JOIN ${C}.users u ON u.id = a.user_id
     WHERE ($3::uuid IS NULL OR a.user_id = $3) ORDER BY a.id DESC LIMIT $1 OFFSET $2`,
    [limit, offset, userId ?? null],
  );
  return {
    items: rows.map((r) => ({
      id: Number(r.id),
      createdAt: r.created_at,
      user: r.email ? { name: r.name, email: r.email } : null,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      summary: r.summary,
    })),
    total: rows[0] ? Number(rows[0].total_count) : 0,
  };
}

// ── posts ───────────────────────────────────────────────────────────────────
const POST_SORT = {
  updatedAt: "p.updated_at",
  publishedAt: "p.published_at",
  createdAt: "p.created_at",
  title: "lower(p.title)",
};

contentRoutes.get("/posts", content, async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const q = str(req, "q");
  const status = str(req, "status");
  const category = str(req, "category");
  const params: unknown[] = [];
  const where: string[] = [];
  if (q) {
    params.push(like(q));
    where.push(
      `(p.title ILIKE $${params.length} OR p.slug ILIKE $${params.length})`,
    );
  }
  if (status === "draft" || status === "published") {
    params.push(status);
    where.push(`p.status = $${params.length}`);
  }
  if (category && /^\d{1,9}$/.test(category)) {
    params.push(Number(category));
    where.push(
      `EXISTS (SELECT 1 FROM ${C}.post_categories pc WHERE pc.post_id = p.id AND pc.category_id = $${params.length})`,
    );
  }
  params.push(pageSize, offset);
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.slug, p.status, p.published_at, p.updated_at, p.image_url, p.image_alt,
       m.filename AS m_filename, m.alt AS m_alt, m.sizes AS m_sizes,
       COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY pc.position)
         FROM ${C}.post_categories pc JOIN ${C}.categories c ON c.id = pc.category_id WHERE pc.post_id = p.id), '[]') AS categories,
       count(*) OVER () AS total_count
     FROM ${C}.posts p LEFT JOIN ${C}.media m ON m.id = p.image_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY ${sortSql(req, POST_SORT, "p.updated_at DESC, p.id DESC").replace(/, id DESC$/, ", p.id DESC")}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    status: r.status,
    publishedAt: r.published_at,
    updatedAt: r.updated_at,
    categories: r.categories,
    image: r.m_filename
      ? {
          src: uploadUrl(r.m_sizes?.thumbnail?.filename ?? r.m_filename),
          alt: r.m_alt,
        }
      : r.image_url
        ? { src: r.image_url, alt: r.image_alt ?? "" }
        : null,
  }));
  res.json(
    list(items, rows[0] ? Number(rows[0].total_count) : 0, page, pageSize),
  );
});

async function postOr404(id: number, q: Queryable = pool) {
  const p = await loadPost(id, q);
  if (!p) throw notFound("Post");
  return p;
}

contentRoutes.get("/posts/:id", content, async (req, res) => {
  res.json(await adminPost(await postOr404(intId(req))));
});

contentRoutes.post("/posts", content, async (req, res) => {
  const id = await write(async (c) => {
    const { id, input } = await savePost(
      c,
      null,
      mergePostInput(null, body(req)),
    );
    await saveRevision(c, "post", id, input, uid(req));
    await audit(c, uid(req), "post.create", "post", id, input.title);
    return id;
  });
  res.status(201).json(await adminPost(await postOr404(id)));
});

async function updatePost(
  req: Request,
  patch: Record<string, unknown>,
  action: string,
) {
  const id = intId(req);
  await write(async (c) => {
    await c.query(`SELECT 1 FROM ${C}.posts WHERE id = $1 FOR UPDATE`, [id]);
    const prev = await postOr404(id, c);
    const { input } = await savePost(c, prev, mergePostInput(prev, patch));
    await saveRevision(c, "post", id, input, uid(req));
    const what =
      prev.status !== input.status
        ? `${input.title} (${input.status})`
        : input.title;
    await audit(c, uid(req), action, "post", id, what);
  });
  return adminPost(await postOr404(id));
}

contentRoutes.patch("/posts/:id", content, async (req, res) => {
  res.json(await updatePost(req, body(req), "post.update"));
});

contentRoutes.delete("/posts/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const r = await c.query(
      `DELETE FROM ${C}.posts WHERE id = $1 RETURNING title`,
      [id],
    );
    if (!r.rowCount) throw notFound("Post");
    await audit(c, uid(req), "post.delete", "post", id, r.rows[0].title);
  });
  res.json({ ok: true });
});

contentRoutes.get("/posts/:id/revisions", content, async (req, res) => {
  const id = intId(req);
  await postOr404(id);
  res.json(await listRevisions("post", id));
});

contentRoutes.post(
  "/posts/:id/revisions/:revId/restore",
  content,
  async (req, res) => {
    const id = intId(req);
    const data = await getRevision("post", id, String(req.params.revId));
    if (!data || typeof data !== "object") throw notFound("Revision");
    res.json(
      await updatePost(req, data as Record<string, unknown>, "post.restore"),
    );
  },
);

// ── pages ───────────────────────────────────────────────────────────────────
contentRoutes.get("/pages", content, async (req, res) => {
  const { page, pageSize, offset } = paging(req, 25, 200);
  const q = str(req, "q");
  const { rows } = await pool.query(
    `SELECT id, title, route, seo_noindex, updated_at, count(*) OVER () AS total_count FROM ${C}.pages
     WHERE ($1::text IS NULL OR title ILIKE $1 OR route ILIKE $1)
     ORDER BY ${sortSql(req, { title: "lower(title)", route: "route", updatedAt: "updated_at" }, "route ASC, id DESC")}
     LIMIT $2 OFFSET $3`,
    [q ? like(q) : null, pageSize, offset],
  );
  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    route: r.route,
    url: "/" + (r.route ? r.route + "/" : ""),
    seo: { noindex: r.seo_noindex },
    updatedAt: r.updated_at,
  }));
  res.json(
    list(items, rows[0] ? Number(rows[0].total_count) : 0, page, pageSize),
  );
});

async function pageOr404(id: number, q: Queryable = pool) {
  const r = (await q.query(`SELECT * FROM ${C}.pages WHERE id = $1`, [id]))
    .rows[0];
  if (!r) throw notFound("Page");
  return r;
}

contentRoutes.get("/pages/:id", content, async (req, res) => {
  res.json(await adminPage(await pageOr404(intId(req))));
});

async function homeAssets(c: Queryable) {
  const home = (
    await c.query(`SELECT styles, scripts FROM ${C}.pages WHERE route = ''`)
  ).rows[0];
  return { styles: home?.styles ?? [], scripts: home?.scripts ?? [] };
}

contentRoutes.post("/pages", content, async (req, res) => {
  const id = await write(async (c) => {
    const { id, input } = await savePage(
      c,
      null,
      mergePageInput(null, body(req)),
      await homeAssets(c),
    );
    await saveRevision(c, "page", id, input, uid(req));
    await audit(c, uid(req), "page.create", "page", id, input.title);
    return id;
  });
  res.status(201).json(await adminPage(await pageOr404(id)));
});

async function updatePage(
  req: Request,
  patch: Record<string, unknown>,
  action: string,
) {
  const id = intId(req);
  await write(async (c) => {
    await c.query(`SELECT 1 FROM ${C}.pages WHERE id = $1 FOR UPDATE`, [id]);
    const prev = await pageOr404(id, c);
    const { input } = await savePage(c, prev, mergePageInput(prev, patch));
    await saveRevision(c, "page", id, input, uid(req));
    await audit(c, uid(req), action, "page", id, input.title);
  });
  return adminPage(await pageOr404(id));
}

contentRoutes.patch("/pages/:id", content, async (req, res) => {
  res.json(await updatePage(req, body(req), "page.update"));
});

contentRoutes.delete("/pages/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const p = await pageOr404(id, c);
    if (p.route === "")
      throw new HttpError(400, "The home page can't be deleted.");
    await c.query(`DELETE FROM ${C}.pages WHERE id = $1`, [id]);
    await audit(c, uid(req), "page.delete", "page", id, p.title);
  });
  res.json({ ok: true });
});

contentRoutes.post("/pages/:id/duplicate", content, async (req, res) => {
  const srcId = intId(req);
  const id = await write(async (c) => {
    const src = await pageOr404(srcId, c);
    const base = `${src.route || "home"}-copy`;
    let route = base;
    for (
      let i = 2;
      (await c.query(`SELECT 1 FROM ${C}.pages WHERE route = $1`, [route]))
        .rowCount;
      i++
    )
      route = `${base}-${i}`;
    const { id, input } = await savePage(
      c,
      null,
      {
        title: `Copy of ${src.title}`.slice(0, 300),
        route,
        html: src.html,
        sections: src.sections,
        schema: src.schema,
        seo: {
          title: src.seo_title,
          description: src.seo_description,
          imageId: src.seo_image_id,
          noindex: src.seo_noindex,
        },
      },
      {
        styles: src.styles,
        scripts: src.scripts,
        bodyClass: src.body_class,
        meta: src.meta,
        shell: src.shell,
      },
    );
    await saveRevision(c, "page", id, input, uid(req));
    await audit(
      c,
      uid(req),
      "page.duplicate",
      "page",
      id,
      `${input.title} (from #${srcId})`,
    );
    return id;
  });
  res.status(201).json(await adminPage(await pageOr404(id)));
});

// Live preview: the page body as it would be published, nothing saved.
contentRoutes.post("/pages/:id/render", content, async (req, res) => {
  const page = await pageOr404(intId(req));
  // The admin preview sends a marker section before each real one, so allow
  // twice the per-page limit here.
  const r = z.array(sectionSchema).max(200).safeParse(body(req).sections);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues)
      fields["sections." + i.path.join(".")] ??= i.message;
    throw new HttpError(400, "Please correct the highlighted fields.", fields);
  }
  const media = await mediaById(sectionImageIds(r.data));
  res.json({ html: renderSections(r.data, page.shell ?? null, media) });
});

contentRoutes.get("/pages/:id/revisions", content, async (req, res) => {
  const id = intId(req);
  await pageOr404(id);
  res.json(await listRevisions("page", id));
});

contentRoutes.post(
  "/pages/:id/revisions/:revId/restore",
  content,
  async (req, res) => {
    const id = intId(req);
    const data = await getRevision("page", id, String(req.params.revId));
    if (!data || typeof data !== "object") throw notFound("Revision");
    res.json(
      await updatePage(req, data as Record<string, unknown>, "page.restore"),
    );
  },
);

// ── categories ──────────────────────────────────────────────────────────────
const optText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v && v.trim() ? v : null));
const categorySchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(200),
  slug: z.string().trim().max(120).nullish(),
  seo: z
    .object({
      title: optText(300),
      description: optText(1000),
      imageId: z
        .number()
        .int()
        .positive()
        .nullish()
        .transform((v) => v ?? null),
      noindex: z.boolean().default(false),
    })
    .default({ title: null, description: null, imageId: null, noindex: false }),
});

async function categoryJson(id: number) {
  const r = (
    await pool.query(
      `SELECT c.*, (SELECT count(*) FROM ${C}.post_categories pc WHERE pc.category_id = c.id) AS post_count FROM ${C}.categories c WHERE c.id = $1`,
      [id],
    )
  ).rows[0];
  if (!r) throw notFound("Category");
  return toCategory(r);
}
const toCategory = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  postCount: Number(r.post_count ?? 0),
  seo: {
    title: r.seo_title,
    description: r.seo_description,
    imageId: r.seo_image_id,
    noindex: r.seo_noindex,
  },
});

contentRoutes.get("/categories", content, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*, (SELECT count(*) FROM ${C}.post_categories pc WHERE pc.category_id = c.id) AS post_count
     FROM ${C}.categories c ORDER BY lower(c.name)`,
  );
  res.json(rows.map(toCategory));
});

async function saveCategory(
  c: Queryable,
  id: number | null,
  raw: Record<string, unknown>,
  userId: string,
) {
  const d = parse(categorySchema, raw);
  const slug = slugify(d.slug || d.name);
  if (!slug) throw fieldError("slug", "Enter a URL slug (letters or numbers).");
  if (
    (
      await c.query(
        `SELECT 1 FROM ${C}.categories WHERE slug = $1 AND id <> $2`,
        [slug, id ?? 0],
      )
    ).rowCount
  )
    throw fieldError("slug", "Another category already uses this URL slug.");
  if (
    d.seo.imageId &&
    !(await c.query(`SELECT 1 FROM ${C}.media WHERE id = $1`, [d.seo.imageId]))
      .rowCount
  )
    throw fieldError("seo.imageId", "That image no longer exists.");
  const v = [
    d.name,
    slug,
    d.seo.title,
    d.seo.description,
    d.seo.imageId,
    d.seo.noindex,
  ];
  if (id === null) {
    id = (
      await c.query(
        `INSERT INTO ${C}.categories (name, slug, seo_title, seo_description, seo_image_id, seo_noindex) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        v,
      )
    ).rows[0].id as number;
    await audit(c, userId, "category.create", "category", id, d.name);
  } else {
    await c.query(
      `UPDATE ${C}.categories SET name=$1, slug=$2, seo_title=$3, seo_description=$4, seo_image_id=$5, seo_noindex=$6, updated_at=now() WHERE id=$7`,
      [...v, id],
    );
    await audit(c, userId, "category.update", "category", id, d.name);
  }
  return id;
}

contentRoutes.post("/categories", content, async (req, res) => {
  const id = await write((c) => saveCategory(c, null, body(req), uid(req)));
  res.status(201).json(await categoryJson(id));
});

contentRoutes.patch("/categories/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const prev = (
      await c.query(`SELECT * FROM ${C}.categories WHERE id = $1 FOR UPDATE`, [
        id,
      ])
    ).rows[0];
    if (!prev) throw notFound("Category");
    const b = body(req);
    const merged = {
      name: prev.name,
      slug: prev.slug,
      ...b,
      seo: {
        title: prev.seo_title,
        description: prev.seo_description,
        imageId: prev.seo_image_id,
        noindex: prev.seo_noindex,
        ...(b.seo && typeof b.seo === "object" ? b.seo : {}),
      },
    };
    await saveCategory(c, id, merged, uid(req));
  });
  res.json(await categoryJson(id));
});

contentRoutes.delete("/categories/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const cat = (
      await c.query(
        `SELECT name FROM ${C}.categories WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (!cat) throw notFound("Category");
    const n = Number(
      (
        await c.query(
          `SELECT count(*) AS n FROM ${C}.post_categories WHERE category_id = $1`,
          [id],
        )
      ).rows[0].n,
    );
    if (n)
      throw new HttpError(
        400,
        `This category still has ${n} post${n === 1 ? "" : "s"}. Move them to another category first.`,
      );
    await c.query(`DELETE FROM ${C}.categories WHERE id = $1`, [id]);
    await audit(c, uid(req), "category.delete", "category", id, cat.name);
  });
  res.json({ ok: true });
});

// ── redirects ───────────────────────────────────────────────────────────────
const redirectSchema = z.object({
  from: z.string().trim().min(1, "Enter the old URL.").max(2000),
  to: z.string().trim().min(1, "Enter the new URL.").max(2000),
  type: z.coerce
    .number()
    .refine((v) => v === 301 || v === 302, "Choose 301 or 302.")
    .default(301),
});

contentRoutes.get("/redirects", content, async (req, res) => {
  const { page, pageSize, offset } = paging(req, 25, 200);
  const q = str(req, "q");
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER () AS total_count FROM ${C}.redirects WHERE ($1::text IS NULL OR from_path ILIKE $1 OR to_path ILIKE $1)
     ORDER BY ${sortSql(req, { from: "from_path", to: "to_path", updatedAt: "updated_at" }, "updated_at DESC, id DESC")} LIMIT $2 OFFSET $3`,
    [q ? like(q) : null, pageSize, offset],
  );
  res.json(
    list(
      rows.map(toRedirect),
      rows[0] ? Number(rows[0].total_count) : 0,
      page,
      pageSize,
    ),
  );
});

async function saveRedirect(
  c: Queryable,
  id: number | null,
  raw: Record<string, unknown>,
  userId: string,
) {
  const isNew = id === null;
  const d = parse(redirectSchema, raw);
  const from = normalisePath(d.from);
  let to = normalisePath(d.to);
  if (/^https?:\/\//i.test(from))
    throw fieldError(
      "from",
      "The old URL must be a path on this website, e.g. /old-page/.",
    );
  if (from === "/")
    throw fieldError("from", "The home page can't be redirected.");
  if (/^\/(api|admin|_next|uploads|cms-revalidate|site-index)\//.test(from))
    throw fieldError("from", "This URL is used by the website itself.");
  if (!/^https?:\/\//i.test(to) && !to.startsWith("/"))
    throw fieldError("to", "Enter a path (/new-page/) or a full URL.");
  // No chains: follow an existing redirect from the target to its final destination.
  const seen = new Set([from]);
  for (;;) {
    const next = (
      await c.query(
        `SELECT to_path FROM ${C}.redirects WHERE from_path = $1 AND id <> $2`,
        [to, id ?? 0],
      )
    ).rows[0];
    if (!next) break;
    if (seen.has(next.to_path) || seen.size > 20)
      throw fieldError("to", "This would create a redirect loop.");
    seen.add(to);
    to = next.to_path;
  }
  if (to === from) throw fieldError("to", "A URL can't redirect to itself.");
  if (
    (
      await c.query(
        `SELECT 1 FROM ${C}.redirects WHERE from_path = $1 AND id <> $2`,
        [from, id ?? 0],
      )
    ).rowCount
  )
    throw fieldError("from", "There is already a redirect from this URL.");
  if (id === null) {
    id = (
      await c.query(
        `INSERT INTO ${C}.redirects (from_path, to_path, type) VALUES ($1,$2,$3) RETURNING id`,
        [from, to, d.type],
      )
    ).rows[0].id as number;
  } else {
    const r = await c.query(
      `UPDATE ${C}.redirects SET from_path=$1, to_path=$2, type=$3, updated_at=now() WHERE id=$4`,
      [from, to, d.type, id],
    );
    if (!r.rowCount) throw notFound("Redirect");
  }
  // Redirects that pointed at the old URL now go straight to the new target.
  await c.query(
    `UPDATE ${C}.redirects SET to_path = $2, updated_at = now() WHERE to_path = $1 AND id <> $3`,
    [from, to, id],
  );
  await c.query(`DELETE FROM ${C}.redirects WHERE from_path = to_path`);
  await audit(
    c,
    userId,
    isNew ? "redirect.create" : "redirect.update",
    "redirect",
    id,
    `${from} → ${to}`,
  );
  return id;
}

const redirectJson = async (id: number) => {
  const r = (
    await pool.query(`SELECT * FROM ${C}.redirects WHERE id = $1`, [id])
  ).rows[0];
  if (!r) throw notFound("Redirect");
  return toRedirect(r);
};

contentRoutes.post("/redirects", content, async (req, res) => {
  const id = await write((c) => saveRedirect(c, null, body(req), uid(req)));
  res.status(201).json(await redirectJson(id));
});

contentRoutes.patch("/redirects/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const prev = (
      await c.query(`SELECT * FROM ${C}.redirects WHERE id = $1 FOR UPDATE`, [
        id,
      ])
    ).rows[0];
    if (!prev) throw notFound("Redirect");
    await saveRedirect(
      c,
      id,
      {
        from: prev.from_path,
        to: prev.to_path,
        type: prev.type,
        ...body(req),
      },
      uid(req),
    );
  });
  res.json(await redirectJson(id));
});

contentRoutes.delete("/redirects/:id", content, async (req, res) => {
  const id = intId(req);
  await write(async (c) => {
    const r = await c.query(
      `DELETE FROM ${C}.redirects WHERE id = $1 RETURNING from_path, to_path`,
      [id],
    );
    if (!r.rowCount) throw notFound("Redirect");
    await audit(
      c,
      uid(req),
      "redirect.delete",
      "redirect",
      id,
      `${r.rows[0].from_path} → ${r.rows[0].to_path}`,
    );
  });
  res.json({ ok: true });
});

// ── settings ────────────────────────────────────────────────────────────────
async function putSetting(
  c: Queryable,
  key: string,
  value: unknown,
  userId: string,
) {
  await c.query(
    `INSERT INTO ${C}.settings (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), userId],
  );
  await audit(c, userId, "settings.update", "settings", key, key);
}

contentRoutes.get("/settings/site-layout", content, async (_req, res) => {
  const s = await getSetting("site-layout", { header: "", footer: "" });
  res.json({ header: s.header, footer: s.footer, updatedAt: s.updatedAt });
});

contentRoutes.put("/settings/site-layout", content, async (req, res) => {
  const d = parse(
    z.object({
      header: z.string().max(1_000_000),
      footer: z.string().max(1_000_000),
    }),
    req.body,
  );
  await write(async (c) => {
    await putSetting(c, "site-layout", d, uid(req));
    await saveRevision(c, "site-layout", "site-layout", d, uid(req));
  });
  const s = await getSetting("site-layout", { header: "", footer: "" });
  res.json({ header: s.header, footer: s.footer, updatedAt: s.updatedAt });
});

const blogSchema = z.object({
  metaTitle: z.string().trim().min(1, "Enter a meta title.").max(300),
  metaDescription: z
    .string()
    .trim()
    .min(1, "Enter a meta description.")
    .max(1000),
  postsPerPage: z.number().int().min(3, "Use 3 to 48.").max(48, "Use 3 to 48."),
  ctaHeading: z.string().trim().max(300).default(""),
});
const blogJson = async () => {
  const s = await getSetting("blog-settings", BLOG_SETTINGS_DEFAULT);
  return {
    metaTitle: s.metaTitle,
    metaDescription: s.metaDescription,
    postsPerPage: s.postsPerPage,
    ctaHeading: s.ctaHeading,
  };
};

contentRoutes.get("/settings/blog-settings", content, async (_req, res) => {
  res.json(await blogJson());
});

contentRoutes.put("/settings/blog-settings", content, async (req, res) => {
  const d = parse(blogSchema, req.body);
  await write((c) => putSetting(c, "blog-settings", d, uid(req)));
  res.json(await blogJson());
});

const wordingSchema = z.object({
  subject: z.string().trim().min(1, "Enter a subject.").max(300),
  heading: z.string().trim().min(1, "Enter a heading.").max(300),
  intro: z.string().trim().min(1, "Enter the opening message.").max(5000),
  beforeYouCome: z.string().max(5000).default(""),
  signOff: z.string().trim().min(1, "Enter a sign-off.").max(1000),
});

contentRoutes.get(
  "/settings/booking-emails",
  requirePermission("settings"),
  async (_req, res) => {
    res.json(await wording());
  },
);

contentRoutes.put(
  "/settings/booking-emails",
  requirePermission("settings"),
  async (req, res) => {
    const d = parse(
      z.object({ studio: wordingSchema, monday: wordingSchema }),
      req.body,
    );
    await tx((c) => putSetting(c, "booking-emails", d, uid(req)));
    clearWordingCache();
    res.json(mergeWording(d));
  },
);

// ── system ──────────────────────────────────────────────────────────────────
contentRoutes.post("/system/revalidate", content, async (req, res) => {
  revalidateSite();
  await audit(pool, uid(req), "system.revalidate");
  res.json({ ok: true });
});

