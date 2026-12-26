"use client";

import Link from "next/link";
import { CalendarRange, Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { Badge, Empty, ErrorNote, PageTitle, Pager, Spinner } from "@/components/admin/ui";
import { qs } from "@/lib/admin/client";
import { formatDay, formatMoney } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type BookingRow, type BookingSource, type Paged } from "@/lib/admin/types";
import { useParamState, useSyncQuery } from "@/lib/admin/url-state";

const SOURCES: { key: BookingSource; label: string }[] = [
  { key: "studio", label: "Studio & services" },
  { key: "monday", label: "Monday Madness" },
];
const STATUSES = ["confirmed", "completed", "no_show", "pending_payment", "payment_review", "cancelled", "expired"];

export default function BookingsPage() {
  return (
    <RequirePermission perm="bookings">
      <Bookings />
    </RequirePermission>
  );
}

function Bookings() {
  const [source, setSource] = useParamState("source", "studio");
  const [status, setStatus] = useParamState("status");
  const [from, setFrom] = useParamState("from");
  const [to, setTo] = useParamState("to");
  const [q, setQ] = useParamState("q");
  const [pageStr, setPageStr] = useParamState("page", "1");
  const page = Number(pageStr) || 1;
  const setPage = (p: number) => setPageStr(String(p));
  const dq = useDebounced(q);
  useSyncQuery({ source, status, from, to, q: dq, page });
  const { data, error, loading, reload } = useResource<Paged<BookingRow>>(`/bookings${qs({ source, status, from, to, q: dq, page, pageSize: 25 })}`);
  const reset = (fn: () => void) => {
    fn();
    setPage(1);
  };
  return (
    <>
      <PageTitle
        title="Bookings"
        description="Studio rooms, services and Monday Madness — online and staff bookings. Open a booking to reschedule, refund, add notes or mark it completed."
        actions={
          <>
            <Link href="/admin/calendar/" className="btn-secondary">
              <CalendarRange className="size-4" aria-hidden /> Calendar
            </Link>
            <Link href="/admin/bookings/new/" className="btn-primary">
              <Plus className="size-4" aria-hidden /> New booking
            </Link>
          </>
        }
      />
      <div role="tablist" aria-label="Booking type" className="mb-4 inline-flex gap-1 rounded-lg bg-surface-2 p-1">
        {SOURCES.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={source === s.key}
            onClick={() => reset(() => setSource(s.key))}
            className={`min-h-9 rounded-md px-4 text-sm font-semibold ${source === s.key ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-white p-3">
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input type="search" className="field-input" value={q} onChange={(e) => reset(() => setQ(e.target.value))} placeholder="Name, email, phone or reference" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Status</span>
          <select className="field-input" value={status} onChange={(e) => reset(() => setStatus(e.target.value))}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {(s[0]!.toUpperCase() + s.slice(1)).replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">From date</span>
          <input type="date" className="field-input" value={from} onChange={(e) => reset(() => setFrom(e.target.value))} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">To date</span>
          <input type="date" className="field-input" value={to} min={from || undefined} onChange={(e) => reset(() => setTo(e.target.value))} />
        </label>
        {(q || status || from || to) && (
          <button
            type="button"
            className="min-h-10 rounded-lg px-3 text-sm font-semibold text-brand-700 underline"
            onClick={() =>
              reset(() => {
                setQ("");
                setStatus("");
                setFrom("");
                setTo("");
              })
            }
          >
            Clear filters
          </button>
        )}
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && <Empty title="No bookings match these filters" />}
      {data && data.items.length > 0 && (
        <>
          <p className="mb-2 text-sm text-ink-muted" aria-live="polite">
            {data.total.toLocaleString()} booking{data.total === 1 ? "" : "s"}
          </p>
          <div className="overflow-x-auto rounded-xl border border-line bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
                <tr>
                  <th className="px-4 py-3">Session</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="hidden px-4 py-3 md:table-cell">{source === "monday" ? "Hours" : "Room"}</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((b) => (
                  <tr key={b.id} className="border-b border-line last:border-0 hover:bg-surface">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Link href={`/admin/bookings/${b.source}/${b.id}/`} className="font-semibold text-ink">
                        {formatDay(b.date)}
                      </Link>
                      <div className="text-xs text-ink-muted">
                        {b.startTime}–{b.endTime} · <span className="font-mono">{b.reference}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium">{b.name}</span>
                      <div className="text-xs text-ink-muted">{b.email}</div>
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">{source === "monday" ? `${b.hours} h` : `${b.room} · ${b.hours} h`}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">{formatMoney(b.total, b.currency)}</td>
                    <td className="px-4 py-3">
                      <Badge value={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageCount={pageCount(data)} onPage={setPage} />
        </>
      )}
    </>
  );
}
