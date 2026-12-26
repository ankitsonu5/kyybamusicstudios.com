// Monday Madness page: the designer's HTML/CSS/JS (UI only) served at /monday-madness/,
// with the site's ads tracking (GTM + Meta Pixel) injected in production.
// Its CSS, script and artwork stay static files in public/monday-madness/.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { GTM_IDS, META_PIXEL_ID, TRACKING_ENABLED, gtmNoscriptUrl, gtmSnippet, pixelSnippet } from "@/lib/tracking";

const TEMPLATE = path.join(process.cwd(), "content", "monday-madness.html");
let html: Promise<string> | undefined;

function render() {
  return readFile(TEMPLATE, "utf8").then((page) => {
    if (!TRACKING_ENABLED) return page;
    const tags = [...GTM_IDS.map((id) => `<script>${gtmSnippet(id)}</script>`), META_PIXEL_ID && `<script>${pixelSnippet(META_PIXEL_ID)}</script>`]
      .filter(Boolean)
      .join("\n");
    const noscript = GTM_IDS.map(
      (id) => `<noscript><iframe src="${gtmNoscriptUrl(id)}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`,
    ).join("");
    return page.replace("</head>", `${tags}\n</head>`).replace(/<body([^>]*)>/, `<body$1>${noscript}`);
  });
}

export async function GET() {
  html ??= render();
  return new Response(await html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate" },
  });
}
