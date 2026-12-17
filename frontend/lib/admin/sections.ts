import {
  ChartColumn,
  CircleHelp,
  CirclePlay,
  Code2,
  Images,
  LayoutGrid,
  LayoutPanelLeft,
  ListOrdered,
  Megaphone,
  PanelTop,
  Type,
  type LucideIcon,
} from "lucide-react";
import type { Section, SectionType } from "./types";

/** Section types of the page builder (docs/PAGE_SECTIONS.md), in picker order. */
export const SECTION_TYPES: SectionType[] = [
  "hero",
  "text",
  "imageText",
  "cards",
  "stats",
  "steps",
  "gallery",
  "video",
  "faq",
  "cta",
  "html",
];

export const SECTION_META: Record<
  SectionType,
  { label: string; description: string; icon: LucideIcon }
> = {
  hero: {
    label: "Hero banner",
    description:
      "Big heading at the top of the page, with an optional photo and buttons.",
    icon: PanelTop,
  },
  text: {
    label: "Text",
    description: "A heading and formatted text (paragraphs, lists, links).",
    icon: Type,
  },
  imageText: {
    label: "Image + text",
    description: "A photo next to a heading, text and buttons.",
    icon: LayoutPanelLeft,
  },
  cards: {
    label: "Cards",
    description: "A grid of cards with title, text, optional image and link.",
    icon: LayoutGrid,
  },
  stats: {
    label: "Numbers",
    description: "Up to 8 key figures, e.g. “10+ years”, “500 artists”.",
    icon: ChartColumn,
  },
  steps: {
    label: "Steps",
    description: "A numbered process: 01, 02, 03…",
    icon: ListOrdered,
  },
  gallery: {
    label: "Photo gallery",
    description: "A grid of photos.",
    icon: Images,
  },
  video: {
    label: "Video",
    description: "An embedded YouTube or Vimeo video.",
    icon: CirclePlay,
  },
  faq: {
    label: "Questions & answers",
    description: "Frequently asked questions that open on click.",
    icon: CircleHelp,
  },
  cta: {
    label: "Call to action",
    description:
      "A short invitation with one or two buttons (e.g. “Book a session”).",
    icon: Megaphone,
  },
  html: {
    label: "Custom design block",
    description:
      "A block of the original website design. Edit its text and images visually.",
    icon: Code2,
  },
};

export const LIMITS = {
  buttons: 2,
  cards: 24,
  stats: 8,
  steps: 12,
  gallery: 48,
  faq: 40,
  label: 120,
  html: 500_000,
};

/** Short random id, unique enough within one page. */
export function newSectionId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return (
    "s" +
    Array.from(bytes, (b) => b.toString(36).padStart(2, "0"))
      .join("")
      .slice(0, 9)
  );
}

const common = () => ({
  id: newSectionId(),
  hidden: false,
  background: "default" as const,
  anchor: "",
});

export function newSection(type: SectionType): Section {
  const c = common();
  switch (type) {
    case "html":
      return { ...c, type, label: "Custom block", html: "" };
    case "hero":
      return {
        ...c,
        type,
        eyebrow: "",
        heading: "",
        text: "",
        imageId: null,
        buttons: [],
        align: "left",
      };
    case "text":
      return { ...c, type, eyebrow: "", heading: "", body: "", align: "left" };
    case "imageText":
      return {
        ...c,
        type,
        eyebrow: "",
        heading: "",
        body: "",
        imageId: null,
        imageAlt: "",
        imagePosition: "right",
        buttons: [],
      };
    case "cards":
      return {
        ...c,
        type,
        eyebrow: "",
        heading: "",
        intro: "",
        columns: 3,
        items: [],
      };
    case "stats":
      return { ...c, type, items: [] };
    case "steps":
      return { ...c, type, eyebrow: "", heading: "", items: [] };
    case "gallery":
      return { ...c, type, eyebrow: "", heading: "", columns: 3, images: [] };
    case "video":
      return { ...c, type, eyebrow: "", heading: "", url: "", caption: "" };
    case "faq":
      return { ...c, type, eyebrow: "", heading: "", items: [] };
    case "cta":
      return { ...c, type, heading: "", text: "", buttons: [] };
  }
}

/** Starter content of a new page. */
export function starterSections(title: string): Section[] {
  const hero = newSection("hero");
  const text = newSection("text");
  return [
    { ...hero, heading: title } as Section,
    { ...text, body: "<p>Write the page text here.</p>" } as Section,
  ];
}

/** One-line description of a section for its card header. */
export function sectionSummary(s: Section): string {
  if (s.type === "html") return s.label;
  if (s.type === "stats")
    return s.items
      .map((i) => i.value)
      .filter(Boolean)
      .join(" · ");
  return s.heading;
}

/** Client-side checks mirroring the backend's required fields (keys like the API's: `sections.3.heading`). */
export function validateSections(sections: Section[]): Record<string, string> {
  const e: Record<string, string> = {};
  sections.forEach((s, i) => {
    const k = (f: string) => `sections.${i}.${f}`;
    if ((s.type === "hero" || s.type === "cta") && !s.heading.trim())
      e[k("heading")] = "Enter a heading.";
    if (s.anchor && !/^[a-z0-9-]{1,40}$/.test(s.anchor))
      e[k("anchor")] = "Use up to 40 lowercase letters, numbers and hyphens.";
    if (s.type === "html" && s.html.length > LIMITS.html)
      e[k("html")] = "This block is too large (max 500 000 characters).";
    if ("buttons" in s)
      s.buttons.forEach((b, j) => {
        if (!b.label.trim())
          e[k(`buttons.${j}.label`)] = "Enter the button text.";
        if (!validHref(b.href))
          e[k(`buttons.${j}.href`)] =
            "Use /page, #anchor, https://…, mailto: or tel:.";
      });
    if (s.type === "cards")
      s.items.forEach((c, j) => {
        if (!c.title.trim()) e[k(`items.${j}.title`)] = "Enter the card title.";
        if (c.href && !validHref(c.href))
          e[k(`items.${j}.href`)] =
            "Use /page, #anchor, https://…, mailto: or tel:.";
      });
  });
  return e;
}

export const validHref = (h: string) =>
  /^(\/(?!\/)|#|https:\/\/|mailto:|tel:)/.test(h.trim());

/** Index of the first section with an error in `errors` (keys `sections.<i>.…`), or -1. */
export function firstErrorSection(errors: Record<string, string>): number {
  let min = -1;
  for (const key of Object.keys(errors)) {
    const m = /^sections\.(\d+)(\.|$)/.exec(key);
    if (m) {
      const i = Number(m[1]);
      if (min === -1 || i < min) min = i;
    }
  }
  return min;
}

/** First URL segments that belong to other parts of the website. */
export const RESERVED_ROUTES = ["blog", "booking", "monday-madness", "admin", "api", "uploads", "wp-content"];

/** Error message for a page address (route without slashes at the ends), or "". */
export function routeError(route: string): string {
  if (!route) return "Enter an address.";
  if (!/^[a-z0-9_/-]+$/.test(route)) return "Use lowercase letters, numbers, hyphens and / only.";
  const first = route.split("/")[0]!;
  if (RESERVED_ROUTES.includes(first)) return `“${first}” is reserved for another part of the website.`;
  return "";
}
