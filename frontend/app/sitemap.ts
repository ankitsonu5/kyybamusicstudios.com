import type { MetadataRoute } from "next";
import { getPage, getPosts, listRoutes } from "@/lib/content";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://kyybamusicstudios.com";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [routes, posts] = await Promise.all([listRoutes(), getPosts()]);
  const modified = new Map(posts.map((p) => [p.route, p.modified]));
  const entries: MetadataRoute.Sitemap = [];
  for (const route of routes) {
    if (/\/page\/\d+$/.test(route)) continue; // archive pagination
    const page = await getPage(route);
    if (page?.seo.robots?.includes("noindex")) continue;
    entries.push({ url: `${SITE}/${route ? route + "/" : ""}`, lastModified: modified.get(route) ? new Date(modified.get(route) + "Z") : undefined });
  }
  entries.push({ url: `${SITE}/booking/` });
  return entries;
}
