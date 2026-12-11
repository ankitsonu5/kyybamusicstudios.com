"use client";

import { RequirePermission } from "@/components/admin/AdminShell";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { PageTitle, Panel, TextArea, TextInput } from "@/components/admin/ui";
import type { BlogSettings } from "@/lib/admin/types";

export default function BlogSettingsPage() {
  return (
    <RequirePermission perm="content">
      <PageTitle
        title="Blog page"
        description={
          <>
            Settings for the blog index at <a href="/blog/" target="_blank" rel="noopener">/blog/</a> and its category pages.
          </>
        }
      />
      <SettingsForm<BlogSettings>
        path="/settings/blog-settings"
        validate={(v) => {
          const e: Record<string, string> = {};
          if (!v.metaTitle.trim()) e.metaTitle = "Enter a title.";
          if (!(Number(v.postsPerPage) >= 1 && Number(v.postsPerPage) <= 60)) e.postsPerPage = "Enter a number from 1 to 60.";
          return e;
        }}
      >
        {(v, set, errors) => (
          <Panel className="max-w-3xl">
            <div className="space-y-4">
              <TextInput
                label="SEO title"
                value={v.metaTitle ?? ""}
                onChange={(metaTitle) => set({ ...v, metaTitle })}
                error={errors.metaTitle}
                hint={`${(v.metaTitle ?? "").length}/70`}
              />
              <TextArea
                label="Meta description"
                value={v.metaDescription ?? ""}
                onChange={(metaDescription) => set({ ...v, metaDescription })}
                error={errors.metaDescription}
                hint={`${(v.metaDescription ?? "").length}/170`}
              />
              <div className="max-w-xs">
                <TextInput
                  label="Posts per page"
                  type="number"
                  value={String(v.postsPerPage ?? "")}
                  onChange={(n) => set({ ...v, postsPerPage: Number(n.replace(/[^0-9]/g, "")) || 0 })}
                  error={errors.postsPerPage}
                />
              </div>
              <TextInput
                label="Call-to-action heading"
                value={v.ctaHeading ?? ""}
                onChange={(ctaHeading) => set({ ...v, ctaHeading })}
                error={errors.ctaHeading}
                hint="Heading of the booking call-to-action shown on blog pages."
              />
            </div>
          </Panel>
        )}
      </SettingsForm>
    </RequirePermission>
  );
}
