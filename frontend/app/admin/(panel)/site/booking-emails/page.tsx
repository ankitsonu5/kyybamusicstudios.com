"use client";

import { RequirePermission } from "@/components/admin/AdminShell";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { PageTitle, Panel, TextArea, TextInput } from "@/components/admin/ui";
import type { BookingEmailGroup, BookingEmails } from "@/lib/admin/types";

const GROUPS: { key: keyof BookingEmails; title: string; description: string }[] = [
  { key: "studio", title: "Studio bookings", description: "Sent after a studio session (Studio A, Studio B, event space…) is paid." },
  { key: "monday", title: "Monday Madness", description: "Sent after a Monday Madness spot is paid." },
];
const FIELDS: { key: keyof BookingEmailGroup; label: string; rows?: number; hint?: string }[] = [
  { key: "subject", label: "Email subject" },
  { key: "heading", label: "Heading" },
  { key: "intro", label: "Opening message", rows: 4 },
  { key: "beforeYouCome", label: "Before you come", rows: 5, hint: "One tip per line; shown as a list. Leave empty to hide." },
  { key: "signOff", label: "Sign-off", rows: 2 },
];
const PLACEHOLDERS = ["{name}", "{reference}", "{date}", "{time}", "{room}"];

export default function BookingEmailsPage() {
  return (
    <RequirePermission perm="settings">
      <PageTitle title="Booking emails" description="The wording of the confirmation email customers receive after paying. Booking details (date, time, room, amount, address, calendar invite) are always added automatically." />
      <Panel className="mb-6">
        <p className="text-sm">
          You can use these placeholders in any field; they are replaced with the booking&apos;s details:{" "}
          {PLACEHOLDERS.map((p, i) => (
            <span key={p}>
              {i > 0 && " "}
              <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{p}</code>
            </span>
          ))}
        </p>
        <p className="mt-1 text-xs text-ink-muted">
          {"{name}"} customer name · {"{reference}"} booking reference · {"{date}"} session date · {"{time}"} start–end time · {"{room}"} studio
          or room
        </p>
      </Panel>
      <SettingsForm<BookingEmails>
        path="/settings/booking-emails"
        savedMessage="Saved — new bookings will use this email."
        validate={(v) => {
          const e: Record<string, string> = {};
          for (const g of GROUPS)
            for (const f of ["subject", "heading", "intro", "signOff"] as const)
              if (!v[g.key]?.[f]?.trim()) e[`${g.key}.${f}`] = "This field is required.";
          return e;
        }}
      >
        {(v, set, errors) => (
          <div className="grid gap-6 xl:grid-cols-2">
            {GROUPS.map((g) => {
              const group = v[g.key] ?? ({} as BookingEmailGroup);
              return (
                <Panel key={g.key} title={g.title}>
                  <p className="mb-4 text-sm text-ink-muted">{g.description}</p>
                  <div className="space-y-4">
                    {FIELDS.map((f) =>
                      f.rows ? (
                        <TextArea
                          key={f.key}
                          label={f.label}
                          rows={f.rows}
                          value={group[f.key] ?? ""}
                          onChange={(x) => set({ ...v, [g.key]: { ...group, [f.key]: x } })}
                          error={errors[`${g.key}.${f.key}`]}
                          hint={f.hint}
                        />
                      ) : (
                        <TextInput
                          key={f.key}
                          label={f.label}
                          value={group[f.key] ?? ""}
                          onChange={(x) => set({ ...v, [g.key]: { ...group, [f.key]: x } })}
                          error={errors[`${g.key}.${f.key}`]}
                          hint={f.hint}
                        />
                      ),
                    )}
                  </div>
                </Panel>
              );
            })}
          </div>
        )}
      </SettingsForm>
    </RequirePermission>
  );
}
