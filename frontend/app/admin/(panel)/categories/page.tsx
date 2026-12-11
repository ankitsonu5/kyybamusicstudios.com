"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Pencil, Plus } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { RowActions } from "@/components/admin/RowActions";
import { Badge, Button, Checkbox, Empty, ErrorNote, Modal, PageTitle, Spinner, TextArea, TextInput, useToast } from "@/components/admin/ui";
import { ApiError, patch, post as apiPost } from "@/lib/admin/client";
import { slugify } from "@/lib/admin/format";
import { clearCategoriesCache, useResource } from "@/lib/admin/hooks";
import type { Category } from "@/lib/admin/types";

type Form = { id?: number; name: string; slug: string; seo: { title: string; description: string; noindex: boolean } };
const blank: Form = { name: "", slug: "", seo: { title: "", description: "", noindex: false } };

export default function CategoriesPage() {
  return (
    <RequirePermission perm="content">
      <Categories />
    </RequirePermission>
  );
}

function Categories() {
  const { data, error, loading, reload } = useResource<Category[]>("/categories");
  const [edit, setEdit] = useState<Form | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const refresh = () => {
    clearCategoriesCache();
    reload();
  };

  async function save() {
    if (!edit) return;
    const e: Record<string, string> = {};
    if (!edit.name.trim()) e.name = "Enter a name.";
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(edit.slug)) e.slug = "Use lowercase letters, numbers and single hyphens.";
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const body = { name: edit.name.trim(), slug: edit.slug, seo: edit.seo };
      if (edit.id) await patch(`/categories/${edit.id}`, body);
      else await apiPost("/categories", body);
      toast("success", edit.id ? "Category saved." : "Category added.");
      setEdit(null);
      refresh();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors({ ...err.fieldMap(), _: err.message });
      } else setErrors({ _: "Save failed." });
    } finally {
      setBusy(false);
    }
  }

  const open = (f: Form) => {
    setEdit(f);
    setErrors({});
    setSlugTouched(!!f.id);
  };

  return (
    <>
      <PageTitle
        title="Categories"
        description="Group blog posts by topic. Each category has its own page at /blog/category/<slug>/."
        actions={
          <Button variant="primary" onClick={() => open({ ...blank, seo: { ...blank.seo } })}>
            <Plus className="size-4" aria-hidden /> Add category
          </Button>
        }
      />
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty title="No categories yet" />}
      {data && data.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Address</th>
                <th className="px-4 py-3 text-right">Posts</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className="border-b border-line last:border-0 hover:bg-surface">
                  <td className="px-4 py-3 font-semibold">
                    {c.name}
                    {c.seo?.noindex && (
                      <span className="ml-2">
                        <Badge value="noindex" label="noindex" />
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-ink-muted">/blog/category/{c.slug}/</td>
                  <td className="px-4 py-3 text-right">
                    <Link href={`/admin/posts/?category=${c.id}`}>{c.postCount}</Link>
                  </td>
                  <td className="px-4 py-3">
                    <RowActions
                      apiPath={`/categories/${c.id}`}
                      label={c.name}
                      canDelete={c.postCount === 0}
                      deleteMessage="The category page will be removed from the website. This cannot be undone."
                      onDone={refresh}
                    >
                      <a
                        href={`/blog/category/${c.slug}/`}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-ink no-underline hover:bg-surface"
                        aria-label={`View ${c.name} (opens in a new tab)`}
                      >
                        <ExternalLink className="size-4" aria-hidden /> View
                      </a>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${c.name}`}
                        onClick={() => open({ id: c.id, name: c.name, slug: c.slug, seo: { title: c.seo?.title ?? "", description: c.seo?.description ?? "", noindex: !!c.seo?.noindex } })}
                      >
                        <Pencil className="size-4" aria-hidden /> Edit
                      </Button>
                    </RowActions>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-line px-4 py-2 text-xs text-ink-muted">A category can be deleted only when no posts use it.</p>
        </div>
      )}
      <Modal title={edit?.id ? "Edit category" : "Add category"} open={!!edit} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {errors._ && <ErrorNote error={errors._} />}
            <TextInput
              label="Name"
              value={edit.name}
              onChange={(v) => setEdit({ ...edit, name: v, slug: slugTouched ? edit.slug : slugify(v) })}
              error={errors.name}
              required
            />
            <TextInput
              label="Slug"
              value={edit.slug}
              onChange={(v) => {
                setSlugTouched(true);
                setEdit({ ...edit, slug: v.toLowerCase().replace(/[^a-z0-9-]/g, "-") });
              }}
              error={errors.slug}
              mono
              hint={`Address: /blog/category/${edit.slug || "…"}/${edit.id ? " — changing it changes the category page's address." : ""}`}
            />
            <TextInput
              label="SEO title"
              value={edit.seo.title}
              onChange={(v) => setEdit({ ...edit, seo: { ...edit.seo, title: v } })}
              error={errors["seo.title"]}
              hint={`${edit.seo.title.length}/70 — leave empty to use the name.`}
            />
            <TextArea
              label="Meta description"
              value={edit.seo.description}
              onChange={(v) => setEdit({ ...edit, seo: { ...edit.seo, description: v } })}
              error={errors["seo.description"]}
              hint={`${edit.seo.description.length}/170`}
            />
            <Checkbox
              label="Hide from search engines (noindex)"
              checked={edit.seo.noindex}
              onChange={(v) => setEdit({ ...edit, seo: { ...edit.seo, noindex: v } })}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button onClick={() => setEdit(null)}>Cancel</Button>
              <Button type="submit" variant="primary" busy={busy}>
                Save
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
