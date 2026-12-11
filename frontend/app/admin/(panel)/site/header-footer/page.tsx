"use client";

import { RequirePermission } from "@/components/admin/AdminShell";
import { CodeEditor } from "@/components/admin/fields";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { PageTitle, Panel } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import type { SiteLayout } from "@/lib/admin/types";

export default function HeaderFooterPage() {
  return (
    <RequirePermission perm="content">
      <PageTitle
        title="Header & footer"
        description="The HTML shown at the top and bottom of every page of the website (menu, logo, contact details, footer links). Keep the existing structure and class names — the site's styles and scripts depend on them."
      />
      <SettingsForm<SiteLayout>
        path="/settings/site-layout"
        savedMessage="Saved — every page now uses the new header and footer."
        validate={(v) => ({
          ...(v.header.trim() ? {} : { header: "The header cannot be empty." }),
          ...(v.footer.trim() ? {} : { footer: "The footer cannot be empty." }),
        })}
        footer={(s) => <span className="text-xs text-ink-muted">Last saved {formatDate(s.updatedAt)}</span>}
      >
        {(v, set, errors) => (
          <>
            <Panel>
              <CodeEditor label="Header HTML" value={v.header} onChange={(header) => set({ ...v, header })} rows={22} error={errors.header} />
            </Panel>
            <Panel>
              <CodeEditor label="Footer HTML" value={v.footer} onChange={(footer) => set({ ...v, footer })} rows={22} error={errors.footer} />
            </Panel>
          </>
        )}
      </SettingsForm>
    </RequirePermission>
  );
}
