// Page builder: lossless split of migrated pages, section validation and
// rendering, preview endpoint, revisions and duplicate (docs/PAGE_SECTIONS.md).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { splitHtml } from "../../src/cms/sections/split.ts";
import {
  Client,
  addUser,
  publicGet,
  startBackend,
  type Harness,
} from "./harness.ts";

let h: Harness;
let c: Client;
before(async () => {
  h = await startBackend();
  await addUser(h, "editor@example.test", "Editor-Pass-123", "editor");
  c = new Client(h);
  await c.login("editor@example.test", "Editor-Pass-123");
});
after(() => h.stop());

const LEGACY = `<!-- ── Hero ── -->
<section class="hero"><h1>Studio</h1></section>

<!-- ── FAQ ── -->
<section class="section"><h2>Questions</h2></section>
<style>.x{}</style>
`;

test("split: lossless, one section per block, labels from comments/headings, wrappers descended", () => {
  const { shell, sections } = splitHtml(LEGACY);
  assert.deepEqual(
    sections.map((s) => s.label),
    ["Hero", "FAQ"],
  );
  assert.equal(
    shell.before + sections.map((s) => s.html).join("") + shell.after,
    LEGACY,
  );
  assert.match(sections[1]!.html, /<style>/, "style stays with its block");

  const wrapped = `<div class="elementor"><div class="e-con"><title>t</title><style>a{}</style><main class="p"><section><h2>One</h2></section><section><h3>Two</h3></section></main></div></div>`;
  const w = splitHtml(wrapped);
  assert.deepEqual(
    w.sections.map((s) => s.label),
    ["One", "Two"],
  );
  assert.match(w.shell.before, /<main class="p">$/);
  assert.equal(w.shell.after, "</main></div></div>");
  assert.equal(
    w.shell.before + w.sections.map((s) => s.html).join("") + w.shell.after,
    wrapped,
  );
  assert.deepEqual(splitHtml("").sections, []);
});

test("embedUrl accepts YouTube/Vimeo links only", async () => {
  // sections/index.ts pulls in the db module, which needs a URL at import.
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  const { embedUrl } = await import("../../src/cms/sections/index.ts");
  assert.equal(
    embedUrl("https://youtu.be/dQw4w9WgXcQ"),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  assert.equal(
    embedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1"),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  assert.equal(
    embedUrl("https://vimeo.com/76979871"),
    "https://player.vimeo.com/video/76979871",
  );
  assert.equal(embedUrl("https://evil.example/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(embedUrl("javascript:alert(1)"), null);
});

test("pages: legacy html is split on save; sections render, escape, hide, validate; preview; revisions; duplicate", async () => {
  const created = await c.post("/pages", {
    title: "Legacy",
    route: "legacy",
    html: LEGACY,
  });
  assert.equal(created.status, 201);
  assert.deepEqual(
    created.json.sections.map((s: { type: string }) => s.type),
    ["html", "html"],
  );
  assert.equal(created.json.html, LEGACY);
  assert.ok(Array.isArray(created.json.styles));
  assert.equal(typeof created.json.bodyClass, "string");

  const id = created.json.id;
  const [hero, faq] = created.json.sections;
  const sections = [
    { ...faq, hidden: true },
    hero,
    {
      id: "new1",
      type: "hero",
      heading: `Book <Studio A> & "more"`,
      text: "Line 1\nLine 2",
      buttons: [{ label: "Book", href: "/book/", style: "primary" }],
    },
    {
      id: "new2",
      type: "faq",
      heading: "FAQ",
      items: [{ q: "<b>Q</b>?", a: "A" }],
      background: "surface",
    },
    {
      id: "new3",
      type: "text",
      body: '<p>Hi<script>alert(1)</script></p><a href="x" onclick="bad()">x</a>',
    },
  ];

  // Preview renders without saving.
  const preview = await c.post(`/pages/${id}/render`, { sections });
  assert.equal(preview.status, 200);
  assert.match(
    preview.json.html,
    /Book &lt;Studio A&gt; &amp; &quot;more&quot;/,
  );
  assert.equal(
    (await c.get(`/pages/${id}`)).json.html,
    LEGACY,
    "preview saves nothing",
  );

  const saved = await c.patch(`/pages/${id}`, { sections });
  assert.equal(saved.status, 200);
  const html: string = saved.json.html;
  assert.ok(!html.includes("Questions"), "hidden section is not rendered");
  assert.ok(html.includes("<h1>Studio</h1>"), "original block kept verbatim");
  assert.match(html, /Line 1<br>Line 2/);
  assert.match(html, /<section class="section surface ks-section ks-faq"/);
  assert.match(html, /&lt;b&gt;Q&lt;\/b&gt;\?/);
  assert.match(html, /href="\/book\/" class="btn btn-primary btn-lg">Book/);
  assert.ok(
    !/<script|onclick/i.test(html),
    "rich text is stripped of scripts and handlers",
  );
  assert.equal(saved.json.sections.length, 5);
  assert.equal(saved.json.sections[0].hidden, true);

  const pub = await publicGet(h, "/pages?route=legacy");
  assert.equal(pub.json.html, html, "public API serves the rendered html");

  // Validation: field paths point at the section and field.
  const bad = await c.patch(`/pages/${id}`, {
    sections: [
      { id: "a", type: "hero", heading: "" },
      {
        id: "b",
        type: "cta",
        heading: "x",
        buttons: [{ label: "Go", href: "javascript:alert(1)" }],
      },
      { id: "c", type: "video", url: "https://example.com/v" },
      { id: "d", type: "imageText", imageId: 999999 },
      { id: "d", type: "text" },
      { id: "e", type: "nope" },
    ],
  });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.fields["sections.0.heading"]);
  assert.ok(bad.json.fields["sections.1.buttons.0.href"]);
  assert.ok(bad.json.fields["sections.2.url"]);
  assert.ok(bad.json.fields["sections.5.type"]);

  const missingImg = await c.patch(`/pages/${id}`, {
    sections: [{ id: "d", type: "imageText", imageId: 999999 }],
  });
  assert.equal(missingImg.status, 400);
  assert.ok(missingImg.json.fields["sections.0.imageId"]);

  const dup = await c.patch(`/pages/${id}`, {
    sections: [
      { id: "z", type: "text" },
      { id: "z", type: "text" },
    ],
  });
  assert.ok(dup.json.fields["sections.1.id"]);

  // Revisions bring the section list back.
  const revs = (await c.get(`/pages/${id}/revisions`)).json;
  const first = revs[revs.length - 1];
  const restored = await c.post(`/pages/${id}/revisions/${first.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.json.html, LEGACY);
  assert.equal(restored.json.sections.length, 2);

  // Duplicate keeps sections (including hidden state).
  await c.patch(`/pages/${id}`, { sections });
  const copy = await c.post(`/pages/${id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.equal(copy.json.sections.length, 5);
  assert.equal(copy.json.sections[0].hidden, true);
  assert.equal(copy.json.html, saved.json.html);

  // A new page built only from sections.
  const fresh = await c.post("/pages", {
    title: "New",
    route: "brand-new",
    sections: [{ id: "h", type: "cta", heading: "Hello" }],
  });
  assert.equal(fresh.status, 201);
  assert.match(fresh.json.html, /<style data-ks>/);
  assert.match(fresh.json.html, /Hello<\/h2>/);
});
