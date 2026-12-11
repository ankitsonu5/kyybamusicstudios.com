"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { errorText, get, post } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import type { Revision } from "@/lib/admin/types";
import { Button, Panel, useConfirm, useToast } from "./ui";

/** Revision history with restore (posts, pages). `refreshKey` reloads after a save. */
export function RevisionsPanel<T>({
  base,
  onRestored,
  refreshKey = 0,
  dirty,
  showAuditLink,
}: {
  base: string;
  onRestored: (restored: T) => void;
  refreshKey?: number;
  dirty?: boolean;
  showAuditLink?: boolean;
}) {
  const [items, setItems] = useState<Revision[] | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const load = useCallback(() => {
    get<Revision[]>(`${base}/revisions`)
      .then((r) => setItems(Array.isArray(r) ? r : []))
      .catch(() => setItems([]));
  }, [base]);
  useEffect(load, [load, refreshKey]);
  return (
    <Panel title="Revision history">
      {!items ? (
        <p className="text-sm text-ink-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-ink-muted">No earlier versions yet. A version is kept every time you save (the newest 30).</p>
      ) : (
        <ol className="max-h-80 space-y-2 overflow-y-auto text-sm">
          {items.map((r, i) => (
            <li key={r.id} className="flex items-start justify-between gap-2 rounded-lg border border-line p-2">
              <span>
                <span className="flex items-center gap-1 font-medium">
                  <History className="size-3.5" aria-hidden /> {formatDate(r.createdAt)}
                </span>
                <span className="text-ink-muted">
                  {r.user?.name ?? "System"}
                  {i === 0 ? " · latest" : ""}
                </span>
              </span>
              <Button
                size="sm"
                onClick={async () => {
                  if (
                    !(await confirm({
                      title: "Restore this version?",
                      message: (
                        <>
                          <p>
                            The content will be replaced with the version saved {formatDate(r.createdAt)}. The current version stays in
                            the history, so you can undo this.
                          </p>
                          {dirty && <p className="mt-2 font-semibold text-[#b42318]">Your unsaved changes on this screen will be lost.</p>}
                        </>
                      ),
                      confirmLabel: "Restore",
                    }))
                  )
                    return;
                  try {
                    const restored = await post<T>(`${base}/revisions/${r.id}/restore`);
                    toast("success", "Version restored.");
                    onRestored(restored);
                    load();
                  } catch (e) {
                    toast("error", errorText(e, "Restore failed."));
                  }
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ol>
      )}
      {showAuditLink && (
        <p className="mt-2 text-xs text-ink-muted">
          All changes are also recorded in the <Link href="/admin/audit/">activity log</Link>.
        </p>
      )}
    </Panel>
  );
}
