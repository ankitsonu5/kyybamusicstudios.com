import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The WordPress theme's inline <style> blocks (content/styles/<hash>.css) as
 * stylesheets, for the admin's page preview (styles entries "inline:<hash>",
 * see docs/PAGE_SECTIONS.md). The files are content-addressed, so they can be
 * cached for long.
 */
export async function GET(
  _req: Request,
  ctx: RouteContext<"/admin/legacy-css/[hash]">,
) {
  const { hash } = await ctx.params;
  if (!/^[a-f0-9]{12}$/.test(hash))
    return new Response("Not found", { status: 404 });
  const css = await readFile(
    path.join(process.cwd(), "content", "styles", `${hash}.css`),
    "utf8",
  ).catch(() => null);
  if (css === null) return new Response("Not found", { status: 404 });
  return new Response(css, {
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
