import type { Metadata } from "next";
import { Suspense } from "react";
import { preload } from "react-dom";
import { getSharedStyles } from "@/lib/cms";
import { LegacyStyles } from "@/components/legacy/LegacyStyles";
import { BookingWizard } from "./BookingWizard";
import css from "./booking.module.css";

export const metadata: Metadata = {
  title: { absolute: "Book a Studio Session | Kyyba Music Studios Atlanta" },
  description: "Book Studio A, the B Room or the Event Space at Kyyba Music Studios in Atlanta. Pick a time, pay securely online and you're confirmed instantly.",
  alternates: { canonical: "/booking/" },
};

export default async function BookingPage() {
  const styles = await getSharedStyles();
  // The default room's photo (A Room, backend/src/catalog.ts) is this page's largest
  // image but only appears after the client loads availability; fetch it early.
  preload("/wp-content/themes/kyyba-studios/assets/img/studio-a-control-room.jpg", { as: "image", fetchPriority: "high" });
  return (
    <>
      <LegacyStyles styles={styles} />
      <main>
        <section style={{ borderBottom: "1px solid var(--hair)" }}>
          <div className="wrap" style={{ padding: "88px var(--gutter) 32px" }}>
            <div className="eyebrow">Book a session</div>
            <h1 className="display-lg balance" style={{ marginTop: 18 }}>
              Book your <span style={{ color: "var(--accent)" }}>session.</span>
            </h1>
            <p className="text-body" style={{ maxWidth: 620, marginTop: 18, fontSize: 17 }}>
              Pick a room or a consultation, choose a time that works, and pay securely online. Your booking is confirmed the moment payment goes through (free sessions are confirmed right away).
            </p>
          </div>
        </section>
        <section className="section" style={{ paddingTop: 48 }}>
          <div className="wrap">
            {/* Reserves the wizard's height while rooms load, so the footer doesn't jump (CLS). */}
            <div className={css.shell}>
              <Suspense fallback={<p className="text-muted">Loading availability…</p>}>
                <BookingWizard />
              </Suspense>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
