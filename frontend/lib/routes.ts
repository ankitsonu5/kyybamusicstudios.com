import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { getBlogSettings, getCategories, getPage, getPost, getPostCards, listPageRoutes } from "./cms";
import { listingToPage, pageCount, postToPage } from "./blog";
import type { LegacyPage } from "./content";

/** The page for a URL path ("" = home, "blog/my-post", …), or null. */
export async function resolveRoute(route: string): Promise<LegacyPage | null> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  const parts = route.split("/");
  if (parts[0] !== "blog") return getPage(route);

  const settings = await getBlogSettings();
  const perPage = settings.postsPerPage || 10;
  const listing = { perPage, blogTitle: settings.metaTitle, blogDescription: settings.metaDescription };
  const n = (s?: string) => (s && /^[1-9]\d*$/.test(s) ? Number(s) : NaN);

  // /blog/  /blog/page/N/
  if (parts.length === 1) return listingToPage({ ...listing, posts: await getPostCards(), page: 1 });
  if (parts.length === 3 && parts[1] === "page") {
    const page = n(parts[2]);
    return page > 1 ? listingToPage({ ...listing, posts: await getPostCards(), page }) : null;
  }
  // /blog/category/<slug>/  /blog/category/<slug>/page/N/
  if (parts[1] === "category" && (parts.length === 3 || (parts.length === 5 && parts[3] === "page"))) {
    const category = (await getCategories()).find((c) => c.slug === parts[2]);
    if (!category) return null;
    const posts = (await getPostCards()).filter((p) => p.categoryIds.includes(category.id));
    if (!posts.length) return null;
    const page = parts.length === 3 ? 1 : n(parts[4]);
    return page >= 1 && !(parts.length === 5 && page === 1) ? listingToPage({ ...listing, posts, page, category }) : null;
  }
  // /blog/<slug>/
  if (parts.length === 2) {
    const post = await getPost(parts[1]);
    return post ? postToPage(post, settings.ctaHeading || "Come make something in the rooms we write about.") : null;
  }
  return getPage(route);
}

export type SiteRoute = { route: string; kind: "page" | "post" | "list"; lastModified?: string; noindex?: boolean };

/** Every URL the site serves from the CMS. */
export async function listRoutes(): Promise<SiteRoute[]> {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  const [pages, posts, categories, settings] = await Promise.all([listPageRoutes(), getPostCards(), getCategories(), getBlogSettings()]);
  const perPage = settings.postsPerPage || 10;
  const out: SiteRoute[] = pages.map((p) => ({ route: p.route, kind: "page", noindex: p.noindex }));
  for (const p of posts) out.push({ route: `blog/${p.slug}`, kind: "post", lastModified: p.modifiedAt });
  const lists: [string, number][] = [["blog", posts.length]];
  for (const c of categories) {
    const count = posts.filter((p) => p.categoryIds.includes(c.id)).length;
    if (count) lists.push([`blog/category/${c.slug}`, count]);
  }
  for (const [base, count] of lists) {
    out.push({ route: base, kind: "list", lastModified: posts[0]?.modifiedAt });
    for (let i = 2; i <= pageCount(count, perPage); i++) out.push({ route: `${base}/page/${i}`, kind: "list" });
  }
  return out;
}
