"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ExternalLink, Trash2 } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { BodyEditor } from "@/components/admin/BodyEditor";
import { DateTimeInput, Repeater, SeoFields, SlugInput, TagsInput, type SeoValue } from "@/components/admin/fields";
import { MediaField } from "@/components/admin/MediaPicker";
import { RevisionsPanel } from "@/components/admin/Revisions";
import {
  Badge,
  Button,
  ErrorNote,
  MultiSelect,
  PageTitle,
  Panel,
  Spinner,
  TextArea,
  TextInput,
  useConfirm,
  useToast,
  useUnsavedWarning,
} from "@/components/admin/ui";
import { ApiError, del, errorText, patch, post as apiPost } from "@/lib/admin/client";
import { formatDate, slugify } from "@/lib/admin/format";
import { useCategories, useResource } from "@/lib/admin/hooks";
import { wordCount } from "@/lib/admin/html";
import type { Faq, Media, Post, PostStatus } from "@/lib/admin/types";

type Form = {
  title: string;
  slug: string;
  status: PostStatus;
  publishedAt: string | null;
  author: string;
  tags: string[];
  readTime: string;
  excerpt: string;
  image: Media | null;
  imageUrl: string;
  imageAlt: string;
  html: string;
  faq: Faq[];
  categoryIds: number[];
  seo: SeoValue;
};

const blank: Form = {
  title: "",
  slug: "",
  status: "draft",
  publishedAt: null,
  author: "",
  tags: [],
  readTime: "",
  excerpt: "",
  image: null,
  imageUrl: "",
  imageAlt: "",
  html: "",
  faq: [],
  categoryIds: [],
  seo: { title: "", description: "", keyword: "", image: null, noindex: false },
};

function fromPost(p: Post): Form {
  return {
    title: p.title ?? "",
    slug: p.slug ?? "",
    status: p.status,
    publishedAt: p.publishedAt,
    author: p.author ?? "",
    tags: p.tags ?? [],
    readTime: p.readTime ? String(p.readTime) : "",
    excerpt: p.excerpt ?? "",
    image: p.image,
    imageUrl: p.imageUrl ?? "",
    imageAlt: p.imageAlt ?? "",
    html: p.html ?? "",
    faq: (p.faq ?? []).map((f) => ({ ...f, id: f.id || newId() })),
    categoryIds: p.categoryIds ?? [],
    seo: {
      title: p.seo?.title ?? "",
      description: p.seo?.description ?? "",
      keyword: p.seo?.keyword ?? "",
      image: p.seo?.image ?? null,
      noindex: !!p.seo?.noindex,
    },
  };
}

/** API body for a form (image objects → ids). */
function toBody(f: Form) {
  return {
    title: f.title.trim(),
    slug: f.slug,
    status: f.status,
    publishedAt: f.publishedAt,
    author: f.author.trim(),
    tags: f.tags,
    readTime: f.readTime ? Number(f.readTime) : null,
    excerpt: f.excerpt.trim() ? f.excerpt : null,
    imageId: f.image?.id ?? null,
    imageUrl: f.imageUrl.trim() || null,
    imageAlt: f.imageAlt.trim() || null,
    html: f.html,
    faq: f.faq.filter((q) => q.question.trim() || q.answer.trim()),
    categoryIds: f.categoryIds,
    seo: {
      title: f.seo.title,
      description: f.seo.description,
      keyword: f.seo.keyword ?? "",
      imageId: f.seo.image?.id ?? null,
      noindex: f.seo.noindex,
    },
  };
}

/** Only the fields that changed (so an untouched body is never re-sent). */
function changed(a: ReturnType<typeof toBody>, b: ReturnType<typeof toBody>) {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(b) as (keyof typeof b)[]) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = b[k];
  return out;
}

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now() + Math.random()));

export default function PostEditorPage() {
  return (
    <RequirePermission perm="content">
      <PostEditor />
    </RequirePermission>
  );
}

function PostEditor() {
  const { id: rawId } = useParams<{ id: string }>();
  const isNew = rawId === "new";
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const categories = useCategories();
  const { data, error, reload } = useResource<Post>(isNew ? null : `/posts/${rawId}`);
  const [saved, setSaved] = useState<Post | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [baseline, setBaseline] = useState<Form>(blank);
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [revKey, setRevKey] = useState(0);

  const load = (p: Post, remountBody = true) => {
    const f = fromPost(p);
    setSaved(p);
    setForm(f);
    setBaseline(f);
    if (remountBody) setVersion((v) => v + 1);
  };
  const [loadedData, setLoadedData] = useState<Post | null>(null);
  if (data && data !== loadedData) {
    setLoadedData(data);
    load(data);
  }

  const dirty = useMemo(() => JSON.stringify(toBody(form)) !== JSON.stringify(toBody(baseline)), [form, baseline]);
  useUnsavedWarning(dirty);

  const set = <K extends keyof Form>(k: K, v: Form[K]) =>
    setForm((f) => {
      const next = { ...f, [k]: v };
      if (k === "title" && !slugTouched) next.slug = slugify(String(v));
      return next;
    });

  const words = useMemo(() => wordCount(form.html), [form.html]);
  const autoReadTime = Math.max(1, Math.round(words / 225));
  const live = saved?.status === "published";
  const path = `/blog/${form.slug || "…"}/`;

  function validate(f: Form) {
    const e: Record<string, string> = {};
    if (!f.title.trim()) e.title = "Enter a title.";
    if (!f.slug) e.slug = "Enter a URL slug.";
    else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug)) e.slug = "Use lowercase letters, numbers and single hyphens.";
    if (f.status === "published" && !f.image && !f.imageUrl.trim()) e.image = "A published post needs a featured image.";
    if (f.readTime && !(Number(f.readTime) > 0 && Number(f.readTime) < 600)) e.readTime = "Enter minutes (1–600) or leave empty.";
    if (f.imageUrl.trim() && !/^(\/|https?:\/\/)/.test(f.imageUrl.trim())) e.imageUrl = "Use a path starting with / or an https:// address.";
    return e;
  }

  async function save(nextStatus?: PostStatus) {
    const f: Form = nextStatus
      ? { ...form, status: nextStatus, publishedAt: nextStatus === "published" && !form.publishedAt ? new Date().toISOString() : form.publishedAt }
      : form;
    const e = validate(f);
    setErrors(e);
    if (Object.keys(e).length) {
      toast("error", "Please fix the highlighted fields.");
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        const created = await apiPost<Post>("/posts", toBody(f));
        setBaseline(f);
        setForm(f);
        toast("success", f.status === "published" ? "Post published." : "Draft saved.");
        router.replace(`/admin/posts/${created.id}/`);
        return;
      }
      const body = changed(toBody(baseline), toBody(f));
      if (!Object.keys(body).length) {
        toast("success", "No changes to save.");
        return;
      }
      const updated = await patch<Post>(`/posts/${rawId}`, body);
      load(updated, updated.html !== f.html);
      setRevKey((k) => k + 1);
      toast(
        "success",
        updated.status === "published"
          ? saved?.status === "published"
            ? "Saved — the live post is updated."
            : "Published — the post is now live."
          : saved?.status === "published"
            ? "Unpublished — the post is now a draft and hidden from the website."
            : "Draft saved.",
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldMap());
        toast("error", err.message);
      } else toast("error", "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (
      !(await confirm({
        title: `Delete “${form.title || "this post"}”?`,
        message: live ? "This post is live. It will be removed from the website. This cannot be undone." : "The draft will be permanently deleted.",
        danger: true,
        confirmLabel: "Delete post",
      }))
    )
      return;
    try {
      await del(`/posts/${rawId}`);
      setBaseline(form);
      toast("success", "Post deleted.");
      router.replace("/admin/posts/");
    } catch (e) {
      toast("error", errorText(e, "Delete failed."));
    }
  }

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!isNew && !saved) return <Spinner />;

  const catOptions = (categories ?? []).map((c) => ({ value: String(c.id), label: c.name }));

  return (
    <>
      <PageTitle
        title={isNew ? "New blog post" : form.title || "Untitled"}
        back={{ href: "/admin/posts/", label: "Blog posts" }}
        actions={
          !isNew && (
            <a href={`/blog/${saved?.slug}/`} target="_blank" rel="noopener" className="btn-secondary">
              <ExternalLink className="size-4" aria-hidden /> {live ? "View post" : "Preview"}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Panel>
            <div className="space-y-4">
              <TextInput label="Title" value={form.title} onChange={(v) => set("title", v)} error={errors.title} required />
              <SlugInput
                value={form.slug}
                onChange={(v) => {
                  setSlugTouched(true);
                  set("slug", v);
                }}
                source={form.title}
                prefix="/blog/"
                error={errors.slug}
                live={live}
              />
            </div>
          </Panel>
          <Panel>
            <BodyEditor key={version} label="Post content" value={form.html} onChange={(v) => set("html", v)} />
            {errors.html && <p className="mt-1 text-sm font-medium text-[#b42318]">{errors.html}</p>}
          </Panel>
          <Panel title="Excerpt & reading time">
            <div className="space-y-4">
              <TextArea
                label="Excerpt"
                value={form.excerpt}
                onChange={(v) => set("excerpt", v)}
                rows={3}
                error={errors.excerpt}
                hint="Shown on blog cards. Leave empty to use the first 55 words of the post automatically."
              />
              <div className="max-w-xs">
                <TextInput
                  label="Read time (minutes)"
                  type="number"
                  value={form.readTime}
                  onChange={(v) => set("readTime", v.replace(/[^0-9]/g, ""))}
                  error={errors.readTime}
                  placeholder={`Automatic: ${autoReadTime}`}
                  hint={`Leave empty for automatic (${words.toLocaleString()} words ≈ ${autoReadTime} min).`}
                />
              </div>
            </div>
          </Panel>
          <Panel title="Frequently asked questions">
            <p className="mb-3 text-sm text-ink-muted">Shown below the post as an FAQ section (and marked up for search engines).</p>
            <Repeater<Faq>
              label="Questions"
              value={form.faq}
              onChange={(v) => set("faq", v)}
              blank={() => ({ id: newId(), question: "", answer: "" })}
              itemLabel={(f, i) => f.question || `Question ${i + 1}`}
              addLabel="Add question"
              render={(f, upd) => (
                <>
                  <TextInput label="Question" value={f.question} onChange={(v) => upd({ question: v })} />
                  <TextArea label="Answer" value={f.answer} onChange={(v) => upd({ answer: v })} rows={3} />
                </>
              )}
            />
          </Panel>
          <Panel title="Search engines & social sharing">
            <SeoFields
              value={form.seo}
              onChange={(v) => set("seo", v)}
              fallbackTitle={form.title || "Post title"}
              fallbackDescription={form.excerpt}
              path={path}
              withKeyword
            />
            {(errors["seo.title"] || errors["seo.description"]) && (
              <p className="mt-2 text-sm font-medium text-[#b42318]" role="alert">
                {errors["seo.title"] ?? errors["seo.description"]}
              </p>
            )}
          </Panel>
        </div>
        <div className="space-y-6">
          <Panel title="Publish">
            <div className="space-y-4">
              <p className="flex items-center gap-2 text-sm">
                Status: <Badge value={isNew ? "draft" : (saved?.status ?? "draft")} />
                {dirty && <span className="text-xs font-semibold text-[#b54708]">Unsaved changes</span>}
              </p>
              <fieldset>
                <legend className="mb-1 text-sm font-semibold">Visibility</legend>
                <div className="flex gap-4">
                  {(["draft", "published"] as const).map((s) => (
                    <label key={s} className="flex min-h-10 items-center gap-2 text-[0.95rem]">
                      <input
                        type="radio"
                        name="status"
                        className="size-4 accent-brand-600"
                        checked={form.status === s}
                        onChange={() => {
                          set("status", s);
                          if (s === "published" && !form.publishedAt) set("publishedAt", new Date().toISOString());
                        }}
                      />
                      {s === "draft" ? "Draft" : "Published"}
                    </label>
                  ))}
                </div>
              </fieldset>
              <DateTimeInput
                label="Publish date"
                value={form.publishedAt}
                onChange={(v) => set("publishedAt", v)}
                error={errors.publishedAt}
                hint="Shown on the post. Your computer's time zone."
              />
              <Button variant="primary" className="w-full" busy={saving} onClick={() => save()} disabled={!isNew && !dirty}>
                {isNew
                  ? form.status === "published"
                    ? "Publish"
                    : "Save draft"
                  : form.status !== saved?.status
                    ? form.status === "published"
                      ? "Publish"
                      : "Unpublish (save as draft)"
                    : "Save changes"}
              </Button>
              {!isNew && (
                <dl className="space-y-0.5 text-xs text-ink-muted">
                  <div>Last saved {formatDate(saved?.updatedAt)}</div>
                  {saved?.modifiedAt && <div>Content modified {formatDate(saved.modifiedAt)}</div>}
                </dl>
              )}
              {!live && !isNew && <p className="text-xs text-ink-muted">Drafts are not visible on the website; the Preview link works once the post is published.</p>}
            </div>
          </Panel>
          <Panel title="Featured image">
            <div className="space-y-3">
              <MediaField label="From the media library" value={form.image} onChange={(m) => set("image", m)} />
              <details open={!!form.imageUrl} className="rounded-lg border border-line p-3">
                <summary className="cursor-pointer text-sm font-semibold">Image address (WordPress images)</summary>
                <div className="mt-3 space-y-3">
                  {form.imageUrl && !form.image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={form.imageUrl} alt="" className="max-h-40 rounded-lg border border-line object-cover" />
                  )}
                  <TextInput
                    label="Image URL"
                    value={form.imageUrl}
                    onChange={(v) => set("imageUrl", v)}
                    mono
                    error={errors.imageUrl}
                    placeholder="/wp-content/uploads/…"
                    hint={form.image ? "Not used while a library image is chosen." : "Migrated posts use their original WordPress image."}
                  />
                </div>
              </details>
              <TextInput
                label="Alt text"
                value={form.imageAlt}
                onChange={(v) => set("imageAlt", v)}
                hint={form.image ? "Leave empty to use the library's alt text." : "Describe the image for people who cannot see it."}
              />
              {errors.image && (
                <p className="text-sm font-medium text-[#b42318]" role="alert">
                  {errors.image}
                </p>
              )}
            </div>
          </Panel>
          <Panel title="Organisation">
            <div className="space-y-4">
              <MultiSelect
                label="Categories"
                value={form.categoryIds.map(String)}
                onChange={(v) => set("categoryIds", v.map(Number))}
                options={catOptions}
                hint={
                  <>
                    The first category is the main one. <Link href="/admin/categories/">Manage categories</Link>
                  </>
                }
              />
              <TextInput label="Author" value={form.author} onChange={(v) => set("author", v)} placeholder="Kyyba Music Studios" />
              <TagsInput label="Tags" value={form.tags} onChange={(v) => set("tags", v)} />
            </div>
          </Panel>
          {!isNew && (
            <RevisionsPanel<Post>
              base={`/posts/${rawId}`}
              refreshKey={revKey}
              dirty={dirty}
              showAuditLink
              onRestored={(p) => load(p)}
            />
          )}
          {!isNew && (
            <Button variant="danger" className="w-full" onClick={remove}>
              <Trash2 className="size-4" aria-hidden /> Delete post
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
