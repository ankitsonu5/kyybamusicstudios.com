import { getSharedStyles } from "@/lib/content";
import { LegacyStyles } from "@/components/legacy/LegacyStyles";

export default async function NotFound() {
  const styles = await getSharedStyles();
  return (
    <>
      <LegacyStyles styles={styles} />
      <main>
        <section className="section">
          <div className="wrap">
            <div className="eyebrow">404</div>
            <h1 className="display-lg balance" style={{ marginTop: 18 }}>
              This page <span style={{ color: "var(--accent)" }}>dropped out.</span>
            </h1>
            <p className="text-body" style={{ marginTop: 18, fontSize: 17 }}>
              The page you&apos;re looking for doesn&apos;t exist or has moved.
            </p>
            <div style={{ display: "flex", gap: 12, marginTop: 28, flexWrap: "wrap" }}>
              <a href="/" className="btn btn-primary">Back home</a>
              <a href="/booking/" className="btn btn-ghost">Book a session</a>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
