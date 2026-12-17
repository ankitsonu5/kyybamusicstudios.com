// Page sections (docs/PAGE_SECTIONS.md): validation and rendering to the
// theme's own markup, so a section built in the admin looks like the rest of
// the site. Every plain-text field is HTML-escaped here.
import { z } from "zod";
import { uploadUrl } from "../media.ts";
import type { Shell } from "./split.ts";

type Row = Record<string, any>;

// ── schema ──────────────────────────────────────────────────────────────────
const str = (max: number) =>
  z
    .string()
    .max(max, `Keep this under ${max} characters.`)
    .default("")
    .transform((v) => v.trim());

const SAFE_HREF = /^(\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i;
const href = z
  .string()
  .max(2048)
  .default("")
  .transform((v) => v.trim())
  .refine(
    (v) => v === "" || SAFE_HREF.test(v),
    "Use a site path (/...), #anchor, https://, mailto: or tel:",
  );
const imageId = z
  .number()
  .int()
  .positive()
  .nullish()
  .transform((v) => v ?? null);
const button = z
  .object({
    label: str(60),
    href,
    style: z.enum(["primary", "ghost"]).default("primary"),
  })
  .refine((b) => !b.label || b.href, {
    message: "Add a link for this button.",
    path: ["href"],
  });
const buttons = z.array(button).max(2).default([]);
const richHtml = z.string().max(200_000).default("");

const common = {
  id: z.string().min(1).max(40),
  hidden: z.boolean().default(false),
  background: z.enum(["default", "surface", "ink"]).default("default"),
  anchor: z
    .string()
    .default("")
    .transform((v) => v.trim().toLowerCase())
    .refine((v) => /^[a-z0-9-]{0,40}$/.test(v), "Use a-z, 0-9 and - only."),
};
const head = { eyebrow: str(80), heading: str(200) };
const required = (max: number) =>
  z
    .string()
    .max(max)
    .transform((v) => v.trim())
    .refine((v) => v.length > 0, "This is required.");

export const sectionSchema = z.discriminatedUnion("type", [
  z.object({
    ...common,
    type: z.literal("html"),
    label: str(120),
    html: z.string().max(500_000, "This block is too large."),
  }),
  z.object({
    ...common,
    type: z.literal("hero"),
    eyebrow: str(80),
    heading: required(200),
    text: str(600),
    imageId,
    buttons,
    align: z.enum(["left", "center"]).default("left"),
  }),
  z.object({
    ...common,
    type: z.literal("text"),
    ...head,
    body: richHtml,
    align: z.enum(["left", "center"]).default("left"),
  }),
  z.object({
    ...common,
    type: z.literal("imageText"),
    ...head,
    body: richHtml,
    imageId,
    imageAlt: str(300),
    imagePosition: z.enum(["left", "right"]).default("right"),
    buttons,
  }),
  z.object({
    ...common,
    type: z.literal("cards"),
    ...head,
    intro: str(600),
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(3),
    items: z
      .array(
        z.object({
          title: required(120),
          text: str(600),
          imageId,
          href,
          linkLabel: str(60),
        }),
      )
      .max(24)
      .default([]),
  }),
  z.object({
    ...common,
    type: z.literal("stats"),
    items: z
      .array(z.object({ value: required(20), label: str(60), sub: str(160) }))
      .max(8)
      .default([]),
  }),
  z.object({
    ...common,
    type: z.literal("steps"),
    ...head,
    items: z
      .array(z.object({ title: required(120), text: str(600) }))
      .max(12)
      .default([]),
  }),
  z.object({
    ...common,
    type: z.literal("gallery"),
    ...head,
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(3),
    images: z
      .array(
        z.object({
          imageId: z.number().int().positive({ message: "Choose an image." }),
          alt: str(300),
        }),
      )
      .max(48)
      .default([]),
  }),
  z.object({
    ...common,
    type: z.literal("video"),
    ...head,
    url: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .refine((v) => embedUrl(v) !== null, "Paste a YouTube or Vimeo link."),
    caption: str(300),
  }),
  z.object({
    ...common,
    type: z.literal("faq"),
    ...head,
    items: z
      .array(z.object({ q: required(300), a: required(3000) }))
      .max(40)
      .default([]),
  }),
  z.object({
    ...common,
    type: z.literal("cta"),
    heading: required(200),
    text: str(600),
    buttons,
  }),
]);
export type Section = z.infer<typeof sectionSchema>;

export const sectionsSchema = z
  .array(sectionSchema)
  .max(80, "A page can have at most 80 sections.")
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((s, i) => {
      if (seen.has(s.id))
        ctx.addIssue({
          code: "custom",
          path: [i, "id"],
          message: "Duplicate section id.",
        });
      seen.add(s.id);
    });
  });

/** Every media id the sections reference. */
export function sectionImageIds(sections: Section[]): number[] {
  const ids: number[] = [];
  for (const s of sections) {
    if ("imageId" in s && s.imageId) ids.push(s.imageId);
    if (s.type === "cards")
      for (const it of s.items) if (it.imageId) ids.push(it.imageId);
    if (s.type === "gallery") for (const im of s.images) ids.push(im.imageId);
  }
  return [...new Set(ids)];
}

// ── rendering ───────────────────────────────────────────────────────────────
export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
const nl2br = (s: string) => esc(s).replace(/\r?\n/g, "<br>");

/** Rich-text body from the admin editor: drop scripts and inline handlers. */
function richBody(html: string): string {
  return html
    .replace(
      /<\s*(script|iframe|object|embed|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
      "",
    )
    .replace(/<\s*(script|iframe|object|embed|style)\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
}

export function embedUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1);
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id =
      u.searchParams.get("v") ??
      u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1] ??
      null;
  }
  if (id !== null)
    return /^[A-Za-z0-9_-]{6,20}$/.test(id)
      ? `https://www.youtube-nocookie.com/embed/${id}`
      : null;
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const v = u.pathname.match(/(\d{5,12})/)?.[1];
    return v ? `https://player.vimeo.com/video/${v}` : null;
  }
  return null;
}

const ARROW =
  '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>';
const FAQ_ICON =
  '<span class="faq-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5v14"></path></svg><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12h14"></path></svg></span>';

type MediaMap = Map<number, Row>;

function img(
  media: MediaMap,
  id: number | null,
  alt: string,
  attrs = "",
  size: "large" | "card" = "large",
): string {
  const m = id ? media.get(id) : undefined;
  if (!m) return "";
  const s = (m.sizes ?? {})[size] as
    { filename?: string; width?: number; height?: number } | undefined;
  const file = s?.filename ?? m.filename;
  const w = s?.filename ? s.width : m.width;
  const h = s?.filename ? s.height : m.height;
  return `<img src="${esc(uploadUrl(file))}" alt="${esc(alt || m.alt || "")}"${w ? ` width="${w}"` : ""}${h ? ` height="${h}"` : ""} loading="lazy" decoding="async"${attrs}>`;
}

function btns(
  list: { label: string; href: string; style: string }[],
  dark: boolean,
  lg = true,
): string {
  const items = list.filter((b) => b.label && b.href);
  if (!items.length) return "";
  return items
    .map((b) => {
      const cls =
        b.style === "ghost"
          ? dark
            ? "btn-on-dark"
            : "btn-ghost"
          : "btn-primary";
      return `<a href="${esc(b.href)}" class="btn ${cls}${lg ? " btn-lg" : ""}">${esc(b.label)}${ARROW}</a>`;
    })
    .join("");
}

function sectionHead(
  s: { eyebrow: string; heading: string },
  sub = "",
  center = false,
): string {
  if (!s.eyebrow && !s.heading && !sub) return "";
  return `<div class="section-head"${center ? ' style="justify-content:center;text-align:center;"' : ""}><div class="sh-main"${center ? ' style="margin:0 auto;"' : ""}>${
    s.eyebrow ? `<div class="eyebrow">${esc(s.eyebrow)}</div>` : ""
  }${s.heading ? `<h2 class="display-md balance">${esc(s.heading)}</h2>` : ""}${
    sub
      ? `<p class="text-body pretty sh-sub"${center ? ' style="margin-left:auto;margin-right:auto;"' : ""}>${nl2br(sub)}</p>`
      : ""
  }</div></div>`;
}

const delay = (i: number) => (i % 4 ? ` data-delay="${i % 4}"` : "");
const GRID: Record<number, string> = {
  2: 'class="rg-split" style="display:grid; grid-template-columns:repeat(2, 1fr); gap:24px;"',
  3: 'class="rg-3" style="display:grid; grid-template-columns:repeat(3, 1fr); gap:24px;"',
  4: 'class="rg-4" style="display:grid; grid-template-columns:repeat(4, 1fr); gap:24px;"',
};

function wrapSection(s: Section, inner: string, extraClass = ""): string {
  const bg = s.background === "default" ? "" : ` ${s.background}`;
  const id = s.anchor ? ` id="${esc(s.anchor)}"` : "";
  return `<section class="section${bg}${extraClass} ks-section ks-${s.type}"${id} data-section="${esc(s.id)}">\n\t<div class="wrap">${inner}</div>\n</section>\n`;
}

export function renderSection(s: Section, media: MediaMap): string {
  if (s.hidden) return "";
  const dark = s.background === "ink";
  switch (s.type) {
    case "html":
      return s.html;
    case "hero": {
      const photo = img(
        media,
        s.imageId,
        "",
        ' style="width:100%; height:100%; object-fit:cover; opacity:0.55;" fetchpriority="high"',
      ).replace(' loading="lazy"', ' loading="eager"');
      const onImage = !!photo;
      const center = s.align === "center";
      const id = s.anchor ? ` id="${esc(s.anchor)}"` : "";
      const bg = onImage
        ? ' style="position:relative; background:#050505; color:#FAFAFA; overflow:hidden;"'
        : s.background === "ink"
          ? ' style="position:relative; background:#0a0a0a; color:#FAFAFA;"'
          : s.background === "surface"
            ? ' style="position:relative; background:var(--surface); border-bottom:1px solid var(--hair);"'
            : ' style="position:relative; background:var(--bg); border-bottom:1px solid var(--hair);"';
      const light = onImage || s.background === "ink";
      return `<section class="ks-section ks-hero"${id} data-section="${esc(s.id)}"${bg}>${
        onImage
          ? `\n\t<div style="position:absolute; inset:0;">${photo}</div>\n\t<div style="position:absolute; inset:0; background:linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.2) 45%, rgba(5,5,5,0.85) 100%);"></div>`
          : ""
      }
\t<div class="wrap" style="position:relative; padding:${onImage ? "160px 40px 120px" : "120px 40px 88px"};${center ? " text-align:center;" : ""}">${
        s.eyebrow
          ? `<div class="reveal"${center ? ' style="display:inline-block;"' : ""}><div class="eyebrow"${onImage ? ' style="color:var(--accent);"' : ""}>${esc(s.eyebrow)}</div></div>`
          : ""
      }<h1 class="display-xl reveal balance" data-delay="1" style="margin-top:24px;${light ? " color:#fff;" : ""}${center ? " margin-left:auto; margin-right:auto;" : ""} max-width:1100px;">${esc(s.heading)}</h1>${
        s.text
          ? `<p class="reveal pretty" data-delay="2" style="margin:24px ${center ? "auto" : "0"} 0; max-width:640px; font-size:18px; line-height:1.55; color:${light ? "#D8D8D8" : "var(--body)"};">${nl2br(s.text)}</p>`
          : ""
      }${
        s.buttons.some((b) => b.label && b.href)
          ? `<div class="reveal" data-delay="3" style="margin-top:36px; display:flex; gap:14px; flex-wrap:wrap;${center ? " justify-content:center;" : ""}">${btns(s.buttons, light)}</div>`
          : ""
      }</div>\n</section>\n`;
    }
    case "text": {
      const center = s.align === "center";
      return wrapSection(
        s,
        `<div class="wrap-inner" style="max-width:820px;${center ? " margin:0 auto; text-align:center;" : ""}">${sectionHead(s, "", center)}${
          s.body
            ? `<div class="ks-rich text-body pretty reveal">${richBody(s.body)}</div>`
            : ""
        }</div>`,
      );
    }
    case "imageText": {
      const photo = img(media, s.imageId, s.imageAlt);
      const textCol = `<div class="reveal">${s.eyebrow ? `<div class="eyebrow">${esc(s.eyebrow)}</div>` : ""}${
        s.heading
          ? `<h2 class="display-md balance" style="margin-top:14px;">${esc(s.heading)}</h2>`
          : ""
      }${s.body ? `<div class="ks-rich text-body pretty" style="margin-top:20px;">${richBody(s.body)}</div>` : ""}${
        s.buttons.some((b) => b.label && b.href)
          ? `<div style="margin-top:28px; display:flex; gap:12px; flex-wrap:wrap;">${btns(s.buttons, dark, false)}</div>`
          : ""
      }</div>`;
      const imgCol = photo
        ? `<div class="photo zoomable reveal" data-delay="1" style="aspect-ratio:4 / 3; border-radius:var(--radius, 0);">${photo}</div>`
        : "";
      const cols =
        s.imagePosition === "left" ? imgCol + textCol : textCol + imgCol;
      return wrapSection(
        s,
        `<div class="rg-split" style="display:grid; grid-template-columns:${photo ? "1fr 1fr" : "1fr"}; gap:64px; align-items:center;">${cols}</div>`,
      );
    }
    case "cards": {
      const cards = s.items
        .map((it, i) => {
          const photo = img(media, it.imageId, it.title, "", "card");
          const tag = it.href && !it.linkLabel ? "a" : "div";
          const hrefAttr = tag === "a" ? ` href="${esc(it.href)}"` : "";
          return `<${tag}${hrefAttr} class="card${tag === "a" ? " hover" : ""} reveal"${delay(i)} style="display:flex; flex-direction:column;">${
            photo
              ? `<div class="photo zoomable" style="aspect-ratio:16 / 10;">${photo}</div>`
              : ""
          }<div class="card-pad" style="display:flex; flex-direction:column; gap:12px; flex:1;"><div style="font-family:var(--font-display); font-size:26px;">${esc(it.title)}</div>${
            it.text
              ? `<p class="text-body pretty" style="margin:0; font-size:15px; line-height:1.55;">${nl2br(it.text)}</p>`
              : ""
          }${
            it.href && it.linkLabel
              ? `<a href="${esc(it.href)}" class="btn btn-ghost" style="margin-top:auto; align-self:flex-start;">${esc(it.linkLabel)}${ARROW}</a>`
              : ""
          }</div></${tag}>`;
        })
        .join("");
      return wrapSection(
        s,
        `${sectionHead(s, s.intro)}<div ${GRID[s.columns]}>${cards}</div>`,
      );
    }
    case "stats": {
      const items = s.items
        .map(
          (it, i) =>
            `<div class="reveal"${delay(i)}><div class="stat"><div class="stat-value">${esc(it.value)}</div>${
              it.label ? `<div class="stat-label">${esc(it.label)}</div>` : ""
            }${it.sub ? `<div class="stat-sub">${esc(it.sub)}</div>` : ""}</div></div>`,
        )
        .join("");
      const cols = Math.min(Math.max(s.items.length, 1), 4);
      return wrapSection(
        s,
        `<div class="${cols >= 3 ? "rg-4" : "rg-split"}" style="display:grid; grid-template-columns:repeat(${cols}, 1fr); gap:32px; align-items:flex-end;">${items}</div>`,
      );
    }
    case "steps": {
      const items = s.items
        .map(
          (it, i) =>
            `<div class="reveal"${delay(i)} style="padding:28px 0; border-top:1px solid ${dark ? "#1F1F1F" : "var(--hair)"};"><div class="mono" style="font-size:11px; font-weight:800; letter-spacing:1.8px; color:var(--accent);">${String(i + 1).padStart(2, "0")}</div><div style="font-family:var(--font-display); font-size:28px; margin-top:10px;${dark ? " color:#fff;" : ""}">${esc(it.title)}</div>${
              it.text
                ? `<p style="margin:10px 0 0; font-size:15px; line-height:1.55; color:${dark ? "#BBB" : "var(--body)"};">${nl2br(it.text)}</p>`
                : ""
            }</div>`,
        )
        .join("");
      const cols =
        s.items.length === 2
          ? 2
          : s.items.length >= 4 && s.items.length % 4 === 0
            ? 4
            : 3;
      return wrapSection(
        s,
        `${sectionHead(s)}<div ${GRID[cols]}>${items}</div>`,
      );
    }
    case "gallery": {
      const items = s.images
        .map(
          (im, i) =>
            `<div class="photo zoomable reveal"${delay(i)} style="aspect-ratio:4 / 3;">${img(media, im.imageId, im.alt, "", "card")}</div>`,
        )
        .join("");
      return wrapSection(
        s,
        `${sectionHead(s)}<div ${GRID[s.columns]}>${items}</div>`,
      );
    }
    case "video": {
      const src = embedUrl(s.url);
      if (!src) return "";
      return wrapSection(
        s,
        `${sectionHead(s)}<div class="reveal" style="position:relative; aspect-ratio:16 / 9; background:#000; overflow:hidden;"><iframe src="${esc(src)}" title="${esc(s.heading || s.caption || "Video")}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen style="position:absolute; inset:0; width:100%; height:100%; border:0;"></iframe></div>${
          s.caption
            ? `<p class="text-body" style="margin-top:14px; font-size:14px;${dark ? " color:#BBB;" : ""}">${esc(s.caption)}</p>`
            : ""
        }`,
      );
    }
    case "faq": {
      const items = s.items
        .map(
          (it, i) =>
            `<div class="faq-item${i === 0 ? " open" : ""}"><button class="faq-q" type="button" aria-expanded="${i === 0}"><span>${esc(it.q)}</span>${FAQ_ICON}</button><div class="faq-a"><p class="text-body pretty">${nl2br(it.a)}</p></div></div>`,
        )
        .join("");
      return wrapSection(
        s,
        `<div class="rg-faq" style="display:grid; grid-template-columns:0.7fr 1fr; gap:64px;"><div>${
          s.eyebrow ? `<div class="eyebrow">${esc(s.eyebrow)}</div>` : ""
        }${s.heading ? `<h2 class="display-md" style="margin-top:18px;">${esc(s.heading)}</h2>` : ""}</div><div class="faq" data-faq="">${items}</div></div>`,
      );
    }
    case "cta":
      return wrapSection(
        s,
        `<div style="text-align:center;"><h2 class="display-lg balance" style="max-width:900px; margin:0 auto;">${esc(s.heading)}</h2>${
          s.text
            ? `<p class="text-body" style="margin:20px auto 0; max-width:520px; font-size:17px;${dark ? " color:#BBB;" : ""}">${nl2br(s.text)}</p>`
            : ""
        }${
          s.buttons.some((b) => b.label && b.href)
            ? `<div style="margin-top:28px; display:flex; gap:12px; justify-content:center; flex-wrap:wrap;">${btns(s.buttons, dark)}</div>`
            : ""
        }</div>`,
      );
  }
}

/** Small helpers the theme has no class for; added once per page that uses built sections. */
const SECTION_CSS = `<style data-ks>.ks-rich>*:first-child{margin-top:0}.ks-rich p,.ks-rich ul,.ks-rich ol{margin:0 0 1em;font-size:17px;line-height:1.65}.ks-rich ul,.ks-rich ol{padding-left:1.3em}.ks-rich h2,.ks-rich h3{font-family:var(--font-display);margin:1.4em 0 .5em}.ks-rich a{color:var(--accent);text-decoration:underline}.ks-rich img{max-width:100%;height:auto}.section.ink .ks-rich{color:#D8D8D8}</style>\n`;

export function renderSections(
  sections: Section[],
  shell: Shell | null,
  media: MediaMap,
): string {
  const body = sections.map((s) => renderSection(s, media)).join("");
  const built = sections.some((s) => s.type !== "html" && !s.hidden);
  return (
    (shell?.before ?? "") +
    (built ? SECTION_CSS : "") +
    body +
    (shell?.after ?? "")
  );
}
