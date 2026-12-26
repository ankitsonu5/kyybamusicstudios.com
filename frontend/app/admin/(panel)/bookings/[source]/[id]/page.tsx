"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { NotesPanel } from "@/components/admin/NotesPanel";
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  Mail,
  RotateCcw,
  UserX,
  Undo2,
} from "lucide-react";
import {
  RequirePermission,
  useCan,
} from "@/components/admin/AdminShell";
import {
  Badge,
  Button,
  Checkbox,
  ErrorNote,
  Modal,
  PageTitle,
  Panel,
  Select,
  Spinner,
  TextInput,
  useConfirm,
  useToast,
} from "@/components/admin/ui";
import { ApiError, errorText, get, post, qs } from "@/lib/admin/client";
import { formatDate, formatDay, formatMoney } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import {
  ampm,
  hhmm,
  lengthLabel,
  toCents,
  toMin,
  type FullBooking,
  type Resource,
  type Slot,
} from "@/lib/admin/schedule";

export default function BookingDetailPage() {
  return (
    <RequirePermission perm="bookings">
      <Booking />
    </RequirePermission>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1 border-b border-line py-2 last:border-0 sm:grid-cols-[10rem_1fr]">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="text-[0.95rem] break-words">{children}</dd>
    </div>
  );
}

const PROVIDERS: Record<string, string> = {
  stripe: "Stripe (online)",
  mock: "Test payment (local)",
  cash: "Cash",
  offline: "Paid offline / at the studio",
  other: "Other",
  free: "Free / no payment",
};

function Booking() {
  const { source, id } = useParams<{ source: string; id: string }>();
  const { data, error, reload, setData } = useResource<FullBooking>(
    `/bookings/${source}/${id}`,
  );
  const confirm = useConfirm();
  const toast = useToast();
  const can = useCan();
  const [busy, setBusy] = useState("");
  const [modal, setModal] = useState<"" | "reschedule" | "refund">("");
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const active = ["confirmed", "completed", "no_show"].includes(data.status);
  const movable =
    data.status === "confirmed" || data.status === "pending_payment";
  const cancellable = [
    "confirmed",
    "completed",
    "no_show",
    "pending_payment",
    "payment_review",
  ].includes(data.status);
  const label =
    source === "monday"
      ? "Monday Madness"
      : data.kind === "service"
        ? "Service"
        : "Studio";
  const length = toMin(data.endTime) - toMin(data.startTime);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy("");
    }
  }
  const outcome = (o: "completed" | "no_show" | null) =>
    run(`outcome-${o}`, async () => {
      setData(
        await post<FullBooking>(`/bookings/${source}/${id}/outcome`, {
          outcome: o,
        }),
      );
      toast(
        "success",
        o === "completed"
          ? "Marked as completed."
          : o === "no_show"
            ? "Marked as no-show."
            : "Outcome cleared.",
      );
    });
  const resend = () =>
    run("resend", async () => {
      await post(`/bookings/${source}/${id}/resend-confirmation`);
      toast("success", `Confirmation email queued for ${data.email}.`);
      reload();
    });
  async function cancel() {
    if (!data) return;
    const ok = await confirm({
      title: `Cancel booking ${data.reference}?`,
      danger: true,
      confirmLabel: "Cancel booking",
      message: (
        <div className="space-y-2">
          <p>
            The time on <strong>{formatDay(data.date)}</strong>,{" "}
            {ampm(toMin(data.startTime))}–{ampm(toMin(data.endTime))}, becomes
            available for others to book.
          </p>
          {data.refundable > 0 && (
            <p className="rounded-lg border border-[#fedf89] bg-[#fffaeb] p-3 text-[#93370d]">
              <strong>No refund is made by cancelling.</strong>{" "}
              {can("payments")
                ? "Use “Refund” to give money back."
                : "Ask an admin to refund the payment."}
            </p>
          )}
        </div>
      ),
    });
    if (!ok) return;
    run("cancel", async () => {
      await post(`/bookings/${source}/${id}/cancel`);
      reload();
      toast("success", "Booking cancelled. The time slot is free again.");
    });
  }

  return (
    <>
      <PageTitle
        title={`${label} booking ${data.reference}`}
        back={{ href: `/admin/bookings/?source=${source}`, label: "Bookings" }}
        actions={
          <>
            <Link
              href={`/admin/calendar/?view=day&date=${data.date}`}
              className="btn-secondary"
            >
              <CalendarClock className="size-4" aria-hidden /> Calendar
            </Link>
            {movable && (
              <Button onClick={() => setModal("reschedule")}>
                <CalendarClock className="size-4" aria-hidden /> Reschedule
              </Button>
            )}
            {can("payments") && data.refundable > 0 && (
              <Button onClick={() => setModal("refund")}>
                <RotateCcw className="size-4" aria-hidden /> Refund
              </Button>
            )}
            {cancellable && (
              <Button
                variant="danger"
                busy={busy === "cancel"}
                onClick={cancel}
              >
                <Ban className="size-4" aria-hidden /> Cancel booking
              </Button>
            )}
          </>
        }
      />
      {active && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-3">
          <span className="mr-1 text-sm font-semibold">After the session:</span>
          {data.status !== "completed" && (
            <Button
              size="sm"
              busy={busy === "outcome-completed"}
              onClick={() => outcome("completed")}
            >
              <CheckCircle2 className="size-4" aria-hidden /> Mark completed
            </Button>
          )}
          {data.status !== "no_show" && (
            <Button
              size="sm"
              busy={busy === "outcome-no_show"}
              onClick={() => outcome("no_show")}
            >
              <UserX className="size-4" aria-hidden /> Mark no-show
            </Button>
          )}
          {data.status !== "confirmed" && (
            <Button
              size="sm"
              variant="ghost"
              busy={busy === "outcome-null"}
              onClick={() => outcome(null)}
            >
              <Undo2 className="size-4" aria-hidden /> Undo
            </Button>
          )}
          {data.email && (
            <Button
              size="sm"
              className="ml-auto"
              busy={busy === "resend"}
              onClick={resend}
            >
              <Mail className="size-4" aria-hidden /> Resend confirmation
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Session">
          <dl>
            <Row label="Status">
              <Badge value={data.status} />
            </Row>
            <Row label="Date">{formatDay(data.date)}</Row>
            <Row label="Time">
              {ampm(toMin(data.startTime))} – {ampm(toMin(data.endTime))} (
              {lengthLabel(length)})
            </Row>
            <Row label={data.kind === "service" ? "Service" : "Room"}>
              {data.room}
            </Row>
            {data.attendees > 1 && (
              <Row label="Attendees">{data.attendees}</Row>
            )}
            {Array.isArray(data.addons) && data.addons.length > 0 && (
                <Row label="Add-ons">
                  {(data.addons as string[]).join(", ")}
                </Row>
              )}
            <Row label="Customer notes">
              {data.notes ? (
                <span className="whitespace-pre-wrap">{data.notes}</span>
              ) : (
                "—"
              )}
            </Row>
            <Row label="Booked">
              {formatDate(data.createdAt)}{" "}
              {data.origin === "admin" ? "· by staff" : "· online"}
            </Row>
            <Row label="Reminder email">
              {data.reminderSentAt
                ? `Sent ${formatDate(data.reminderSentAt)}`
                : "Not sent yet"}
            </Row>
          </dl>
        </Panel>
        <Panel
          title="Customer"
          actions={
            data.email && (
              <Link
                href={`/admin/customers/${encodeURIComponent(data.email.toLowerCase())}/`}
                className="text-sm"
              >
                Customer history
              </Link>
            )
          }
        >
          <dl>
            <Row label="Name">{data.name}</Row>
            <Row label="Email">
              {data.email ? (
                <a href={`mailto:${data.email}`}>{data.email}</a>
              ) : (
                "—"
              )}
            </Row>
            <Row label="Phone">
              {data.phone ? (
                <a href={`tel:${data.phone}`}>{data.phone}</a>
              ) : (
                "—"
              )}
            </Row>
            <Row label="Confirmation email">
              {data.emailSentAt
                ? `Sent ${formatDate(data.emailSentAt)}`
                : "Not sent"}
            </Row>
          </dl>
        </Panel>
        <Panel title="Payment">
          <dl>
            <Row label="Total">
              {data.total === 0
                ? "Free / price on request"
                : formatMoney(data.total, data.currency)}
            </Row>
            <Row label="Paid">
              {formatMoney(data.payment?.amountPaid ?? 0, data.currency)}
              {data.paidAt && (
                <span className="text-sm text-ink-muted">
                  {" "}
                  · {formatDate(data.paidAt)}
                </span>
              )}
            </Row>
            {data.balanceDue > 0 && (
              <Row label="Balance due">
                {formatMoney(data.balanceDue, data.currency)} (at the studio)
              </Row>
            )}
            {data.refunded > 0 && (
              <Row label="Refunded">
                {formatMoney(data.refunded, data.currency)}
              </Row>
            )}
            <Row label="Method">
              {PROVIDERS[data.payment?.provider ?? ""] ??
                data.payment?.provider ??
                "—"}
            </Row>
            {data.payment?.sessionId && (
              <Row label="Checkout session">
                <span className="font-mono text-xs">
                  {data.payment.sessionId}
                </span>
              </Row>
            )}
          </dl>
          {data.refunds.length > 0 && (
            <>
              <h3 className="mt-4 mb-2 text-sm font-semibold">Refunds</h3>
              <ul className="divide-y divide-line text-sm">
                {data.refunds.map((r) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span>
                      <strong>{formatMoney(r.amount, data.currency)}</strong> ·{" "}
                      {r.method === "offline"
                        ? "recorded (cash/offline)"
                        : r.method === "mock"
                          ? "test refund"
                          : "Stripe"}
                      {r.reason && (
                        <span className="text-ink-muted"> · {r.reason}</span>
                      )}
                      {r.error && (
                        <span className="block text-[#b42318]">{r.error}</span>
                      )}
                    </span>
                    <span className="flex items-center gap-2 text-xs text-ink-muted">
                      {r.user?.name} · {formatDate(r.createdAt)}{" "}
                      <Badge value={r.status} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!can("payments") && data.refundable > 0 && (
            <p className="mt-3 text-xs text-ink-muted">
              Refunds are made by an admin.
            </p>
          )}
        </Panel>
        <NotesPanel
          notes={data.staffNotes}
          path={`/bookings/${source}/${id}/notes`}
          onChange={(notes) => setData({ ...data, staffNotes: notes })}
        />
      </div>
      <Modal
        title="Reschedule booking"
        open={modal === "reschedule"}
        onClose={() => setModal("")}
        wide
      >
        {modal === "reschedule" && (
          <RescheduleForm
            booking={data}
            source={source}
            onDone={(b) => {
              setData(b);
              setModal("");
              toast("success", "Booking moved.");
            }}
          />
        )}
      </Modal>
      <Modal
        title="Refund payment"
        open={modal === "refund"}
        onClose={() => setModal("")}
      >
        {modal === "refund" && (
          <RefundForm
            booking={data}
            source={source}
            onDone={(b) => {
              setData(b);
              setModal("");
              toast("success", "Refund made.");
            }}
          />
        )}
      </Modal>
    </>
  );
}

function RescheduleForm({
  booking,
  source,
  onDone,
}: {
  booking: FullBooking;
  source: string;
  onDone: (b: FullBooking) => void;
}) {
  const toast = useToast();
  const monday = source === "monday";
  const oldLen = toMin(booking.endTime) - toMin(booking.startTime);
  const [date, setDate] = useState(booking.date);
  const [roomId, setRoomId] = useState(booking.roomId);
  const [duration, setDuration] = useState(oldLen);
  const [start, setStart] = useState<number | null>(null);
  const [notify, setNotify] = useState(booking.status === "confirmed");
  const [busy, setBusy] = useState(false);
  const { data: resources } = useResource<Resource[]>(
    monday || booking.kind === "service" ? null : "/resources",
  );
  const [slots, setSlots] = useState<{
    key: string;
    slots: Slot[] | null;
    error: string;
  }>({ key: "", slots: null, error: "" });
  const key = `${roomId}|${date}|${duration}`;
  useEffect(() => {
    let alive = true;
    get<{ slots: Slot[] }>(
      `/schedule/availability${qs({ room: roomId, date, duration, exclude: `${source}:${booking.id}` })}`,
    )
      .then((r) => alive && setSlots({ key, slots: r.slots, error: "" }))
      .catch(
        (e) => alive && setSlots({ key, slots: null, error: errorText(e) }),
      );
    return () => {
      alive = false;
    };
  }, [key, roomId, date, duration, source, booking.id]);
  const shown =
    slots.key === key
      ? (slots.slots ?? []).filter(
          (s) => !monday || (s.start >= 540 && s.end <= 1320),
        )
      : null;

  async function save() {
    if (start === null) return;
    setBusy(true);
    try {
      const body = monday
        ? { date, startTime: hhmm(start), notify }
        : {
            date,
            startTime: hhmm(start),
            roomId,
            durationMinutes: duration,
            notify,
          };
      onDone(
        await post<FullBooking>(
          `/bookings/${source}/${booking.id}/reschedule`,
          body,
        ),
      );
    } catch (e) {
      toast("error", errorText(e, "Could not move the booking."));
      if (e instanceof ApiError && e.status === 409) setStart(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-muted">
        Now: {formatDay(booking.date)}, {ampm(toMin(booking.startTime))} –{" "}
        {ampm(toMin(booking.endTime))} · {booking.room}. The price stays the
        same.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <TextInput
          label="New date"
          type="date"
          value={date}
          onChange={(v) => (setDate(v), setStart(null))}
          hint={monday ? "Mondays only" : undefined}
        />
        {!monday && booking.kind === "room" && resources && (
          <Select
            label="Room"
            value={roomId}
            onChange={(v) => (setRoomId(v), setStart(null))}
            options={resources
              .filter((r) => r.kind === "room")
              .map((r) => ({ value: r.id, label: r.name }))}
          />
        )}
        {!monday && booking.kind === "room" && (
          <Select
            label="Length"
            value={String(duration)}
            onChange={(v) => (setDuration(Number(v)), setStart(null))}
            options={Array.from({ length: 32 }, (_, i) => (i + 1) * 30).map(
              (m) => ({ value: String(m), label: lengthLabel(m) }),
            )}
          />
        )}
      </div>
      <div>
        <p className="mb-2 text-sm font-semibold">Start time (studio time)</p>
        {slots.key === key && slots.error && <ErrorNote error={slots.error} />}
        {!shown && !slots.error && <Spinner label="Checking availability…" />}
        {shown && shown.length === 0 && (
          <p className="text-sm text-ink-muted">No times on this day.</p>
        )}
        {shown && (
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
            {shown.map((s) => (
              <button
                key={s.start}
                type="button"
                disabled={!s.available}
                aria-pressed={start === s.start}
                onClick={() => setStart(s.start)}
                className={`min-h-9 rounded-lg border text-sm font-medium disabled:cursor-not-allowed disabled:border-dashed disabled:text-ink-muted/60 disabled:line-through ${start === s.start ? "border-brand-600 bg-brand-600 text-white" : "border-line bg-white hover:border-ink-muted"}`}
              >
                {s.label}
                {s.seatsLeft !== undefined && s.available && (
                  <span className="block text-[0.7rem] opacity-80">
                    {s.seatsLeft} left
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
      {booking.status === "confirmed" && booking.email && (
        <Checkbox
          label="Email the customer the new time"
          checked={notify}
          onChange={setNotify}
          hint="Sends a fresh confirmation with the updated calendar invite."
        />
      )}
      <div className="flex justify-end">
        <Button
          variant="primary"
          busy={busy}
          disabled={start === null}
          onClick={save}
        >
          Move booking
        </Button>
      </div>
    </div>
  );
}

function RefundForm({
  booking,
  source,
  onDone,
}: {
  booking: FullBooking;
  source: string;
  onDone: (b: FullBooking) => void;
}) {
  const toast = useToast();
  const [amount, setAmount] = useState((booking.refundable / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [alsoCancel, setAlsoCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cents = toCents(amount);
  const online =
    booking.payment?.provider === "stripe" ||
    booking.payment?.provider === "mock" ||
    source === "monday";
  async function save() {
    if (!Number.isFinite(cents) || cents <= 0)
      return setErr("Enter an amount, e.g. 50 or 49.99.");
    if (cents > booking.refundable)
      return setErr(
        `At most ${formatMoney(booking.refundable, booking.currency)}.`,
      );
    setBusy(true);
    setErr("");
    try {
      onDone(
        await post<FullBooking>(`/bookings/${source}/${booking.id}/refund`, {
          amountCents: cents,
          reason,
          cancel: alsoCancel,
        }),
      );
    } catch (e) {
      toast("error", errorText(e, "The refund failed."));
      if (e instanceof ApiError) setErr(e.fields.amountCents ?? e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Paid {formatMoney(booking.payment?.amountPaid ?? 0, booking.currency)}
        {booking.refunded > 0 &&
          `, already refunded ${formatMoney(booking.refunded, booking.currency)}`}
        . You can refund up to{" "}
        <strong>{formatMoney(booking.refundable, booking.currency)}</strong>.
      </p>
      <TextInput
        label="Amount to refund (USD)"
        value={amount}
        onChange={setAmount}
        error={err}
      />
      <TextInput
        label="Reason (staff only)"
        value={reason}
        onChange={setReason}
        maxLength={500}
      />
      {["confirmed", "pending_payment"].includes(booking.status) && (
        <Checkbox
          label="Also cancel the booking"
          checked={alsoCancel}
          onChange={setAlsoCancel}
          hint="Frees the time slot."
        />
      )}
      <p className="rounded-lg bg-surface p-3 text-sm text-ink-muted">
        {online
          ? "The money goes back to the customer's card through Stripe (usually 5–10 days). This can't be undone."
          : "This booking was paid offline: the refund is recorded here — give the money back in person."}
      </p>
      <div className="flex justify-end">
        <Button variant="danger" busy={busy} onClick={save}>
          <RotateCcw className="size-4" aria-hidden /> Refund{" "}
          {Number.isFinite(cents) && cents > 0
            ? formatMoney(cents, booking.currency)
            : ""}
        </Button>
      </div>
    </div>
  );
}
