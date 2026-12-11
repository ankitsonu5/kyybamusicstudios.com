import type { ReactNode } from "react";

/** Centered card used by the sign-in and password screens. */
export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-ink-2 p-4">
      <p className="flex items-center gap-2 text-lg font-bold text-white">
        <span className="inline-block size-2.5 rounded-full bg-brand-500" aria-hidden /> Kyyba CMS
      </p>
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-line bg-white p-7 shadow-xl">
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
