"use client";

import Link from "next/link";
import { Download } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { Empty, ErrorNote, PageTitle, Pager, Spinner } from "@/components/admin/ui";
import { qs } from "@/lib/admin/client";
import { formatDay, formatMoney } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type Paged } from "@/lib/admin/types";
import { useParamState, useSyncQuery } from "@/lib/admin/url-state";
import type { Customer } from "@/lib/admin/schedule";

export default function CustomersPage() {
  return (
    <RequirePermission perm="bookings">
      <Customers />
    </RequirePermission>
  );
}

const SORTS = [
  { value: "-lastActivity", label: "Recent activity" },
  { value: "name", label: "Name A–Z" },
  { value: "-bookings", label: "Most bookings" },
  { value: "-totalPaid", label: "Most paid" },
  { value: "-lastVisit", label: "Last visit" },
];

function Customers() {
  const [q, setQ] = useParamState("q");
  const [tag, setTag] = useParamState("tag");
  const [sort, setSort] = useParamState("sort", "-lastActivity");
  const [pageStr, setPageStr] = useParamState("page", "1");
  const page = Number(pageStr) || 1;
  const dq = useDebounced(q);
  useSyncQuery({ q: dq, tag, sort, page });
  const { data, error, loading, reload } = useResource<Paged<Customer> & { tags: string[] }>(`/customers${qs({ q: dq, tag, sort, page, pageSize: 25 })}`);
  return (
    <>
      <PageTitle
        title="Customers"
        description="Everyone who booked (studio, services, Monday Madness) or wrote to us through the website — one row per email address."
        actions={
          <a href={`/api/admin/customers/export.csv${qs({ q: dq, tag })}`} className="btn-secondary" download>
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-white p-3">
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input type="search" className="field-input" value={q} onChange={(e) => (setQ(e.target.value), setPageStr("1"))} placeholder="Name, email or phone" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Tag</span>
          <select className="field-input" value={tag} onChange={(e) => (setTag(e.target.value), setPageStr("1"))}>
            <option value="">All customers</option>
            {(data?.tags ?? []).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Sort</span>
          <select className="field-input" value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && <Empty title={dq || tag ? "No customers match" : "No customers yet"} />}
      {data && data.items.length > 0 && (
        <>
          <p className="mb-2 text-sm text-ink-muted" aria-live="polite">
            {data.total.toLocaleString()} customer{data.total === 1 ? "" : "s"}
          </p>
          <div className="overflow-x-auto rounded-xl border border-line bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="hidden px-4 py-3 md:table-cell">Phone</th>
                  <th className="px-4 py-3 text-right">Bookings</th>
                  <th className="px-4 py-3 text-right">Total paid</th>
                  <th className="hidden px-4 py-3 lg:table-cell">Last visit</th>
                  <th className="hidden px-4 py-3 lg:table-cell">Tags</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.email} className="border-b border-line last:border-0 hover:bg-surface">
                    <td className="px-4 py-3">
                      <Link href={`/admin/customers/${encodeURIComponent(c.email)}/`} className="font-semibold text-ink">
                        {c.name || c.email}
                      </Link>
                      <div className="text-xs text-ink-muted">
                        {c.email}
                        {c.leadCount > 0 && ` · ${c.leadCount} message${c.leadCount === 1 ? "" : "s"}`}
                      </div>
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">{c.phone || "—"}</td>
                    <td className="px-4 py-3 text-right">{c.bookingCount}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">{formatMoney(c.totalPaid)}</td>
                    <td className="hidden px-4 py-3 whitespace-nowrap lg:table-cell">
                      {c.lastVisit ? formatDay(c.lastVisit) : "—"}
                      {c.nextVisit && <div className="text-xs text-leaf-700">Next: {formatDay(c.nextVisit)}</div>}
                    </td>
                    <td className="hidden px-4 py-3 lg:table-cell">
                      <span className="flex flex-wrap gap-1">
                        {c.tags.map((t) => (
                          <span key={t} className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium">
                            {t}
                          </span>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageCount={pageCount(data)} onPage={(p) => setPageStr(String(p))} />
        </>
      )}
    </>
  );
}
