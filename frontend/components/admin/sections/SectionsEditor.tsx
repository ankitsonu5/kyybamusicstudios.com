"use client";

import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Plus,
  Trash2,
} from "lucide-react";
import {
  newSection,
  newSectionId,
  SECTION_META,
  SECTION_TYPES,
  sectionSummary,
} from "@/lib/admin/sections";
import type { Section, SectionType } from "@/lib/admin/types";
import { Button, Modal, useConfirm } from "../ui";
import { SectionForm, SectionSettings } from "./SectionForms";

/**
 * The page's sections as collapsible cards (same experience as the Sudha admin's
 * block editor): open one to edit it; move, hide, duplicate, delete; insert new
 * sections at the end or between two sections.
 */
export function SectionsEditor({
  sections,
  onChange,
  openId,
  setOpenId,
  errors,
  onStructureChange,
}: {
  sections: Section[];
  /** Receives an updater so consecutive patches never overwrite each other. */
  onChange: (update: (prev: Section[]) => Section[]) => void;
  openId: string | null;
  setOpenId: (id: string | null) => void;
  errors: Record<string, string>;
  /** Called when sections are added, removed or reordered (API error keys are by position). */
  onStructureChange?: () => void;
}) {
  const [adding, setAdding] = useState<number | null>(null);
  const confirm = useConfirm();

  // Bring the opened section into view (also when opened from the preview or after a save error).
  useEffect(() => {
    if (openId)
      document
        .getElementById(`section-${openId}`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [openId]);

  const patchAt = (id: string, patch: Record<string, unknown>) =>
    onChange((prev) =>
      prev.map((s) => (s.id === id ? ({ ...s, ...patch } as Section) : s)),
    );
  const structural = (update: (prev: Section[]) => Section[]) => {
    onChange(update);
    onStructureChange?.();
  };
  const move = (i: number, d: number) =>
    structural((prev) => {
      const j = i + d;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const insert = (at: number, type: SectionType) => {
    const s = newSection(type);
    structural((prev) => [...prev.slice(0, at), s, ...prev.slice(at)]);
    setOpenId(s.id);
    setAdding(null);
  };

  return (
    <div>
      {sections.length === 0 && (
        <div className="rounded-xl border border-dashed border-line bg-surface p-8 text-center">
          <p className="font-semibold">This page has no sections yet</p>
          <p className="mt-1 text-sm text-ink-muted">
            Add a hero banner, text, cards, a gallery… and arrange them in any
            order.
          </p>
        </div>
      )}
      <ol className="space-y-3">
        {sections.map((s, i) => {
          const meta = SECTION_META[s.type] ?? SECTION_META.html;
          const Icon = meta.icon;
          const open = openId === s.id;
          const prefix = `sections.${i}.`;
          const errCount = Object.keys(errors).filter((k) =>
            k.startsWith(prefix),
          ).length;
          const summary = sectionSummary(s);
          return (
            <li
              key={s.id}
              id={`section-${s.id}`}
              className={`scroll-mt-4 rounded-xl border bg-white ${errCount ? "border-[#fda29b]" : open ? "border-ink-muted" : s.hidden ? "border-dashed border-line" : "border-line"}`}
            >
              <div className="flex flex-wrap items-center gap-2 p-2 pl-3">
                <button
                  type="button"
                  className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left ${s.hidden ? "opacity-60" : ""}`}
                  aria-expanded={open}
                  aria-controls={`section-body-${s.id}`}
                  onClick={() => setOpenId(open ? null : s.id)}
                >
                  <ChevronDown
                    className={`size-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
                    aria-hidden
                  />
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-ink-muted">
                      {i + 1}. {meta.label}
                    </span>
                    <span className="block truncate font-semibold">
                      {summary || (
                        <span className="font-normal text-ink-muted italic">
                          No heading
                        </span>
                      )}
                    </span>
                  </span>
                </button>
                {s.hidden && (
                  <span className="rounded-full border border-[#fedf89] bg-[#fffaeb] px-2 py-0.5 text-xs font-semibold text-[#b54708]">
                    Hidden
                  </span>
                )}
                {errCount > 0 && (
                  <span className="rounded-full border border-[#fecdca] bg-[#fef3f2] px-2 py-0.5 text-xs font-semibold text-[#b42318]">
                    {errCount} {errCount === 1 ? "problem" : "problems"}
                  </span>
                )}
                <span className="flex gap-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={
                      s.hidden
                        ? `Show section ${i + 1} on the website`
                        : `Hide section ${i + 1} from the website`
                    }
                    title={
                      s.hidden
                        ? "Show on the website"
                        : "Hide from the website (kept here)"
                    }
                    onClick={() => patchAt(s.id, { hidden: !s.hidden })}
                  >
                    {s.hidden ? (
                      <EyeOff className="size-4" aria-hidden />
                    ) : (
                      <Eye className="size-4" aria-hidden />
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Move section ${i + 1} up`}
                    title="Move up"
                    onClick={() => move(i, -1)}
                    disabled={i === 0}
                  >
                    <ArrowUp className="size-4" aria-hidden />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Move section ${i + 1} down`}
                    title="Move down"
                    onClick={() => move(i, 1)}
                    disabled={i === sections.length - 1}
                  >
                    <ArrowDown className="size-4" aria-hidden />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Duplicate section ${i + 1}`}
                    title="Duplicate"
                    onClick={() => {
                      const copy = {
                        ...structuredClone(s),
                        id: newSectionId(),
                      } as Section;
                      structural((prev) => {
                        const at = prev.findIndex((x) => x.id === s.id);
                        return [
                          ...prev.slice(0, at + 1),
                          copy,
                          ...prev.slice(at + 1),
                        ];
                      });
                      setOpenId(copy.id);
                    }}
                  >
                    <Copy className="size-4" aria-hidden />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete section ${i + 1}`}
                    title="Delete"
                    onClick={async () => {
                      if (
                        await confirm({
                          title: "Delete this section?",
                          message: `“${summary || meta.label}” will be removed from the page when you save. Tip: use Hide instead to keep it for later.`,
                          danger: true,
                          confirmLabel: "Delete section",
                        })
                      )
                        structural((prev) => prev.filter((x) => x.id !== s.id));
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </span>
              </div>
              {open && (
                <div
                  id={`section-body-${s.id}`}
                  className="border-t border-line p-4"
                >
                  <p className="mb-4 text-sm text-ink-muted">
                    {meta.description}
                  </p>
                  <SectionForm
                    section={s}
                    set={(p) => patchAt(s.id, p)}
                    err={(f) => errors[prefix + f]}
                  />
                  <SectionSettings
                    section={s}
                    set={(p) => patchAt(s.id, p)}
                    err={(f) => errors[prefix + f]}
                  />
                </div>
              )}
              {i < sections.length - 1 && (
                <div className="flex justify-center border-t border-dashed border-line py-0.5">
                  <button
                    type="button"
                    className="min-h-7 rounded px-2 text-xs font-semibold text-ink-muted hover:text-brand-700"
                    onClick={() => setAdding(i + 1)}
                  >
                    + Insert section here
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <Button
        className="mt-4"
        variant="primary"
        onClick={() => setAdding(sections.length)}
      >
        <Plus className="size-4" aria-hidden /> Add section
      </Button>
      <Modal
        title={
          adding !== null && adding < sections.length
            ? `Insert a section at position ${adding + 1}`
            : "Add a section"
        }
        open={adding !== null}
        onClose={() => setAdding(null)}
        wide
      >
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {SECTION_TYPES.map((t) => {
            const Icon = SECTION_META[t].icon;
            return (
              <li key={t}>
                <button
                  type="button"
                  className="flex h-full w-full items-start gap-3 rounded-lg border border-line p-3 text-left hover:border-brand-600 hover:bg-brand-50"
                  onClick={() => insert(adding ?? sections.length, t)}
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-2">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span>
                    <span className="block font-semibold">
                      {SECTION_META[t].label}
                    </span>
                    <span className="block text-sm text-ink-muted">
                      {SECTION_META[t].description}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Modal>
    </div>
  );
}
