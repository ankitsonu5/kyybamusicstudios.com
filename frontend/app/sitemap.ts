import type { MetadataRoute } from "next";
import { SITE } from "@/lib/cms";
import { listRoutes } from "@/lib/routes";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [];
  for (const r of await listRoutes()) {
    if (r.noindex) continue;
    if (/\/page\/\d+$/.test(r.route)) continue; // list pagination
    if (/\/_[a-z]+\//.test(r.route)) continue; // ?svc= / ?room= variants (canonical is the base page)
    entries.push({ url: `${SITE}/${r.route ? r.route + "/" : ""}`, lastModified: r.kind === "post" && r.lastModified ? new Date(r.lastModified) : undefined });
  }
  entries.push({ url: `${SITE}/booking/` }, { url: `${SITE}/monday-madness/` });
  return entries;
}
