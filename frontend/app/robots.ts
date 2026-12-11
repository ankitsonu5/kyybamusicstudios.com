import type { MetadataRoute } from "next";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://kyybamusicstudios.com";

export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", allow: "/", disallow: ["/admin/", "/api/", "/booking/success/", "/cms/", "/cms-revalidate/", "/site-index/"] }], sitemap: `${SITE}/sitemap.xml` };
}
