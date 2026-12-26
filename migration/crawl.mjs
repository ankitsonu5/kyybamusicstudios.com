// WordPress → Next.js content migration for kyybamusicstudios.com
//
// Fetches every URL in the Rank Math sitemaps, extracts the rendered <main>,
// SEO metadata and per-page stylesheets, downloads every referenced asset
// (images, CSS, fonts) plus the full media library, and rewrites absolute
// site URLs to root-relative paths.
//
// Output:
//   ../backend/seed/pages/*.json      one file per URL     } WordPress crawl (archive; the
//   ../backend/seed/posts.json        blog index           } live content is in PostgreSQL
//   ../backend/seed/layout/*.html     header + footer      } schema "content")
//   ../backend/media/wp-content/uploads/  media library (served by the backend API)
//   ../frontend/public/wp-content/...     theme assets: CSS, fonts, JS (same paths)
//   ../frontend/content/styles, site.json inline styles + query-string page variants
//   ./raw/                                untouched HTML snapshots (gitignored)
//
// Usage: node crawl.mjs            (full run)
//        node crawl.mjs --no-media (skip downloading the full media library)

import * as cheerio from "cheerio";
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, readdir, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ORIGIN = "https://kyybamusicstudios.com";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "../frontend");
const PUBLIC = path.join(FRONTEND, "public");
const CONTENT = path.join(FRONTEND, "content");
const SEED = path.resolve(HERE, "../backend/seed");
const MEDIA = path.resolve(HERE, "../backend/media");
/** Where a downloaded /wp-content/... file goes: media library → backend, theme files → frontend. */
const assetFile = (urlPath) => path.join(/^\/wp-content\/uploads\//.test(urlPath) ? MEDIA : PUBLIC, urlPath);
const RAW = path.join(HERE, "raw");
const SKIP_MEDIA = process.argv.includes("--no-media");
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36";

// ---------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRetry(url, asText = true, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA },
        redirect: "follow",
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return asText ? await res.text() : Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i === tries - 1) {
        console.warn("  ✗ failed", url, e.message);
        return null;
      }
      await sleep(800 * (i + 1));
    }
  }
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    }),
  );
  return out;
}

const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  );

/** https://kyybamusicstudios.com/foo/bar/ -> "foo/bar" ("" for home) */
function routeOf(url) {
  return new URL(url).pathname.replace(/^\/|\/$/g, "");
}

// ------------------------------------------------------------- asset queue
const assets = new Set(); // absolute URLs on ORIGIN to download

function isLocalAsset(u) {
  return /^https?:\/\/kyybamusicstudios\.com\/(wp-content|wp-includes)\//.test(
    u,
  );
}

/** Normalise an asset reference found in HTML/CSS, queue it, return local path */
function queueAsset(ref, base = ORIGIN + "/") {
  if (!ref || ref.startsWith("data:") || ref.startsWith("#")) return ref;
  let abs;
  try {
    abs = new URL(ref.trim(), base).href;
  } catch {
    return ref;
  }
  if (!isLocalAsset(abs)) return ref;
  const u = new URL(abs);
  assets.add(u.origin + u.pathname);
  return u.pathname; // drop ?ver= query strings
}

function rewriteSrcset(v) {
  return v
    .split(",")
    .map((part) => {
      const [u, ...rest] = part.trim().split(/\s+/);
      return [queueAsset(u), ...rest].join(" ");
    })
    .join(", ");
}

/** Cloudflare email obfuscation decoder */
function cfDecode(hex) {
  const key = parseInt(hex.slice(0, 2), 16);
  let s = "";
  for (let i = 2; i < hex.length; i += 2)
    s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return s;
}

/** Rewrite absolute links to this site into root-relative ones */
function relLinks(html) {
  return html
    .replaceAll("https://kyybamusicstudios.com/", "/")
    .replaceAll("https:\\/\\/kyybamusicstudios.com\\/", "\\/")
    .replaceAll("http://kyybamusicstudios.com/", "/");
}

// Scripts we drop: tracking pixels, WP plugin bootstraps that no longer exist.
const DROP_SCRIPT =
  /fbq\(|FacebookSignal|facebookSignalConfig|fluent_form|fluentForm|fluentform|pum_vars|wpcf7|ewww|eio_lazy|lazyloadRunObserver|jQuery\(document\)\.ready|flatpickr|gtag\(|googletagmanager|nfRadio|wpformsAjax/;

/** Clean a cheerio fragment in-place; returns list of inline scripts worth keeping */
function cleanFragment($, root) {
  const keptScripts = [];

  // EWWW lazy-load: real src lives in data-src / data-srcset
  root.find("[data-src]").each((_, el) => {
    const $el = $(el);
    const tag = el.tagName?.toLowerCase();
    const v = $el.attr("data-src");
    if (
      tag === "img" ||
      tag === "iframe" ||
      tag === "source" ||
      tag === "video"
    ) {
      $el.attr("src", v);
      $el.removeAttr("data-src");
    }
  });
  root.find("[data-srcset]").each((_, el) => {
    $(el).attr("srcset", $(el).attr("data-srcset")).removeAttr("data-srcset");
  });
  root.find("[data-sizes]").each((_, el) => {
    const v = $(el).attr("data-sizes");
    $(el)
      .attr("sizes", v === "auto" ? "100vw" : v)
      .removeAttr("data-sizes");
  });
  root.find("[data-back]").each((_, el) => {
    const $el = $(el);
    const bg = $el.attr("data-back");
    $el
      .attr("style", `${$el.attr("style") || ""};background-image:url(${bg})`)
      .removeAttr("data-back");
  });
  root.find("img, iframe").each((_, el) => {
    const $el = $(el);
    $el
      .removeClass("lazyload lazyloaded")
      .removeAttr("data-eio")
      .removeAttr("data-eio-rwidth")
      .removeAttr("data-eio-rheight");
    if (el.tagName === "img" && !$el.attr("loading"))
      $el.attr("loading", "lazy");
  });
  root.find("noscript").each((_, el) => {
    // EWWW duplicates every <img> inside <noscript>; drop those copies.
    if (/<img/i.test($(el).html() || "")) $(el).remove();
  });

  // Cloudflare email protection
  root.find("[data-cfemail]").each((_, el) => {
    const email = cfDecode($(el).attr("data-cfemail"));
    $(el).replaceWith(email);
  });
  root.find('a[href*="/cdn-cgi/l/email-protection"]').each((_, el) => {
    const h = $(el).attr("href");
    const hex = h.split("#")[1];
    if (hex) $(el).attr("href", "mailto:" + cfDecode(hex));
  });

  // Scripts
  root.find("script").each((_, el) => {
    const $el = $(el);
    const type = $el.attr("type") || "";
    let src = $el.attr("src") || "";
    let code = $el.html() || "";
    if (src.startsWith("data:text/javascript;base64,")) {
      code = Buffer.from(src.split(",")[1], "base64").toString("utf8");
      src = "";
    }
    if (type === "application/ld+json") return; // keep structured data inline
    if (
      !src &&
      code.trim() &&
      !DROP_SCRIPT.test(code) &&
      !/^text\/template/.test(type)
    )
      keptScripts.push(code);
    $el.remove();
  });

  // Asset URLs
  root
    .find("[src]")
    .each((_, el) => $(el).attr("src", queueAsset($(el).attr("src"))));
  root
    .find("[srcset]")
    .each((_, el) => $(el).attr("srcset", rewriteSrcset($(el).attr("srcset"))));
  root
    .find("[poster]")
    .each((_, el) => $(el).attr("poster", queueAsset($(el).attr("poster"))));
  root.find("a[href]").each((_, el) => {
    const h = $(el).attr("href");
    if (/\/wp-content\/uploads\//.test(h)) $(el).attr("href", queueAsset(h));
  });
  root.find("[style]").each((_, el) => {
    $(el).attr("style", rewriteCssUrls($(el).attr("style"), ORIGIN + "/"));
  });
  root.find("[data-img], [data-src], [data-bg], [data-image]").each((_, el) => {
    for (const a of ["data-img", "data-src", "data-bg", "data-image"]) {
      const v = $(el).attr(a);
      if (v && /^(https?:)?\/\/kyybamusicstudios\.com|^\/wp-content/.test(v))
        $(el).attr(a, queueAsset(v));
    }
  });
  root.find("style").each((_, el) => {
    $(el).text(rewriteCssUrls($(el).html() || "", ORIGIN + "/"));
  });

  // Remove the Popup Maker booking popup markup & WP admin artefacts
  root.find(".pum, .pum-overlay, #wpadminbar").remove();

  return keptScripts;
}

function rewriteCssUrls(css, base) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, ref) => {
    if (ref.startsWith("data:")) return m;
    const local = queueAsset(ref, base);
    return `url(${q}${local}${q})`;
  });
}

// ------------------------------------------------------------ stylesheets
const cssDone = new Map(); // abs url -> local path

async function downloadCss(href) {
  const abs = new URL(href, ORIGIN + "/").href;
  const u = new URL(abs);
  if (u.hostname !== "kyybamusicstudios.com") return abs; // external (Google Fonts)
  const key = u.origin + u.pathname;
  if (cssDone.has(key)) return cssDone.get(key);
  const local = u.pathname;
  cssDone.set(key, local);
  const css = await fetchRetry(abs);
  if (css == null) return local;
  let out = rewriteCssUrls(css, key);
  // @import inside CSS
  const imports = [
    ...out.matchAll(/@import\s+(?:url\()?['"]?([^'")\s]+)['"]?\)?/g),
  ].map((m) => m[1]);
  for (const imp of imports) {
    const l = await downloadCss(new URL(imp, key).href);
    out = out.replace(imp, l);
  }
  const file = assetFile(local);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, relLinks(out));
  return local;
}

// ------------------------------------------------------------- page parse
const inlineStyleStore = new Map(); // hash -> css

async function processPage(url, routeOverride) {
  const html = await fetchRetry(url);
  if (!html) return null;
  const route = routeOverride ?? routeOf(url);
  const rawFile = path.join(RAW, route || "_home", "index.html");
  await mkdir(path.dirname(rawFile), { recursive: true });
  await writeFile(rawFile, html);

  const $ = cheerio.load(html);

  // --- head: SEO
  const meta = (sel, attr = "content") => $(sel).attr(attr) || undefined;
  const seo = {
    title: $("head > title").text().trim(),
    description: meta('meta[name="description"]'),
    robots: meta('meta[name="robots"]'),
    canonical: meta('link[rel="canonical"]', "href"),
    og: {},
    twitter: {},
  };
  $('meta[property^="og:"], meta[property^="article:"]').each((_, el) => {
    seo.og[$(el).attr("property")] = $(el).attr("content");
  });
  $('meta[name^="twitter:"]').each((_, el) => {
    seo.twitter[$(el).attr("name")] = $(el).attr("content");
  });
  for (const k of ["og:image", "twitter:image"]) {
    const bag = k.startsWith("og") ? seo.og : seo.twitter;
    if (bag[k]) queueAsset(bag[k]); // keep absolute URL, but make sure the file exists locally
  }
  const jsonLd = $('head script[type="application/ld+json"]')
    .map((_, el) => $(el).html())
    .get();

  // --- stylesheets + inline <style> blocks, in document order (cascade matters).
  // Entries: "/local.css", "https://external.css" or "inline:<hash>" (content/styles/<hash>.css)
  const styles = [];
  for (const el of $('link[rel="stylesheet"], head style').toArray()) {
    if (el.tagName === "link") {
      const href = $(el).attr("href");
      if (href) styles.push(await downloadCss(href));
      continue;
    }
    const css = rewriteCssUrls($(el).html() || "", ORIGIN + "/");
    if (!css.trim()) continue;
    const h = createHash("sha1").update(css).digest("hex").slice(0, 12);
    inlineStyleStore.set(h, relLinks(css));
    styles.push("inline:" + h);
  }

  const bodyClass = $("body").attr("class") || "";

  // --- body: main content
  const $main = $("main").first();
  let mainHtml = "";
  let scripts = [];
  if ($main.length) {
    scripts = cleanFragment($, $main);
    mainHtml = $main.html();
  }
  // Scripts that live after </main> in the body but are page specific (e.g. scrolly)
  $("body > script").each((_, el) => {
    let src = $(el).attr("src") || "";
    if (!src.startsWith("data:text/javascript;base64,")) return;
    const code = Buffer.from(src.split(",")[1], "base64").toString("utf8");
    if (/data-scrolly|kyyba-scrolly/.test(code)) scripts.push(code);
  });

  const page = {
    url: routeOverride ? new URL(url).pathname + new URL(url).search : "/" + (route ? route + "/" : ""),
    route,
    seo,
    jsonLd,
    bodyClass,
    styles,
    html: relLinks(mainHtml),
    scripts: scripts.map(relLinks),
  };

  return { page, $ };
}

// ------------------------------------------------------- query variants
/**
 * Some theme templates render server-side from a query string:
 * /consulting/?svc=ai-workshop and /book/?room=b switch the heading, active tab
 * and booking embed. Each variant is stored as its own prerendered page at
 * "<route>/_<param>/<value>"; frontend/proxy.ts rewrites the query URL onto it.
 * site.json gets { variants: { "<route>": { "<param>": [values] } } }.
 */
const VARIANT_PARAMS = ["svc", "room"];
async function crawlVariants(pages) {
  const variants = {};
  for (const page of pages) {
    if (/\/_[a-z]+\//.test(page.route)) continue;
    const self = "/" + (page.route ? page.route + "/" : "");
    for (const param of VARIANT_PARAMS) {
      const values = new Set();
      for (const m of page.html.matchAll(/href="([^"]+)"/g)) {
        const u = new URL(m[1].replaceAll("&amp;", "&"), ORIGIN);
        const v = u.searchParams.get(param);
        if (u.origin === ORIGIN && u.pathname === self && v && /^[a-z0-9-]+$/.test(v)) values.add(v);
      }
      if (!values.size) continue;
      (variants[page.route] ??= {})[param] = [...values];
      await pool([...values], 4, async (v) => {
        const route = `${page.route}/_${param}/${v}`;
        const r = await processPage(`${ORIGIN}${self}?${param}=${v}`, route);
        if (!r) throw new Error("variant fetch failed: " + route);
        await writeFile(path.join(SEED, "pages", route.replaceAll("/", "__") + ".json"), JSON.stringify(r.page, null, 1));
      });
      console.log(`✓ ${page.route}: ${values.size} ?${param}= variants`);
    }
  }
  return variants;
}

async function writeInlineStyles() {
  await mkdir(path.join(CONTENT, "styles"), { recursive: true });
  for (const [h, css] of inlineStyleStore)
    await writeFile(path.join(CONTENT, "styles", h + ".css"), css);
}

// ---------------------------------------------------------------- layout
async function extractLayout($) {
  const $header = $("header.nav").first();
  const $mob = $("#mob-nav").first();
  const $footer = $("footer.site-footer").first();
  const footerStyle = $footer.prev("style");

  const parts = { header: $header, mobnav: $mob, footer: $footer };
  const out = {};
  for (const [k, $el] of Object.entries(parts)) {
    cleanFragment($, $el);
    out[k] = relLinks($.html($el));
  }
  out.footer = (footerStyle.length ? $.html(footerStyle) : "") + out.footer;
  await mkdir(path.join(SEED, "layout"), { recursive: true });
  await writeFile(
    path.join(SEED, "layout", "header.html"),
    out.header + "\n" + out.mobnav,
  );
  await writeFile(path.join(SEED, "layout", "footer.html"), out.footer);

  // GTM id, theme bootstrap, body-level inline styles
  const gtm = ($.html().match(/GTM-[A-Z0-9]+/) || [])[0];
  return { gtm };
}

// ------------------------------------------------------------- REST data
async function restAll(type, fields) {
  const items = [];
  for (let p = 1; ; p++) {
    const res = await fetch(
      `${ORIGIN}/wp-json/wp/v2/${type}?per_page=100&page=${p}${fields ? "&_fields=" + fields : ""}`,
      {
        headers: { "user-agent": UA },
      },
    );
    if (!res.ok) break;
    const batch = await res.json();
    items.push(...batch);
    const total = Number(res.headers.get("x-wp-totalpages") || 1);
    if (p >= total) break;
  }
  return items;
}

// ------------------------------------------------------------------ main
async function main() {
  await mkdir(path.join(SEED, "pages"), { recursive: true });

  // `node crawl.mjs --variants-only`: refresh query variants of already-crawled pages.
  if (process.argv.includes("--variants-only")) {
    const dir = path.join(SEED, "pages");
    const pages = [];
    for (const f of await readdir(dir)) if (f.endsWith(".json")) pages.push(JSON.parse(await readFile(path.join(dir, f), "utf8")));
    const sitePath = path.join(CONTENT, "site.json");
    const site = JSON.parse(await readFile(sitePath, "utf8"));
    site.variants = await crawlVariants(pages);
    await writeInlineStyles();
    await writeFile(sitePath, JSON.stringify(site, null, 1));
    return;
  }

  // 1. URL list
  const index = await fetchRetry(`${ORIGIN}/sitemap_index.xml`);
  const sitemaps = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const urls = new Set([ORIGIN + "/"]);
  for (const sm of sitemaps) {
    const xml = await fetchRetry(sm);
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g))
      if (!/\/wp-content\//.test(m[1])) urls.add(m[1]);
  }
  // Theme-template pages that may be missing from the sitemap
  for (const p of [
    "book",
    "blog",
    "gallery",
    "podcast",
    "event-loft",
    "studio-a",
    "consulting",
    "game-day-mixer",
    "contact",
    "pricing",
    "services",
    "about",
  ]) {
    urls.add(`${ORIGIN}/${p}/`);
  }
  console.log(`→ ${urls.size} URLs`);

  // 2. Pages
  let layoutInfo = null;
  const manifest = [];
  const pagesWritten = [];
  const seen = new Set();
  let queue = [...urls];
  while (queue.length) {
    queue.forEach((u) => seen.add(u));
    const discovered = new Set();
    await pool(queue, 6, async (url) => {
      const r = await processPage(url);
      if (!r) return;
      const { page, $ } = r;
      if (page.route === "") layoutInfo = await extractLayout($);
      const file = path.join(
        SEED,
        "pages",
        (page.route || "index").replaceAll("/", "__") + ".json",
      );
      await writeFile(file, JSON.stringify(page, null, 1));
      manifest.push({ route: page.route, title: page.seo.title });
      pagesWritten.push(page);
      // Archive pagination (/blog/page/2/, /blog/category/x/page/3/) isn't in the sitemap
      for (const m of page.html.matchAll(/href="(\/[^"]*\/page\/\d+\/)"/g)) {
        const abs = ORIGIN + m[1];
        if (!seen.has(abs)) discovered.add(abs);
      }
      process.stdout.write(".");
    });
    queue = [...discovered];
    if (queue.length) console.log(`\n→ ${queue.length} paginated archive URLs`);
  }
  console.log(`\n✓ ${manifest.length} pages`);

  // 2b. Query-string variants (e.g. /consulting/?svc=…)
  const variants = await crawlVariants(pagesWritten);

  // 3. Inline styles
  await writeInlineStyles();

  // 4. Blog index from REST
  const [posts, categories, media] = await Promise.all([
    restAll(
      "posts",
      "id,slug,date,modified,title,excerpt,categories,featured_media,link",
    ),
    restAll("categories", "id,name,slug,count,parent"),
    restAll("media", "id,source_url,alt_text,media_details,mime_type"),
  ]);
  const mediaById = new Map(media.map((m) => [m.id, m]));
  const postIndex = posts.map((p) => {
    const m = mediaById.get(p.featured_media);
    return {
      id: p.id,
      slug: p.slug,
      route: routeOf(p.link),
      date: p.date,
      modified: p.modified,
      title: p.title.rendered,
      excerpt: relLinks(p.excerpt.rendered),
      categories: p.categories,
      image: m ? queueAsset(m.source_url) : null,
      imageAlt: m?.alt_text || "",
    };
  });
  await writeFile(
    path.join(SEED, "posts.json"),
    JSON.stringify(postIndex, null, 1),
  );
  await writeFile(
    path.join(SEED, "categories.json"),
    JSON.stringify(categories, null, 1),
  );
  await writeFile(
    path.join(CONTENT, "site.json"),
    JSON.stringify(
      {
        origin: ORIGIN,
        gtm: layoutInfo?.gtm || null,
        pages: manifest.sort((a, b) => a.route.localeCompare(b.route)),
        variants,
      },
      null,
      1,
    ),
  );
  console.log(
    `✓ ${posts.length} posts, ${categories.length} categories, ${media.length} media`,
  );

  // 5. Full media library (originals + every generated size)
  if (!SKIP_MEDIA) {
    for (const m of media) {
      queueAsset(m.source_url);
      for (const s of Object.values(m.media_details?.sizes || {}))
        if (s.source_url) queueAsset(s.source_url);
    }
  }

  // 6. Download assets
  const list = [...assets];
  console.log(`→ downloading ${list.length} assets`);
  let done = 0,
    failed = 0;
  await pool(list, 10, async (abs) => {
    const file = assetFile(decodeURIComponent(new URL(abs).pathname));
    if (await exists(file)) return done++;
    const buf = await fetchRetry(abs, false, 3);
    if (!buf) return failed++;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buf);
    if (++done % 100 === 0) console.log(`  ${done}/${list.length}`);
  });
  console.log(`✓ assets: ${done} ok, ${failed} failed`);
}

// Helpers shared with sync-posts.mjs (which re-imports blog posts from live WordPress).
export { ORIGIN, UA, MEDIA, assets, assetFile, cleanFragment, exists, fetchRetry, pool, queueAsset, relLinks, restAll, rewriteCssUrls, routeOf };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
