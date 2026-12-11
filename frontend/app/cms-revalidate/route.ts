import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";

// The backend API (backend/src/cms) calls this after every admin save so the site shows the
// change on the next visit. Protected by the shared REVALIDATE_SECRET.
export async function POST(req: Request) {
  const secret = process.env.REVALIDATE_SECRET ?? "";
  const given = req.headers.get("x-revalidate-secret") ?? "";
  const ok = secret.length > 0 && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!ok) return new Response("Forbidden", { status: 403 });
  revalidateTag("cms", { expire: 0 });
  return Response.json({ revalidated: true });
}
