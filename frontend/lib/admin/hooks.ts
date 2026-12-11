"use client";

import { useCallback, useEffect, useState } from "react";
import { get } from "./client";
import type { Category } from "./types";

/** GET a resource; `path` null = don't load (e.g. a "new" item). */
export function useResource<T>(path: string | null) {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ key: string; data: T | null; error: string }>({ key: "", data: null, error: "" });
  const key = path === null ? "" : `${path}#${tick}`;
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    get<T>(path)
      .then((data) => alive && setState({ key: `${path}#${tick}`, data, error: "" }))
      .catch((e: Error) => alive && setState((s) => ({ key: `${path}#${tick}`, data: s.data, error: e.message })));
    return () => {
      alive = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((d: T | null) => setState((s) => ({ ...s, data: d })), []);
  return { data: state.data, error: state.error, loading: path !== null && state.key !== key, reload, setData };
}

/** Same as useResource but waits `ms` after the path stops changing (search boxes). */
export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

let categoriesCache: Promise<Category[]> | null = null;
/** Category list shared by the post screens (refetch after changes with `refresh`). */
export function useCategories(refresh = 0) {
  const [data, setData] = useState<Category[] | null>(null);
  useEffect(() => {
    if (refresh) categoriesCache = null;
    categoriesCache ??= get<Category[]>("/categories");
    categoriesCache.then(setData).catch(() => {
      categoriesCache = null;
      setData([]);
    });
  }, [refresh]);
  return data;
}
export const clearCategoriesCache = () => {
  categoriesCache = null;
};
