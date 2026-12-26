import type { NextConfig } from "next";
import path from "node:path";

// Settings: the project's single .env in the repo root. Values already set
// (e.g. by scripts/run.mjs or the server) win.
try {
  process.loadEnvFile(path.join(import.meta.dirname, "..", ".env"));
} catch {
  /* optional */
}

// The backend (backend/, Node.js) owns all data: CMS content and the admin API,
// bookings, payments and media files. The website only forwards these paths to it.
const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // WordPress URLs end in "/" — keep them identical so SEO rankings carry over.
  trailingSlash: true,
  // Only site pages get the "/" added (proxy.ts) — not /api/* (bookings, admin
  // API) or /admin/*, which would otherwise take an extra redirect per request.
  skipTrailingSlashRedirect: true,
  turbopack: { root: import.meta.dirname },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${BACKEND_URL}/api/:path*` },
      // Media lives in backend/media/ and is served by the backend API.
      {
        source: "/wp-content/uploads/:path*",
        destination: `${BACKEND_URL}/wp-content/uploads/:path*`,
      },
      {
        source: "/uploads/:path*",
        destination: `${BACKEND_URL}/uploads/:path*`,
      },
    ];
  },
  async headers() {
    // Baseline security headers for every page (no CSP: GTM / Meta Pixel and
    // the Thryv embeds load third-party scripts and frames).
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      { source: "/feed/", destination: "/blog/", permanent: true },
      // Old admin address (Payload CMS) → the admin panel.
      { source: "/cms/:path*", destination: "/admin/", permanent: false },
      { source: "/wp-admin/:path*", destination: "/", permanent: false },
      { source: "/wp-login.php", destination: "/", permanent: false },
      { source: "/home/", destination: "/", permanent: true },
      // Old Thryv booking page → our booking. Its ?room=a|b|event query is kept
      // and understood by the booking wizard.
      { source: "/book/", destination: "/booking/", permanent: true },
      // Rank Math sitemaps that Google Search Console already knows about.
      {
        source: "/sitemap_index.xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
      {
        source: "/:type(post|page|category)-sitemap:n(\\d*).xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
