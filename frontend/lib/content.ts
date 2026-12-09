import "server-only";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { cacheLife } from "next/cache";

// Content migrated from WordPress by ../migration/crawl.mjs.
// Each page is a JSON file holding the rendered <main> HTML plus SEO data.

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

export type PostSummary = {
  id: number;
  slug: string;
  route: string;
  date: string;
  modified: string;
  title: string;
  excerpt: string;
  categories: number[];
  image: string | null;
  imageAlt: string;
};

const fileFor = (route: string) =>
  path.join(
    CONTENT_DIR,
    "pages",
    (route || "index").replaceAll("/", "__") + ".json",
  );

/** Strip HTML comments (WP leaves commented-out markup with large base64 blobs). */
const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

export async function getPage(route: string): Promise<LegacyPage | null> {
  "use cache";
  cacheLife("max");
  // Only allow simple slug paths — never let a URL escape the content dir.
  if (!/^[a-z0-9\-_/]*$/i.test(route) || route.includes("..")) return null;
  try {
    const page = JSON.parse(
      await readFile(fileFor(route), "utf8"),
    ) as LegacyPage;
    page.html = stripComments(page.html);
    return page;
  } catch {
    return null;
  }
}

export async function listRoutes(): Promise<string[]> {
  "use cache";
  cacheLife("max");
  const files = await readdir(path.join(CONTENT_DIR, "pages"));
  return files
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .map((f) => (f === "index" ? "" : f.replaceAll("__", "/")));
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

export async function getLayoutPart(
  name: "header" | "footer",
): Promise<string> {
  "use cache";
  cacheLife("max");
  return stripComments(
    await readFile(path.join(CONTENT_DIR, "layout", name + ".html"), "utf8"),
  );
}

export async function getPosts(): Promise<PostSummary[]> {
  "use cache";
  cacheLife("max");
  return JSON.parse(
    await readFile(path.join(CONTENT_DIR, "posts.json"), "utf8"),
  );
}

/** Styles every page shares — loaded once from the root layout. */
export async function getSharedStyles(): Promise<string[]> {
  "use cache";
  cacheLife("max");
  const home = await getPage("");
  return home?.styles ?? [];
}
