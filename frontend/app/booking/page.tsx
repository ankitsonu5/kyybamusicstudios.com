import type { Metadata } from "next";
import { Suspense } from "react";
import { getSharedStyles } from "@/lib/content";
import { LegacyStyles } from "@/components/legacy/LegacyStyles";
import { BookingWizard } from "./BookingWizard";

export const metadata: Metadata = {
  title: { absolute: "Book a Studio Session | Kyyba Music Studios Atlanta" },
  description: "Book Studio A, the B Room or the Event Space at Kyyba Music Studios in Atlanta. Pick a time, pay securely online and you're confirmed instantly.",
  alternates: { canonical: "/booking/" },
};

export default async function BookingPage() {
  const styles = await getSharedStyles();
  return (
    <>
      <LegacyStyles styles={styles} />
      <main>
        <section style={{ borderBottom: "1px solid var(--hair)" }}>
          <div className="wrap" style={{ padding: "88px var(--gutter) 32px" }}>
            <div className="eyebrow">Book a session</div>
            <h1 className="display-lg balance" style={{ marginTop: 18 }}>
              Lock in your <span style={{ color: "var(--accent)" }}>room.</span>
            </h1>
            <p className="text-body" style={{ maxWidth: 620, marginTop: 18, fontSize: 17 }}>
              Pick a space, choose a time that works, and pay securely online. Your room is confirmed the moment payment goes through.
            </p>
          </div>
        </section>
        <section className="section" style={{ paddingTop: 48 }}>
          <div className="wrap">
            <Suspense fallback={<p className="text-muted">Loading availability…</p>}>
              <BookingWizard />
            </Suspense>
          </div>
        </section>
      </main>
    </>
  );
}
