// Splits a migrated WordPress page body into editable `html` sections without
// changing a byte of the output: shell.before + sections.join("") + shell.after
// is always exactly the original html (checked, and refused otherwise).
import { parseFragment } from "parse5";
import { randomBytes } from "node:crypto";

export type Shell = { before: string; after: string };
export type HtmlSection = {
  id: string;
  type: "html";
  hidden: boolean;
  background: "default";
  anchor: string;
  label: string;
  html: string;
};

type Loc = { startOffset: number; endOffset: number };
type Node = {
  nodeName: string;
  tagName?: string;
  data?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
  content?: { childNodes?: Node[] };
  sourceCodeLocation?: Loc | null;
};

export const sectionId = () => randomBytes(5).toString("hex");

const NON_CONTENT = new Set([
  "style",
  "script",
  "link",
  "noscript",
  "template",
  "title",
]);
const isEl = (n: Node) => !!n.tagName;
const isContent = (n: Node) => isEl(n) && !NON_CONTENT.has(n.tagName!);
const span = (n: Node) =>
  n.sourceCodeLocation
    ? n.sourceCodeLocation.endOffset - n.sourceCodeLocation.startOffset
    : 0;

function textOf(n: Node): string {
  if (n.nodeName === "#text") return n.value ?? "";
  if (n.tagName && NON_CONTENT.has(n.tagName)) return "";
  return (n.childNodes ?? []).map(textOf).join(" ");
}
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
/** "FINAL CTA" → "Final CTA"-style sentence case for shouting comment labels. */
const tidy = (s: string) => {
  if (/[a-z]/.test(s)) return s;
  const t = s
    .toLowerCase()
    .replace(/\b(cta|faq|ai|vip|atl)\b/g, (w) => w.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function labelFor(nodes: Node[], index: number): string {
  for (const n of nodes)
    if (n.nodeName === "#comment") {
      const t = clean((n.data ?? "").replace(/[─—–=\-_*#]+/g, " "));
      if (t && t.length <= 60) return tidy(t);
    }
  const el = nodes.find(isContent);
  if (el) {
    const find = (x: Node): Node | null => {
      if (x.tagName && /^h[1-4]$/.test(x.tagName)) return x;
      for (const c of x.childNodes ?? []) {
        const f = find(c);
        if (f) return f;
      }
      return null;
    };
    const h = find(el);
    const t = h ? clean(textOf(h)) : "";
    if (t) return t.length > 60 ? t.slice(0, 57) + "…" : t;
  }
  return `Section ${index + 1}`;
}

/** The node list that holds the page's real blocks (descends into wrappers
 * such as Elementor's container > HTML widget > <main>). */
function sectionLevel(level: Node[], depth = 0): Node[] {
  const content = level.filter(isContent);
  if (!content.length || depth > 6) return level;
  const total = content.reduce((s, n) => s + span(n), 0);
  const biggest = content.reduce((a, b) => (span(b) > span(a) ? b : a));
  if (span(biggest) < total * 0.9 || !WRAPPERS.has(biggest.tagName!))
    return level;
  const deeper = sectionLevel(biggest.childNodes ?? [], depth + 1);
  return deeper.filter(isContent).length >= 2 ? deeper : level;
}
const WRAPPERS = new Set(["div", "main"]);

export function splitHtml(html: string): {
  shell: Shell;
  sections: HtmlSection[];
} {
  const whole = (): { shell: Shell; sections: HtmlSection[] } => ({
    shell: { before: "", after: "" },
    sections: html.trim()
      ? [
          {
            id: sectionId(),
            type: "html",
            hidden: false,
            background: "default",
            anchor: "",
            label: labelFor(
              parseFragment(html).childNodes as unknown as Node[],
              0,
            ),
            html,
          },
        ]
      : [],
  });

  const frag = parseFragment(html, {
    sourceCodeLocationInfo: true,
  }) as unknown as Node;
  const level = sectionLevel(frag.childNodes ?? []);
  if (level.some((n) => !n.sourceCodeLocation)) return whole();

  // Group: leading comments/whitespace + one content element (+ any
  // style/script right after it) form a section.
  const groups: Node[][] = [];
  let pending: Node[] = [];
  for (const n of level) {
    if (isContent(n)) {
      groups.push([...pending, n]);
      pending = [];
    } else if (isEl(n) && groups.length && !pending.some(isContent)) {
      // style/script: belongs with the block before it
      groups[groups.length - 1]!.push(...pending, n);
      pending = [];
    } else pending.push(n);
  }
  if (!groups.length) return whole();
  // Whatever trails the last block (comments, whitespace) stays in the shell.
  const start = groups[0]![0]!.sourceCodeLocation!.startOffset;
  const bounds = groups.map((g, i) => {
    const s = g[0]!.sourceCodeLocation!.startOffset;
    const next = groups[i + 1];
    const e = next
      ? next[0]!.sourceCodeLocation!.startOffset
      : g[g.length - 1]!.sourceCodeLocation!.endOffset;
    return [s, e] as const;
  });
  const end = bounds[bounds.length - 1]![1];
  const shell = { before: html.slice(0, start), after: html.slice(end) };
  const sections: HtmlSection[] = bounds.map(([s, e], i) => ({
    id: sectionId(),
    type: "html",
    hidden: false,
    background: "default",
    anchor: "",
    label: labelFor(groups[i]!, i),
    html: html.slice(s, e),
  }));
  if (
    shell.before + sections.map((x) => x.html).join("") + shell.after !==
    html
  )
    return whole();
  return { shell, sections };
}
