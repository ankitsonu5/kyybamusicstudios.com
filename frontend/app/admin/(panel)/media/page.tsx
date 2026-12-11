"use client";

import Link from "next/link";
import { useState } from "react";
import { Copy, ExternalLink, Trash2 } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { MediaGrid, Uploader } from "@/components/admin/MediaPicker";
import { Button, PageTitle, Panel, TextInput, useConfirm, useToast } from "@/components/admin/ui";
import { ApiError, del, errorText, patch } from "@/lib/admin/client";
import { formatBytes, formatDate } from "@/lib/admin/format";
import type { Media } from "@/lib/admin/types";

const usedHref = (u: NonNullable<Media["usedIn"]>[number]) =>
  u.type === "post" ? `/admin/posts/${u.id}/` : u.type === "page" ? `/admin/pages/${u.id}/` : "/admin/categories/";

export default function MediaPage() {
  return (
    <RequirePermission perm="content">
      <MediaLibrary />
    </RequirePermission>
  );
}

function MediaLibrary() {
  const toast = useToast();
  const confirm = useConfirm();
  const [refresh, setRefresh] = useState(0);
  const [sel, setSel] = useState<Media | null>(null);
  const [alt, setAlt] = useState("");
  const [busy, setBusy] = useState(false);

  const pick = (m: Media) => {
    setSel(m);
    setAlt(m.alt ?? "");
  };

  async function saveAlt() {
    if (!sel) return;
    setBusy(true);
    try {
      const m = await patch<Media>(`/media/${sel.id}`, { alt: alt.trim() });
      pick({ ...sel, ...m });
      toast("success", "Alt text saved.");
      setRefresh((r) => r + 1);
    } catch (e) {
      toast("error", errorText(e, "Save failed."));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!sel) return;
    const used = sel.usedIn ?? [];
    if (used.length) {
      toast("error", "This image is in use. Remove it from the items listed under “Used in” first.");
      return;
    }
    if (!(await confirm({ title: "Delete this image?", message: `${sel.filename} and its resized copies will be permanently deleted.`, danger: true, confirmLabel: "Delete" })))
      return;
    try {
      await del(`/media/${sel.id}`);
      toast("success", "Image deleted.");
      setSel(null);
      setRefresh((r) => r + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const usedIn = (e.body?.usedIn as Media["usedIn"]) ?? [];
        setSel({ ...sel, usedIn });
        toast("error", e.message || "This image is in use and cannot be deleted.");
      } else toast("error", errorText(e, "Delete failed."));
    }
  }

  async function copyUrl() {
    if (!sel) return;
    const url = new URL(sel.url, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      toast("success", "Image address copied.");
    } catch {
      toast("error", `Could not copy. The address is ${url}`);
    }
  }

  return (
    <>
      <PageTitle
        title="Media library"
        description="Images are checked by their contents, converted to WebP and resized (thumbnail, card, large) automatically. Always add alt text."
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Uploader
            onUploaded={(m) => {
              setRefresh((r) => r + 1);
              pick({ ...m, usedIn: [] });
            }}
          />
          <Panel>
            <MediaGrid onPick={pick} selectedId={sel?.id} refreshKey={refresh} />
          </Panel>
        </div>
        <div>
          {sel ? (
            <Panel title="Image details" className="xl:sticky xl:top-20">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={sel.sizes.card?.url ?? sel.url} alt="" className="mb-3 w-full rounded-lg border border-line bg-surface-2" />
              <dl className="mb-4 space-y-1 text-xs break-all text-ink-muted">
                <div className="font-mono">{sel.filename}</div>
                <div>
                  {sel.width && sel.height ? `${sel.width}×${sel.height} · ` : ""}
                  {formatBytes(sel.filesize)} · {sel.mime}
                </div>
                <div>Uploaded {formatDate(sel.createdAt)}</div>
              </dl>
              <div className="mb-4 flex flex-wrap gap-2">
                <Button size="sm" onClick={copyUrl}>
                  <Copy className="size-4" aria-hidden /> Copy URL
                </Button>
                <a href={sel.url} target="_blank" rel="noopener" className="btn-secondary min-h-9 px-3 text-sm">
                  <ExternalLink className="size-4" aria-hidden /> Open<span className="sr-only"> image in a new tab</span>
                </a>
              </div>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveAlt();
                }}
              >
                <TextInput
                  label="Alt text"
                  value={alt}
                  onChange={setAlt}
                  maxLength={300}
                  hint="Describe what the image shows. Leave empty only for purely decorative images."
                />
                <div className="flex gap-2">
                  <Button type="submit" variant="primary" busy={busy} disabled={alt.trim() === (sel.alt ?? "")}>
                    Save alt text
                  </Button>
                  <Button variant="danger" onClick={remove}>
                    <Trash2 className="size-4" aria-hidden /> Delete
                  </Button>
                </div>
              </form>
              <div className="mt-4 border-t border-line pt-3 text-sm">
                <p className="font-semibold">Used in</p>
                {sel.usedIn?.length ? (
                  <>
                    <ul className="mt-1 list-disc pl-5">
                      {sel.usedIn.map((u) => (
                        <li key={u.type + u.id}>
                          <span className="text-ink-muted">{u.type}:</span> <Link href={usedHref(u)}>{u.title}</Link>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-[#b54708]">An image that is in use cannot be deleted.</p>
                  </>
                ) : (
                  <p className="text-ink-muted">Not used as a featured or social image.</p>
                )}
              </div>
            </Panel>
          ) : (
            <Panel>
              <p className="text-sm text-ink-muted">Select an image to edit its alt text, copy its address, see where it is used, or delete it.</p>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
