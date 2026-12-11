"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { del, errorText } from "@/lib/admin/client";
import { Button, useConfirm, useToast } from "./ui";

/** Edit / Delete buttons for one row of an admin list (delete is permanent). */
export function RowActions({
  editHref,
  apiPath,
  label,
  canDelete = true,
  deleteMessage,
  onDone,
  children,
}: {
  editHref?: string;
  apiPath: string;
  label: string;
  canDelete?: boolean;
  deleteMessage?: ReactNode;
  onDone: () => void;
  children?: ReactNode;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex justify-end gap-1 whitespace-nowrap">
      {children}
      {editHref && (
        <Link
          href={editHref}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-ink no-underline hover:bg-surface"
          aria-label={`Edit ${label}`}
        >
          <Pencil className="size-4" aria-hidden /> Edit
        </Link>
      )}
      {canDelete && (
        <Button
          size="sm"
          variant="ghost"
          busy={busy}
          className="text-[#b42318] hover:bg-[#fef3f2]"
          aria-label={`Delete ${label}`}
          onClick={async () => {
            if (
              !(await confirm({
                title: `Delete “${label}”?`,
                message: deleteMessage ?? "This is permanent and cannot be undone.",
                danger: true,
                confirmLabel: "Delete",
              }))
            )
              return;
            setBusy(true);
            try {
              await del(apiPath);
              toast("success", "Deleted.");
              onDone();
            } catch (e) {
              toast("error", errorText(e, "Delete failed."));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Trash2 className="size-4" aria-hidden /> Delete
        </Button>
      )}
    </div>
  );
}
