"use client";

import { useEffect, useMemo, useState } from "react";
import { trackBeginCheckout } from "@/lib/tracking";
import { useSearchParams } from "next/navigation";
import {
  api,
  addDays,
  ApiError,
  money,
  prettyDate,
  formatMinute,
  type BookingConfig,
  type Room,
  type Slot,
} from "./booking-api";
import s from "./booking.module.css";

const STEPS = ["Space", "Date & time", "Your details", "Review & pay"] as const;
const DATE_STRIP_DAYS = 14;

type Details = {
  name: string;
  email: string;
  phone: string;
  notes: string;
  agree: boolean;
};

const Check = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="icon-check"
    aria-hidden="true"
  >
    <path d="M5 12l5 5L20 7" />
  </svg>
);

export function BookingWizard() {
  const params = useSearchParams();
  const [config, setConfig] = useState<BookingConfig | null>(null);
  const [loadError, setLoadError] = useState("");

  const [step, setStep] = useState(0);
  const [roomId, setRoomId] = useState<string>("");
  const [date, setDate] = useState<string>("");
  const [hours, setHours] = useState(0);
  const [start, setStart] = useState<number | null>(null);
  const [addons, setAddons] = useState<string[]>([]);
  const [details, setDetails] = useState<Details>({
    name: "",
    email: "",
    phone: "",
    notes: "",
    agree: false,
  });

  // Availability result, tagged with the room|date|hours it belongs to so a
  // stale response never shows against a newer selection.
  const [slotResult, setSlotResult] = useState<{ key: string; slots?: Slot[]; error?: string }>({ key: "" });
  const [slotsVersion, setSlotsVersion] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  // Load rooms/add-ons/rules
  useEffect(() => {
    api
      .config()
      .then((c) => {
        setConfig(c);
        // Support /booking/?room=a-room (also maps the old /book/?room=a|b|event links)
        const q = params.get("room");
        const alias: Record<string, string> = {
          a: "a-room",
          b: "b-room",
          event: "event-space",
        };
        const initial =
          c.rooms.find((r) => r.id === (alias[q ?? ""] ?? q)) ?? c.rooms[0];
        if (initial) {
          setRoomId(initial.id);
          setHours(initial.minHours);
        }
        setDate(c.today);
      })
      .catch(() =>
        setLoadError(
          "Booking is temporarily unavailable. Please try again shortly or contact us.",
        ),
      );
  }, [params]);

  const room: Room | undefined = config?.rooms.find((r) => r.id === roomId);
  const roomAddons = useMemo(
    () =>
      (config?.addons ?? []).filter(
        (a) => a.rooms.length === 0 || a.rooms.includes(roomId),
      ),
    [config, roomId],
  );

  // Fetch availability whenever room/date/duration change
  const slotKey = room && date && hours ? `${room.id}|${date}|${hours}|${slotsVersion}` : "";
  useEffect(() => {
    if (!slotKey) return;
    const [rid, d, h] = slotKey.split("|");
    let cancelled = false;
    api
      .availability(rid, d, Number(h))
      .then((r) => {
        if (cancelled) return;
        setSlotResult({ key: slotKey, slots: r.slots });
        setStart((cur) => (cur !== null && r.slots.some((x) => x.start === cur && x.available) ? cur : null));
      })
      .catch((e) => !cancelled && setSlotResult({ key: slotKey, error: e instanceof ApiError ? e.message : "Could not load times." }));
    return () => {
      cancelled = true;
    };
  }, [slotKey]);
  const slots = slotResult.key === slotKey ? (slotResult.slots ?? null) : null;
  const slotsError = slotResult.key === slotKey ? (slotResult.error ?? "") : "";

  // Price preview (the server recalculates — this is display only)
  const quote = useMemo(() => {
    if (!room || !config) return null;
    const lines = [
      {
        label: `${room.name} · ${hours} hr`,
        cents: room.hourlyRateCents * hours,
      },
    ];
    for (const a of roomAddons.filter((x) => addons.includes(x.id))) {
      lines.push({
        label: a.pricing === "per_hour" ? `${a.name} · ${hours} hr` : a.name,
        cents: a.pricing === "per_hour" ? a.priceCents * hours : a.priceCents,
      });
    }
    const subtotal = lines.reduce((t, l) => t + l.cents, 0);
    const due = Math.round((subtotal * config.depositPercent) / 100);
    return { lines, subtotal, due };
  }, [room, config, hours, addons, roomAddons]);

  if (loadError) return <p className={s.error}>{loadError}</p>;
  if (!config || !room)
    return <p className="text-muted">Loading availability…</p>;

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email);
  const canAdvance = [
    !!room,
    !!date && start !== null,
    details.name.trim().length >= 2 && emailOk,
    details.agree,
  ][step];

  function selectRoom(r: Room) {
    setRoomId(r.id);
    setHours((h) => Math.min(r.maxHours, Math.max(r.minHours, h)));
    setAddons((list) =>
      list.filter((id) =>
        config!.addons.find(
          (a) =>
            a.id === id && (a.rooms.length === 0 || a.rooms.includes(r.id)),
        ),
      ),
    );
  }

  async function pay() {
    if (!room || start === null) return;
    setSubmitting(true);
    setSubmitError("");
    setFieldErrors({});
    try {
      const res = await api.create({
        roomId: room.id,
        date,
        startMinute: start,
        hours,
        addons,
        ...details,
      });
      if (quote && config)
        trackBeginCheckout({ id: res.bookingId, name: room.name, category: "studio", valueCents: quote.due, currency: config.currency });
      window.location.assign(res.checkoutUrl);
    } catch (e) {
      setSubmitting(false);
      if (e instanceof ApiError) {
        setSubmitError(e.message);
        if (e.fields) setFieldErrors(e.fields);
        if (e.status === 409) {
          setStart(null);
          setStep(1);
          setSlotsVersion((v) => v + 1);
        }
      } else setSubmitError("Network error — please try again.");
    }
  }

  const dates = Array.from({ length: DATE_STRIP_DAYS }, (_, i) =>
    addDays(config.today, i),
  );
  const lastDate = addDays(config.today, config.maxDaysAhead);
  const cancelled = params.get("cancelled");

  return (
    <div className={s.layout}>
      <div>
        {cancelled && step === 0 && (
          <p className={s.notice}>
            Payment was cancelled — your slot has not been reserved. You can try
            again below.
          </p>
        )}

        <div className="bk-stepper" role="list">
          {STEPS.map((label, i) => (
            <div key={label} style={{ display: "contents" }}>
              {i > 0 && (
                <span className={`bk-line${i <= step ? " is-done" : ""}`} />
              )}
              <button
                type="button"
                role="listitem"
                className={`bk-step${i === step ? " is-current" : ""}${i < step ? " is-done is-reachable" : ""}`}
                onClick={() => i < step && setStep(i)}
                aria-current={i === step ? "step" : undefined}
              >
                <span className="bk-step-dot">
                  <span className="bk-step-num">{i + 1}</span>
                  <Check />
                </span>
                <span className="bk-step-label">{label}</span>
              </button>
            </div>
          ))}
        </div>

        {/* ── Step 1: Space */}
        {step === 0 && (
          <section className={s.panel}>
            <h2 className={s.h2}>Choose your space</h2>
            <div className={s.rooms}>
              {config.rooms.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`bk-room${r.id === roomId ? " is-selected" : ""}`}
                  onClick={() => selectRoom(r)}
                  aria-pressed={r.id === roomId}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={r.image} alt="" className={s.roomImg} />
                  <span className={s.roomText}>
                    <span className={s.roomName}>{r.name}</span>
                    <span className="text-muted">{r.subtitle}</span>
                    <span className={`mono ${s.roomMeta}`}>
                      {money(r.hourlyRateCents, config.currency)}/hr ·{" "}
                      {r.minHours} hr min · {r.capacity}
                    </span>
                  </span>
                  <span className="bk-room-radio">
                    <Check />
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* ── Step 2: Date, duration & time */}
        {step === 1 && (
          <section className={s.panel}>
            <h2 className={s.h2}>Pick a date</h2>
            <div className={s.dates}>
              {dates.map((d) => {
                const wd = new Date(d + "T12:00:00Z").getUTCDay();
                return (
                  <button
                    key={d}
                    type="button"
                    className={`bk-date${wd === 0 || wd === 6 ? " is-weekend" : ""}${d === date ? " is-selected" : ""}`}
                    onClick={() => setDate(d)}
                  >
                    <span className="bk-date-day mono">
                      {prettyDate(d, { weekday: "short" })}
                    </span>
                    <span className="bk-date-num">{Number(d.slice(8))}</span>
                  </button>
                );
              })}
            </div>
            <div className={`field ${s.dateOther}`}>
              <label htmlFor="bk-date-other">Or choose another date</label>
              <input
                id="bk-date-other"
                type="date"
                min={config.today}
                max={lastDate}
                value={date}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </div>

            <h2 className={s.h2}>How long?</h2>
            <div className="field">
              <label htmlFor="bk-hours">
                Duration · {hours} hr{" "}
                <span className="text-muted">({room.minHours} hr min)</span>
              </label>
              <input
                id="bk-hours"
                type="range"
                min={room.minHours}
                max={room.maxHours}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
                className={s.range}
              />
            </div>

            <h2 className={s.h2}>
              Start time ·{" "}
              {prettyDate(date, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </h2>
            {slotsError && <p className={s.error}>{slotsError}</p>}
            {!slots && !slotsError && (
              <p className="text-muted">Checking availability…</p>
            )}
            {slots && slots.every((x) => !x.available) && (
              <p className="text-muted">
                No {hours}-hour openings on this day. Try another date or a
                shorter session.
              </p>
            )}
            {slots && (
              <div className={s.times}>
                {slots.map((x) => (
                  <button
                    key={x.start}
                    type="button"
                    disabled={!x.available}
                    className={`bk-time${x.start === start ? " is-selected" : ""} ${s.time}`}
                    onClick={() => setStart(x.start)}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ── Step 3: Details + add-ons */}
        {step === 2 && (
          <section className={s.panel}>
            <h2 className={s.h2}>Your details</h2>
            <div className={s.form}>
              <Field label="Full name" id="name" error={fieldErrors.name}>
                <input
                  id="name"
                  autoComplete="name"
                  value={details.name}
                  onChange={(e) =>
                    setDetails({ ...details, name: e.target.value })
                  }
                  required
                />
              </Field>
              <Field label="Email" id="email" error={fieldErrors.email}>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={details.email}
                  onChange={(e) =>
                    setDetails({ ...details, email: e.target.value })
                  }
                  required
                />
              </Field>
              <Field
                label="Phone (optional)"
                id="phone"
                error={fieldErrors.phone}
              >
                <input
                  id="phone"
                  type="tel"
                  autoComplete="tel"
                  value={details.phone}
                  onChange={(e) =>
                    setDetails({ ...details, phone: e.target.value })
                  }
                />
              </Field>
              <Field
                label="Project notes (optional)"
                id="notes"
                error={fieldErrors.notes}
                wide
              >
                <textarea
                  id="notes"
                  rows={4}
                  placeholder="Artist name, what you're recording, gear needs, guest count…"
                  value={details.notes}
                  onChange={(e) =>
                    setDetails({ ...details, notes: e.target.value })
                  }
                />
              </Field>
            </div>

            {roomAddons.length > 0 && (
              <>
                <h2 className={s.h2}>Add-ons</h2>
                {roomAddons.map((a) => (
                  <label
                    key={a.id}
                    className={`bk-room${addons.includes(a.id) ? " is-selected" : ""} ${s.addon}`}
                  >
                    <input
                      type="checkbox"
                      className="screen-reader-text"
                      checked={addons.includes(a.id)}
                      onChange={(e) =>
                        setAddons(
                          e.target.checked
                            ? [...addons, a.id]
                            : addons.filter((x) => x !== a.id),
                        )
                      }
                    />
                    <span className={s.roomText}>
                      <span className={s.roomName}>{a.name}</span>
                      <span className="text-muted">{a.description}</span>
                    </span>
                    <span className="mono">
                      +{money(a.priceCents, config.currency)}
                      {a.pricing === "per_hour" ? "/hr" : ""}
                    </span>
                    <span className="bk-room-radio">
                      <Check />
                    </span>
                  </label>
                ))}
              </>
            )}
          </section>
        )}

        {/* ── Step 4: Review & pay */}
        {step === 3 && quote && (
          <section className={s.panel}>
            <h2 className={s.h2}>Review & pay</h2>
            <dl className={s.review}>
              <dt>Space</dt>
              <dd>{room.name}</dd>
              <dt>When</dt>
              <dd>
                {prettyDate(date, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}{" "}
                · {formatMinute(start!)} – {formatMinute(start! + hours * 60)}
              </dd>
              <dt>Name</dt>
              <dd>{details.name}</dd>
              <dt>Email</dt>
              <dd>{details.email}</dd>
              {details.phone && (
                <>
                  <dt>Phone</dt>
                  <dd>{details.phone}</dd>
                </>
              )}
            </dl>
            <label className={s.agree}>
              <input
                type="checkbox"
                checked={details.agree}
                onChange={(e) =>
                  setDetails({ ...details, agree: e.target.checked })
                }
              />
              <span>
                I agree to the studio booking terms. Times are in Atlanta time (
                {config.timezone.replace("_", " ")}). Your slot is held for 30
                minutes while you complete payment.
              </span>
            </label>
            {submitError && (
              <p className={s.error} role="alert">
                {submitError}
              </p>
            )}
          </section>
        )}

        <div className={s.nav}>
          <button
            type="button"
            className={`btn btn-ghost${step === 0 ? " is-disabled" : ""}`}
            onClick={() => setStep((x) => Math.max(0, x - 1))}
            disabled={step === 0 || submitting}
          >
            Back
          </button>
          {step < 3 ? (
            <button
              type="button"
              className={`btn btn-primary${canAdvance ? "" : " is-disabled"}`}
              disabled={!canAdvance}
              onClick={() => setStep((x) => x + 1)}
            >
              <span>Continue</span>
            </button>
          ) : (
            <button
              type="button"
              className={`btn btn-primary btn-lg${canAdvance && !submitting ? "" : " is-disabled"}`}
              disabled={!canAdvance || submitting}
              onClick={pay}
            >
              <span>
                {submitting
                  ? "Redirecting to secure payment…"
                  : `Pay ${quote ? money(quote.due, config.currency) : ""} securely`}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* ── Summary */}
      <aside className={s.summary} aria-label="Booking summary">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={room.image} alt="" className={s.summaryImg} />
        <div className={s.summaryBody}>
          <div className="eyebrow no-rule">{room.subtitle}</div>
          <div className={s.summaryTitle}>{room.name}</div>
          <dl className={s.summaryList}>
            <dt>Date</dt>
            <dd>
              {date
                ? prettyDate(date, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                  })
                : "—"}
            </dd>
            <dt>Time</dt>
            <dd>
              {start !== null
                ? `${formatMinute(start)} – ${formatMinute(start + hours * 60)}`
                : "—"}
            </dd>
            <dt>Duration</dt>
            <dd>{hours} hr</dd>
          </dl>
          {quote && (
            <div className={s.totals}>
              {quote.lines.map((l) => (
                <div key={l.label} className={s.line}>
                  <span>{l.label}</span>
                  <span className="mono">
                    {money(l.cents, config.currency)}
                  </span>
                </div>
              ))}
              <div className={`${s.line} ${s.total}`}>
                <span>Total</span>
                <span className="mono">
                  {money(quote.subtotal, config.currency)}
                </span>
              </div>
              {config.depositPercent < 100 && (
                <div className={`${s.line} ${s.due}`}>
                  <span>Due today ({config.depositPercent}% deposit)</span>
                  <span className="mono">
                    {money(quote.due, config.currency)}
                  </span>
                </div>
              )}
            </div>
          )}
          <p className={s.secure}>
            🔒 Payments are processed securely by Stripe. We never see your card
            details.
          </p>
        </div>
      </aside>
    </div>
  );
}

function Field({
  label,
  id,
  error,
  wide,
  children,
}: {
  label: string;
  id: string;
  error?: string[];
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`field${wide ? ` ${s.wide}` : ""}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {error?.length ? <span className={s.fieldError}>{error[0]}</span> : null}
    </div>
  );
}
