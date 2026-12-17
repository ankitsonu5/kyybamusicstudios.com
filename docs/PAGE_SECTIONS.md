# Page sections (page builder)

Every CMS page is a list of **sections**. Editors add, reorder, hide, duplicate
and delete sections in `/admin/pages/:id`, and fill each section through a form;
nobody has to write HTML. The backend renders the sections to the page's `html`
on every save, so the public site keeps reading `html` exactly as before.

Existing pages (migrated from WordPress) were split, without changing a byte of
the output, into `html` sections — one per top-level block of the original
design ("Hero", "FAQ", …). They can be moved, hidden or deleted like any other
section, and their text and images are edited visually in the admin (click the
text in the preview), not as code.

## Section shape

Every section has these common fields:

```ts
type Common = {
  id: string; // 1–40 chars, unique within the page (client generates)
  hidden: boolean; // hidden sections are kept but not rendered
  background: "default" | "surface" | "ink"; // white / light grey / black
  anchor: string; // optional HTML id, [a-z0-9-]{0,40}; "" = none
};
type Button = { label: string; href: string; style: "primary" | "ghost" };
type ImageId = number | null; // content.media id
```

| type        | extra fields                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html`      | `label: string` (≤120), `html: string` (≤500 000). Original WordPress block or custom HTML.                                                                     |
| `hero`      | `eyebrow`, `heading` (required), `text`, `imageId`, `buttons: Button[]` (≤2), `align: "left" \| "center"`. With an image it renders dark with the photo behind. |
| `text`      | `eyebrow`, `heading`, `body` (HTML from the rich-text editor), `align: "left" \| "center"`                                                                      |
| `imageText` | `eyebrow`, `heading`, `body` (rich HTML), `imageId`, `imageAlt`, `imagePosition: "left" \| "right"`, `buttons: Button[]` (≤2)                                   |
| `cards`     | `eyebrow`, `heading`, `intro`, `columns: 2 \| 3 \| 4`, `items: { title, text, imageId, href, linkLabel }[]` (≤24)                                               |
| `stats`     | `items: { value, label, sub }[]` (≤8)                                                                                                                           |
| `steps`     | `eyebrow`, `heading`, `items: { title, text }[]` (≤12) — numbered 01, 02, 03                                                                                    |
| `gallery`   | `eyebrow`, `heading`, `columns: 2 \| 3 \| 4`, `images: { imageId, alt }[]` (≤48)                                                                                |
| `video`     | `eyebrow`, `heading`, `url` (YouTube or Vimeo link), `caption`                                                                                                  |
| `faq`       | `eyebrow`, `heading`, `items: { q, a }[]` (≤40)                                                                                                                 |
| `cta`       | `heading` (required), `text`, `buttons: Button[]` (≤2)                                                                                                          |

All text fields are plain strings (default `""`) and are HTML-escaped when
rendered, except `body` (rich text) and `html`. Links accept `/path`, `#anchor`,
`https://`, `mailto:` and `tel:`.

## Admin API (all under `/api/admin`, same session/CSRF rules as the rest)

- `GET /pages/:id` → the page as before, plus
  `sections: Section[]`, `media: Record<string, AdminMedia>` (every image used
  by the sections, keyed by id), `styles: string[]`, `bodyClass: string`
  (read-only; used by the admin preview to load the page's stylesheets).
- `PATCH /pages/:id` with `{ sections }` (and/or the usual title/route/seo
  fields) → saves; the server renders `html` from the sections. Validation
  errors come back as fields like `sections.3.heading`.
- `POST /pages` with `{ title, route, sections? }` → new page (theme styles of
  the home page; `sections` defaults to `[]`).
- `POST /pages/:id/render` with `{ sections }` → `{ html }`: the full page body
  as it would be published (for the live preview). Nothing is saved.
- Revisions store `sections`, so "restore" brings back the section list.

## Preview stylesheets

`styles` entries are `/local.css`, `https://…` or `inline:<12-hex hash>`. The
admin loads `inline:<hash>` from `GET /admin/legacy-css/<hash>/` (Next route
handler serving `frontend/content/styles/<hash>.css`).
