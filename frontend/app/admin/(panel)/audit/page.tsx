"use client";

import { useState } from "react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { Empty, ErrorNote, PageTitle, Pager, Spinner } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import { pageCount, type AuditRow, type Paged } from "@/lib/admin/types";

export default function AuditPage() {
  return (
    <RequirePermission perm="audit">
      <Audit />
    </RequirePermission>
  );
}

function Audit() {
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useResource<Paged<AuditRow>>(`/audit?page=${page}`);
  return (
    <>
      <PageTitle title="Activity log" description="Who changed what, and when. Kept for accountability; it cannot be edited." />
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && <Empty title="No activity yet" />}
      {data && data.items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Who</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 whitespace-nowrap text-ink-muted">{formatDate(r.createdAt)}</td>
                  <td className="px-4 py-2">
                    {r.user?.name ?? "System"}
                    {r.user?.email && <div className="text-xs text-ink-muted">{r.user.email}</div>}
                  </td>
                  <td className="px-4 py-2 font-mono text-xs">{r.action}</td>
                  <td className="px-4 py-2 text-ink-muted">
                    {r.summary || [r.entity, r.entityId].filter(Boolean).join(" #")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={data.page} pageCount={pageCount(data)} onPage={setPage} />}
    </>
  );
}
