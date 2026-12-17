"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { isoToLocalInput, localInputToIso, slugify } from "@/lib/admin/format";
import type { Media } from "@/lib/admin/types";
import { MediaField } from "./MediaPicker";
import { Button, Checkbox, Field, TextArea, TextInput } from "./ui";

/** Date + time in the browser's time zone; stores an ISO string. */
export function DateTimeInput({
  label,
  value,
  onChange,
  hint,
  error,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (iso: string | null) => void;
  hint?: ReactNode;
  error?: string;
}) {
  const id = useId();
  return (
    <Field label={label} hint={hint} error={error} htmlFor={id}>
      <input
        id={id}
        type="datetime-local"
        className="field-input"
        value={isoToLocalInput(value)}
        aria-invalid={!!error}
        onChange={(e) => onChange(localInputToIso(e.target.value))}
      />
    </Field>
  );
}

export function SlugInput({
  value,
  onChange,
  source,
  prefix,
  error,
  live,
}: {
  value: string;
  onChange: (v: string) => void;
  source?: string;
  prefix: string;
  error?: string;
  live?: boolean;
}) {
  return (
    <div>
      <TextInput
        label="URL slug"
        value={value}
        onChange={(v) => onChange(v.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
        error={error}
        mono
        hint={`Address: ${prefix}${value || "…"}/`}
      />
      {source && !live && (
        <button
          type="button"
          className="mt-1 text-xs font-semibold text-brand-700 underline"
          onClick={() => onChange(slugify(source))}
        >
          Generate from title
        </button>
      )}
      {live && (
        <p className="mt-1 text-xs text-[#b54708]">
          This post is live. Changing the slug changes its address; a 301 redirect from the old address is created
          automatically.
        </p>
      )}
    </div>
  );
}

/** Free-text tags as removable chips. */
export function TagsInput({ label, value, onChange, hint }: { label: string; value: string[]; onChange: (v: string[]) => void; hint?: ReactNode }) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const tags = value ?? [];
  const add = () => {
    const parts = draft
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .filter((t) => !tags.some((x) => x.toLowerCase() === t.toLowerCase()));
    if (parts.length) onChange([...tags, ...parts]);
    setDraft("");
  };
  return (
    <Field label={label} htmlFor={id} hint={hint ?? "Press Enter or type a comma to add a tag."}>
      {tags.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label={`${label} added`}>
          {tags.map((t) => (
            <li key={t} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface py-0.5 pr-1 pl-2.5 text-sm">
              {t}
              <button
                type="button"
                className="inline-flex size-6 items-center justify-center rounded-full hover:bg-surface-2"
                aria-label={`Remove tag ${t}`}
                onClick={() => onChange(tags.filter((x) => x !== t))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id={id}
        className="field-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={add}
        placeholder="Add a tag…"
      />
    </Field>
  );
}

/** Generic repeater for arrays of small objects (FAQs…). */
export function Repeater<T extends object>({
  label,
  value,
  onChange,
  blank,
  render,
  itemLabel,
  addLabel = "Add",
  max,
}: {
  label: string;
  value: T[];
  onChange: (v: T[]) => void;
  blank: () => T;
  render: (item: T, set: (patch: Partial<T>) => void, index: number) => ReactNode;
  itemLabel?: (item: T, i: number) => string;
  addLabel?: string;
  /** Maximum number of items; the Add button disappears when reached. */
  max?: number;
}) {
  const items = value ?? [];
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold">
        {label} <span className="font-normal text-ink-muted">({items.length})</span>
      </legend>
      <ol className="space-y-3">
        {items.map((it, i) => (
          <li key={i} className="rounded-lg border border-line bg-white p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-ink-muted">{itemLabel?.(it, i) ?? `Item ${i + 1}`}</span>
              <span className="flex gap-1">
                <Button size="sm" variant="ghost" aria-label={`Move item ${i + 1} up`} onClick={() => move(i, -1)} disabled={i === 0}>
                  <ArrowUp className="size-4" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Move item ${i + 1} down`}
                  onClick={() => move(i, 1)}
                  disabled={i === items.length - 1}
                >
                  <ArrowDown className="size-4" />
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Remove item ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>
                  <Trash2 className="size-4" />
                </Button>
              </span>
            </div>
            <div className="space-y-3">
              {render(it, (p) => onChange(items.map((x, j) => (j === i ? { ...x, ...p } : x))), i)}
            </div>
          </li>
        ))}
      </ol>
      {max === undefined || items.length < max ? (
        <Button size="sm" className="mt-2" onClick={() => onChange([...items, blank()])}>
          <Plus className="size-4" aria-hidden /> {addLabel}
        </Button>
      ) : (
        <p className="mt-2 text-xs text-ink-muted">Maximum of {max} reached.</p>
      )}
    </fieldset>
  );
}

export type SeoValue = { title: string; description: string; keyword?: string; image?: Media | null; noindex: boolean };

/** SEO fields with a live Google search-result preview (as in the Sudha admin). */
export function SeoFields({
  value,
  onChange,
  fallbackTitle,
  fallbackDescription,
  path,
  withKeyword,
  withImage = true,
  imageHint = "Recommended 1200×630. Falls back to the featured image.",
  siteName = "Kyyba Music Studios",
}: {
  value: SeoValue;
  onChange: (v: SeoValue) => void;
  fallbackTitle: string;
  fallbackDescription?: string | null;
  path: string;
  withKeyword?: boolean;
  withImage?: boolean;
  imageHint?: string;
  siteName?: string;
}) {
  const v = value;
  const set = (p: Partial<SeoValue>) => onChange({ ...v, ...p });
  const title = v.title || fallbackTitle;
  const desc = v.description || fallbackDescription || "";
  const host = typeof window !== "undefined" ? window.location.host : "kyybamusicstudios.com";
  const tooLong = (s: string, n: number) => (s.length > n ? `${s.length}/${n} — too long, search engines will cut it off.` : `${s.length}/${n}`);
  return (
    <div className="space-y-4">
      <TextInput
        label="SEO title"
        value={v.title ?? ""}
        onChange={(x) => set({ title: x })}
        hint={`${tooLong(v.title ?? "", 70)}${!v.title ? ` Leave empty to use “${fallbackTitle}”.` : ""}`}
      />
      <TextArea
        label="Meta description"
        value={v.description ?? ""}
        onChange={(x) => set({ description: x })}
        rows={3}
        hint={`${tooLong(v.description ?? "", 170)} A plain summary of the page — no keyword lists.`}
      />
      {withKeyword && (
        <TextInput
          label="Focus keyword"
          value={v.keyword ?? ""}
          onChange={(x) => set({ keyword: x })}
          hint="The main search phrase this post should rank for (for your reference; not shown on the page)."
        />
      )}
      {withImage && <MediaField label="Social sharing image" value={v.image ?? null} onChange={(m) => set({ image: m })} hint={imageHint} />}
      <Checkbox
        label="Hide from search engines (noindex)"
        checked={!!v.noindex}
        onChange={(x) => set({ noindex: x })}
        hint="The page stays visible to visitors but is left out of the sitemap and asks search engines not to index it."
      />
      <div className="rounded-lg border border-line bg-white p-4" aria-label="Search result preview" role="group">
        <p className="text-xs font-semibold text-ink-muted uppercase">Google preview</p>
        <p className="mt-2 truncate text-sm text-[#202124]">
          {host}
          {path}
        </p>
        <p className="truncate text-lg text-[#1a0dab]">{title.includes(siteName) ? title : `${title} | ${siteName}`}</p>
        <p className="line-clamp-2 text-sm text-[#4d5156]">{desc || "No description yet."}</p>
        {v.noindex && <p className="mt-2 text-sm font-semibold text-[#b42318]">Not indexed (noindex)</p>}
      </div>
    </div>
  );
}

/** Monospace source editor (HTML, CSS, JSON). Tab inserts two spaces. */
export function CodeEditor({
  label,
  value,
  onChange,
  rows = 24,
  hint,
  error,
  describedBy,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  hint?: ReactNode;
  error?: string;
  describedBy?: string;
}) {
  const id = useId();
  const escaped = useRef(false);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <textarea
        id={id}
        className="code-area"
        rows={rows}
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-invalid={!!error}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            escaped.current = true;
            return;
          }
          const wasEscaped = escaped.current;
          escaped.current = false;
          if (e.key !== "Tab" || e.shiftKey || wasEscaped) return;
          e.preventDefault();
          const t = e.currentTarget;
          const { selectionStart: s, selectionEnd: en } = t;
          const next = value.slice(0, s) + "  " + value.slice(en);
          onChange(next);
          requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
        }}
      />
      <p className="mt-1 text-xs text-ink-muted">Tab inserts two spaces. Press Esc then Tab to move to the next field.</p>
    </Field>
  );
}

/** Returns an error message if `text` is not empty and not valid JSON. */
export function jsonError(text: string | null | undefined): string {
  if (!text?.trim()) return "";
  try {
    JSON.parse(text);
    return "";
  } catch (e) {
    return `Not valid JSON: ${(e as Error).message}`;
  }
}
