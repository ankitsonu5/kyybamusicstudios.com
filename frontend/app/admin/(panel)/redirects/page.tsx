"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { RowActions } from "@/components/admin/RowActions";
import { Button, Empty, ErrorNote, Modal, PageTitle, Pager, Select, Spinner, TextInput, useToast } from "@/components/admin/ui";
import { ApiError, patch, post as apiPost, qs } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type Paged, type Redirect } from "@/lib/admin/types";

type Form = { id?: number; from: string; to: string; type: 301 | 302 };

export default function RedirectsPage() {
  return (
    <RequirePermission perm="content">
      <Redirects />
    </RequirePermission>
  );
}

function Redirects() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useResource<Paged<Redirect> | Redirect[]>(`/redirects${qs({ q: dq, page, pageSize: 50 })}`);
  const paged: Paged<Redirect> | null = data ? (Array.isArray(data) ? { items: data, total: data.length, page: 1, pageSize: data.length || 1 } : data) : null;
  const [edit, setEdit] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function save() {
    if (!edit) return;
    const e: Record<string, string> = {};
    if (!edit.from.trim()) e.from = "Enter the old address.";
    if (!edit.to.trim()) e.to = "Enter the new address.";
    if (edit.from.trim() && edit.from.trim() === edit.to.trim()) e.to = "The new address must be different.";
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const body = { from: edit.from.trim(), to: edit.to.trim(), type: edit.type };
      if (edit.id) await patch(`/redirects/${edit.id}`, body);
      else await apiPost("/redirects", body);
      toast("success", "Redirect saved. It takes effect within a few seconds.");
      setEdit(null);
      reload();
    } catch (err) {
      if (err instanceof ApiError) setErrors({ ...err.fieldMap(), _: err.message });
      else setErrors({ _: "Save failed." });
    } finally {
      setBusy(false);
    }
  }

  const open = (f: Form) => {
    setEdit(f);
    setErrors({});
  };

  return (
    <>
      <PageTitle
        title="Redirects"
        description="Send visitors and search engines from an old address to a new one. Loops and chains are blocked automatically. Redirects for changed post slugs are created for you."
        actions={
          <Button variant="primary" onClick={() => open({ from: "", to: "", type: 301 })}>
            <Plus className="size-4" aria-hidden /> Add redirect
          </Button>
        }
      />
      <div className="mb-4 rounded-xl border border-line bg-white p-3">
        <label className="block text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input
            type="search"
            className="field-input"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Old or new address"
          />
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !paged && <Spinner />}
      {paged && paged.items.length === 0 && <Empty title={dq ? "No redirects match your search" : "No redirects yet"} />}
      {paged && paged.items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
              <tr>
                <th className="px-4 py-3">From</th>
                <th className="px-4 py-3">To</th>
                <th className="px-4 py-3">Type</th>
                <th className="hidden px-4 py-3 md:table-cell">Updated</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.items.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0 hover:bg-surface">
                  <td className="max-w-xs px-4 py-2 font-mono text-xs break-all">{r.from}</td>
                  <td className="max-w-xs px-4 py-2 font-mono text-xs break-all">{r.to}</td>
                  <td className="px-4 py-2">{r.type === 302 ? "302 temporary" : "301 permanent"}</td>
                  <td className="hidden px-4 py-2 whitespace-nowrap text-ink-muted md:table-cell">{formatDate(r.updatedAt, false)}</td>
                  <td className="px-4 py-2">
                    <RowActions
                      apiPath={`/redirects/${r.id}`}
                      label={`redirect from ${r.from}`}
                      deleteMessage={`${r.from} will return “not found” unless a page exists there.`}
                      onDone={reload}
                    >
                      <Button size="sm" variant="ghost" aria-label={`Edit redirect from ${r.from}`} onClick={() => open({ id: r.id, from: r.from, to: r.to, type: r.type })}>
                        <Pencil className="size-4" aria-hidden /> Edit
                      </Button>
                    </RowActions>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {paged && <Pager page={paged.page} pageCount={pageCount(paged)} onPage={setPage} />}
      <Modal title={edit?.id ? "Edit redirect" : "Add redirect"} open={!!edit} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {errors._ && <ErrorNote error={errors._} />}
            <TextInput
              label="From (old address on this site)"
              value={edit.from}
              onChange={(v) => setEdit({ ...edit, from: v })}
              error={errors.from}
              mono
              placeholder="/old-page/"
            />
            <TextInput
              label="To (new address)"
              value={edit.to}
              onChange={(v) => setEdit({ ...edit, to: v })}
              error={errors.to}
              mono
              placeholder="/new-page/"
              hint="A path on this site (recommended) or a full https:// address. Choose the most relevant page — not always the home page."
            />
            <Select
              label="Type"
              value={String(edit.type)}
              onChange={(v) => setEdit({ ...edit, type: Number(v) as 301 | 302 })}
              options={[
                { value: "301", label: "301 — moved permanently (recommended)" },
                { value: "302", label: "302 — temporary" },
              ]}
              error={errors.type}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button onClick={() => setEdit(null)}>Cancel</Button>
              <Button type="submit" variant="primary" busy={busy}>
                Save
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
