import { Suspense } from "react";
import { AdminShell } from "@/components/admin/AdminShell";
import { Spinner } from "@/components/admin/ui";

// The admin screens are client-rendered and read the URL (pathname, params),
// so they sit in Suspense for the static shell.
export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <AdminShell>{children}</AdminShell>
    </Suspense>
  );
}
