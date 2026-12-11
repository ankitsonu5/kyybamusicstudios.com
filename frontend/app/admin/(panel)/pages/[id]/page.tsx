"use client";

import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Copy, ExternalLink, Trash2 } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { CodeEditor, jsonError, SeoFields, type SeoValue } from "@/components/admin/fields";
import { RevisionsPanel } from "@/components/admin/Revisions";
import { Button, ErrorNote, PageTitle, Panel, Spinner, TextInput, useConfirm, useToast, useUnsavedWarning } from "@/components/admin/ui";
import { ApiError, del, errorText, patch, post as apiPost } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import type { Page } from "@/lib/admin/types";

type Form = { title: string; route: string; html: string; schema: string; seo: SeoValue };
const blank: Form = { title: "", route: "", html: "", schema: "", seo: { title: "", description: "", image: null, noindex: false } };
const RESERVED = ["blog", "booking", "monday-madness", "admin", "api", "uploads", "wp-content"];

const fromPage = (p: Page): Form => ({
  title: p.title ?? "",
  route: p.route ?? "",
  html: p.html ?? "",
  schema: p.schema ?? "",
  seo: { title: p.seo?.title ?? "", description: p.seo?.description ?? "", image: p.seo?.image ?? null, noindex: !!p.seo?.noindex },
});
const toBody = (f: Form) => ({
  title: f.title.trim(),
  route: f.route,
  html: f.html,
  schema: f.schema.trim() ? f.schema : null,
  seo: { title: f.seo.title, description: f.seo.description, imageId: f.seo.image?.id ?? null, noindex: f.seo.noindex },
});

export default function PageEditorPage() {
  return (
    <RequirePermission perm="content">
      <PageEditor />
    </RequirePermission>
  );
}

function PageEditor() {
  const { id: rawId } = useParams<{ id: string }>();
  const isNew = rawId === "new";
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, reload } = useResource<Page>(isNew ? null : `/pages/${rawId}`);
  const [saved, setSaved] = useState<Page | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [baseline, setBaseline] = useState<Form>(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [revKey, setRevKey] = useState(0);
  const [loadedData, setLoadedData] = useState<Page | null>(null);
  const load = (p: Page) => {
    const f = fromPage(p);
    setSaved(p);
    setForm(f);
    setBaseline(f);
  };
  if (data && data !== loadedData) {
    setLoadedData(data);
    load(data);
  }
  const dirty = useMemo(() => JSON.stringify(toBody(form)) !== JSON.stringify(toBody(baseline)), [form, baseline]);
  useUnsavedWarning(dirty);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const isHome = !isNew && saved?.route === "";
  const schemaErr = jsonError(form.schema);
  const url = form.route ? `/${form.route}/` : "/";

  function validate() {
    const e: Record<string, string> = {};
    if (!form.title.trim()) e.title = "Enter a title.";
    if (!isHome) {
      if (!form.route) e.route = "Enter an address.";
      else if (!/^[a-z0-9_/-]+$/.test(form.route)) e.route = "Use lowercase letters, numbers, hyphens and / only.";
      else if (RESERVED.includes(form.route.split("/")[0]!)) e.route = `“${form.route.split("/")[0]}” is reserved for another part of the website.`;
    }
    if (schemaErr) e.schema = schemaErr;
    else if (form.schema.trim()) {
      const parsed = JSON.parse(form.schema);
      if (!Array.isArray(parsed)) e.schema = "Schema must be a JSON array of objects: [ { \"@type\": … } ].";
    }
    return e;
  }

  async function save() {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return toast("error", "Please fix the highlighted fields.");
    setSaving(true);
    try {
      if (isNew) {
        const created = await apiPost<Page>("/pages", toBody(form));
        setBaseline(form);
        toast("success", "Page created.");
        router.replace(`/admin/pages/${created.id}/`);
        return;
      }
      const a = toBody(baseline);
      const b = toBody(form);
      const body: Record<string, unknown> = {};
      for (const k of Object.keys(b) as (keyof typeof b)[]) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) body[k] = b[k];
      const updated = await patch<Page>(`/pages/${rawId}`, body);
      load(updated);
      setRevKey((k) => k + 1);
      toast("success", "Saved — the page is updated on the website.");
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldMap());
        toast("error", err.message);
      } else toast("error", "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  async function duplicate() {
    if (dirty && !(await confirm({ title: "Duplicate without your changes?", message: "The copy is made from the last saved version. Your unsaved changes here are not included." })))
      return;
    try {
      const copy = await apiPost<Page>(`/pages/${rawId}/duplicate`);
      setBaseline(form);
      toast("success", `Copy created at ${copy.url}`);
      router.push(`/admin/pages/${copy.id}/`);
    } catch (e) {
      toast("error", errorText(e, "Could not duplicate the page."));
    }
  }

  async function remove() {
    if (
      !(await confirm({
        title: `Delete “${form.title}”?`,
        message: "The page will be removed from the website and its address will return “not found” (add a redirect if it had visitors). This cannot be undone.",
        danger: true,
        confirmLabel: "Delete page",
      }))
    )
      return;
    try {
      await del(`/pages/${rawId}`);
      setBaseline(form);
      toast("success", "Page deleted.");
      router.replace("/admin/pages/");
    } catch (e) {
      toast("error", errorText(e, "Delete failed."));
    }
  }

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!isNew && !saved) return <Spinner />;

  return (
    <>
      <PageTitle
        title={isNew ? "New page" : form.title || "Untitled"}
        back={{ href: "/admin/pages/", label: "Pages" }}
        actions={
          !isNew && (
            <>
              <a href={saved?.url} target="_blank" rel="noopener" className="btn-secondary">
                <ExternalLink className="size-4" aria-hidden /> View page<span className="sr-only">(opens in a new tab)</span>
              </a>
              <Button onClick={duplicate}>
                <Copy className="size-4" aria-hidden /> Duplicate
              </Button>
            </>
          )
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Panel>
            <div className="grid gap-4 md:grid-cols-2">
              <TextInput label="Title" value={form.title} onChange={(v) => set("title", v)} error={errors.title} required hint="Used in the admin and as the default SEO title." />
              {isHome ? (
                <TextInput label="Address" value="/" onChange={() => undefined} hint="The home page's address cannot change." mono />
              ) : (
                <TextInput
                  label="Address (URL route)"
                  value={form.route}
                  onChange={(v) => set("route", v.toLowerCase().replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9_/-]/g, "-"))}
                  error={errors.route}
                  mono
                  placeholder="studio-rental-atlanta"
                  hint={`Page address: ${url}${!isNew && saved && saved.route !== form.route ? " — changing it does not add a redirect automatically; add one under Redirects." : ""}`}
                />
              )}
            </div>
          </Panel>
          <Panel>
            <CodeEditor
              label="Page body (HTML)"
              value={form.html}
              onChange={(v) => set("html", v)}
              rows={30}
              error={errors.html}
              hint="The page's HTML as it appears inside the site header and footer. The page's stylesheets and scripts are kept as they are."
            />
          </Panel>
          <Panel title="Structured data (JSON-LD)">
            <CodeEditor
              label="Schema"
              value={form.schema}
              onChange={(v) => set("schema", v)}
              rows={12}
              error={errors.schema ?? (schemaErr || undefined)}
              hint={'A JSON array of schema.org objects, e.g. [ { "@context": "https://schema.org", "@type": "LocalBusiness", … } ]. Leave empty for none.'}
            />
            {form.schema.trim() && !schemaErr && (
              <Button
                size="sm"
                className="mt-2"
                onClick={() => {
                  set("schema", JSON.stringify(JSON.parse(form.schema), null, 2));
                }}
              >
                Format JSON
              </Button>
            )}
          </Panel>
          <Panel title="Search engines & social sharing">
            <SeoFields value={form.seo} onChange={(v) => set("seo", v)} fallbackTitle={form.title || "Page title"} path={url} imageHint="Recommended 1200×630." />
          </Panel>
        </div>
        <div className="space-y-6">
          <Panel title="Save">
            <div className="space-y-3">
              {dirty && <p className="text-xs font-semibold text-[#b54708]">Unsaved changes</p>}
              <Button variant="primary" className="w-full" busy={saving} onClick={save} disabled={!isNew && !dirty}>
                {isNew ? "Create page" : "Save changes"}
              </Button>
              {!isNew && <p className="text-xs text-ink-muted">Last saved {formatDate(saved?.updatedAt)}. Pages are live as soon as they are saved.</p>}
            </div>
          </Panel>
          {!isNew && <RevisionsPanel<Page> base={`/pages/${rawId}`} refreshKey={revKey} dirty={dirty} showAuditLink onRestored={load} />}
          {!isNew && !isHome && (
            <Button variant="danger" className="w-full" onClick={remove}>
              <Trash2 className="size-4" aria-hidden /> Delete page
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
