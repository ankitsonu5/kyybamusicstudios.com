"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { Ban } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { Badge, Button, ErrorNote, PageTitle, Panel, Spinner, useConfirm, useToast } from "@/components/admin/ui";
import { errorText, post } from "@/lib/admin/client";
import { formatDate, formatDay, formatMoney } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import type { BookingDetail } from "@/lib/admin/types";

export default function BookingDetailPage() {
  return (
    <RequirePermission perm="bookings">
      <Booking />
    </RequirePermission>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-line py-2 last:border-0 sm:grid-cols-[10rem_1fr]">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="text-[0.95rem] break-words">{children}</dd>
    </div>
  );
}

function addonsText(a: unknown): string {
  if (!a) return "None";
  if (Array.isArray(a)) {
    if (!a.length) return "None";
    return a
      .map((x) => (typeof x === "string" ? x : typeof x === "object" && x ? String((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).label ?? JSON.stringify(x)) : String(x)))
      .join(", ");
  }
  if (typeof a === "object") {
    const entries = Object.entries(a as Record<string, unknown>).filter(([, v]) => v);
    return entries.length ? entries.map(([k, v]) => (v === true ? k : `${k}: ${String(v)}`)).join(", ") : "None";
  }
  return String(a);
}

function Booking() {
  const { source, id } = useParams<{ source: string; id: string }>();
  const { data, error, reload, setData } = useResource<BookingDetail>(`/bookings/${source}/${id}`);
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const cancelled = /cancel/i.test(data.status);
  const label = source === "monday" ? "Monday Madness" : "Studio";

  async function cancel() {
    if (!data) return;
    const ok = await confirm({
      title: `Cancel booking ${data.reference}?`,
      danger: true,
      confirmLabel: "Cancel booking",
      message: (
        <div className="space-y-2">
          <p>
            The {source === "monday" ? "Monday Madness spot" : "studio time"} on <strong>{formatDay(data.date)}</strong>, {data.startTime}–{data.endTime}, becomes
            available for others to book.
          </p>
          <p className="rounded-lg border border-[#fedf89] bg-[#fffaeb] p-3 text-[#93370d]">
            <strong>No refund is made.</strong> If the customer should get their money back, refund the payment in the Stripe dashboard.
          </p>
        </div>
      ),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const updated = await post<BookingDetail>(`/bookings/${source}/${id}/cancel`);
      setData({ ...data, ...updated });
      toast("success", "Booking cancelled. The time slot is free again.");
    } catch (e) {
      toast("error", errorText(e, "Could not cancel the booking."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle
        title={`${label} booking ${data.reference}`}
        back={{ href: `/admin/bookings/?source=${source}`, label: "Bookings" }}
        actions={
          !cancelled && (
            <Button variant="danger" busy={busy} onClick={cancel}>
              <Ban className="size-4" aria-hidden /> Cancel booking
            </Button>
          )
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Session">
          <dl>
            <Row label="Status">
              <Badge value={data.status} />
            </Row>
            <Row label="Date">{formatDay(data.date)}</Row>
            <Row label="Time">
              {data.startTime}–{data.endTime} ({data.hours} h)
            </Row>
            {data.room && <Row label="Room">{data.room}</Row>}
            <Row label="Add-ons">{addonsText(data.addons)}</Row>
            <Row label="Notes">{data.notes ? <span className="whitespace-pre-wrap">{data.notes}</span> : "—"}</Row>
            <Row label="Booked">{formatDate(data.createdAt)}</Row>
          </dl>
        </Panel>
        <Panel title="Customer">
          <dl>
            <Row label="Name">{data.name}</Row>
            <Row label="Email">
              <a href={`mailto:${data.email}`}>{data.email}</a>
            </Row>
            <Row label="Phone">{data.phone ? <a href={`tel:${data.phone}`}>{data.phone}</a> : "—"}</Row>
            <Row label="Confirmation email">{data.emailSentAt ? `Sent ${formatDate(data.emailSentAt)}` : "Not sent"}</Row>
          </dl>
        </Panel>
        <Panel title="Payment">
          <dl>
            <Row label="Total">{formatMoney(data.total, data.currency)}</Row>
            <Row label="Paid">{data.paidAt ? formatDate(data.paidAt) : "Not paid"}</Row>
            {data.payment && (
              <>
                <Row label="Amount paid">{formatMoney(data.payment.amountPaid, data.currency)}</Row>
                <Row label="Provider">{data.payment.provider}</Row>
                <Row label="Checkout session">
                  <span className="font-mono text-xs">{data.payment.sessionId}</span>
                </Row>
              </>
            )}
          </dl>
          <p className="mt-3 text-xs text-ink-muted">Refunds and payment disputes are handled in the Stripe dashboard.</p>
        </Panel>
      </div>
    </>
  );
}
