"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, money, prettyDate, type BookingStatus } from "../booking-api";
import s from "../booking.module.css";
import { trackPurchase } from "@/lib/tracking";

const POLL_MS = 2000;
const MAX_POLLS = 15;

export function BookingResult() {
  const id = useSearchParams().get("booking") ?? "";
  const [booking, setBooking] = useState<BookingStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!id) return;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      try {
        const b = await api.get(id);
        if (stopped) return;
        setBooking(b);
        // Payment webhooks can lag a few seconds behind the redirect.
        if (b.status === "pending_payment" && ++polls < MAX_POLLS) timer = setTimeout(tick, POLL_MS);
      } catch {
        if (!stopped) setError("We couldn't find that booking. If you were charged, contact us and we'll sort it out.");
      }
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  // Ads conversion: once per booking, only after the server verified payment.
  useEffect(() => {
    if (booking?.status === "confirmed")
      trackPurchase({
        id: booking.id,
        name: booking.room?.name ?? "Studio booking",
        category: booking.room?.kind === "service" ? "service" : "studio",
        valueCents: booking.amountPaidCents,
        currency: booking.currency,
      });
  }, [booking]);

  if (!id) return <Message title="Hmm." body="Missing booking reference." />;
  if (error) return <Message title="Hmm." body={error} />;
  if (!booking) return <p className="text-muted">Checking your payment…</p>;

  if (booking.status === "pending_payment") {
    return <Message title="Almost there." body="We're waiting for the payment confirmation. This page will update automatically — please don't pay twice." />;
  }
  if (booking.status !== "confirmed") {
    return (
      <Message
        title="Not booked."
        body="This booking wasn't completed (the payment window expired or it was cancelled). No charge was made."
        cta={{ href: "/booking/", label: "Start a new booking" }}
      />
    );
  }

  return (
    <div className={s.result}>
      <div className="eyebrow">Booking confirmed · {booking.reference}</div>
      <h1 className="display-lg balance" style={{ marginTop: 18 }}>
        You&apos;re <span style={{ color: "var(--accent)" }}>set.</span>
      </h1>
      <div className={s.resultCard}>
        <dl className={s.review} style={{ margin: 0 }}>
          <dt>{booking.room?.kind === "service" ? "Booking" : "Space"}</dt>
          <dd>{booking.room?.name}</dd>
          {booking.attendees > 1 && (
            <>
              <dt>Attendees</dt>
              <dd>{booking.attendees}</dd>
            </>
          )}
          <dt>When</dt>
          <dd>
            {prettyDate(booking.date, { weekday: "long", month: "long", day: "numeric", year: "numeric" })} · {booking.start} – {booking.end}
          </dd>
          <dt>{booking.subtotalCents === 0 ? "Price" : "Paid"}</dt>
          <dd>{booking.subtotalCents === 0 ? "No payment needed" : money(booking.amountPaidCents, booking.currency)}</dd>
          {booking.balanceDueCents > 0 && (
            <>
              <dt>Balance due</dt>
              <dd>{money(booking.balanceDueCents, booking.currency)} (at the studio)</dd>
            </>
          )}
          <dt>Booked by</dt>
          <dd>
            {booking.name} · {booking.email}
          </dd>
        </dl>
      </div>
      <p className="text-body" style={{ marginTop: 24 }}>
        112 Centennial Olympic Park Dr SW, Atlanta, GA 30313 · <a href="tel:+14046235439">+1 (404) 623-5439</a>
      </p>
      <a href="/" className="btn btn-ghost" style={{ marginTop: 24 }}>
        Back to home
      </a>
    </div>
  );
}

function Message({ title, body, cta }: { title: string; body: string; cta?: { href: string; label: string } }) {
  return (
    <div className={s.result}>
      <h1 className="display-lg balance">{title}</h1>
      <p className="text-body" style={{ fontSize: 17, marginTop: 18 }}>
        {body}
      </p>
      {cta && (
        <a href={cta.href} className="btn btn-primary" style={{ marginTop: 24 }}>
          {cta.label}
        </a>
      )}
    </div>
  );
}
