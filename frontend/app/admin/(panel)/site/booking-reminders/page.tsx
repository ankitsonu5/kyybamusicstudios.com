"use client";

import { RequirePermission } from "@/components/admin/AdminShell";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { Checkbox, PageTitle, Panel, Select, TextArea, TextInput } from "@/components/admin/ui";
import type { ReminderSettings } from "@/lib/admin/schedule";

export default function BookingRemindersPage() {
  return (
    <RequirePermission perm="settings">
      <PageTitle
        title="Booking reminders"
        description="An automatic reminder email (with the calendar invite) before every confirmed session — studio, services and Monday Madness. Each booking gets it once; bookings made less than 2 hours before don't."
      />
      <SettingsForm<ReminderSettings>
        path="/settings/booking-reminders"
        savedMessage="Saved — reminders use these settings from now on."
        validate={(v) => {
          const e: Record<string, string> = {};
          if (!v.subject.trim()) e.subject = "Enter a subject.";
          if (!v.intro.trim()) e.intro = "Enter the message.";
          return e;
        }}
      >
        {(v, set, errors) => (
          <Panel>
            <div className="max-w-2xl space-y-4">
              <Checkbox label="Send reminder emails" checked={v.enabled} onChange={(enabled) => set({ ...v, enabled })} />
              <Select
                label="When"
                value={String(v.hoursBefore)}
                onChange={(h) => set({ ...v, hoursBefore: Number(h) })}
                options={[2, 4, 12, 24, 48, 72].map((h) => ({ value: String(h), label: `${h} hours before the session` }))}
              />
              <TextInput label="Email subject" value={v.subject} onChange={(subject) => set({ ...v, subject })} error={errors.subject} />
              <TextArea label="Message" value={v.intro} onChange={(intro) => set({ ...v, intro })} rows={4} error={errors.intro} />
              <p className="text-xs text-ink-muted">
                Placeholders: {"{name}"} {"{reference}"} {"{date}"} {"{time}"} {"{room}"}. The date, time, room, address and directions are always added.
              </p>
            </div>
          </Panel>
        )}
      </SettingsForm>
    </RequirePermission>
  );
}
