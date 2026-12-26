// Re-sync blog posts and categories from live WordPress into PostgreSQL (schema "content").
//
// The site's posts were imported from a crawl of kyybamusicstudios.com (crawl.mjs). The
// studio kept publishing / editing on WordPress afterwards; this brings content.posts,
// content.categories and content.post_categories back in line with live WordPress,
// shaping every column exactly the way the original import did (see derivePost()).
//
// Usage (from this folder):
//   node sync-posts.mjs --dry                 report what would change, write nothing
//   node sync-posts.mjs                       apply
//   node sync-posts.mjs --only a-slug,b-slug  limit to these posts
//   node sync-posts.mjs --dry --diff          also print a field-by-field diff
//   node sync-posts.mjs --force a-slug        overwrite a post even though it was edited in /admin
//
// Reads DATABASE_URL (and CONTENT_DATABASE_SCHEMA, REVALIDATE_SECRET, FRONTEND_URL /
// REVALIDATE_URL) from the environment or ../.env. Uses cheerio from this folder and
// pg from ../backend/node_modules.
//
// ORDER ON A SERVER:  1. node sync-posts.mjs        (this script)
//                     2. cd ../backend && npm run migrate:thryv
// Some posts had their Thryv / "/book/" links rewritten by migrate:thryv after the import.
// Syncing restores the WordPress HTML of those posts (they are flagged "re-run
// migrate:thryv" in the output), and new / re-edited WordPress posts can contain Thryv
// links too — so migrate:thryv must run again after every sync that wrote something.
// (On the next sync those posts differ from WordPress again and are re-synced; that's
// expected — run migrate:thryv afterwards each time.)
//
// Safety:
//   • Every overwritten post gets a revision of its previous state (restorable in /admin),
//     plus an audit-log entry "… (synced from WordPress)".
//   • Posts edited by a person in /admin since the import are skipped (reported) unless
//     named in --force. Edits made by migrate:thryv / earlier syncs don't count.
//   • Posts that are no longer published on WordPress are reported, never deleted.
//   • image_id / seo_image_id / faq (CMS-only fields) are left as they are.
//   • Only fetches from kyybamusicstudios.com. Stops if Cloudflare serves a challenge.
//   • New /wp-content/ files referenced by synced posts are downloaded like crawl.mjs does
//     (backend/media/wp-content/uploads/…); existing files are never overwritten.

import * as cheerio from "cheerio";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ORIGIN,
  UA,
  assets,
  assetFile,
  cleanFragment,
  exists,
  pool as runPool,
  queueAsset,
  relLinks,
  rewriteCssUrls,
} from "./crawl.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
if (existsSync(path.join(ROOT, ".env")))
  process.loadEnvFile(path.join(ROOT, ".env"));
const pg = createRequire(path.join(ROOT, "backend/package.json"))("pg");

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const list = (f) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1]
    ? new Set(
        args[i + 1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
};
const DRY = flag("--dry");
const DIFF = flag("--diff");
const ONLY = list("--only");
const FORCE = list("--force") ?? new Set();

const C = process.env.CONTENT_DATABASE_SCHEMA || "content";
if (!/^[a-z_][a-z0-9_]*$/.test(C))
  throw new Error("CONTENT_DATABASE_SCHEMA must be a plain identifier");
if (!process.env.DATABASE_URL)
  throw new Error("DATABASE_URL is not set (../.env)");

const SYNC_NOTE = "(synced from WordPress)";
const THRYV_NOTE = "(Thryv removed)";
// The original import hand-wrote category meta descriptions (WordPress has none).
const CATEGORY_DESCRIPTIONS = {
  "content-creation":
    "Content creation guides for artists, creators and brands: shoots, video and social content made in our Atlanta creative studio.",
};
const categoryDescription = (name, slug) =>
  CATEGORY_DESCRIPTIONS[slug] ??
  `${name} articles from Kyyba Music Studios, a recording, podcast and event studio in downtown Atlanta.`;

// ------------------------------------------------------------------ fetching
class Blocked extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET a kyybamusicstudios.com URL. Returns {status, body, headers}; throws Blocked on a Cloudflare challenge. */
async function get(url, { binary = false, tries = 3 } = {}) {
  if (new URL(url).hostname !== "kyybamusicstudios.com")
    throw new Error("refusing to fetch " + url);
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA },
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      if (new URL(res.url).hostname !== "kyybamusicstudios.com")
        throw new Error("redirected off-site: " + res.url);
      const challenged = res.headers.get("cf-mitigated") === "challenge";
      const body = binary
        ? Buffer.from(await res.arrayBuffer())
        : await res.text();
      const text = binary ? "" : body;
      if (
        challenged ||
        ((res.status === 403 || res.status === 503) &&
          /cf-chl|challenge-platform|Just a moment/i.test(text))
      )
        throw new Blocked(
          `Cloudflare challenge on ${url} (HTTP ${res.status}) — stopping. Nothing more was fetched.`,
        );
      if (res.status >= 500 && i < tries - 1)
        throw new Error(`HTTP ${res.status}`);
      return { status: res.status, body, headers: res.headers };
    } catch (e) {
      if (e instanceof Blocked || i >= tries - 1) throw e;
      await sleep(1000 * (i + 1));
    }
  }
}

async function rest(type, fields) {
  const items = [];
  for (let p = 1; ; p++) {
    const r = await get(
      `${ORIGIN}/wp-json/wp/v2/${type}?per_page=100&page=${p}&_fields=${fields}`,
    );
    if (r.status !== 200)
      throw new Error(`REST ${type} page ${p}: HTTP ${r.status}`);
    const batch = JSON.parse(r.body);
    if (!Array.isArray(batch))
      throw new Error(`REST ${type}: unexpected response`);
    items.push(...batch);
    if (p >= Number(r.headers.get("x-wp-totalpages") || 1)) break;
  }
  return items;
}

// ------------------------------------------------------------------ parsing
const decode = (html) =>
  cheerio
    .load(html ?? "", null, false)
    .root()
    .text();

/** Same extraction as crawl.mjs processPage(): head SEO, cleaned <main>, styles, body class. */
function parsePage(html) {
  const $ = cheerio.load(html);
  const meta = (sel, attr = "content") => $(sel).attr(attr) || undefined;
  const seo = {
    title: $("head > title").text().trim(),
    description: meta('meta[name="description"]'),
    robots: meta('meta[name="robots"]'),
    og: {},
    twitter: {},
  };
  // Repeated properties (article:tag) keep the last value — exactly like the crawl.
  $('meta[property^="og:"], meta[property^="article:"]').each(
    (_, el) => (seo.og[$(el).attr("property")] = $(el).attr("content")),
  );
  $('meta[name^="twitter:"]').each(
    (_, el) => (seo.twitter[$(el).attr("name")] = $(el).attr("content")),
  );
  for (const k of ["og:image", "twitter:image"]) {
    const bag = k.startsWith("og") ? seo.og : seo.twitter;
    if (bag[k]) queueAsset(bag[k]);
  }
  const jsonLd = $('head script[type="application/ld+json"]')
    .map((_, el) => $(el).html())
    .get();
  const styles = [];
  for (const el of $('link[rel="stylesheet"], head style').toArray()) {
    if (el.tagName === "link") {
      const href = $(el).attr("href");
      if (href) styles.push({ href });
      continue;
    }
    const css = rewriteCssUrls($(el).html() || "", ORIGIN + "/");
    if (css.trim()) styles.push({ css: relLinks(css) });
  }
  const $main = $("main").first();
  if ($main.length) cleanFragment($, $main);
  return {
    seo,
    jsonLd,
    bodyClass: $("body").attr("class") || "",
    styles,
    html: relLinks($main.length ? $main.html() : ""),
  };
}

/** One content.posts row (+ category slugs) from a REST post and its parsed page — the original import's mapping. */
function derivePost(wp, page, wpCategorySlug) {
  const $ = cheerio.load(page.html, null, false);
  const og = page.seo.og;
  const tw = page.seo.twitter;
  const img = $("img.wp-post-image").first();
  let keyword = null;
  for (const j of page.jsonLd) {
    try {
      const d = JSON.parse(j);
      for (const n of d["@graph"] ?? [d]) if (n.keywords) keyword = n.keywords;
    } catch {}
  }
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const elementor = /\belementor-page\b/.test(page.bodyClass);
  return {
    title: decode(wp.title.rendered),
    slug: wp.slug,
    status: "published",
    published_at: iso(og["article:published_time"]) ?? iso(wp.date_gmt + "Z"),
    modified_at: iso(og["article:modified_time"]) ?? iso(wp.modified_gmt + "Z"),
    author: tw["twitter:data1"] || "Kyyba Music Studios",
    tags: og["article:tag"] ? [og["article:tag"]] : [],
    read_time:
      Number(
        $(".mono")
          .first()
          .text()
          .match(/(\d+)\s*min/)?.[1],
      ) || null,
    excerpt: decode(relLinks(wp.excerpt.rendered)).trim() || null,
    image_url: img.attr("src") || null,
    image_alt: img.length ? (img.attr("alt") ?? null) : null,
    image_meta: img.length
      ? {
          og: og["og:image"]
            ? {
                alt: og["og:image:alt"],
                url: og["og:image"],
                width: Number(og["og:image:width"]),
                height: Number(og["og:image:height"]),
              }
            : undefined,
          sizes: img.attr("sizes"),
          width: Number(img.attr("width")),
          height: Number(img.attr("height")),
          srcset: img.attr("srcset"),
        }
      : null,
    legacy_assets: elementor
      ? {
          styles: page.styleRefs,
          bodyClass: page.bodyClass.replace(/ postid-\d+/, ""),
        }
      : null,
    html: ($(".entry-content").first().html() ?? "").trim(),
    seo_title: page.seo.title || null,
    seo_description: page.seo.description ?? null,
    seo_keyword: keyword,
    seo_noindex: /noindex/.test(page.seo.robots || ""),
    categories: wp.categories.map(wpCategorySlug).filter(Boolean),
  };
}

const FIELDS = [
  "title",
  "slug",
  "status",
  "published_at",
  "modified_at",
  "author",
  "tags",
  "read_time",
  "excerpt",
  "image_url",
  "image_alt",
  "image_meta",
  "legacy_assets",
  "html",
  "seo_title",
  "seo_description",
  "seo_keyword",
  "seo_noindex",
  "categories",
];
/** Canonical JSON (sorted keys, undefined dropped, Dates as ISO strings) for comparing a field. */
const canon = (v) =>
  v instanceof Date
    ? v.toISOString()
    : Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .filter((k) => v[k] !== undefined)
              .sort()
              .map((k) => [k, canon(v[k])]),
          )
        : (v ?? null);
const norm = (k, v) => JSON.stringify(canon(v));
const short = (v) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s && s.length > 160 ? s.slice(0, 160) + `… (${s.length} chars)` : s;
};

// ------------------------------------------------------------------ assets
const inlineStyles = new Map();
/** Elementor posts carry their own stylesheet list (legacy_assets.styles), like crawl.mjs. */
async function resolveStyles(styles) {
  const out = [];
  for (const s of styles) {
    if (s.css != null) {
      const h = createHash("sha1").update(s.css).digest("hex").slice(0, 12);
      inlineStyles.set(h, s.css);
      out.push("inline:" + h);
      continue;
    }
    const u = new URL(s.href, ORIGIN + "/");
    if (u.hostname !== "kyybamusicstudios.com") out.push(u.href);
    else {
      assets.add(u.origin + u.pathname);
      out.push(u.pathname);
    }
  }
  return out;
}

async function downloadAssets() {
  const roots = [
    path.resolve(ROOT, "backend/media"),
    path.resolve(ROOT, "frontend/public"),
  ];
  let fetched = 0,
    skipped = 0,
    failed = 0;
  const todo = [];
  for (const abs of assets) {
    const file = assetFile(decodeURIComponent(new URL(abs).pathname));
    if (!roots.some((r) => path.resolve(file).startsWith(r + path.sep))) {
      failed++;
      continue;
    }
    if (await exists(file)) skipped++;
    else todo.push([abs, file]);
  }
  await runPool(todo, 4, async ([abs, file]) => {
    try {
      const r = await get(abs, { binary: true });
      const type = r.headers.get("content-type") || "";
      if (
        r.status !== 200 ||
        /text\/html/.test(type) ||
        r.body.length > 50 * 1024 * 1024
      ) {
        console.warn(`  ✗ ${abs}: HTTP ${r.status} ${type}`);
        return failed++;
      }
      let body = r.body;
      if (/\.css$/.test(file))
        body = Buffer.from(
          relLinks(rewriteCssUrls(body.toString("utf8"), abs)),
        );
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body, { flag: "wx" }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
      fetched++;
    } catch (e) {
      if (e instanceof Blocked) throw e;
      console.warn(`  ✗ ${abs}: ${e.message}`);
      failed++;
    }
  });
  for (const [h, css] of inlineStyles) {
    const f = path.join(ROOT, "frontend/content/styles", h + ".css");
    if (!(await exists(f))) await writeFile(f, css);
  }
  return { fetched, skipped, failed };
}

// ------------------------------------------------------------------ main
async function main() {
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    console.log(`→ WordPress REST (${ORIGIN})`);
    const [wpPosts, wpCats] = await Promise.all([
      rest(
        "posts",
        "id,slug,date_gmt,modified_gmt,title,excerpt,categories,link,status",
      ),
      rest("categories", "id,name,slug,count"),
    ]);
    console.log(
      `  ${wpPosts.length} published posts, ${wpCats.length} categories`,
    );
    const wpCatSlug = new Map(wpCats.map((c) => [c.id, c.slug]));

    const dbPosts = (await db.query(`SELECT * FROM ${C}.posts ORDER BY id`))
      .rows;
    const dbCats = (await db.query(`SELECT * FROM ${C}.categories ORDER BY id`))
      .rows;
    const postCats = (
      await db.query(
        `SELECT pc.post_id, c.slug FROM ${C}.post_categories pc JOIN ${C}.categories c ON c.id = pc.category_id ORDER BY pc.post_id, pc.position`,
      )
    ).rows;
    const catsOf = new Map();
    for (const r of postCats)
      (catsOf.get(r.post_id) ?? catsOf.set(r.post_id, []).get(r.post_id)).push(
        r.slug,
      );
    const audits = (
      await db.query(
        `SELECT entity_id, user_id, summary FROM ${C}.audit_log WHERE entity = 'post'`,
      )
    ).rows;
    const bySlug = new Map(dbPosts.map((p) => [p.slug, p]));

    /** Edited by a person in /admin since the import? (script edits — migrate:thryv, this sync — don't count) */
    const editedInAdmin = (p) => {
      if (p.updated_at - p.created_at < 60_000) return false;
      const mine = audits.filter((a) => a.entity_id === String(p.id));
      if (!mine.length) return true; // changed, but we can't tell by whom → be careful
      return mine.some(
        (a) =>
          a.user_id ||
          !(a.summary.endsWith(THRYV_NOTE) || a.summary.endsWith(SYNC_NOTE)),
      );
    };
    const thryvEdited = (p) =>
      audits.some(
        (a) => a.entity_id === String(p.id) && a.summary.endsWith(THRYV_NOTE),
      );

    // ---- categories
    const catPlan = [];
    for (const wc of wpCats) {
      const name = decode(wc.name);
      const have = dbCats.find((c) => c.slug === wc.slug);
      if (!have) catPlan.push({ action: "create", slug: wc.slug, name, wc });
      else if (have.name !== name)
        catPlan.push({
          action: "rename",
          slug: wc.slug,
          name,
          from: have.name,
          wc,
        });
      else if (!have.seo_title && wc.count > 0)
        catPlan.push({ action: "seo", slug: wc.slug, name, wc });
    }
    const goneCats = dbCats
      .filter((c) => !wpCats.some((w) => w.slug === c.slug))
      .map((c) => c.slug);
    for (const cp of catPlan) {
      if (cp.action === "rename") continue;
      // The import took the archive's <title> / meta description (when WordPress serves one).
      const r = await get(`${ORIGIN}/blog/category/${cp.slug}/`);
      if (r.status === 200) {
        const $ = cheerio.load(r.body);
        cp.seoTitle = $("head > title").text().trim() || null;
        cp.seoDescription =
          $('meta[name="description"]').attr("content") || null;
      }
    }

    // ---- posts
    const wanted = wpPosts.filter((p) => !ONLY || ONLY.has(p.slug));
    if (ONLY)
      for (const s of ONLY)
        if (!wanted.some((p) => p.slug === s))
          console.warn(`  ! --only ${s}: not a published WordPress post`);
    console.log(`→ fetching ${wanted.length} post pages`);
    const results = [];
    let n = 0;
    await runPool(wanted, 4, async (wp) => {
      const url = `${ORIGIN}/blog/${wp.slug}/`;
      const r = await get(url);
      if (r.status !== 200) {
        results.push({ wp, error: `HTTP ${r.status} ${url}` });
        return;
      }
      const page = parsePage(r.body);
      if (
        !/\bsingle-post\b/.test(page.bodyClass) ||
        !page.html.includes("entry-content")
      ) {
        results.push({ wp, error: `unexpected page layout at ${url}` });
        return;
      }
      if (/\belementor-page\b/.test(page.bodyClass))
        page.styleRefs = await resolveStyles(page.styles);
      results.push({
        wp,
        row: derivePost(wp, page, (id) => wpCatSlug.get(id)),
      });
      if (++n % 25 === 0) console.log(`  ${n}/${wanted.length}`);
    });
    results.sort((a, b) => a.wp.slug.localeCompare(b.wp.slug));

    const plan = {
      create: [],
      update: [],
      unchanged: [],
      skipped: [],
      errors: [],
    };
    for (const res of results) {
      if (res.error) {
        plan.errors.push(res);
        continue;
      }
      const prev = bySlug.get(res.row.slug);
      if (!prev) {
        plan.create.push(res);
        continue;
      }
      const cur = { ...prev, categories: catsOf.get(prev.id) ?? [] };
      const changed = FIELDS.filter(
        (k) => norm(k, res.row[k]) !== norm(k, cur[k]),
      );
      res.prev = prev;
      res.changed = changed;
      if (!changed.length) plan.unchanged.push(res);
      else if (editedInAdmin(prev) && !FORCE.has(prev.slug))
        plan.skipped.push(res);
      else plan.update.push(res);
    }
    const wpSlugs = new Set(wpPosts.map((p) => p.slug));
    const notOnWp = ONLY ? [] : dbPosts.filter((p) => !wpSlugs.has(p.slug));

    // ---- report
    const tag = DRY ? "[dry run] " : "";
    console.log(`\n${tag}Categories`);
    for (const cp of catPlan)
      console.log(
        `  ${cp.action.padEnd(7)} ${cp.slug}${cp.action === "rename" ? `: "${cp.from}" → "${cp.name}"` : ` "${cp.name}" seo_title=${JSON.stringify(cp.seoTitle ?? null)}`}`,
      );
    if (!catPlan.length) console.log("  (no changes)");
    if (goneCats.length)
      console.log(`  not on WordPress (left alone): ${goneCats.join(", ")}`);
    console.log(
      `\n${tag}Posts: ${plan.create.length} new, ${plan.update.length} updated, ${plan.unchanged.length} unchanged, ${plan.skipped.length} skipped, ${plan.errors.length} errors`,
    );
    for (const r of plan.create)
      console.log(
        `  new      /blog/${r.row.slug}/  [${r.row.categories.join(", ")}]`,
      );
    for (const r of plan.update)
      console.log(
        `  updated  /blog/${r.row.slug}/  (${r.changed.join(", ")})${thryvEdited(r.prev) ? "  ← re-run migrate:thryv" : ""}`,
      );
    for (const r of plan.skipped)
      console.log(
        `  SKIPPED  /blog/${r.row.slug}/  edited in /admin since the import; WordPress differs in: ${r.changed.join(", ")} (use --force ${r.row.slug})`,
      );
    for (const r of plan.errors)
      console.log(`  ERROR    ${r.wp.slug}: ${r.error}`);
    for (const p of notOnWp)
      console.log(
        `  not published on WordPress (kept): /blog/${p.slug}/ (${p.status})`,
      );
    if (DIFF)
      for (const r of [...plan.update, ...plan.skipped]) {
        console.log(`\n  ── ${r.row.slug}`);
        const cur = { ...r.prev, categories: catsOf.get(r.prev.id) ?? [] };
        for (const k of r.changed)
          console.log(
            `     ${k}:\n       db: ${short(cur[k] instanceof Date ? cur[k].toISOString() : cur[k])}\n       wp: ${short(r.row[k])}`,
          );
      }

    if (DRY) {
      const pending = [...assets].filter(
        (a) => !existsSync(assetFile(decodeURIComponent(new URL(a).pathname))),
      );
      console.log(
        `\n[dry run] ${pending.length} referenced /wp-content/ files would be downloaded${pending.length ? ":\n  " + pending.join("\n  ") : ""}`,
      );
      return;
    }

    // ---- assets first, so a post never goes live with missing images
    console.log("\n→ downloading new /wp-content/ files");
    const a = await downloadAssets();
    console.log(
      `  ${a.fetched} downloaded, ${a.skipped} already present, ${a.failed} failed`,
    );

    // ---- write (one transaction)
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`${C}:sync-posts`],
      );
      for (const cp of catPlan) {
        if (cp.action === "create")
          await client.query(
            `INSERT INTO ${C}.categories (name, slug, seo_title, seo_description) VALUES ($1, $2, $3, $4)`,
            [
              cp.name,
              cp.slug,
              cp.seoTitle ?? null,
              cp.seoDescription ?? categoryDescription(cp.name, cp.slug),
            ],
          );
        else if (cp.action === "rename")
          await client.query(
            `UPDATE ${C}.categories SET name = $1, updated_at = now() WHERE slug = $2`,
            [cp.name, cp.slug],
          );
        else
          await client.query(
            `UPDATE ${C}.categories SET seo_title = COALESCE(seo_title, $1), seo_description = COALESCE(seo_description, $2), updated_at = now() WHERE slug = $3`,
            [cp.seoTitle ?? null, cp.seoDescription ?? null, cp.slug],
          );
      }
      const catId = new Map(
        (await client.query(`SELECT id, slug FROM ${C}.categories`)).rows.map(
          (r) => [r.slug, r.id],
        ),
      );

      const cols = [
        "title",
        "slug",
        "status",
        "published_at",
        "modified_at",
        "author",
        "tags",
        "read_time",
        "excerpt",
        "image_url",
        "image_alt",
        "image_meta",
        "legacy_assets",
        "html",
        "seo_title",
        "seo_description",
        "seo_keyword",
        "seo_noindex",
      ];
      const vals = (row) =>
        cols.map((k) =>
          k === "image_meta" || k === "legacy_assets"
            ? row[k]
              ? JSON.stringify(row[k])
              : null
            : row[k],
        );
      for (const r of [...plan.create, ...plan.update]) {
        let id;
        if (r.prev) {
          id = r.prev.id;
          const prev = (
            await client.query(
              `SELECT * FROM ${C}.posts WHERE id = $1 FOR UPDATE`,
              [id],
            )
          ).rows[0];
          await saveRevision(client, id, prev, catId);
          await client.query(
            `UPDATE ${C}.posts SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1}`,
            [...vals(r.row), id],
          );
        } else {
          id = (
            await client.query(
              `INSERT INTO ${C}.posts (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
              vals(r.row),
            )
          ).rows[0].id;
        }
        await client.query(
          `DELETE FROM ${C}.post_categories WHERE post_id = $1`,
          [id],
        );
        for (const [i, slug] of r.row.categories.entries())
          if (catId.has(slug))
            await client.query(
              `INSERT INTO ${C}.post_categories (post_id, category_id, position) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [id, catId.get(slug), i],
            );
        await client.query(
          `INSERT INTO ${C}.audit_log (user_id, action, entity, entity_id, summary) VALUES (NULL, $1, 'post', $2, $3)`,
          [
            r.prev ? "post.update" : "post.create",
            String(id),
            `${r.row.title} ${SYNC_NOTE}`.slice(0, 500),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    console.log(
      `\n✓ written: ${plan.create.length} new, ${plan.update.length} updated posts, ${catPlan.length} category changes`,
    );
    // WordPress HTML still links to Thryv / /book/ (new posts too) — always re-apply.
    if (plan.create.length || plan.update.length)
      console.log("! Now run:  cd ../backend && npm run migrate:thryv");
    await revalidate();
  } finally {
    await db.end();
  }
}

/** Revision of the previous state, in the shape cms/content.ts postInputOf() stores (same pruning as saveRevision). */
async function saveRevision(c, id, r) {
  const cats = (
    await c.query(
      `SELECT category_id FROM ${C}.post_categories WHERE post_id = $1 ORDER BY position`,
      [id],
    )
  ).rows.map((x) => x.category_id);
  const data = {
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
    categoryIds: cats,
    seo: {
      title: r.seo_title,
      description: r.seo_description,
      keyword: r.seo_keyword,
      imageId: r.seo_image_id,
      noindex: r.seo_noindex,
    },
  };
  await c.query(
    `INSERT INTO ${C}.revisions (entity, entity_id, data, user_id) VALUES ('post', $1, $2, NULL)`,
    [String(id), JSON.stringify(data)],
  );
  await c.query(
    `DELETE FROM ${C}.revisions WHERE entity = 'post' AND entity_id = $1 AND id NOT IN (
       SELECT id FROM ${C}.revisions WHERE entity = 'post' AND entity_id = $1 ORDER BY id DESC LIMIT 30)`,
    [String(id)],
  );
}

/** Same as backend cms/revalidate.ts: clear the website's "cms" cache. */
async function revalidate() {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret)
    return console.warn(
      "! REVALIDATE_SECRET not set — restart/revalidate the website to see the changes",
    );
  const url =
    process.env.REVALIDATE_URL ||
    `${(process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "")}/cms-revalidate/`;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "x-revalidate-secret": secret },
      signal: AbortSignal.timeout(10_000),
    });
    console.log(
      r.ok
        ? "✓ website cache refreshed"
        : `! website refresh failed: HTTP ${r.status}`,
    );
  } catch (e) {
    console.warn(`! website refresh failed: ${e.message}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Blocked ? "✗ " + e.message : e);
  process.exit(1);
});
