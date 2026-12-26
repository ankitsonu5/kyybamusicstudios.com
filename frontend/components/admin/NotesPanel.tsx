"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useMe } from "@/components/admin/AdminShell";
import { Button, Panel, TextArea, useToast } from "@/components/admin/ui";
import { del, errorText, post } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import type { Note } from "@/lib/admin/schedule";

/** Internal staff notes (bookings, customers, leads). */
export function NotesPanel({
  notes,
  path,
  onChange,
}: {
  notes: Note[];
  path: string;
  onChange: (n: Note[]) => void;
}) {
  const me = useMe();
  const toast = useToast();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      onChange(await post<Note[]>(path, { body }));
      setBody("");
    } catch (e) {
      toast("error", errorText(e, "Could not save the note."));
    } finally {
      setBusy(false);
    }
  }
  async function remove(n: Note) {
    try {
      await del(`/notes/${n.id}`);
      onChange(notes.filter((x) => x.id !== n.id));
    } catch (e) {
      toast("error", errorText(e, "Could not delete the note."));
    }
  }
  return (
    <Panel title="Staff notes">
      {notes.length === 0 ? (
        <p className="mb-3 text-sm text-ink-muted">
          No notes yet. Notes are internal — customers never see them.
        </p>
      ) : (
        <ul className="mb-3 space-y-2">
          {notes.map((n) => (
            <li key={n.id} className="rounded-lg bg-surface p-3 text-sm">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-1 flex items-center justify-between text-xs text-ink-muted">
                <span>
                  {n.user?.name ?? "—"} · {formatDate(n.createdAt)}
                </span>
                {(n.userId === me.user.id || me.user.role === "admin") && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 hover:text-[#b42318]"
                    onClick={() => remove(n)}
                    aria-label="Delete note"
                  >
                    <Trash2 className="size-3.5" aria-hidden /> Delete
                  </button>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
      <TextArea
        label="Add a note"
        value={body}
        onChange={setBody}
        rows={2}
        maxLength={5000}
      />
      <div className="mt-2 flex justify-end">
        <Button
          size="sm"
          variant="primary"
          busy={busy}
          disabled={!body.trim()}
          onClick={add}
        >
          Save note
        </Button>
      </div>
    </Panel>
  );
}

