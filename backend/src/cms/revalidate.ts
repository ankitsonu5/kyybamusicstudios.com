import { config } from "../config.ts";

/**
 * The website caches everything it reads from /api/content under the "cms" tag.
 * After a content change commits, tell it to refresh (fire-and-forget; a failure
 * is only logged — the admin save already succeeded).
 */
export function revalidateSite(): void {
  const secret = config.revalidateSecret;
  if (!secret) {
    console.warn(
      "[cms] REVALIDATE_SECRET not set — the website won't refresh after edits",
    );
    return;
  }
  // Default: {FRONTEND_URL}/cms-revalidate/. REVALIDATE_URL overrides it (e.g. the
  // website on another port in development, or a private address in production).
  const url = config.revalidateUrl || `${config.frontendUrl}/cms-revalidate/`;
  fetch(url, {
    method: "POST",
    headers: { "x-revalidate-secret": secret },
    signal: AbortSignal.timeout(10_000),
  })
    .then((r) => {
      if (!r.ok) console.warn(`[cms] website refresh failed: HTTP ${r.status}`);
    })
    .catch((e: Error) =>
      console.warn(`[cms] website refresh failed: ${e.message}`),
    );
}
