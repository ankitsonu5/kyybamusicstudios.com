// Monday Madness page: the designer's HTML/CSS/JS (UI only) served at /monday-madness/,
// with the site's ads tracking (GTM + Meta Pixel) injected in production.
// Its CSS, script and artwork stay static files in public/monday-madness/.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { GTM_ID, META_PIXEL_ID, TRACKING_ENABLED, gtmSnippet, pixelSnippet } from "@/lib/tracking";

const TEMPLATE = path.join(process.cwd(), "content", "monday-madness.html");
let html: Promise<string> | undefined;

function render() {
  return readFile(TEMPLATE, "utf8").then((page) => {
    if (!TRACKING_ENABLED) return page;
    const tags = [GTM_ID && `<script>${gtmSnippet(GTM_ID)}</script>`, META_PIXEL_ID && `<script>${pixelSnippet(META_PIXEL_ID)}</script>`]
      .filter(Boolean)
      .join("\n");
    return page.replace("</head>", `${tags}\n</head>`);
  });
}

export async function GET() {
  html ??= render();
  return new Response(await html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate" },
  });
}
