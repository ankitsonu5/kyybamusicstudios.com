import type { Metadata } from "next";
import { Suspense } from "react";
import { getSharedStyles } from "@/lib/content";
import { LegacyStyles } from "@/components/legacy/LegacyStyles";
import { BookingResult } from "./BookingResult";

export const metadata: Metadata = {
  title: { absolute: "Booking confirmed | Kyyba Music Studios" },
  robots: { index: false, follow: false },
};

export default async function BookingSuccessPage() {
  const styles = await getSharedStyles();
  return (
    <>
      <LegacyStyles styles={styles} />
      <main>
        <section className="section">
          <div className="wrap">
            <Suspense fallback={<p className="text-muted">Checking your payment…</p>}>
              <BookingResult />
            </Suspense>
          </div>
        </section>
      </main>
    </>
  );
}
