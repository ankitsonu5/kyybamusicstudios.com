"use client";

import { Editor, EditorContent, Extension, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { useState } from "react";
import {
  Bold,
  Heading2,
  Heading3,
  Heading4,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
} from "lucide-react";
import { canonicalHtml, tidyEditorHtml, unsupportedFeatures } from "@/lib/admin/html";
import { MediaPicker } from "./MediaPicker";
import { Button, Modal, TextInput } from "./ui";

/**
 * Keep the `class`, `id` and `style` attributes the WordPress HTML uses on
 * common elements, so editing a post in Visual mode does not strip its styling.
 */
const PreserveAttributes = Extension.create({
  name: "preserveAttributes",
  addGlobalAttributes() {
    const keep = (name: string) => ({
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute(name),
      renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [name]: attrs[name] } : {}),
    });
    return [
      {
        types: [
          "paragraph",
          "heading",
          "blockquote",
          "bulletList",
          "orderedList",
          "listItem",
          "codeBlock",
          "horizontalRule",
          "image",
          "table",
          "tableRow",
          "tableHeader",
          "tableCell",
        ],
        attributes: { class: keep("class"), id: keep("id"), style: keep("style") },
      },
    ];
  },
});

/** Images keep responsive/loading attributes and stay inline (as in WordPress paragraphs). */
const SiteImage = Image.extend({
  addAttributes() {
    const keep = (name: string) => ({
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute(name),
      renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [name]: attrs[name] } : {}),
    });
    return {
      ...this.parent?.(),
      srcset: keep("srcset"),
      sizes: keep("sizes"),
      loading: keep("loading"),
      decoding: keep("decoding"),
    };
  },
});

export function editorExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      // No default target/rel/class on links: keep links exactly as written.
      link: { openOnClick: false, autolink: false, linkOnPaste: true, HTMLAttributes: { target: null, rel: null, class: null } },
      trailingNode: false,
    }),
    SiteImage.configure({ inline: true }),
    TableKit.configure({ table: { resizable: false } }),
    PreserveAttributes,
  ];
}

/**
 * Can this HTML be edited visually without losing markup? Loads it into a
 * detached Tiptap editor and compares what comes back.
 */
export function checkVisualCompat(html: string): { ok: boolean; reasons: string[] } {
  if (!html.trim()) return { ok: true, reasons: [] };
  const reasons = unsupportedFeatures(html);
  if (reasons.length) return { ok: false, reasons };
  let editor: Editor | null = null;
  try {
    editor = new Editor({ element: null, extensions: editorExtensions(), content: html });
    const same = canonicalHtml(tidyEditorHtml(editor.getHTML())) === canonicalHtml(html);
    return same ? { ok: true, reasons: [] } : { ok: false, reasons: ["markup the visual editor would rewrite (attributes or nesting)"] };
  } catch {
    return { ok: false, reasons: ["HTML the visual editor cannot read"] };
  } finally {
    editor?.destroy();
  }
}

function T({ on, active, label, children }: { on: () => void; active?: boolean; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`inline-flex size-9 items-center justify-center rounded-md ${active ? "bg-brand-50 text-brand-700" : "text-ink hover:bg-surface"}`}
    >
      {children}
    </button>
  );
}

/** Visual editor for an HTML body. Emits HTML only after the user changes something. */
export function RichEditor({
  value,
  onChange,
  label,
  minHeight = 420,
}: {
  value: string;
  onChange: (html: string) => void;
  label: string;
  minHeight?: number;
}) {
  const [picker, setPicker] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkHref, setLinkHref] = useState("");
  const [linkNewTab, setLinkNewTab] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [extensions] = useState(editorExtensions);
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    content: value || "<p></p>",
    editorProps: {
      attributes: {
        class: "prose-admin min-h-[inherit] p-4 focus:outline-none",
        "aria-label": label,
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? "" : tidyEditorHtml(e.getHTML())),
  });
  const state = useEditorState({
    editor,
    selector: (c) => ({
      bold: c.editor?.isActive("bold") ?? false,
      italic: c.editor?.isActive("italic") ?? false,
      underline: c.editor?.isActive("underline") ?? false,
      p: c.editor?.isActive("paragraph") ?? false,
      h2: c.editor?.isActive("heading", { level: 2 }) ?? false,
      h3: c.editor?.isActive("heading", { level: 3 }) ?? false,
      h4: c.editor?.isActive("heading", { level: 4 }) ?? false,
      bullet: c.editor?.isActive("bulletList") ?? false,
      ordered: c.editor?.isActive("orderedList") ?? false,
      quote: c.editor?.isActive("blockquote") ?? false,
      link: c.editor?.isActive("link") ?? false,
      table: c.editor?.isActive("table") ?? false,
    }),
  });
  if (!editor) return <div className="rounded-lg border border-line bg-white" style={{ minHeight }} />;
  const s = state ?? ({} as Record<string, boolean>);
  const chain = () => editor.chain().focus();
  return (
    <div>
      <div className="rounded-lg border border-[#a1a1aa] bg-white focus-within:border-brand-700">
        <div className="sticky top-14 z-10 flex flex-wrap gap-0.5 rounded-t-lg border-b border-line bg-white p-1" role="toolbar" aria-label={`${label} formatting`}>
          <T on={() => chain().setParagraph().run()} active={s.p} label="Paragraph">
            <Pilcrow className="size-4" />
          </T>
          <T on={() => chain().toggleHeading({ level: 2 }).run()} active={s.h2} label="Heading 2">
            <Heading2 className="size-4" />
          </T>
          <T on={() => chain().toggleHeading({ level: 3 }).run()} active={s.h3} label="Heading 3">
            <Heading3 className="size-4" />
          </T>
          <T on={() => chain().toggleHeading({ level: 4 }).run()} active={s.h4} label="Heading 4">
            <Heading4 className="size-4" />
          </T>
          <span className="mx-1 w-px bg-line" aria-hidden />
          <T on={() => chain().toggleBold().run()} active={s.bold} label="Bold">
            <Bold className="size-4" />
          </T>
          <T on={() => chain().toggleItalic().run()} active={s.italic} label="Italic">
            <Italic className="size-4" />
          </T>
          <T on={() => chain().toggleUnderline().run()} active={s.underline} label="Underline">
            <UnderlineIcon className="size-4" />
          </T>
          <T
            on={() => {
              const attrs = editor.getAttributes("link");
              setLinkHref(attrs.href ?? "");
              setLinkNewTab(attrs.target === "_blank");
              setLinkError("");
              setLinkOpen(true);
            }}
            active={s.link}
            label="Link"
          >
            <Link2 className="size-4" />
          </T>
          {s.link && (
            <T on={() => chain().extendMarkRange("link").unsetLink().run()} label="Remove link">
              <Unlink className="size-4" />
            </T>
          )}
          <span className="mx-1 w-px bg-line" aria-hidden />
          <T on={() => chain().toggleBulletList().run()} active={s.bullet} label="Bulleted list">
            <List className="size-4" />
          </T>
          <T on={() => chain().toggleOrderedList().run()} active={s.ordered} label="Numbered list">
            <ListOrdered className="size-4" />
          </T>
          <T on={() => chain().toggleBlockquote().run()} active={s.quote} label="Quote">
            <Quote className="size-4" />
          </T>
          <T on={() => chain().setHorizontalRule().run()} label="Divider">
            <Minus className="size-4" />
          </T>
          <T on={() => setPicker(true)} label="Insert image">
            <ImagePlus className="size-4" />
          </T>
          <T on={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} label="Insert table">
            <TableIcon className="size-4" />
          </T>
          {s.table && (
            <span className="flex flex-wrap gap-0.5">
              <Button size="sm" variant="ghost" onClick={() => chain().addRowAfter().run()}>
                + Row
              </Button>
              <Button size="sm" variant="ghost" onClick={() => chain().addColumnAfter().run()}>
                + Column
              </Button>
              <Button size="sm" variant="ghost" onClick={() => chain().deleteRow().run()}>
                − Row
              </Button>
              <Button size="sm" variant="ghost" onClick={() => chain().deleteColumn().run()}>
                − Column
              </Button>
              <Button size="sm" variant="ghost" onClick={() => chain().deleteTable().run()}>
                Delete table
              </Button>
            </span>
          )}
          <span className="ml-auto flex">
            <T on={() => chain().undo().run()} label="Undo">
              <Undo2 className="size-4" />
            </T>
            <T on={() => chain().redo().run()} label="Redo">
              <Redo2 className="size-4" />
            </T>
          </span>
        </div>
        <div style={{ minHeight }} className="[&_.ProseMirror]:min-h-[inherit]">
          <EditorContent editor={editor} />
        </div>
      </div>
      <MediaPicker
        open={picker}
        onClose={() => setPicker(false)}
        onSelect={(m) => {
          setPicker(false);
          const size = m.sizes.large ?? null;
          chain()
            .insertContent({
              type: "image",
              attrs: {
                src: size?.url ?? m.url,
                alt: m.alt,
                width: size?.width ?? m.width,
                height: size?.height ?? m.height,
                loading: "lazy",
                decoding: "async",
              },
            })
            .run();
        }}
      />
      <Modal title="Insert link" open={linkOpen} onClose={() => setLinkOpen(false)}>
        <div className="space-y-3">
          <TextInput
            label="Address"
            value={linkHref}
            onChange={setLinkHref}
            placeholder="/booking/ or https://…"
            error={linkError}
            hint="A site path such as /contact/, or a full https:// address. tel: and mailto: are allowed."
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-brand-600" checked={linkNewTab} onChange={(e) => setLinkNewTab(e.target.checked)} />
            Open in a new tab
          </label>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setLinkOpen(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              const href = linkHref.trim();
              if (!/^(https?:\/\/|\/|#|mailto:|tel:)/i.test(href)) return setLinkError("Use a path starting with / or a full https:// address.");
              chain()
                .extendMarkRange("link")
                .setLink({ href, target: linkNewTab ? "_blank" : null, rel: linkNewTab ? "noopener" : null })
                .run();
              setLinkOpen(false);
            }}
          >
            Apply link
          </Button>
        </div>
      </Modal>
    </div>
  );
}
