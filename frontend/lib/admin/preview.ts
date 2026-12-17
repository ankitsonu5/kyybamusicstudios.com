/**
 * Builds the HTML document shown in the admin's preview iframes: the page's
 * WordPress stylesheets, its body class and the page body inside <main>, like
 * the public site renders it (app/(site)/[[...slug]]/page.tsx). No scripts —
 * the iframes are sandboxed without allow-scripts.
 */

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** URL of a page stylesheet entry (`/x.css`, `https://…`, `inline:<hash>`), or null if unusable. */
export function styleHref(entry: string): string | null {
  if (entry.startsWith("inline:")) {
    const hash = entry.slice(7);
    return /^[a-f0-9]{12}$/.test(hash) ? `/admin/legacy-css/${hash}/` : null;
  }
  if (entry.startsWith("/") && !entry.startsWith("//")) return entry;
  if (entry.startsWith("https://")) return entry;
  return null;
}

/** Admin-only CSS: theme JS doesn't run in the preview, so show what it would animate in. */
const ADMIN_CSS = `
.reveal{opacity:1!important;transform:none!important;transition:none!important}
html{scroll-behavior:auto!important}
`;

export function previewDocument({
  styles,
  bodyClass,
  html,
  extraCss = "",
}: {
  styles: string[];
  bodyClass: string;
  html: string;
  extraCss?: string;
}): string {
  const links = styles
    .map(styleHref)
    .filter((h): h is string => !!h)
    .map((h) => `<link rel="stylesheet" href="${esc(h)}">`)
    .join("\n");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `<!DOCTYPE html>
<html lang="en-US" data-theme="dark" class="js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${origin ? `<base href="${esc(origin)}/">` : ""}
${links}
<style id="kyyba-admin-preview">${ADMIN_CSS}${extraCss}</style>
</head>
<body class="${esc(bodyClass)}"><main>${html}</main></body>
</html>`;
}

/** Marker comment put between sections in the live preview to map clicks back to sections. */
export const MARKER_PREFIX = "kyyba-section:";
