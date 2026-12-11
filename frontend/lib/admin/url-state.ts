"use client";

import { useEffect, useState } from "react";

/** Read a query parameter once (client only). */
export function initialParam(name: string, fallback = "") {
  if (typeof window === "undefined") return fallback;
  return new URLSearchParams(window.location.search).get(name) ?? fallback;
}

/**
 * Keep list filters in the address bar (without a navigation), so Back and
 * reload return to the same filtered list.
 */
export function useSyncQuery(params: Record<string, string | number>) {
  const key = JSON.stringify(params);
  useEffect(() => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(JSON.parse(key) as Record<string, string | number>))
      if (v !== "" && !(k === "page" && String(v) === "1")) s.set(k, String(v));
    const q = s.toString();
    const url = `${window.location.pathname}${q ? `?${q}` : ""}`;
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", url);
  }, [key]);
}

export function useParamState(name: string, fallback = "") {
  return useState(() => initialParam(name, fallback));
}
