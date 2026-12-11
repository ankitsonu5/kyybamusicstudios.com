import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import type { BlogSetting, Category, Media, Page, Post, PostSummary, Redirect, SiteLayout } from "./cms-types";
import { prioritizeHeroImage, type LegacyPage } from "./content";

// Everything the site reads from the CMS: the backend's public content API
// (/api/content/*, backend/src/cms/public.ts). It only returns published
// content. All reads are cached under the "cms" tag; every save in the admin
// clears it (app/cms-revalidate).

export const SITE = (
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://kyybamusicstudios.com"
).replace(/\/$/, "");
export const ROBOTS_INDEX =
  "follow, index, max-snippet:-1, max-video-preview:-1, max-image-preview:large";
export const ROBOTS_NOINDEX = "noindex, follow";

const CONTENT_API = `${(process.env.BACKEND_URL ?? "http://localhost:4000").replace(/\/$/, "")}/api/content`;

/** GET /api/content/<path>; null on 404 when allowed. */
async function api<T>(path: string, opts: { allow404?: boolean } = {}): Promise<T> {
  const res = await fetch(`${CONTENT_API}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (res.status === 404 && opts.allow404) return null as T;
  if (!res.ok) throw new Error(`Content API ${res.status} for ${path}`);
  return res.json() as Promise<T>;
}

/** Images uploaded in the CMS are served by the backend at /uploads/<file>. */
export const mediaUrl = (filename?: string | null) => (filename ? `/uploads/${encodeURIComponent(filename)}` : undefined);
export const asMedia = (
  m: number | Media | null | undefined,
): Media | undefined => (m && typeof m === "object" ? m : undefined);

const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

// ── Pages ───────────────────────────────────────────────────────────────────

export async function getPage(route: string): Promise<LegacyPage | null> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  if (!/^[a-z0-9\-_/]*$/i.test(route) || route.includes("..")) return null;
  const page = await api<Page | null>(`pages?route=${encodeURIComponent(route)}`, { allow404: true });
  return page ? toLegacyPage(page) : null;
}

function toLegacyPage(p: Page): LegacyPage {
  const meta = (p.meta ?? {}) as {
    canonical?: string;
    og?: Record<string, string>;
    twitter?: Record<string, string>;
  };
  const url = `${SITE}/${p.route ? p.route + "/" : ""}`;
  const title = p.seo?.title || p.title;
  const description = p.seo?.description || undefined;
  const og: Record<string, string> = {
    ...(meta.og ?? {
      "og:locale": "en_US",
      "og:type": "website",
      "og:site_name": "Kyyba Music Studios",
      "og:url": url,
    }),
    "og:title": title,
  };
  const twitter: Record<string, string> = {
    "twitter:card": "summary_large_image",
    ...(meta.twitter ?? {}),
    "twitter:title": title,
  };
  if (description)
    og["og:description"] = twitter["twitter:description"] = description;
  const image = asMedia(p.seo?.image);
  if (image?.filename) {
    og["og:image"] = twitter["twitter:image"] = SITE + mediaUrl(image.filename);
    og["og:image:width"] = String(image.width ?? "");
    og["og:image:height"] = String(image.height ?? "");
    og["og:image:alt"] = image.alt;
    delete og["og:image:secure_url"];
    delete og["og:image:type"];
  }
  let jsonLd: string[] = [];
  try {
    jsonLd = p.schema
      ? (JSON.parse(p.schema) as unknown[]).map((x) => JSON.stringify(x))
      : [];
  } catch {
    /* invalid JSON is rejected on save */
  }
  return {
    url: "/" + (p.route ? p.route + "/" : ""),
    route: p.route ?? "",
    seo: {
      title,
      description,
      robots: p.seo?.noindex ? ROBOTS_NOINDEX : ROBOTS_INDEX,
      canonical: p.seo?.noindex ? undefined : (meta.canonical ?? url),
      og,
      twitter,
    },
    jsonLd,
    bodyClass: p.bodyClass ?? "",
    styles: (p.styles as string[]) ?? [],
    html: prioritizeHeroImage(stripComments(p.html)),
    scripts: (p.scripts as string[]) ?? [],
  };
}

export async function listPageRoutes(): Promise<
  { route: string; noindex: boolean; updatedAt: string }[]
> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  return api<{ route: string; noindex: boolean; updatedAt: string }[]>("pages");
}

// ── Layout ──────────────────────────────────────────────────────────────────

export async function getLayoutParts(): Promise<{
  header: string;
  footer: string;
}> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  const g = await api<SiteLayout>("layout");
  return {
    header: stripComments(g.header ?? ""),
    footer: stripComments(g.footer ?? ""),
  };
}

/** Styles every page shares — loaded once from the root layout. */
export async function getSharedStyles(): Promise<string[]> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  return (await getPage(""))?.styles ?? [];
}

// ── Blog ────────────────────────────────────────────────────────────────────

export type PostCard = {
  slug: string;
  title: string;
  publishedAt: string;
  modifiedAt: string;
  category: { name: string; slug: string } | null;
  categoryIds: number[];
  readTime: number;
  excerpt: string;
  image: { src: string; alt: string; width?: number; height?: number } | null;
};

export async function getBlogSettings(): Promise<BlogSetting> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  return api<BlogSetting>("blog-settings");
}

export async function getCategories(): Promise<Category[]> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  return api<Category[]>("categories");
}

/** All published posts, newest first (only what the lists need). */
export async function getPostCards(): Promise<PostCard[]> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  const posts = await api<PostSummary[]>("posts");
  return posts.map((p) => ({
    slug: p.slug,
    title: p.title,
    publishedAt: p.publishedAt,
    modifiedAt: p.modifiedAt ?? p.updatedAt,
    category: p.categories[0] ? { name: p.categories[0].name, slug: p.categories[0].slug } : null,
    categoryIds: p.categories.map((c) => c.id),
    readTime: p.readTime || 1,
    excerpt: p.excerpt || "",
    image: cardImage(p),
  }));
}

function cardImage(p: PostSummary): PostCard["image"] {
  const m = asMedia(p.image);
  if (m?.filename) {
    const size = m.sizes?.card?.filename ? m.sizes.card : m;
    return {
      src: mediaUrl(size.filename)!,
      alt: m.alt,
      width: size.width ?? undefined,
      height: size.height ?? undefined,
    };
  }
  if (p.imageUrl) {
    const meta = (p.imageMeta ?? {}) as { width?: number; height?: number };
    return {
      src: p.imageUrl,
      alt: p.imageAlt ?? "",
      width: meta.width,
      height: meta.height,
    };
  }
  return null;
}

export async function getPost(slug: string): Promise<Post | null> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  if (!/^[a-z0-9-]+$/i.test(slug)) return null;
  return api<Post | null>(`posts/${slug}`, { allow404: true });
}

export async function getRedirects(): Promise<Redirect[]> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  return api<Redirect[]>("redirects");
}
