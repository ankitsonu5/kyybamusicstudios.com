import { cacheLife, cacheTag } from "next/cache";
import { getRedirects } from "@/lib/cms";
import { listRoutes } from "@/lib/routes";

// Every URL the CMS serves plus its redirects. proxy.ts reads this to answer
// unknown URLs with a real 404 and to apply redirects.
async function index() {
  "use cache";
  cacheLife("max");
  cacheTag("cms");
  const [routes, redirects] = await Promise.all([listRoutes(), getRedirects()]);
  return {
    routes: routes.map((r) => "/" + (r.route ? r.route + "/" : "")),
    redirects: Object.fromEntries(redirects.map((r) => [r.from, [r.to, Number(r.type)]])),
  };
}

export async function GET() {
  return Response.json(await index(), { headers: { "X-Robots-Tag": "noindex" } });
}
