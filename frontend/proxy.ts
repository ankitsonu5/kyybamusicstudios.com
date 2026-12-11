import { NextResponse, type NextRequest } from "next/server";
import { readdirSync } from "node:fs";
import path from "node:path";
import site from "./content/site.json";

// Pages come from the CMS and are prerendered. Because the catch-all route
// streams, an unknown slug would otherwise answer "200 + not found UI"
// (a soft 404 that hurts SEO). Answer a real 404 here instead, using the
// route list the CMS publishes at /site-index (refreshed every few seconds,
// so new posts and redirects work right after saving them in /admin).
const APP_ROUTES = /^\/(booking|monday-madness|page-not-found)(\/|$)/;
const INDEX_TTL = 5_000;
type SiteIndex = {
  known: Set<string>;
  redirects: Record<string, [string, number]>;
};
let index: { at: number; value: Promise<SiteIndex> } | null = null;

function siteIndex(origin: string): Promise<SiteIndex> {
  if (!index || Date.now() - index.at > INDEX_TTL) {
    const value = fetch(new URL("/site-index/", origin), { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(`site-index ${r.status}`);
        return r.json() as Promise<{
          routes: string[];
          redirects: SiteIndex["redirects"];
        }>;
      })
      .then((j) => ({ known: new Set(j.routes), redirects: j.redirects }));
    // Keep serving the previous index if a refresh fails.
    const previous = index?.value;
    index = {
      at: Date.now(),
      value: previous ? value.catch(() => previous) : value,
    };
    value.catch(() => {
      index = previous ? { at: 0, value: previous } : null;
    });
  }
  return index.value;
}

// Pages WordPress rendered from a query string (/consulting/?svc=ai-workshop,
// /book/?room=b). Each variant is prerendered at /<route>/_<param>/<value>/
// (see migration/crawl.mjs).
const VARIANTS = new Map(
  Object.entries(
    (site as { variants?: Record<string, Record<string, string[]>> })
      .variants ?? {},
  ).map(([route, params]) => [
    "/" + (route ? route + "/" : ""),
    Object.entries(params).map(
      ([param, values]) => [param, new Set(values)] as const,
    ),
  ]),
);

// Every file in public/. A URL with a file extension that isn't one of them (old
// WordPress .php URLs, deleted images) gets a real 404 instead of a 200 soft 404.
const PUBLIC_DIR = path.join(process.cwd(), "public");
const PUBLIC_FILES = new Set(
  readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map(
      (e) =>
        "/" +
        path
          .relative(PUBLIC_DIR, path.join(e.parentPath, e.name))
          .split(path.sep)
          .join("/"),
    ),
);
// Files Next.js generates itself.
const GENERATED_FILES = /^\/(sitemap\.xml|robots\.txt|favicon\.ico)$/;

export async function proxy(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  if (/\.[a-zA-Z0-9]+$/.test(pathname)) {
    if (
      GENERATED_FILES.test(pathname) ||
      PUBLIC_FILES.has(decodeURIComponent(pathname))
    )
      return NextResponse.next();
    return notFound(req);
  }
  // Site pages always end in "/" (WordPress URLs). Done here rather than by
  // Next.js so that /api/* and /admin/* (not matched by this proxy) keep theirs.
  if (!pathname.endsWith("/")) {
    // A plain URL: NextURL would drop the slash again (trailingSlash config).
    const url = new URL(req.url);
    url.pathname += "/";
    return NextResponse.redirect(url.toString(), 308);
  }
  for (const [param, values] of VARIANTS.get(pathname) ?? []) {
    const value = searchParams.get(param);
    if (value && values.has(value))
      return NextResponse.rewrite(
        new URL(`${pathname}_${param}/${value}/${req.nextUrl.search}`, req.url),
      );
  }
  // Variant pages are only reachable through their query URL.
  if (/\/_[a-z]+\//.test(pathname)) return notFound(req);
  if (APP_ROUTES.test(pathname)) return NextResponse.next();
  const site = await siteIndex(req.nextUrl.origin).catch((e) => {
    console.error("proxy: route index unavailable", e);
    return null;
  });
  if (!site) return NextResponse.next(); // never take the site down over the index
  const { known, redirects } = site;
  const withSlash = pathname.endsWith("/") ? pathname : pathname + "/";
  // Redirects managed in the CMS (they win over a page at the same URL).
  const redirect = redirects[withSlash];
  if (redirect)
    return NextResponse.redirect(
      new URL(redirect[0], req.url),
      redirect[1] === 302 ? 302 : 301,
    );
  if (known.has(pathname)) return NextResponse.next();
  // Old post URLs without /blog/ (WordPress redirected these; blog posts link to them).
  const post = "/blog" + withSlash;
  if (/^\/[a-z0-9-]+\/?$/.test(pathname) && known.has(post))
    return NextResponse.redirect(new URL(post, req.url), 301);
  return notFound(req);
}

/** Serve the prerendered 404 page with a real 404 status. */
async function notFound(req: NextRequest) {
  const page = await fetch(new URL("/page-not-found/", req.url));
  return new NextResponse(page.body, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export const config = {
  // Skip Next internals and the API proxy.
  // Static files are checked too (cheap in-memory lookup) so missing ones 404.
  // Backend paths (API, CMS, media files), the admin panel (/admin) and internal
  // endpoints are not site pages.
  matcher: [
    "/((?!_next/|api/|admin/|admin$|cms/|cms$|uploads/|wp-content/uploads/|site-index|cms-revalidate).*)",
  ],
};
