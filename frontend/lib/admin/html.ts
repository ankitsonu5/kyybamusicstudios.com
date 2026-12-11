/**
 * Helpers that decide whether a post's HTML can be edited in the Visual (Tiptap)
 * editor without losing markup. Browser only (uses DOMParser).
 *
 * Rule: the Visual editor is offered only when loading the HTML into Tiptap and
 * reading it back gives the same document (same tags, attributes and text, after
 * normalising differences that do not change the page — <b> vs <strong>, the
 * <p> Tiptap puts inside list items and table cells, whitespace between blocks…).
 */

/** Elements the Visual editor understands. Anything else forces HTML mode. */
const VISUAL_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "s", "strike", "del",
  "a", "ul", "ol", "li", "blockquote", "br", "hr", "img", "table", "thead", "tbody", "tfoot",
  "tr", "th", "td", "code", "pre", "colgroup", "col",
]);

const TAG_NOTES: Record<string, string> = {
  div: "layout blocks (<div>)",
  span: "inline styling (<span>)",
  style: "embedded CSS (<style>)",
  script: "scripts (<script>)",
  iframe: "embedded videos or widgets (<iframe>)",
  figure: "image/figure blocks (<figure>)",
  figcaption: "image captions (<figcaption>)",
  section: "sections (<section>)",
  details: "accordions (<details>)",
  button: "buttons",
  form: "forms",
  input: "form fields",
  svg: "inline SVG graphics",
  video: "video players",
  audio: "audio players",
  noscript: "<noscript> blocks",
  cite: "citations (<cite>)",
};

const WHITESPACE_ONLY = /^\s*$/;

function parse(html: string) {
  return new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
}

/** Human-readable list of HTML features the Visual editor cannot keep. */
export function unsupportedFeatures(html: string): string[] {
  if (typeof DOMParser === "undefined") return [];
  const body = parse(html);
  const found = new Set<string>();
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      if (!VISUAL_TAGS.has(tag)) found.add(TAG_NOTES[tag] ?? `<${tag}> elements`);
      for (const a of Array.from(child.attributes)) {
        if (a.name.startsWith("data-")) found.add("data-* attributes");
        else if (a.name.startsWith("on")) found.add("inline event handlers");
        else if (a.name.startsWith("aria-")) found.add("aria-* attributes");
      }
      walk(child);
    }
  };
  walk(body);
  // HTML comments (e.g. WordPress block markers) are dropped by the editor.
  const it = document.createNodeIterator(body, NodeFilter.SHOW_COMMENT);
  if (it.nextNode()) found.add("HTML comments (e.g. WordPress block markers)");
  return [...found];
}

const RENAME: Record<string, string> = { b: "strong", i: "em", strike: "s", del: "s" };

/** Canonical string for comparing two HTML fragments. */
export function canonicalHtml(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const body = parse(html);
  const out: string[] = [];
  const BLOCK = /^(p|h[1-6]|ul|ol|li|blockquote|hr|table|thead|tbody|tfoot|tr|th|td|pre|colgroup|col|div|figure|section)$/;
  const walk = (node: Node, parentTag: string) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent ?? "").replace(/\s+/g, " ");
      if (WHITESPACE_ONLY.test(t) && (BLOCK.test(parentTag) || parentTag === "body")) {
        // whitespace between blocks is not content
        const prev = node.previousSibling as Element | null;
        const next = node.nextSibling as Element | null;
        const blockish = (n: Element | null) => !n || (n.nodeType === 1 && BLOCK.test(n.tagName.toLowerCase()));
        if (blockish(prev) && blockish(next)) return;
      }
      out.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    let tag = el.tagName.toLowerCase();
    tag = RENAME[tag] ?? tag;
    // Tiptap adds/removes these wrappers without changing the page.
    if (tag === "colgroup" || tag === "col") return;
    const unwrap =
      tag === "thead" ||
      tag === "tbody" ||
      tag === "tfoot" ||
      (tag === "p" && /^(li|td|th)$/.test(parentTag) && el.attributes.length === 0);
    if (!unwrap) {
      const attrs = Array.from(el.attributes)
        .map((a) => {
          let v = a.value.trim().replace(/\s+/g, " ");
          if (a.name === "style") {
            v = v
              .split(";")
              .map((d) => d.trim().replace(/\s*:\s*/, ":"))
              .filter((d) => d && !(tag === "table" && /^min-width:\s*\d+px$/.test(d)))
              .join(";");
            if (!v) return null;
          }
          if (a.name === "class") v = v.split(" ").sort().join(" ");
          return `${a.name}="${v}"`;
        })
        .filter(Boolean)
        .sort();
      out.push(`<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>`);
    }
    for (const c of Array.from(el.childNodes)) walk(c, unwrap ? parentTag : tag);
    if (!unwrap) out.push(`</${tag}>`);
  };
  for (const c of Array.from(body.childNodes)) walk(c, "body");
  return out
    .join("")
    .replace(/\s+(<\/(p|li|td|th|h[1-6]|blockquote)>)/g, "$1")
    .replace(/(<(p|li|td|th|h[1-6]|blockquote)( [^>]*)?>)\s+/g, "$1")
    .trim();
}

/**
 * Tidy what Tiptap produces so it stays close to the site's existing markup:
 * no <colgroup>/min-width on tables, no <p> wrapper inside simple list items and
 * table cells.
 */
export function tidyEditorHtml(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const body = parse(html);
  body.querySelectorAll("colgroup").forEach((c) => c.remove());
  body.querySelectorAll("table[style]").forEach((t) => {
    const s = (t.getAttribute("style") ?? "")
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d && !/^min-width:\s*\d+px$/.test(d))
      .join("; ");
    if (s) t.setAttribute("style", s);
    else t.removeAttribute("style");
  });
  // Tiptap keeps a header row inside <tbody>; put it back in <thead> like WordPress.
  body.querySelectorAll("table").forEach((t) => {
    if (t.querySelector(":scope > thead")) return;
    const tbody = t.querySelector(":scope > tbody");
    const first = tbody?.querySelector(":scope > tr");
    if (!tbody || !first || !first.children.length || Array.from(first.children).some((c) => c.tagName !== "TH")) return;
    const thead = body.ownerDocument.createElement("thead");
    thead.appendChild(first);
    t.insertBefore(thead, tbody);
  });
  body.querySelectorAll("li, td, th").forEach((cell) => {
    const kids = Array.from(cell.childNodes).filter((n) => !(n.nodeType === 3 && WHITESPACE_ONLY.test(n.textContent ?? "")));
    if (kids.length === 1 && kids[0]!.nodeName === "P" && (kids[0] as Element).attributes.length === 0) {
      const p = kids[0] as Element;
      cell.replaceChildren(...Array.from(p.childNodes));
    }
  });
  return body.innerHTML;
}

/** Strip tags → plain text (for word counts). */
export function htmlText(html: string) {
  if (typeof DOMParser === "undefined") return html.replace(/<[^>]+>/g, " ");
  const body = parse(html);
  body.querySelectorAll("style,script,noscript").forEach((e) => e.remove());
  return body.textContent ?? "";
}
export const wordCount = (html: string) => htmlText(html).split(/\s+/).filter(Boolean).length;
