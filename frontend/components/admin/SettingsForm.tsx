"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button, ErrorNote, Spinner, useToast, useUnsavedWarning } from "./ui";
import { ApiError, put } from "@/lib/admin/client";
import { useResource } from "@/lib/admin/hooks";

/**
 * Load a settings document (GET), edit it, save it (PUT). Handles dirty state,
 * the unsaved-changes guard, field errors and toasts.
 */
export function SettingsForm<T extends object>({
  path,
  children,
  validate,
  savedMessage = "Saved — the website is updated.",
  footer,
}: {
  path: string;
  children: (value: T, set: (v: T) => void, errors: Record<string, string>) => ReactNode;
  validate?: (v: T) => Record<string, string>;
  savedMessage?: string;
  footer?: (saved: T) => ReactNode;
}) {
  const { data, error, reload } = useResource<T>(path);
  const [value, setValue] = useState<T | null>(null);
  const [baseline, setBaseline] = useState<T | null>(null);
  const [loaded, setLoaded] = useState<T | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (data && data !== loaded) {
    setLoaded(data);
    setValue(data);
    setBaseline(data);
  }
  const dirty = useMemo(() => JSON.stringify(value) !== JSON.stringify(baseline), [value, baseline]);
  useUnsavedWarning(dirty);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!value || !baseline) return <Spinner />;

  async function save() {
    if (!value) return;
    const e = validate?.(value) ?? {};
    setErrors(e);
    if (Object.keys(e).length) return toast("error", "Please fix the highlighted fields.");
    setBusy(true);
    try {
      const saved = await put<T>(path, value);
      const next = saved && typeof saved === "object" ? { ...value, ...saved } : value;
      setValue(next);
      setBaseline(next);
      toast("success", savedMessage);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldMap());
        toast("error", err.message);
      } else toast("error", "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {children(value, setValue, errors)}
      <div className="sticky bottom-0 z-20 -mx-4 flex flex-wrap items-center gap-3 border-t border-line bg-white/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <Button type="submit" variant="primary" busy={busy} disabled={!dirty}>
          Save changes
        </Button>
        {dirty ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setValue(baseline);
                setErrors({});
              }}
            >
              Discard changes
            </Button>
            <span className="text-xs font-semibold text-[#b54708]">Unsaved changes</span>
          </>
        ) : (
          footer?.(baseline)
        )}
      </div>
    </form>
  );
}
