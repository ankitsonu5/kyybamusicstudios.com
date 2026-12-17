"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Code2, ImageIcon, MousePointerClick, Type } from "lucide-react";
import { previewDocument } from "@/lib/admin/preview";
import type { Media } from "@/lib/admin/types";
import { CodeEditor } from "../fields";
import { MediaPicker } from "../MediaPicker";
import { Button } from "../ui";
import { SectionsEnvCtx } from "./SectionForms";

/*
 * Visual editor for an `html` section (a migrated WordPress block): the block is
 * shown with the page's stylesheets in a sandboxed iframe (no scripts). Text is
 * edited in place (contenteditable), images are replaced through the media
 * library. The edited markup is written back only after a real edit, so opening
 * a block never rewrites its HTML.
 */

const EDIT_ATTR = "data-kyyba-edit";
const EDIT_CSS = `
[${EDIT_ATTR}]{cursor:text;border-radius:2px}
[${EDIT_ATTR}]:hover{outline:2px dashed rgba(255,43,32,.75);outline-offset:3px}
[${EDIT_ATTR}]:focus{outline:2px solid #ff2b20;outline-offset:3px}
main img{cursor:pointer}
main img:hover{outline:3px solid #ff2b20;outline-offset:-3px}
`;

/** Inline elements a text block may contain and still be edited as one piece. */
const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "em",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);
/** Never editable (and not searched inside). */
const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "video",
  "audio",
  "canvas",
  "object",
  "select",
  "textarea",
  "input",
  "button",
  "form",
  "img",
  "picture",
]);

function isTextBlock(el: Element): boolean {
  if (!el.textContent?.trim()) return false;
  for (const d of Array.from(el.querySelectorAll("*")))
    if (!INLINE.has(d.tagName.toLowerCase())) return false;
  return true;
}

function markEditable(root: Element) {
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      if (SKIP.has(tag)) continue;
      if (isTextBlock(child)) {
        child.setAttribute(EDIT_ATTR, "");
        child.setAttribute("contenteditable", "true");
      } else walk(child);
    }
  };
  walk(root);
}

/** Section markup from the edited DOM, without the editor's attributes. */
function serialize(main: HTMLElement): string {
  const clone = main.cloneNode(true) as HTMLElement;
  for (const el of Array.from(clone.querySelectorAll(`[${EDIT_ATTR}]`))) {
    el.removeAttribute(EDIT_ATTR);
    el.removeAttribute("contenteditable");
  }
  return clone.innerHTML;
}

type Img =
  | { kind: "img"; el: HTMLImageElement; src: string }
  | { kind: "bg"; el: HTMLElement; src: string };
const BG_URL = /url\((['"]?)([^'")]+)\1\)/;

function findImages(main: HTMLElement): Img[] {
  const out: Img[] = [];
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("img, [style*='url(']"))) {
    if (el.tagName === "IMG") out.push({ kind: "img", el: el as HTMLImageElement, src: el.getAttribute("src") ?? "" });
    else {
      const style = el.getAttribute("style") ?? "";
      const m = BG_URL.exec(style);
      if (m && /background/i.test(style)) out.push({ kind: "bg", el, src: m[2]! });
    }
  }
  return out;
}

function replaceImage(img: Img, m: Media) {
  const url = m.sizes?.large?.url ?? m.url;
  if (img.kind === "bg") {
    img.el.setAttribute(
      "style",
      (img.el.getAttribute("style") ?? "").replace(BG_URL, `url('${url}')`),
    );
    return;
  }
  const el = img.el;
  el.setAttribute("src", url);
  el.removeAttribute("srcset");
  el.removeAttribute("sizes");
  el.removeAttribute("data-src");
  el.removeAttribute("data-srcset");
  // <picture><source srcset> would keep showing the old image.
  if (el.parentElement?.tagName.toLowerCase() === "picture")
    for (const s of Array.from(el.parentElement.querySelectorAll("source")))
      s.remove();
  const w = m.sizes?.large?.width ?? m.width;
  const h = m.sizes?.large?.height ?? m.height;
  if (w && h && el.hasAttribute("width") && el.hasAttribute("height")) {
    el.setAttribute("width", String(w));
    el.setAttribute("height", String(h));
  }
  // A described image gets the new image's description; decorative ones (alt="") stay decorative.
  if (el.getAttribute("alt") && m.alt) el.setAttribute("alt", m.alt);
}

function ModeTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-sm font-semibold ${active ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

export function HtmlSectionEditor({
  value,
  onChange,
  error,
  label,
}: {
  value: string;
  onChange: (html: string) => void;
  error?: string;
  label: string;
}) {
  const { styles, bodyClass } = useContext(SectionsEnvCtx);
  const [mode, setMode] = useState<"visual" | "code">("visual");
  // The iframe document is built from this snapshot; edits inside it don't reload it.
  const [snapshot, setSnapshot] = useState(value);
  const frame = useRef<HTMLIFrameElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [images, setImages] = useState<Img[]>([]);
  const [picking, setPicking] = useState<Img | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const srcDoc = useMemo(() => previewDocument({ styles, bodyClass, html: snapshot, extraCss: EDIT_CSS }), [styles, bodyClass, snapshot]);
  const main = () =>
    frame.current?.contentDocument?.querySelector("main") ?? null;
  const flush = useCallback(() => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    const m = frame.current?.contentDocument?.querySelector("main");
    if (m) onChangeRef.current(serialize(m));
  }, []);
  const changed = useCallback(
    (now = false) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 250);
      if (now) flush();
    },
    [flush],
  );
  useEffect(() => () => flush(), [flush]);

  function onLoad() {
    const doc = frame.current?.contentDocument;
    const m = doc?.querySelector("main");
    if (!doc || !m) return;
    markEditable(m);
    setImages(findImages(m));
    const win = doc.defaultView!;
    const editableOf = (t: EventTarget | null) =>
      t instanceof win.Element ? t.closest(`[${EDIT_ATTR}]`) : null;

    doc.addEventListener(
      "click",
      (e) => {
        const t = e.target instanceof win.Element ? e.target : null;
        if (t?.closest("a, button, form, label, summary")) e.preventDefault(); // nothing navigates or submits
        if (!t || editableOf(t)) return;
        // An image under the pointer, even when an overlay covers it (hero backgrounds).
        const hit =
          (t.closest("img") as HTMLImageElement | null) ??
          (doc
            .elementsFromPoint(e.clientX, e.clientY)
            .find((x) => x.tagName === "IMG") as HTMLImageElement | undefined);
        if (hit) {
          const found = findImages(m).find((i) => i.el === hit);
          if (found) setPicking(found);
        }
      },
      true,
    );
    doc.addEventListener("submit", (e) => e.preventDefault(), true);
    doc.addEventListener("keydown", (e) => {
      if (!editableOf(e.target)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (!doc.execCommand("insertLineBreak")) {
          const sel = doc.getSelection();
          if (!sel?.rangeCount) return;
          const r = sel.getRangeAt(0);
          r.deleteContents();
          const br = doc.createElement("br");
          r.insertNode(br);
          r.setStartAfter(br);
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
        }
        changed();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        ["b", "i", "u"].includes(e.key.toLowerCase())
      )
        e.preventDefault(); // keep the design's formatting
    });
    doc.addEventListener("paste", (e) => {
      if (!editableOf(e.target)) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      text
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .forEach((line, i) => {
          if (i) doc.execCommand("insertLineBreak");
          if (line) doc.execCommand("insertText", false, line);
        });
      changed();
    });
    doc.addEventListener("drop", (e) => e.preventDefault(), true);
    doc.addEventListener("dragstart", (e) => e.preventDefault(), true);
    doc.addEventListener("input", () => changed());
    doc.addEventListener("focusout", () => flush());
  }

  function pick(m: Media) {
    if (!picking) return;
    replaceImage(picking, m);
    setPicking(null);
    const mm = main();
    if (mm) setImages(findImages(mm));
    changed(true);
  }

  function toVisual() {
    if (mode === "visual") return;
    setSnapshot(value);
    setMode("visual");
  }
  function toCode() {
    flush();
    setMode("code");
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm text-ink-muted">
          {mode === "visual" && (
            <>
              <MousePointerClick className="size-4" aria-hidden /> Click any
              text to change it. Click a photo to replace it.
            </>
          )}
        </p>
        <div
          role="tablist"
          aria-label="Editor mode"
          className="inline-flex gap-1 rounded-lg bg-surface-2 p-1"
        >
          <ModeTab active={mode === "visual"} onClick={toVisual}>
            <Type className="size-4" aria-hidden /> Visual
          </ModeTab>
          <ModeTab active={mode === "code"} onClick={toCode}>
            <Code2 className="size-4" aria-hidden /> Edit HTML code
          </ModeTab>
        </div>
      </div>
      {mode === "visual" ? (
        <>
          <div
            className="h-[34rem] resize-y overflow-hidden rounded-lg border border-line bg-[#050505]"
            style={{ minHeight: "12rem" }}
          >
            <iframe
              ref={frame}
              title={`${label} — visual editor`}
              sandbox="allow-same-origin"
              srcDoc={srcDoc}
              onLoad={onLoad}
              className="block size-full"
            />
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            Drag the bottom-right corner to make the editor taller. Enter starts
            a new line; pasted text keeps no formatting.
          </p>
          {images.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-sm font-semibold">
                Images in this block ({images.length})
              </p>
              <ul className="flex flex-wrap gap-2">
                {images.map((img, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="group relative block size-20 overflow-hidden rounded-lg border border-line bg-surface hover:border-brand-600"
                      onClick={() => setPicking(img)}
                      aria-label={`Replace image ${i + 1}${img.kind === "img" && img.el.alt ? ` (${img.el.alt})` : ""}`}
                      title="Replace this image"
                    >
                      {img.src ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={img.src}
                          alt=""
                          className="size-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <ImageIcon
                          className="m-auto size-6 text-ink-muted"
                          aria-hidden
                        />
                      )}
                      <span className="absolute inset-x-0 bottom-0 bg-ink/70 py-0.5 text-center text-[10px] font-semibold text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
                        Replace
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {error && (
            <p className="mt-2 text-sm font-medium text-[#b42318]" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <>
          <CodeEditor
            label={`${label} (HTML code)`}
            value={value}
            onChange={onChange}
            rows={22}
            error={error}
            hint="For developers. The code is used exactly as written."
          />
          <Button size="sm" className="mt-2" onClick={toVisual}>
            <Type className="size-4" aria-hidden /> Back to visual editing
          </Button>
        </>
      )}
      <MediaPicker
        open={!!picking}
        onClose={() => setPicking(null)}
        onSelect={pick}
      />
    </div>
  );
}
