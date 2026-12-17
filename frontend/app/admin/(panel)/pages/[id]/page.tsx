"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { Copy, ExternalLink, PanelRight, Trash2 } from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import { CodeEditor, jsonError, SeoFields, type SeoValue } from "@/components/admin/fields";
import { RevisionsPanel } from "@/components/admin/Revisions";
import { PagePreview } from "@/components/admin/sections/PagePreview";
import { SectionsEnvCtx, type SectionsEnv } from "@/components/admin/sections/SectionForms";
import { SectionsEditor } from "@/components/admin/sections/SectionsEditor";
import { Button, ErrorNote, PageTitle, Panel, Spinner, TextInput, useConfirm, useToast, useUnsavedWarning } from "@/components/admin/ui";
import { ApiError, del, errorText, patch, post as apiPost } from "@/lib/admin/client";
import { formatDate } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import { firstErrorSection, routeError, starterSections, validateSections } from "@/lib/admin/sections";
import type { Media, Page, Section } from "@/lib/admin/types";

/**
 * `sections` is null for a page from a backend without the page builder: its
 * raw `html` is edited instead (fallback until docs/PAGE_SECTIONS.md is live).
 */
type Form = { title: string; route: string; html: string; sections: Section[] | null; schema: string; seo: SeoValue };
const blank: Form = { title: "", route: "", html: "", sections: starterSections("New page"), schema: "", seo: { title: "", description: "", image: null, noindex: false } };

const fromPage = (p: Page): Form => ({
  title: p.title ?? "",
  route: p.route ?? "",
  html: p.html ?? "",
  sections: Array.isArray(p.sections) ? p.sections : null,
  schema: p.schema ?? "",
  seo: { title: p.seo?.title ?? "", description: p.seo?.description ?? "", image: p.seo?.image ?? null, noindex: !!p.seo?.noindex },
});
const toBody = (f: Form) => ({
  title: f.title.trim(),
  route: f.route,
  // The server renders `html` from the sections.
  ...(f.sections ? { sections: f.sections } : { html: f.html }),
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
  const [media, setMedia] = useState<Record<string, Media>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  // Bumped on every (re)load so section editors (rich text, visual HTML) start from the loaded content.
  const [loadKey, setLoadKey] = useState(0);
  const load = (p: Page) => {
    const f = fromPage(p);
    setSaved(p);
    setForm(f);
    setBaseline(f);
    setMedia((m) => ({ ...m, ...(p.media ?? {}) }));
    setLoadKey((k) => k + 1);
  };
  if (data && data !== loadedData) {
    setLoadedData(data);
    load(data);
  }
  const dirty = useMemo(() => JSON.stringify(toBody(form)) !== JSON.stringify(toBody(baseline)), [form, baseline]);
  useUnsavedWarning(dirty);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setSections = useCallback((update: (prev: Section[]) => Section[]) => setForm((f) => ({ ...f, sections: update(f.sections ?? []) })), []);
  // API errors for sections are keyed by position (sections.3.heading): drop them once the order changes.
  const clearSectionErrors = useCallback(
    () => setErrors((e) => (Object.keys(e).some((k) => k.startsWith("sections.")) ? Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith("sections."))) : e)),
    [],
  );
  const env = useMemo<SectionsEnv>(
    () => ({
      media,
      addMedia: (m: Media) => setMedia((all) => ({ ...all, [String(m.id)]: m })),
      styles: saved?.styles ?? [],
      bodyClass: saved?.bodyClass ?? "",
    }),
    [media, saved?.styles, saved?.bodyClass],
  );
  const isHome = !isNew && saved?.route === "";
  const schemaErr = jsonError(form.schema);
  const url = form.route ? `/${form.route}/` : "/";

  function validate() {
    const e: Record<string, string> = {};
    if (!form.title.trim()) e.title = "Enter a title.";
    if (!isHome) {
      const r = routeError(form.route);
      if (r) e.route = r;
    }
    if (schemaErr) e.schema = schemaErr;
    else if (form.schema.trim()) {
      const parsed = JSON.parse(form.schema);
      if (!Array.isArray(parsed)) e.schema = "Schema must be a JSON array of objects: [ { \"@type\": … } ].";
    }
    if (form.sections) Object.assign(e, validateSections(form.sections));
    return e;
  }

  async function save() {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      showSectionError(e);
      return toast("error", "Please fix the highlighted fields.");
    }
    setSaving(true);
    try {
      if (isNew) {
        // A new page's hero starts with the page title.
        const sections = form.sections?.map((x, i) => (i === 0 && x.type === "hero" && x.heading === "New page" ? { ...x, heading: form.title.trim() } : x)) ?? null;
        const created = await apiPost<Page>("/pages", toBody({ ...form, sections }));
        if (!Array.isArray(created.sections) && form.sections) toast("error", "The server did not keep the sections — the backend may not support the page builder yet.");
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
        showSectionError(err.fieldMap());
        toast("error", err.message);
      } else toast("error", "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  /** Open the first section with an error so the message is visible. */
  function showSectionError(e: Record<string, string>) {
    const i = firstErrorSection(e);
    const s = i >= 0 ? form.sections?.[i] : undefined;
    if (s) setOpenId(s.id);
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

  const canPreview = !isNew && !!form.sections;
  const showPreview = canPreview && preview;
  const history = !isNew && (
    <>
      <RevisionsPanel<Page> base={`/pages/${rawId}`} refreshKey={revKey} dirty={dirty} showAuditLink onRestored={load} />
      {!isHome && (
        <Button variant="danger" className="w-full" onClick={remove}>
          <Trash2 className="size-4" aria-hidden /> Delete page
        </Button>
      )}
    </>
  );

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
      <div className={`grid gap-6 ${showPreview ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "xl:grid-cols-[minmax(0,1fr)_22rem]"}`}>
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
          {form.sections ? (
            <Panel
              title="Sections"
              actions={
                canPreview && (
                  <Button size="sm" onClick={() => setPreview(!preview)} aria-pressed={preview}>
                    <PanelRight className="size-4" aria-hidden /> {preview ? "Hide preview" : "Show preview"}
                  </Button>
                )
              }
            >
              <p className="mb-4 text-sm text-ink-muted">
                The page is built from these sections, top to bottom. Open a section to change it; use the arrows to reorder and the eye to hide one without deleting it.
              </p>
              <SectionsEnvCtx.Provider value={env}>
                <SectionsEditor
                  key={loadKey}
                  sections={form.sections}
                  onChange={setSections}
                  openId={openId}
                  setOpenId={setOpenId}
                  errors={errors}
                  onStructureChange={clearSectionErrors}
                />
              </SectionsEnvCtx.Provider>
              {errors.sections && (
                <p className="mt-3 text-sm font-medium text-[#b42318]" role="alert">
                  {errors.sections}
                </p>
              )}
            </Panel>
          ) : (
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
          )}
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
          {showPreview && history}
        </div>
        <div className="min-w-0 space-y-6">
          <Panel title={showPreview ? undefined : "Save"}>
            <div className="space-y-3">
              {dirty && <p className="text-xs font-semibold text-[#b54708]">Unsaved changes</p>}
              <Button variant="primary" className="w-full" busy={saving} onClick={save} disabled={!isNew && !dirty}>
                {isNew ? "Create page" : "Save changes"}
              </Button>
              {!isNew && <p className="text-xs text-ink-muted">Last saved {formatDate(saved?.updatedAt)}. Pages are live as soon as they are saved.</p>}
              {canPreview && !showPreview && (
                <Button className="w-full" onClick={() => setPreview(true)}>
                  <PanelRight className="size-4" aria-hidden /> Show live preview
                </Button>
              )}
            </div>
          </Panel>
          {showPreview && saved && (
            <PagePreview
              pageId={saved.id}
              sections={form.sections ?? []}
              styles={saved.styles ?? []}
              bodyClass={saved.bodyClass ?? ""}
              selectedId={openId}
              onSelect={setOpenId}
              onClose={() => setPreview(false)}
            />
          )}
          {!showPreview && history}
        </div>
      </div>
    </>
  );
}
