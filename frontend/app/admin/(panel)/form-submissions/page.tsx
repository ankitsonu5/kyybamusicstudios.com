"use client";

import { useState } from "react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { Empty, ErrorNote, PageTitle, Pager, Spinner } from "@/components/admin/ui";
import { qs } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type FormSubmission, type Paged } from "@/lib/admin/types";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

export default function FormSubmissionsPage() {
  return (
    <RequirePermission perm="bookings">
      <Submissions />
    </RequirePermission>
  );
}

function Submissions() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useResource<Paged<FormSubmission>>(`/form-submissions${qs({ q: dq, page })}`);
  return (
    <>
      <PageTitle title="Form submissions" description="Messages sent through the website's forms (contact, inquiries…). Newest first." />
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
            placeholder="Name, email or message"
          />
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && <Empty title={dq ? "No submissions match your search" : "No form submissions yet"} />}
      {data && data.items.length > 0 && (
        <ul className="space-y-3">
          {data.items.map((s) => (
            <li key={s.id} className="rounded-xl border border-line bg-white p-4">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">{s.form}</p>
                <p className="text-xs text-ink-muted">{formatDate(s.createdAt)}</p>
              </div>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[12rem_1fr]">
                {Object.entries(s.data ?? {}).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="break-words whitespace-pre-wrap">
                      {typeof v === "string" && /^\S+@\S+\.\S+$/.test(v) ? <a href={`mailto:${v}`}>{v}</a> : show(v)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {data && <Pager page={data.page} pageCount={pageCount(data)} onPage={setPage} />}
    </>
  );
}
