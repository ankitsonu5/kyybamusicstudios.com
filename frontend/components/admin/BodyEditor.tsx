"use client";

import { useState } from "react";
import { Code2, Info, Type } from "lucide-react";
import { wordCount } from "@/lib/admin/html";
import { CodeEditor } from "./fields";
import { checkVisualCompat, RichEditor } from "./RichEditor";
import { useConfirm } from "./ui";

/**
 * Post body editor with two modes:
 *  - Visual (Tiptap) for HTML it can represent faithfully;
 *  - HTML source for everything else (WordPress layouts, embeds, <style>…).
 * Opening a post never changes its HTML: `onChange` fires only on real edits.
 */
export function BodyEditor({ value, onChange, label = "Content" }: { value: string; onChange: (html: string) => void; label?: string }) {
  const confirm = useConfirm();
  const [initial] = useState(() => (typeof window === "undefined" ? { ok: true, reasons: [] as string[] } : checkVisualCompat(value)));
  const [mode, setMode] = useState<"visual" | "html">(initial.ok ? "visual" : "html");
  const [note, setNote] = useState<string[] | null>(initial.ok ? null : initial.reasons);
  const [visualKey, setVisualKey] = useState(0);

  async function toVisual() {
    if (mode === "visual") return;
    const c = checkVisualCompat(value);
    if (!c.ok) {
      const go = await confirm({
        title: "Switch to the visual editor?",
        danger: true,
        confirmLabel: "Switch anyway",
        message: (
          <div className="space-y-2">
            <p>This HTML contains things the visual editor cannot keep:</p>
            <ul className="list-disc pl-5">
              {c.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p>
              Nothing changes until you type in the visual editor — but your first edit there would remove or rewrite
              that markup. Stay in HTML mode to keep it.
            </p>
          </div>
        ),
      });
      if (!go) return;
    }
    setNote(null);
    setVisualKey((k) => k + 1);
    setMode("visual");
  }

  const tab = (m: "visual" | "html", text: string, Icon: typeof Type, on: () => void) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      onClick={on}
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-sm font-semibold ${mode === m ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
    >
      <Icon className="size-4" aria-hidden /> {text}
    </button>
  );

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <p className="text-sm font-semibold">{label}</p>
        <div role="tablist" aria-label="Editor mode" className="inline-flex gap-1 rounded-lg bg-surface-2 p-1">
          {tab("visual", "Visual", Type, toVisual)}
          {tab("html", "HTML", Code2, () => setMode("html"))}
        </div>
      </div>
      {note && mode === "html" && (
        <p role="note" className="mb-3 flex items-start gap-2 rounded-lg border border-[#b2ddff] bg-[#eff8ff] p-3 text-sm text-[#1849a9]">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Opened in HTML mode because this content has {note.join(", ")}, which the visual editor would remove. The
            HTML is saved exactly as written here.
          </span>
        </p>
      )}
      {mode === "visual" ? (
        <RichEditor key={visualKey} label={label} value={value} onChange={onChange} />
      ) : (
        <CodeEditor label={`${label} (HTML source)`} value={value} onChange={onChange} rows={28} />
      )}
      <p className="mt-1 text-xs text-ink-muted">
        {wordCount(value).toLocaleString()} words. Use headings in order (Heading 2 for sections, Heading 3 inside them) —
        the post title is the page&apos;s main heading.
      </p>
    </div>
  );
}
