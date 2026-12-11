"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { RequirePermission, useCan, useMe } from "@/components/admin/AdminShell";
import { Badge, Button, ErrorNote, PageTitle, Panel, Spinner, useToast } from "@/components/admin/ui";
import { errorText, post } from "@/lib/admin/client";
import { formatDate, formatDay } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import type { Dashboard } from "@/lib/admin/types";

export default function DashboardPage() {
  return (
    <RequirePermission>
      <DashboardScreen />
    </RequirePermission>
  );
}

function DashboardScreen() {
  const me = useMe();
  const can = useCan();
  const { data, error, reload } = useResource<Dashboard>("/dashboard");
  const toast = useToast();
  const [refreshing, setRefreshing] = useState(false);
  async function refreshSite() {
    setRefreshing(true);
    try {
      await post("/system/revalidate");
      toast("success", "Website cache cleared — every page shows the latest content.");
    } catch (e) {
      toast("error", errorText(e, "Could not clear the website cache."));
    } finally {
      setRefreshing(false);
    }
  }
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const stats = [
    { label: "Published posts", value: data.counts.published, href: "/admin/posts/?status=published" },
    { label: "Draft posts", value: data.counts.drafts, href: "/admin/posts/?status=draft" },
    { label: "Pages", value: data.counts.pages, href: "/admin/pages/" },
    { label: "Images", value: data.counts.media, href: "/admin/media/" },
    { label: "Redirects", value: data.counts.redirects, href: "/admin/redirects/" },
  ];
  return (
    <>
      <PageTitle
        title={`Welcome, ${me.user.name.split(" ")[0]}`}
        description="Changes you save appear on the website within seconds — no rebuild or deployment is needed."
        actions={
          can("content") && (
            <>
              <Button onClick={refreshSite} busy={refreshing} title="Use this if a change does not show on the website.">
                <RefreshCw className="size-4" aria-hidden /> Refresh website
              </Button>
              <Link href="/admin/posts/new/" className="btn-primary">
                <Plus className="size-4" aria-hidden /> New post
              </Link>
            </>
          )
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {stats.map((s) => (
          <Link key={s.label} href={s.href} className="rounded-xl border border-line bg-white p-5 text-ink no-underline hover:border-brand-600">
            <p className="text-sm text-ink-muted">{s.label}</p>
            <p className="mt-1 text-3xl font-bold">{s.value.toLocaleString()}</p>
          </Link>
        ))}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Panel
          title="Recently edited posts"
          actions={
            <Link href="/admin/posts/" className="text-sm">
              All posts
            </Link>
          }
        >
          {data.recentPosts.length === 0 ? (
            <p className="text-sm text-ink-muted">
              No posts yet. <Link href="/admin/posts/new/">Write the first one</Link>.
            </p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {data.recentPosts.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                  <Link href={`/admin/posts/${p.id}/`} className="min-w-0 truncate font-medium text-ink">
                    {p.title || "Untitled"}
                  </Link>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-ink-muted">
                    {formatDate(p.updatedAt, false)} <Badge value={p.status} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {can("bookings") && (
          <Panel
            title="Upcoming bookings"
            actions={
              <Link href="/admin/bookings/" className="text-sm">
                All bookings
              </Link>
            }
          >
            {data.upcomingBookings.length === 0 ? (
              <p className="text-sm text-ink-muted">No upcoming bookings.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {data.upcomingBookings.map((b) => (
                  <li key={`${b.source}-${b.id}`} className="flex items-center justify-between gap-3 py-2">
                    <Link href={`/admin/bookings/${b.source}/${b.id}/`} className="min-w-0 font-medium text-ink">
                      <span className="block truncate">{b.name}</span>
                      <span className="text-xs font-normal text-ink-muted">
                        {b.source === "monday" ? "Monday Madness" : b.room} · {b.reference}
                      </span>
                    </Link>
                    <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-ink-muted">
                      <span>
                        {formatDay(b.date)} · {b.startTime}
                      </span>
                      <Badge value={b.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
        <Panel
          title="Recent activity"
          className={can("bookings") ? "lg:col-span-2" : ""}
          actions={
            can("audit") && (
              <Link href="/admin/audit/" className="text-sm">
                Activity log
              </Link>
            )
          }
        >
          {data.recentActivity.length === 0 ? (
            <p className="text-sm text-ink-muted">Nothing yet.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {data.recentActivity.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span>
                    <strong className="font-semibold">{a.user?.name ?? "System"}</strong> <span className="text-ink-muted">{a.summary || a.action}</span>
                  </span>
                  <span className="text-xs whitespace-nowrap text-ink-muted">{formatDate(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
