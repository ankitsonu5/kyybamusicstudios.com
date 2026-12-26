"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Copy } from "lucide-react";
import { RequirePermission, useCan } from "@/components/admin/AdminShell";
import {
  Button,
  Checkbox,
  ErrorNote,
  Modal,
  PageTitle,
  Panel,
  Select,
  Spinner,
  TextArea,
  TextInput,
  useToast,
} from "@/components/admin/ui";
import { ApiError, errorText, get, post, qs } from "@/lib/admin/client";
import { formatMoney } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import { initialParam } from "@/lib/admin/url-state";
import {
  bookingHref,
  hhmm,
  lengthLabel,
  toCents,
  toMin,
  type Customer,
  type FullBooking,
  type Resource,
  type Slot,
} from "@/lib/admin/schedule";
import type { Paged } from "@/lib/admin/types";

export default function NewBookingPage() {
  return (
    <RequirePermission perm="bookings">
      <NewBooking />
    </RequirePermission>
  );
}

const PAYMENTS = [
  { value: "cash", label: "Paid — cash" },
  { value: "offline", label: "Paid — card at the studio / bank transfer" },
  { value: "other", label: "Paid — other" },
  { value: "pay_later", label: "Not paid yet — pay at the studio" },
  { value: "payment_link", label: "Send a Stripe payment link by email" },
];
const todayLocal = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

function NewBooking() {
  const router = useRouter();
  const toast = useToast();
  const can = useCan();
  const { data: resources, error } = useResource<Resource[]>("/resources");
  const [roomId, setRoomId] = useState(() => initialParam("room"));
  const [date, setDate] = useState(() => initialParam("date", todayLocal()));
  const [duration, setDuration] = useState(
    () => Number(initialParam("duration")) || 0,
  );
  const [start, setStart] = useState<number | null>(() =>
    initialParam("start") ? toMin(initialParam("start")) : null,
  );
  const [attendees, setAttendees] = useState(1);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(() => initialParam("email"));
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [payment, setPayment] = useState("cash");
  const [price, setPrice] = useState("");
  const [sendConfirmation, setSendConfirmation] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{
    booking: FullBooking;
    checkoutUrl: string | null;
    emailError: string | null;
  } | null>(null);

  const room = resources?.find((r) => r.id === roomId);
  const len =
    duration ||
    (room
      ? room.kind === "service"
        ? (room.durationMinutes ?? 60)
        : room.minHours * 60
      : 0);
  const defaultPrice = room
    ? room.kind === "service"
      ? (room.priceCents ?? 0) * attendees
      : Math.round((room.hourlyRateCents * len) / 60)
    : 0;

  const key =
    room && date && len ? `${room.id}|${date}|${len}|${attendees}` : "";
  const [slots, setSlots] = useState<{
    key: string;
    slots: Slot[] | null;
    error: string;
  }>({ key: "", slots: null, error: "" });
  useEffect(() => {
    if (!key) return;
    const [r, d, l, a] = key.split("|");
    let alive = true;
    get<{ slots: Slot[] }>(
      `/schedule/availability${qs({ room: r, date: d, duration: l, attendees: a })}`,
    )
      .then((x) => alive && setSlots({ key, slots: x.slots, error: "" }))
      .catch(
        (e) => alive && setSlots({ key, slots: null, error: errorText(e) }),
      );
    return () => {
      alive = false;
    };
  }, [key]);
  const shown = slots.key === key ? slots.slots : null;

  // Existing customers (fill in name / phone).
  const dq = useDebounced(
    name.length >= 2 ? name : email.length >= 3 ? email : "",
    300,
  );
  const { data: matches } = useResource<Paged<Customer>>(
    dq ? `/customers${qs({ q: dq, pageSize: 5 })}` : null,
  );
  const suggestions = useMemo(
    () => (matches?.items ?? []).filter((c) => c.email !== email),
    [matches, email],
  );

  async function save() {
    if (!room || start === null) return;
    const cents = price.trim() ? toCents(price) : undefined;
    if (cents !== undefined && !Number.isFinite(cents))
      return setFields({ amountCents: "Enter an amount like 150 or 149.99." });
    setBusy(true);
    setFields({});
    try {
      const r = await post<{
        booking: FullBooking;
        checkoutUrl: string | null;
        emailError: string | null;
      }>("/bookings/manual", {
        roomId: room.id,
        date,
        startTime: hhmm(start),
        durationMinutes: len,
        attendees,
        name,
        email,
        phone,
        notes,
        payment,
        ...(cents !== undefined ? { amountCents: cents } : {}),
        sendConfirmation,
      });
      if (r.checkoutUrl) setDone(r);
      else {
        toast("success", `Booking ${r.booking.reference} saved.`);
        router.push(bookingHref(r.booking));
      }
    } catch (e) {
      if (e instanceof ApiError) setFields(e.fields);
      toast("error", errorText(e, "Could not save the booking."));
      if (e instanceof ApiError && e.status === 409) setStart(null);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorNote error={error} />;
  if (!resources) return <Spinner />;
  return (
    <>
      <PageTitle
        title="New booking"
        back={{ href: "/admin/calendar/", label: "Calendar" }}
        description="For phone calls and walk-ins. Staff bookings may start any half hour (no 1-hour notice); overlapping bookings and blocked time are still refused."
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Panel title="What and when">
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label="Room or service"
                value={roomId}
                placeholder="Choose…"
                onChange={(v) => {
                  setRoomId(v);
                  setDuration(0);
                  setAttendees(1);
                  setStart(null);
                }}
                options={resources.map((r) => ({
                  value: r.id,
                  label: `${r.kind === "service" ? "Service · " : ""}${r.name}${r.active ? "" : " (inactive)"}`,
                }))}
                error={fields.roomId}
              />
              <TextInput
                label="Date"
                type="date"
                value={date}
                onChange={(v) => (setDate(v), setStart(null))}
              />
              {room && (
                <Select
                  label="Length"
                  value={String(len)}
                  onChange={(v) => (setDuration(Number(v)), setStart(null))}
                  options={Array.from(
                    new Set([
                      len,
                      ...Array.from({ length: 32 }, (_, i) => (i + 1) * 30),
                    ]),
                  )
                    .sort((a, b) => a - b)
                    .map((m) => ({ value: String(m), label: lengthLabel(m) }))}
                  hint={
                    room.kind === "service"
                      ? `Usually ${lengthLabel(room.durationMinutes ?? 60)}`
                      : `Online minimum ${room.minHours} h`
                  }
                />
              )}
              {room && room.seats > 1 && (
                <Select
                  label="Attendees"
                  value={String(attendees)}
                  onChange={(v) => (setAttendees(Number(v)), setStart(null))}
                  options={Array.from({ length: room.seats }, (_, i) => ({
                    value: String(i + 1),
                    label: String(i + 1),
                  }))}
                />
              )}
            </div>
            {room && (
              <div className="mt-4">
                <p className="mb-2 text-sm font-semibold">
                  Start time (studio time)
                </p>
                {slots.key === key && slots.error && (
                  <ErrorNote error={slots.error} />
                )}
                {!shown && !(slots.key === key && slots.error) && (
                  <Spinner label="Checking availability…" />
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
            )}
          </Panel>
          <Panel title="Customer">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput
                label="Name"
                value={name}
                onChange={setName}
                required
                error={fields.name}
              />
              <TextInput
                label="Email"
                type="email"
                value={email}
                onChange={setEmail}
                error={fields.email}
                hint="Needed for the confirmation and payment link"
              />
              <TextInput
                label="Phone"
                type="tel"
                value={phone}
                onChange={setPhone}
              />
            </div>
            {suggestions.length > 0 && (
              <div className="mt-3 rounded-lg bg-surface p-2 text-sm">
                <p className="px-1 pb-1 text-xs font-semibold text-ink-muted">
                  Existing customers
                </p>
                {suggestions.map((c) => (
                  <button
                    key={c.email}
                    type="button"
                    className="block w-full rounded px-2 py-1 text-left hover:bg-white"
                    onClick={() => {
                      setName(c.name || name);
                      setEmail(c.email);
                      setPhone(c.phone || phone);
                    }}
                  >
                    <strong>{c.name || "—"}</strong> · {c.email}{" "}
                    {c.phone && `· ${c.phone}`} · {c.bookingCount} booking
                    {c.bookingCount === 1 ? "" : "s"}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3">
              <TextArea
                label="Notes (shown on the booking)"
                value={notes}
                onChange={setNotes}
                rows={2}
                maxLength={2000}
              />
            </div>
          </Panel>
        </div>
        <div className="space-y-6">
          <Panel title="Payment">
            <div className="space-y-3">
              <Select
                label="How is it paid?"
                value={payment}
                onChange={setPayment}
                options={PAYMENTS}
                error={fields.payment}
              />
              <p className="text-sm">
                Price:{" "}
                <strong>
                  {room
                    ? defaultPrice === 0
                      ? "Free / on request"
                      : formatMoney(defaultPrice)
                    : "—"}
                </strong>
              </p>
              {can("payments") && (
                <TextInput
                  label="Different price (USD, optional)"
                  value={price}
                  onChange={setPrice}
                  placeholder={(defaultPrice / 100).toFixed(2)}
                  error={fields.amountCents}
                  hint="Admins only: discounts, packages…"
                />
              )}
              {payment !== "payment_link" && (
                <Checkbox
                  label="Email the customer a confirmation"
                  checked={sendConfirmation}
                  onChange={setSendConfirmation}
                  hint="With the calendar invite."
                />
              )}
              {payment === "payment_link" && (
                <p className="rounded-lg bg-surface p-3 text-sm text-ink-muted">
                  The time is held for 23 hours. The customer gets an email with
                  a secure Stripe link; the booking confirms (and the
                  confirmation is sent) once it&apos;s paid.
                </p>
              )}
            </div>
          </Panel>
          <Button
            variant="primary"
            className="w-full"
            busy={busy}
            disabled={!room || start === null || !name.trim()}
            onClick={save}
          >
            Save booking
          </Button>
        </div>
      </div>
      <Modal
        title="Payment link sent"
        open={!!done}
        onClose={() => done && router.push(bookingHref(done.booking))}
      >
        {done && (
          <div className="space-y-3 text-sm">
            {done.emailError ? (
              <ErrorNote
                error={`The email could not be sent (${done.emailError}). Send the customer this link yourself:`}
              />
            ) : (
              <p>
                We emailed <strong>{done.booking.email}</strong> a link to pay{" "}
                {formatMoney(done.booking.total)}. You can also share it
                yourself:
              </p>
            )}
            <div className="flex gap-2">
              <input
                readOnly
                className="field-input font-mono text-xs"
                value={done.checkoutUrl ?? ""}
                aria-label="Payment link"
                onFocus={(e) => e.target.select()}
              />
              <Button
                onClick={() =>
                  navigator.clipboard
                    ?.writeText(done.checkoutUrl ?? "")
                    .then(() => toast("success", "Link copied."))
                }
              >
                <Copy className="size-4" aria-hidden /> Copy
              </Button>
            </div>
            <div className="flex justify-end">
              <Button
                variant="primary"
                onClick={() => router.push(bookingHref(done.booking))}
              >
                Open booking
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
