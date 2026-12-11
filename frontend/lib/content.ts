import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cacheLife } from "next/cache";

// Shapes and helpers for pages rendered with the WordPress theme's markup.
// The content itself lives in the CMS (lib/cms.ts); the theme's inline
// stylesheets stay as files in content/styles/.

const CONTENT_DIR = path.join(process.cwd(), "content");

export type PageSeo = {
  title: string;
  description?: string;
  robots?: string;
  canonical?: string;
  og: Record<string, string>;
  twitter: Record<string, string>;
};

export type LegacyPage = {
  url: string;
  route: string;
  seo: PageSeo;
  jsonLd: string[];
  bodyClass: string;
  /** "/local.css", "https://external.css" or "inline:<hash>", in document order */
  styles: string[];
  html: string;
  scripts: string[];
};

/**
 * The theme marks every image loading="lazy", including the hero image in the
 * first section — usually the page's Largest Contentful Paint. Load that one
 * eagerly at high priority so it no longer waits for layout.
 */
export function prioritizeHeroImage(html: string): string {
  // Above the fold = the first two sections (a page header is often its own section).
  const first = html.indexOf("</section>");
  const second = first === -1 ? -1 : html.indexOf("</section>", first + 1);
  const match = /<img\b[^>]*>/i.exec(html);
  if (!match || (second !== -1 && match.index > second)) return html;
  const tag = match[0];
  if (!/\ssrc="(?!data:)[^"]+"/i.test(tag)) return html;
  const hero = tag
    .replace(/\sloading="[^"]*"/i, "")
    .replace(/\sfetchpriority="[^"]*"/i, "")
    .replace(/^<img\b/i, '<img loading="eager" fetchpriority="high"');
  return html.slice(0, match.index) + hero + html.slice(match.index + tag.length);
}

export async function getInlineStyle(hash: string): Promise<string> {
  "use cache";
  cacheLife("max");
  if (!/^[a-f0-9]{12}$/.test(hash)) return "";
  return readFile(
    path.join(CONTENT_DIR, "styles", hash + ".css"),
    "utf8",
  ).catch(() => "");
}
