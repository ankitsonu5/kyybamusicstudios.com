import { NextResponse, type NextRequest } from "next/server";
import site from "./content/site.json";

// All migrated WordPress routes are prerendered. Because the catch-all route
// streams, an unknown slug would otherwise answer "200 + not found UI"
// (a soft 404 that hurts SEO). Answer a real 404 here instead.
const KNOWN = new Set(site.pages.map((p) => "/" + (p.route ? p.route + "/" : "")));
const APP_ROUTES = /^\/(booking|page-not-found)(\/|$)/;

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (KNOWN.has(pathname) || APP_ROUTES.test(pathname)) return NextResponse.next();
  // Let trailing-slash redirects happen first (/about -> /about/)
  if (!pathname.endsWith("/") && KNOWN.has(pathname + "/")) return NextResponse.next();
  // Serve the prerendered 404 page with a real 404 status.
  const page = await fetch(new URL("/page-not-found/", req.url));
  return new NextResponse(page.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
}

export const config = {
  // Skip Next internals, the API proxy, migrated assets and any file with an extension.
  matcher: ["/((?!_next/|api/|wp-content/|wp-includes/|.*\\.[a-zA-Z0-9]+$).*)"],
};
