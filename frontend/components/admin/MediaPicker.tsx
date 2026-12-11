"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ImageIcon, Upload, X } from "lucide-react";
import { api, ApiError, get, qs } from "@/lib/admin/client";
import { pageCount, type Media, type Paged } from "@/lib/admin/types";
import { Button, ErrorNote, Field, Modal, Pager, Spinner, TextInput, useToast } from "./ui";

const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";
const MAX_BYTES = 15 * 1024 * 1024;

/** Upload an image with alt text (alt is required). */
export function Uploader({ onUploaded }: { onUploaded: (m: Media) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  async function upload() {
    if (!file) return;
    if (!ACCEPT.split(",").includes(file.type)) return setError("Only JPEG, PNG, WebP, GIF or AVIF images can be uploaded.");
    if (file.size > MAX_BYTES) return setError("The file is larger than 15 MB.");
    if (!alt.trim()) return setError("Describe the image for people who cannot see it (alt text).");
    setBusy(true);
    setError("");
    const fd = new FormData();
    fd.append("file", file);
    fd.append("alt", alt.trim());
    try {
      const m = await api<Media>("POST", "/media", fd);
      toast("success", "Image uploaded.");
      setFile(null);
      setAlt("");
      if (input.current) input.current.value = "";
      onUploaded(m);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 rounded-lg border border-dashed border-[#a1a1aa] bg-surface p-4">
      <Field
        label="Upload a new image"
        hint="JPEG, PNG, WebP, GIF or AVIF, up to 15 MB. Images are converted to WebP and resized automatically. Use descriptive file names."
      >
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setError("");
          }}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-line file:bg-white file:px-3 file:py-2 file:font-semibold"
        />
      </Field>
      {file && (
        <TextInput
          label="Alt text (describe the image)"
          value={alt}
          onChange={setAlt}
          maxLength={300}
          required
          placeholder="e.g. Artist recording vocals in Studio A at Kyyba Music Studios"
        />
      )}
      {error && <ErrorNote error={error} />}
      <Button variant="primary" onClick={upload} disabled={!file} busy={busy}>
        <Upload className="size-4" aria-hidden /> Upload
      </Button>
    </div>
  );
}

export function MediaGrid({
  onPick,
  selectedId,
  refreshKey = 0,
}: {
  onPick: (m: Media) => void;
  selectedId?: number | null;
  refreshKey?: number;
}) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paged<Media> | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    get<Paged<Media>>(`/media${qs({ q, page, pageSize: 24 })}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [page, q]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load, refreshKey]);
  return (
    <div>
      <input
        aria-label="Search media"
        type="search"
        className="field-input mb-3"
        placeholder="Search by file name or alt text…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(1);
        }}
      />
      {error && <ErrorNote error={error} onRetry={load} />}
      {!data && !error && <Spinner />}
      {data && (
        <>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {data.items.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onPick(m)}
                  className={`group block w-full overflow-hidden rounded-lg border-2 bg-white text-left ${selectedId === m.id ? "border-brand-600" : "border-transparent hover:border-line"}`}
                  aria-pressed={selectedId === m.id}
                  title={m.alt || m.filename}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={m.thumbnailUrl ?? m.sizes.thumbnail?.url ?? m.url}
                    alt=""
                    className="aspect-square w-full bg-surface-2 object-cover"
                    loading="lazy"
                  />
                  <span className="block truncate px-1 py-0.5 text-xs">{m.alt || m.filename}</span>
                  {!m.alt && <span className="block px-1 text-[10px] font-semibold text-[#b54708]">Missing alt text</span>}
                </button>
              </li>
            ))}
          </ul>
          {data.items.length === 0 && <p className="p-4 text-center text-sm text-ink-muted">No images found.</p>}
          <Pager page={data.page} pageCount={pageCount(data)} onPage={setPage} />
        </>
      )}
    </div>
  );
}

export function MediaPicker({ open, onClose, onSelect }: { open: boolean; onClose: () => void; onSelect: (m: Media) => void }) {
  const [refresh, setRefresh] = useState(0);
  return (
    <Modal title="Choose an image" open={open} onClose={onClose} wide>
      <div className="space-y-4">
        <Uploader
          onUploaded={(m) => {
            setRefresh((r) => r + 1);
            onSelect(m);
          }}
        />
        <MediaGrid onPick={onSelect} refreshKey={refresh} />
      </div>
    </Modal>
  );
}

/** A single media reference field with preview, change and remove. */
export function MediaField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: Media | null;
  onChange: (m: Media | null) => void;
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <p className="mb-1 text-sm font-semibold">{label}</p>
      <div className="flex items-start gap-3">
        <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface">
          {value ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value.thumbnailUrl ?? value.url} alt="" className="size-full object-cover" />
          ) : (
            <ImageIcon className="size-6 text-ink-muted" aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setOpen(true)}>
              {value ? "Change" : "Choose image"}
            </Button>
            {value && (
              <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
                <X className="size-4" aria-hidden /> Remove
              </Button>
            )}
          </div>
          {value && (
            <p className="truncate text-xs text-ink-muted">
              {value.filename} · alt: “{value.alt || "none"}”
            </p>
          )}
          {hint && <p className="text-xs text-ink-muted">{hint}</p>}
        </div>
      </div>
      <MediaPicker
        open={open}
        onClose={() => setOpen(false)}
        onSelect={(m) => {
          onChange(m);
          setOpen(false);
        }}
      />
    </div>
  );
}
