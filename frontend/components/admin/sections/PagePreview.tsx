"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Smartphone,
  X,
} from "lucide-react";
import { ApiError, post } from "@/lib/admin/client";
import { MARKER_PREFIX, previewDocument } from "@/lib/admin/preview";
import type { Section } from "@/lib/admin/types";
import { Button } from "../ui";

const WIDTHS = { desktop: 1280, mobile: 390 } as const;
const OVERLAY_ID = "kyyba-preview-highlight";

/**
 * One `html` marker section (an HTML comment) before every section, so a click in
 * the rendered page can be mapped back to the section it belongs to. Comments
 * don't affect layout or CSS selectors.
 */
function withMarkers(sections: Section[]): Section[] {
  return sections.flatMap((s, i) => [
    {
      id: `pv-marker-${i}`,
      type: "html",
      hidden: false,
      background: "default",
      anchor: "",
      label: "",
      html: `<!--${MARKER_PREFIX}${i}-->`,
    } as Section,
    s,
  ]);
}

function markers(doc: Document): { index: number; node: Comment }[] {
  const out: { index: number; node: Comment }[] = [];
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const v = (n as Comment).data;
    if (v.startsWith(MARKER_PREFIX))
      out.push({
        index: Number(v.slice(MARKER_PREFIX.length)),
        node: n as Comment,
      });
  }
  return out;
}

/** Section index of a node: the last marker before it in document order. */
function sectionIndexOf(doc: Document, node: Node): number {
  let found = -1;
  for (const m of markers(doc))
    if (m.node.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      found = m.index;
  return found;
}

/** Page-coordinates box around section `index` (between its marker and the next one). */
function sectionBox(doc: Document, index: number): DOMRect | null {
  const ms = markers(doc);
  const at = ms.findIndex((m) => m.index === index);
  if (at < 0) return null;
  const r = doc.createRange();
  r.setStartAfter(ms[at]!.node);
  if (ms[at + 1]) r.setEndBefore(ms[at + 1]!.node);
  else r.setEndAfter(doc.querySelector("main")!.lastChild ?? ms[at]!.node);
  const b = r.getBoundingClientRect();
  return b.height > 0 ? b : null;
}

/**
 * Live preview: the page as it would be published with the current (unsaved)
 * sections, rendered by the backend (POST /pages/:id/render), in a sandboxed
 * iframe with the page's stylesheets. Clicking a section opens it in the list.
 */
export function PagePreview({
  pageId,
  sections,
  styles,
  bodyClass,
  selectedId,
  onSelect,
  onClose,
}: {
  pageId: number;
  sections: Section[];
  styles: string[];
  bodyClass: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const [device, setDevice] = useState<keyof typeof WIDTHS>("desktop");
  const [full, setFull] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const frame = useRef<HTMLIFrameElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const scrollY = useRef(0);
  // Sections of the html currently shown, for mapping clicks (marker index → id).
  const shown = useRef<Section[]>([]);
  const markersOk = useRef(true);
  const [clickable, setClickable] = useState(true);
  const selectRef = useRef({ onSelect, selectedId });
  useEffect(() => {
    selectRef.current = { onSelect, selectedId };
  }, [onSelect, selectedId]);

  // Render (debounced) whenever the sections change.
  const key = useMemo(() => JSON.stringify(sections), [sections]);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      const current = JSON.parse(key) as Section[];
      setBusy(true);
      try {
        let res: { html: string };
        try {
          res = await post<{ html: string }>(`/pages/${pageId}/render`, {
            sections: markersOk.current ? withMarkers(current) : current,
          });
        } catch (e) {
          // A backend that rejects the marker sections still gets a plain preview.
          if (
            !(e instanceof ApiError) ||
            e.status !== 400 ||
            !markersOk.current
          )
            throw e;
          res = await post<{ html: string }>(`/pages/${pageId}/render`, {
            sections: current,
          });
          markersOk.current = false;
        }
        if (!alive) return;
        scrollY.current = frame.current?.contentWindow?.scrollY ?? 0;
        shown.current = current;
        setClickable(markersOk.current);
        setHtml(res.html ?? "");
        setError("");
      } catch (e) {
        if (alive)
          setError(
            e instanceof ApiError
              ? e.message
              : "The preview could not be loaded.",
          );
      } finally {
        if (alive) setBusy(false);
      }
    }, 500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [key, pageId]);

  // Fit the page width into the panel.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setBox({ w: e!.contentRect.width, h: e!.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]);
  const width = WIDTHS[device];
  const scale = box.w ? Math.min(1, box.w / width) : 1;

  const srcDoc = useMemo(
    () => (html === null ? "" : previewDocument({ styles, bodyClass, html })),
    [html, styles, bodyClass],
  );

  const highlight = useCallback((id: string | null, scroll: boolean) => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    doc.getElementById(OVERLAY_ID)?.remove();
    const index = id ? shown.current.findIndex((s) => s.id === id) : -1;
    if (index < 0) return;
    const b = sectionBox(doc, index);
    if (!b) return;
    const win = doc.defaultView!;
    const o = doc.createElement("div");
    o.id = OVERLAY_ID;
    o.setAttribute(
      "style",
      `position:absolute;left:${b.left + win.scrollX}px;top:${b.top + win.scrollY}px;width:${b.width}px;height:${b.height}px;outline:3px solid #ff2b20;outline-offset:-3px;pointer-events:none;z-index:2147483647;box-shadow:inset 0 0 0 9999px rgba(255,43,32,.06)`,
    );
    doc.body.appendChild(o);
    if (scroll) win.scrollTo({ top: Math.max(0, b.top + win.scrollY - 24) });
  }, []);

  // Highlight the section opened in the list.
  useEffect(() => {
    highlight(selectedId, true);
  }, [selectedId, highlight]);

  function onLoad() {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const win = doc.defaultView!;
    win.scrollTo(0, scrollY.current);
    doc.addEventListener(
      "click",
      (e) => {
        e.preventDefault(); // links and buttons do nothing in the preview
        if (!(e.target instanceof win.Node)) return;
        const index = sectionIndexOf(doc, e.target);
        const s = shown.current[index];
        if (s) {
          selectRef.current.onSelect(s.id);
          highlight(s.id, false);
        }
      },
      true,
    );
    doc.addEventListener("submit", (e) => e.preventDefault(), true);
    // Fonts and images move things around after load.
    setTimeout(() => highlight(selectRef.current.selectedId, false), 400);
  }

  const seg = (d: keyof typeof WIDTHS, label: string, Icon: typeof Monitor) => (
    <button
      type="button"
      aria-pressed={device === d}
      onClick={() => setDevice(d)}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold ${device === d ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
    >
      <Icon className="size-4" aria-hidden /> {label}
    </button>
  );

  return (
    <section
      aria-label="Live preview"
      className={
        full
          ? "fixed inset-0 z-50 flex flex-col bg-white p-3"
          : "sticky top-4 flex h-[calc(100vh-2rem)] flex-col rounded-xl border border-line bg-white p-3"
      }
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          Live preview{" "}
          {busy && (
            <Loader2
              className="size-4 animate-spin text-ink-muted"
              aria-label="Updating"
            />
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-1">
          <div
            className="inline-flex gap-1 rounded-lg bg-surface-2 p-1"
            role="group"
            aria-label="Preview width"
          >
            {seg("desktop", "Desktop", Monitor)}
            {seg("mobile", "Mobile", Smartphone)}
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setFull(!full)}
            aria-label={full ? "Exit full screen" : "Full screen"}
            title={full ? "Exit full screen" : "Full screen"}
          >
            {full ? (
              <Minimize2 className="size-4" aria-hidden />
            ) : (
              <Maximize2 className="size-4" aria-hidden />
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label="Close preview"
            title="Close preview"
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      <p className="mb-2 text-xs text-ink-muted">
        Unsaved changes are shown here; nothing is published until you save.{" "}
        {clickable ? "Click a section to edit it." : ""}
      </p>
      {error && (
        <p
          role="alert"
          className="mb-2 rounded-lg border border-[#fda29b] bg-[#fef3f2] p-2 text-sm text-[#912018]"
        >
          {error}
        </p>
      )}
      <div
        ref={wrap}
        className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-line bg-surface-2"
      >
        {html === null ? (
          <p className="flex items-center gap-2 p-4 text-sm text-ink-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading
            preview…
          </p>
        ) : (
          <iframe
            ref={frame}
            title="Page preview"
            sandbox="allow-same-origin"
            srcDoc={srcDoc}
            onLoad={onLoad}
            style={{
              width,
              height: box.h / scale,
              transform: `scale(${scale})`,
              transformOrigin: "0 0",
              marginLeft: scale === 1 ? Math.max(0, (box.w - width) / 2) : 0,
            }}
            className="block border-0 bg-white"
          />
        )}
      </div>
    </section>
  );
}
