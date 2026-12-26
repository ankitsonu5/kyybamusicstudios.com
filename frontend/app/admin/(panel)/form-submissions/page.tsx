"use client";

import Link from "next/link";
import { Download, MessageSquare } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { NotesPanel } from "@/components/admin/NotesPanel";
import {
  Badge,
  Empty,
  ErrorNote,
  Modal,
  PageTitle,
  Pager,
  Spinner,
  useToast,
} from "@/components/admin/ui";
import { errorText, patch, qs } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type Paged } from "@/lib/admin/types";
import { useParamState, useSyncQuery } from "@/lib/admin/url-state";
import {
  LEAD_STATUSES,
  type Lead,
  type LeadStatus,
  type Note,
} from "@/lib/admin/schedule";

export default function LeadsPage() {
  return (
    <RequirePermission perm="bookings">
      <Leads />
    </RequirePermission>
  );
}

type LeadList = Paged<Lead> & {
  forms: { form: string; label: string; count: number }[];
};

function Leads() {
  const toast = useToast();
  const [q, setQ] = useParamState("q");
  const [status, setStatus] = useParamState("status");
  const [form, setForm] = useParamState("form");
  const [pageStr, setPageStr] = useParamState("page", "1");
  const [openId, setOpenId] = useParamState("id");
  const page = Number(pageStr) || 1;
  const dq = useDebounced(q);
  useSyncQuery({ q: dq, status, form, page, id: openId });
  const { data, error, loading, reload, setData } = useResource<LeadList>(
    `/leads${qs({ q: dq, status, form, page, pageSize: 25 })}`,
  );

  async function setLeadStatus(l: Lead, s: LeadStatus) {
    try {
      const updated = await patch<Lead>(`/leads/${l.id}`, { status: s });
      if (data)
        setData({
          ...data,
          items: data.items.map((x) =>
            x.id === l.id ? { ...x, ...updated } : x,
          ),
        });
    } catch (e) {
      toast("error", errorText(e, "Could not update the lead."));
    }
  }

  return (
    <>
      <PageTitle
        title="Leads"
        description="Messages from the website's forms (contact, podcast booking, inquiries). The studio inbox gets an email for each one; track who you've answered here."
        actions={
          <a
            href={`/api/admin/leads/export.csv${qs({ q: dq, status, form })}`}
            className="btn-secondary"
            download
          >
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-white p-3">
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input
            type="search"
            className="field-input"
            value={q}
            onChange={(e) => (setQ(e.target.value), setPageStr("1"))}
            placeholder="Name, email or message"
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Status</span>
          <select
            className="field-input"
            value={status}
            onChange={(e) => (setStatus(e.target.value), setPageStr("1"))}
          >
            <option value="">All</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Form</span>
          <select
            className="field-input"
            value={form}
            onChange={(e) => (setForm(e.target.value), setPageStr("1"))}
          >
            <option value="">All forms</option>
            {(data?.forms ?? []).map((f) => (
              <option key={f.form} value={f.form}>
                {f.label} ({f.count})
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && (
        <Empty
          title={dq || status || form ? "No leads match" : "No messages yet"}
        />
      )}
      {data && data.items.length > 0 && (
        <ul className="space-y-3">
          {data.items.map((l) => (
            <li
              key={l.id}
              className="rounded-xl border border-line bg-white p-4"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">
                    {l.formLabel}
                    {(l.name || l.email) && (
                      <span className="font-normal text-ink-muted">
                        {" "}
                        · {l.name || l.email}
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {formatDate(l.createdAt)}
                    {l.page && ` · from ${l.page}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge value={l.status} />
                  <select
                    className="field-input w-auto"
                    value={l.status}
                    aria-label={`Status of the message from ${l.name || l.email || "unknown"}`}
                    onChange={(e) =>
                      setLeadStatus(l, e.target.value as LeadStatus)
                    }
                  >
                    {LEAD_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setOpenId(String(l.id))}
                  >
                    <MessageSquare className="size-4" aria-hidden /> Notes
                    {l.noteCount ? ` (${l.noteCount})` : ""}
                  </button>
                </div>
              </div>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
                {l.fields.map((f) => (
                  <div key={f.key} className="contents">
                    <dt className="text-ink-muted">{f.label}</dt>
                    <dd className="break-words whitespace-pre-wrap">
                      {/^\S+@\S+\.\S+$/.test(f.value) ? (
                        <a href={`mailto:${f.value}`}>{f.value}</a>
                      ) : (
                        f.value || "—"
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {l.email && (
                <p className="mt-2 text-sm">
                  <Link
                    href={`/admin/customers/${encodeURIComponent(l.email)}/`}
                  >
                    Customer history →
                  </Link>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Pager
          page={data.page}
          pageCount={pageCount(data)}
          onPage={(p) => setPageStr(String(p))}
        />
      )}
      <LeadModal id={openId} onClose={() => (setOpenId(""), reload())} />
    </>
  );
}

function LeadModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, setData } = useResource<Lead & { notes: Note[] }>(
    id ? `/leads/${id}` : null,
  );
  return (
    <Modal
      title={
        data
          ? `${data.formLabel} · ${data.name || data.email || `#${data.id}`}`
          : "Lead"
      }
      open={!!id}
      onClose={onClose}
    >
      {!data ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_1fr]">
            {data.fields.map((f) => (
              <div key={f.key} className="contents">
                <dt className="text-ink-muted">{f.label}</dt>
                <dd className="break-words whitespace-pre-wrap">
                  {f.value || "—"}
                </dd>
              </div>
            ))}
          </dl>
          <NotesPanel
            notes={data.notes}
            path={`/leads/${data.id}/notes`}
            onChange={(notes) => setData({ ...data, notes })}
          />
        </div>
      )}
    </Modal>
  );
}
