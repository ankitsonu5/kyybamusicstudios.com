"use client";

import Link from "next/link";
import { ExternalLink, ImageOff, Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { RowActions } from "@/components/admin/RowActions";
import { Badge, Empty, ErrorNote, PageTitle, Pager, Spinner } from "@/components/admin/ui";
import { qs } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useCategories, useDebounced, useResource } from "@/lib/admin/hooks";
import { pageCount, type Paged, type PostRow } from "@/lib/admin/types";
import { useParamState, useSyncQuery } from "@/lib/admin/url-state";

export default function PostsListPage() {
  return (
    <RequirePermission perm="content">
      <PostsList />
    </RequirePermission>
  );
}

function PostsList() {
  const categories = useCategories();
  const [q, setQ] = useParamState("q");
  const [status, setStatus] = useParamState("status");
  const [cat, setCat] = useParamState("category");
  const [pageStr, setPageStr] = useParamState("page", "1");
  const page = Number(pageStr) || 1;
  const setPage = (p: number) => setPageStr(String(p));
  const dq = useDebounced(q);
  useSyncQuery({ q: dq, status, category: cat, page });
  const { data, error, loading, reload } = useResource<Paged<PostRow>>(
    `/posts${qs({ q: dq, status, category: cat, page, pageSize: 25, sort: "-updatedAt" })}`,
  );
  const filtered = !!(dq || status || cat);
  return (
    <>
      <PageTitle
        title="Blog posts"
        description="Write, edit and publish articles for the blog. Published posts appear at /blog/<slug>/."
        actions={
          <Link href="/admin/posts/new/" className="btn-primary">
            <Plus className="size-4" aria-hidden /> New post
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-white p-3">
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block font-semibold">Search</span>
          <input
            type="search"
            className="field-input"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Title or slug"
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Status</span>
          <select
            className="field-input"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-semibold">Category</span>
          <select
            className="field-input"
            value={cat}
            onChange={(e) => {
              setCat(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All categories</option>
            {categories?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.postCount})
              </option>
            ))}
          </select>
        </label>
        {filtered && (
          <button
            type="button"
            className="min-h-10 rounded-lg px-3 text-sm font-semibold text-brand-700 underline"
            onClick={() => {
              setQ("");
              setStatus("");
              setCat("");
              setPage(1);
            }}
          >
            Clear filters
          </button>
        )}
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.items.length === 0 && (
        <Empty title={filtered ? "No posts match these filters" : "No posts yet"}>
          {!filtered && <Link href="/admin/posts/new/">Write the first post</Link>}
        </Empty>
      )}
      {data && data.items.length > 0 && (
        <>
          <p className="mb-2 text-sm text-ink-muted" aria-live="polite">
            {data.total.toLocaleString()} post{data.total === 1 ? "" : "s"}
          </p>
          <div className="overflow-x-auto rounded-xl border border-line bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
                <tr>
                  <th className="w-20 py-3 pr-2 pl-4">
                    <span className="sr-only">Image</span>
                  </th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="hidden px-4 py-3 md:table-cell">Categories</th>
                  <th className="hidden px-4 py-3 sm:table-cell">Updated</th>
                  <th className="px-4 py-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0 hover:bg-surface">
                    <td className="py-2 pr-2 pl-4">
                      {p.image?.src ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={p.image.src} alt="" className="size-12 max-w-none rounded-md bg-surface-2 object-cover" loading="lazy" />
                      ) : (
                        <span className="flex size-12 items-center justify-center rounded-md bg-surface-2" title="No featured image">
                          <ImageOff className="size-4 text-ink-muted" aria-hidden />
                        </span>
                      )}
                    </td>
                    <td className="max-w-md px-4 py-3">
                      <Link href={`/admin/posts/${p.id}/`} className="font-semibold text-ink">
                        {p.title || "Untitled"}
                      </Link>
                      <div className="truncate text-xs text-ink-muted">/blog/{p.slug}/</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge value={p.status} />
                      {p.status === "published" && p.publishedAt && <div className="mt-1 text-xs whitespace-nowrap text-ink-muted">{formatDate(p.publishedAt, false)}</div>}
                    </td>
                    <td className="hidden px-4 py-3 text-ink-muted md:table-cell">{p.categories.map((c) => c.name).join(", ") || "—"}</td>
                    <td className="hidden px-4 py-3 whitespace-nowrap text-ink-muted sm:table-cell">{formatDate(p.updatedAt)}</td>
                    <td className="px-4 py-3">
                      <RowActions
                        editHref={`/admin/posts/${p.id}/`}
                        apiPath={`/posts/${p.id}`}
                        label={p.title}
                        deleteMessage={
                          p.status === "published"
                            ? "This post is live. It will be removed from the website and its address will return “not found”. This cannot be undone."
                            : "The draft will be permanently deleted."
                        }
                        onDone={reload}
                      >
                        {p.status === "published" && (
                          <a
                            href={`/blog/${p.slug}/`}
                            target="_blank"
                            rel="noopener"
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-ink no-underline hover:bg-surface"
                            aria-label={`View ${p.title} on the website (opens in a new tab)`}
                          >
                            <ExternalLink className="size-4" aria-hidden /> View
                          </a>
                        )}
                      </RowActions>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageCount={pageCount(data)} onPage={setPage} />
        </>
      )}
    </>
  );
}
