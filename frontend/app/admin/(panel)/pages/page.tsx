"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { RowActions } from "@/components/admin/RowActions";
import { Badge, Empty, ErrorNote, PageTitle, Spinner } from "@/components/admin/ui";
import { qs } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useDebounced, useResource } from "@/lib/admin/hooks";
import type { PageRow } from "@/lib/admin/types";

export default function PagesListPage() {
  return (
    <RequirePermission perm="content">
      <PagesList />
    </RequirePermission>
  );
}

function PagesList() {
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useResource<PageRow[] | { items: PageRow[] }>(`/pages${qs({ q: dq })}`);
  const items = data ? (Array.isArray(data) ? data : data.items) : null;
  return (
    <>
      <PageTitle
        title="Pages"
        description="The website's pages (home, services, studios, contact…). Blog posts, booking and Monday Madness have their own screens."
        actions={
          <Link href="/admin/pages/new/" className="btn-primary">
            <Plus className="size-4" aria-hidden /> New page
          </Link>
        }
      />
      <div className="mb-4 rounded-xl border border-line bg-white p-3">
        <label className="block text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input type="search" className="field-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title or address" />
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !items && <Spinner />}
      {items && items.length === 0 && <Empty title={dq ? "No pages match your search" : "No pages yet"} />}
      {items && items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
              <tr>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Address</th>
                <th className="hidden px-4 py-3 sm:table-cell">Updated</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-0 hover:bg-surface">
                  <td className="px-4 py-3">
                    <Link href={`/admin/pages/${p.id}/`} className="font-semibold text-ink">
                      {p.title || "Untitled"}
                    </Link>
                    {p.route === "" && <span className="ml-2 text-xs font-semibold text-ink-muted">Home page</span>}
                    {p.seo?.noindex && (
                      <span className="ml-2">
                        <Badge value="noindex" label="noindex" />
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-ink-muted">{p.url}</td>
                  <td className="hidden px-4 py-3 whitespace-nowrap text-ink-muted sm:table-cell">{formatDate(p.updatedAt)}</td>
                  <td className="px-4 py-3">
                    <RowActions
                      editHref={`/admin/pages/${p.id}/`}
                      apiPath={`/pages/${p.id}`}
                      label={p.title}
                      canDelete={p.route !== ""}
                      deleteMessage="The page will be removed from the website and its address will return “not found” (add a redirect if it had visitors). This cannot be undone."
                      onDone={reload}
                    >
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-ink no-underline hover:bg-surface"
                        aria-label={`View ${p.title} (opens in a new tab)`}
                      >
                        <ExternalLink className="size-4" aria-hidden /> View
                      </a>
                    </RowActions>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
