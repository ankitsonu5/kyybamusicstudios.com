"use client";

/**
 * Browser → backend calls for the admin panel. Same origin: /api/admin/* is
 * forwarded to the backend by the Next.js rewrite. State-changing requests carry
 * the session's CSRF token (see docs/ADMIN_API.md).
 */
let csrfToken = "";
export const setCsrf = (t: string) => {
  csrfToken = t;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields: Record<string, string> = {},
    public body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
  fieldMap() {
    return this.fields;
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const NO_REDIRECT = /^\/auth\/(login|me|forgot-password|reset-password)$/;

export async function api<T = unknown>(method: Method, path: string, body?: unknown): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api/admin${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" ? { "x-csrf-token": csrfToken } : {}),
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Could not reach the server. Check your connection and try again.");
  }
  if (res.status === 401 && typeof window !== "undefined" && !NO_REDIRECT.test(path)) {
    // Full page load on purpose: drops all in-memory state of the expired session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/admin/login/?next=${encodeURIComponent(window.location.pathname)}`);
    throw new ApiError(401, "Your session has ended. Please sign in again.");
  }
  const data = res.headers.get("content-type")?.includes("application/json")
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;
  if (!res.ok) {
    const message =
      typeof data?.error === "string"
        ? data.error
        : res.status === 403
          ? "You do not have permission to do this."
          : res.status >= 500
            ? "The server had a problem. Please try again."
            : `Request failed (${res.status})`;
    throw new ApiError(res.status, message, (data?.fields as Record<string, string>) ?? {}, data);
  }
  return data as T;
}

export const get = <T>(p: string) => api<T>("GET", p);
export const post = <T>(p: string, b?: unknown) => api<T>("POST", p, b ?? {});
export const put = <T>(p: string, b: unknown) => api<T>("PUT", p, b);
export const patch = <T>(p: string, b: unknown) => api<T>("PATCH", p, b);
export const del = <T>(p: string) => api<T>("DELETE", p);

export const errorText = (e: unknown, fallback = "Something went wrong.") =>
  e instanceof ApiError ? e.message : fallback;

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | number | null | undefined>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== "" && v !== null && v !== undefined) s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
}
