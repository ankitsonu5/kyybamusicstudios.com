"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { NotesPanel } from "@/components/admin/NotesPanel";
import { TagsInput } from "@/components/admin/fields";
import { Badge, Button, ErrorNote, PageTitle, Panel, Spinner, TextInput, useToast } from "@/components/admin/ui";
import { errorText, patch, qs } from "@/lib/admin/client";
import { formatDate, formatDay, formatMoney } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import { ampm, bookingHref, toMin, type CustomerDetail } from "@/lib/admin/schedule";

export default function CustomerPage() {
  return (
    <RequirePermission perm="bookings">
      <CustomerScreen />
    </RequirePermission>
  );
}

function CustomerScreen() {
  const { email } = useParams<{ email: string }>();
  const addr = decodeURIComponent(email);
  const { data, error, reload, setData } = useResource<CustomerDetail>(`/customers/${encodeURIComponent(addr)}`);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  return (
    <>
      <PageTitle
        title={data.name || data.email}
        back={{ href: "/admin/customers/", label: "Customers" }}
        description={
          <>
            <a href={`mailto:${data.email}`}>{data.email}</a>
            {data.phone && (
              <>
                {" "}
                · <a href={`tel:${data.phone}`}>{data.phone}</a>
              </>
            )}
            {data.firstSeen && ` · customer since ${formatDate(data.firstSeen, false)}`}
          </>
        }
        actions={
          <Link href={`/admin/bookings/new/${qs({ email: data.email })}`} className="btn-primary">
            <Plus className="size-4" aria-hidden /> New booking
          </Link>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        {[
          ["Bookings", String(data.bookingCount)],
          ["Total paid", formatMoney(data.totalPaid)],
          ["Last visit", data.lastVisit ? formatDay(data.lastVisit) : "—"],
          ["Next booking", data.nextVisit ? formatDay(data.nextVisit) : "—"],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-line bg-white p-4">
            <p className="text-sm text-ink-muted">{k}</p>
            <p className="mt-1 text-xl font-bold">{v}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Panel title={`Bookings (${data.bookings.length})`}>
            {data.bookings.length === 0 ? (
              <p className="text-sm text-ink-muted">No bookings.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {data.bookings.map((b) => (
                  <li key={`${b.source}${b.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link href={bookingHref(b)} className="font-medium text-ink">
                      {formatDay(b.date)} · {ampm(toMin(b.startTime))}
                      <span className="block text-xs font-normal text-ink-muted">
                        {b.room} · {b.reference}
                        {b.attendees > 1 && ` · ${b.attendees} attendees`}
                      </span>
                    </Link>
                    <span className="flex items-center gap-2">
                      <span className="text-ink-muted">{formatMoney(b.amountPaid, b.currency)}</span>
                      <Badge value={b.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title={`Website messages (${data.leads.length})`}>
            {data.leads.length === 0 ? (
              <p className="text-sm text-ink-muted">No form messages.</p>
            ) : (
              <ul className="space-y-3">
                {data.leads.map((l) => (
                  <li key={l.id} className="rounded-lg bg-surface p-3 text-sm">
                    <p className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <Link href={`/admin/form-submissions/?id=${l.id}`} className="font-semibold">
                        {l.formLabel}
                      </Link>
                      <span className="flex items-center gap-2 text-xs text-ink-muted">
                        {formatDate(l.createdAt)} <Badge value={l.status} />
                      </span>
                    </p>
                    <dl className="grid gap-x-3 sm:grid-cols-[9rem_1fr]">
                      {l.fields.map((f) => (
                        <div key={f.key} className="contents">
                          <dt className="text-ink-muted">{f.label}</dt>
                          <dd className="break-words whitespace-pre-wrap">{f.value || "—"}</dd>
                        </div>
                      ))}
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <div className="space-y-6">
          <ProfilePanel data={data} onSaved={setData} />
          <NotesPanel notes={data.notes} path={`/customers/${encodeURIComponent(data.email)}/notes`} onChange={(notes) => setData({ ...data, notes })} />
        </div>
      </div>
    </>
  );
}

function ProfilePanel({ data, onSaved }: { data: CustomerDetail; onSaved: (c: CustomerDetail) => void }) {
  const toast = useToast();
  const [name, setName] = useState(data.name);
  const [phone, setPhone] = useState(data.phone);
  const [tags, setTags] = useState(data.tags);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      onSaved(await patch<CustomerDetail>(`/customers/${encodeURIComponent(data.email)}`, { name, phone, tags }));
      toast("success", "Customer saved.");
    } catch (e) {
      toast("error", errorText(e, "Could not save."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Profile">
      <div className="space-y-3">
        <TextInput label="Name" value={name} onChange={setName} />
        <TextInput label="Phone" value={phone} onChange={setPhone} />
        <TagsInput label="Tags" value={tags} onChange={setTags} hint="e.g. vip, podcast, label — press Enter to add" />
        <div className="flex justify-end">
          <Button variant="primary" size="sm" busy={busy} onClick={save}>
            Save profile
          </Button>
        </div>
      </div>
    </Panel>
  );
}
