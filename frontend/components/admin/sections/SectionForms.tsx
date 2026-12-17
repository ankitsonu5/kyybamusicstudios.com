"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { ImageIcon, X } from "lucide-react";
import { LIMITS } from "@/lib/admin/sections";
import type { ImageId, Media, Section, SectionButton } from "@/lib/admin/types";
import { Repeater } from "../fields";
import { MediaPicker } from "../MediaPicker";
import { RichEditor } from "../RichEditor";
import { Button, Select, TextArea, TextInput } from "../ui";
import { HtmlSectionEditor } from "./HtmlSectionEditor";

/** Images known to the editor (page `media` map + images picked since), and the page's preview styles. */
export type SectionsEnv = {
  media: Record<string, Media>;
  addMedia: (m: Media) => void;
  styles: string[];
  bodyClass: string;
};
export const SectionsEnvCtx = createContext<SectionsEnv>({
  media: {},
  addMedia: () => undefined,
  styles: [],
  bodyClass: "",
});

/** Image chosen by media id, with thumbnail. `onPicked` gets the full media (e.g. to copy its alt text). */
export function ImageIdField({
  label,
  value,
  onChange,
  hint,
  error,
  onPicked,
}: {
  label: string;
  value: ImageId;
  onChange: (id: ImageId) => void;
  hint?: string;
  error?: string;
  onPicked?: (m: Media) => void;
}) {
  const { media, addMedia } = useContext(SectionsEnvCtx);
  const [open, setOpen] = useState(false);
  const m = value != null ? media[String(value)] : undefined;
  return (
    <div>
      <p className="mb-1 text-sm font-semibold">{label}</p>
      <div className="flex items-start gap-3">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface">
          {m ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={m.thumbnailUrl ?? m.sizes?.thumbnail?.url ?? m.url}
              alt=""
              className="size-full object-cover"
            />
          ) : (
            <ImageIcon className="size-6 text-ink-muted" aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setOpen(true)}>
              {value != null ? "Change image" : "Choose image"}
            </Button>
            {value != null && (
              <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
                <X className="size-4" aria-hidden /> Remove
              </Button>
            )}
          </div>
          {value != null && (
            <p className="truncate text-xs text-ink-muted">
              {m ? m.filename : `Image #${value}`}
            </p>
          )}
          {hint && <p className="text-xs text-ink-muted">{hint}</p>}
          {error && (
            <p className="text-sm font-medium text-[#b42318]" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <MediaPicker
        open={open}
        onClose={() => setOpen(false)}
        onSelect={(picked) => {
          addMedia(picked);
          onChange(picked.id);
          onPicked?.(picked);
          setOpen(false);
        }}
      />
    </div>
  );
}

type Err = (path: string) => string | undefined;

function ButtonsField({
  value,
  onChange,
  err,
}: {
  value: SectionButton[];
  onChange: (v: SectionButton[]) => void;
  err: Err;
}) {
  return (
    <Repeater<SectionButton>
      label="Buttons"
      value={value}
      onChange={onChange}
      max={LIMITS.buttons}
      addLabel="Add button"
      blank={() => ({
        label: "",
        href: "",
        style: value.length ? "ghost" : "primary",
      })}
      itemLabel={(b, i) => b.label || `Button ${i + 1}`}
      render={(b, set, i) => (
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_10rem]">
          <TextInput
            label="Button text"
            value={b.label}
            onChange={(v) => set({ label: v })}
            error={err(`buttons.${i}.label`)}
            maxLength={60}
          />
          <TextInput
            label="Link"
            value={b.href}
            onChange={(v) => set({ href: v.trim() })}
            error={err(`buttons.${i}.href`)}
            mono
            placeholder="/booking/"
            hint="/page, #anchor, https://…, mailto: or tel:"
          />
          <Select
            label="Style"
            value={b.style}
            onChange={(v) => set({ style: v as SectionButton["style"] })}
            options={[
              { value: "primary", label: "Filled" },
              { value: "ghost", label: "Outline" },
            ]}
          />
        </div>
      )}
    />
  );
}

const ALIGN = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centered" },
];
const COLUMNS = [
  { value: "2", label: "2 per row" },
  { value: "3", label: "3 per row" },
  { value: "4", label: "4 per row" },
];

function Heading({
  s,
  set,
  err,
  required,
}: {
  s: { eyebrow?: string; heading: string };
  set: (p: Record<string, unknown>) => void;
  err: Err;
  required?: boolean;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      {"eyebrow" in s ? (
        <TextInput
          label="Small text above heading"
          value={s.eyebrow ?? ""}
          onChange={(v) => set({ eyebrow: v })}
          error={err("eyebrow")}
          hint="Optional, e.g. “Our studios”."
        />
      ) : (
        <span />
      )}
      <TextInput
        label="Heading"
        value={s.heading}
        onChange={(v) => set({ heading: v })}
        error={err("heading")}
        required={required}
      />
    </div>
  );
}

/** The form of one section. `set` merges a patch into the section. */
export function SectionForm({
  section: s,
  set,
  err,
}: {
  section: Section;
  set: (patch: Record<string, unknown>) => void;
  err: Err;
}): ReactNode {
  switch (s.type) {
    case "html":
      return (
        <div className="space-y-4">
          <TextInput
            label="Block name (admin only)"
            value={s.label}
            onChange={(v) => set({ label: v })}
            error={err("label")}
            maxLength={LIMITS.label}
            hint="Helps you find this block in the list; not shown on the website."
          />
          <HtmlSectionEditor
            value={s.html}
            onChange={(v) => set({ html: v })}
            error={err("html")}
            label={s.label || "Custom block"}
          />
        </div>
      );
    case "hero":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} required />
          <TextArea
            label="Text under the heading"
            value={s.text}
            onChange={(v) => set({ text: v })}
            error={err("text")}
            rows={3}
          />
          <ImageIdField
            label="Background photo (optional)"
            value={s.imageId}
            onChange={(id) => set({ imageId: id })}
            error={err("imageId")}
            hint="With a photo the banner is dark with the photo behind the text. Avoid photos with text in them."
          />
          <ButtonsField
            value={s.buttons}
            onChange={(v) => set({ buttons: v })}
            err={err}
          />
          <Select
            label="Text alignment"
            value={s.align}
            onChange={(v) => set({ align: v })}
            options={ALIGN}
          />
        </div>
      );
    case "text":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <RichEditor
            label="Text"
            value={s.body}
            onChange={(v) => set({ body: v })}
            minHeight={220}
          />
          {err("body") && (
            <p className="text-sm font-medium text-[#b42318]">{err("body")}</p>
          )}
          <Select
            label="Alignment"
            value={s.align}
            onChange={(v) => set({ align: v })}
            options={ALIGN}
          />
        </div>
      );
    case "imageText":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <RichEditor
            label="Text"
            value={s.body}
            onChange={(v) => set({ body: v })}
            minHeight={200}
          />
          {err("body") && (
            <p className="text-sm font-medium text-[#b42318]">{err("body")}</p>
          )}
          <ImageIdField
            label="Image"
            value={s.imageId}
            onChange={(id) => set({ imageId: id })}
            error={err("imageId")}
            onPicked={(m) =>
              !s.imageAlt && m.alt && set({ imageId: m.id, imageAlt: m.alt })
            }
          />
          <TextInput
            label="Image description (alt text)"
            value={s.imageAlt}
            onChange={(v) => set({ imageAlt: v })}
            error={err("imageAlt")}
            hint="Describe the photo for people who can't see it. Leave empty for a purely decorative image."
          />
          <Select
            label="Image position"
            value={s.imagePosition}
            onChange={(v) => set({ imagePosition: v })}
            options={[
              { value: "right", label: "Right of the text" },
              { value: "left", label: "Left of the text" },
            ]}
          />
          <ButtonsField
            value={s.buttons}
            onChange={(v) => set({ buttons: v })}
            err={err}
          />
        </div>
      );
    case "cards":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <TextArea
            label="Intro text"
            value={s.intro}
            onChange={(v) => set({ intro: v })}
            error={err("intro")}
            rows={2}
          />
          <Select
            label="Cards per row (desktop)"
            value={String(s.columns)}
            onChange={(v) => set({ columns: Number(v) })}
            options={COLUMNS}
          />
          <Repeater
            label="Cards"
            value={s.items}
            onChange={(v) => set({ items: v })}
            max={LIMITS.cards}
            addLabel="Add card"
            blank={() => ({
              title: "",
              text: "",
              imageId: null,
              href: "",
              linkLabel: "",
            })}
            itemLabel={(c, i) => c.title || `Card ${i + 1}`}
            render={(c, setItem, i) => (
              <>
                <TextInput
                  label="Title"
                  value={c.title}
                  onChange={(v) => setItem({ title: v })}
                  error={err(`items.${i}.title`)}
                />
                <TextArea
                  label="Text"
                  value={c.text}
                  onChange={(v) => setItem({ text: v })}
                  error={err(`items.${i}.text`)}
                  rows={3}
                />
                <ImageIdField
                  label="Image (optional)"
                  value={c.imageId}
                  onChange={(id) => setItem({ imageId: id })}
                  error={err(`items.${i}.imageId`)}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    label="Link (optional)"
                    value={c.href}
                    onChange={(v) => setItem({ href: v.trim() })}
                    error={err(`items.${i}.href`)}
                    mono
                    placeholder="/studios/"
                  />
                  <TextInput
                    label="Link text"
                    value={c.linkLabel}
                    onChange={(v) => setItem({ linkLabel: v })}
                    error={err(`items.${i}.linkLabel`)}
                    placeholder="Learn more"
                  />
                </div>
              </>
            )}
          />
        </div>
      );
    case "stats":
      return (
        <Repeater
          label="Numbers"
          value={s.items}
          onChange={(v) => set({ items: v })}
          max={LIMITS.stats}
          addLabel="Add number"
          blank={() => ({ value: "", label: "", sub: "" })}
          itemLabel={(it, i) =>
            [it.value, it.label].filter(Boolean).join(" ") || `Number ${i + 1}`
          }
          render={(it, setItem, i) => (
            <div className="grid gap-3 sm:grid-cols-3">
              <TextInput
                label="Number"
                value={it.value}
                onChange={(v) => setItem({ value: v })}
                error={err(`items.${i}.value`)}
                placeholder="10+"
              />
              <TextInput
                label="Label"
                value={it.label}
                onChange={(v) => setItem({ label: v })}
                error={err(`items.${i}.label`)}
                placeholder="Years in Atlanta"
              />
              <TextInput
                label="Small print (optional)"
                value={it.sub}
                onChange={(v) => setItem({ sub: v })}
                error={err(`items.${i}.sub`)}
              />
            </div>
          )}
        />
      );
    case "steps":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <Repeater
            label="Steps"
            value={s.items}
            onChange={(v) => set({ items: v })}
            max={LIMITS.steps}
            addLabel="Add step"
            blank={() => ({ title: "", text: "" })}
            itemLabel={(it, i) =>
              `${String(i + 1).padStart(2, "0")} ${it.title}`
            }
            render={(it, setItem, i) => (
              <>
                <TextInput
                  label="Title"
                  value={it.title}
                  onChange={(v) => setItem({ title: v })}
                  error={err(`items.${i}.title`)}
                />
                <TextArea
                  label="Text"
                  value={it.text}
                  onChange={(v) => setItem({ text: v })}
                  error={err(`items.${i}.text`)}
                  rows={2}
                />
              </>
            )}
          />
        </div>
      );
    case "gallery":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <Select
            label="Photos per row (desktop)"
            value={String(s.columns)}
            onChange={(v) => set({ columns: Number(v) })}
            options={COLUMNS}
          />
          <Repeater
            label="Photos"
            value={s.images}
            onChange={(v) => set({ images: v })}
            max={LIMITS.gallery}
            addLabel="Add photo"
            blank={() => ({ imageId: null, alt: "" })}
            itemLabel={(it, i) => it.alt || `Photo ${i + 1}`}
            render={(it, setItem, i) => (
              <>
                <ImageIdField
                  label="Photo"
                  value={it.imageId}
                  onChange={(id) => setItem({ imageId: id })}
                  error={err(`images.${i}.imageId`)}
                  onPicked={(m) =>
                    !it.alt && m.alt && setItem({ imageId: m.id, alt: m.alt })
                  }
                />
                <TextInput
                  label="Description (alt text)"
                  value={it.alt}
                  onChange={(v) => setItem({ alt: v })}
                  error={err(`images.${i}.alt`)}
                />
              </>
            )}
          />
        </div>
      );
    case "video":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <TextInput
            label="Video link"
            value={s.url}
            onChange={(v) => set({ url: v.trim() })}
            error={err("url")}
            mono
            placeholder="https://www.youtube.com/watch?v=…"
            hint="Paste the address of a YouTube or Vimeo video."
          />
          <TextInput
            label="Caption (optional)"
            value={s.caption}
            onChange={(v) => set({ caption: v })}
            error={err("caption")}
          />
        </div>
      );
    case "faq":
      return (
        <div className="space-y-4">
          <Heading s={s} set={set} err={err} />
          <Repeater
            label="Questions"
            value={s.items}
            onChange={(v) => set({ items: v })}
            max={LIMITS.faq}
            addLabel="Add question"
            blank={() => ({ q: "", a: "" })}
            itemLabel={(it, i) => it.q || `Question ${i + 1}`}
            render={(it, setItem, i) => (
              <>
                <TextInput
                  label="Question"
                  value={it.q}
                  onChange={(v) => setItem({ q: v })}
                  error={err(`items.${i}.q`)}
                />
                <TextArea
                  label="Answer"
                  value={it.a}
                  onChange={(v) => setItem({ a: v })}
                  error={err(`items.${i}.a`)}
                  rows={3}
                />
              </>
            )}
          />
        </div>
      );
    case "cta":
      return (
        <div className="space-y-4">
          <TextInput
            label="Heading"
            value={s.heading}
            onChange={(v) => set({ heading: v })}
            error={err("heading")}
            required
          />
          <TextArea
            label="Text"
            value={s.text}
            onChange={(v) => set({ text: v })}
            error={err("text")}
            rows={2}
          />
          <ButtonsField
            value={s.buttons}
            onChange={(v) => set({ buttons: v })}
            err={err}
          />
        </div>
      );
  }
}

/** Background + anchor, shown under every section's form. */
export function SectionSettings({
  section: s,
  set,
  err,
}: {
  section: Section;
  set: (patch: Record<string, unknown>) => void;
  err: Err;
}) {
  return (
    <details
      className="mt-5 rounded-lg border border-line bg-surface p-3"
      open={!!err("anchor") || !!err("background")}
    >
      <summary className="cursor-pointer text-sm font-semibold">
        Section settings
      </summary>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {s.type !== "html" && (
          <Select
            label="Background"
            value={s.background}
            onChange={(v) => set({ background: v })}
            error={err("background")}
            options={[
              { value: "default", label: "Page background" },
              { value: "surface", label: "Light grey" },
              { value: "ink", label: "Black" },
            ]}
          />
        )}
        <TextInput
          label="Anchor name (optional)"
          value={s.anchor}
          onChange={(v) =>
            set({
              anchor: v
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, "-")
                .slice(0, 40),
            })
          }
          error={err("anchor")}
          mono
          placeholder="pricing"
          hint={
            s.anchor
              ? `Link to this section with #${s.anchor}`
              : "Lets buttons link straight to this section, e.g. #pricing."
          }
        />
      </div>
    </details>
  );
}
