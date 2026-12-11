// Posts / pages / categories / redirects / settings + the public content API.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import {
  Client,
  addUser,
  publicGet,
  startBackend,
  type Harness,
} from "./harness.ts";

let h: Harness;
let c: Client;
let catA: number;
let catB: number;
before(async () => {
  h = await startBackend();
  await addUser(h, "editor@example.test", "Editor-Pass-123", "editor");
  c = new Client(h);
  await c.login("editor@example.test", "Editor-Pass-123");
  catA = (await c.post("/categories", { name: "Recording Tips" })).json.id;
  catB = (
    await c.post("/categories", { name: "Podcasts", slug: "Podcast Studio!" })
  ).json.id;
});
after(() => h.stop());

const words = (n: number) =>
  Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

test("categories: slugs, post counts, delete blocked while used", async () => {
  const list = await c.get("/categories");
  assert.deepEqual(
    list.json.map((x: { slug: string; postCount: number }) => [
      x.slug,
      x.postCount,
    ]),
    [
      ["podcast-studio", 0],
      ["recording-tips", 0],
    ],
  );
  const dup = await c.post("/categories", { name: "Recording tips" });
  assert.equal(dup.status, 400);
  assert.ok(dup.json.fields.slug);
});

test("posts: create, validate, publish rule, slug change → 301 (no chains), revisions, delete", async () => {
  const before = h.revalidations();
  const bad = await c.post("/posts", {
    title: "  ",
    status: "live",
    faq: [{ question: "", answer: "x" }],
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, "Please correct the highlighted fields.");
  assert.ok(
    bad.json.fields.title &&
      bad.json.fields.status &&
      bad.json.fields["faq.0.question"],
  );

  const created = await c.post("/posts", {
    title: "Mixing Vocals: A Guide!",
    html: `<p>${words(300)}</p><script>ignored words here</script>`,
    categoryIds: [catA, catB],
    tags: ["mixing", "vocals"],
    faq: [{ question: "How long?", answer: "About an hour." }],
    seo: { title: "Mixing vocals", keyword: "mixing vocals" },
  });
  assert.equal(created.status, 201);
  const p = created.json;
  assert.equal(p.slug, "mixing-vocals-a-guide");
  assert.equal(p.status, "draft");
  assert.equal(p.url, "/blog/mixing-vocals-a-guide/");
  assert.deepEqual(p.categoryIds, [catA, catB]);
  assert.equal(p.readTime, null);
  assert.equal(p.faq.length, 1);
  assert.ok(p.faq[0].id);
  assert.equal(p.seo.keyword, "mixing vocals");
  assert.equal(p.seo.noindex, false);

  // Drafts are not public.
  assert.equal(
    (await publicGet(h, "/posts/mixing-vocals-a-guide")).status,
    404,
  );

  const noImage = await c.patch(`/posts/${p.id}`, { status: "published" });
  assert.equal(noImage.status, 400);
  assert.ok(noImage.json.fields.imageId);

  const pub = await c.patch(`/posts/${p.id}`, {
    status: "published",
    imageUrl: "/wp-content/uploads/x.webp",
    imageAlt: "Mixing desk",
  });
  assert.equal(pub.status, 200);
  assert.equal(pub.json.status, "published");
  assert.equal(
    pub.json.seo.title,
    "Mixing vocals",
    "partial PATCH keeps other fields",
  );

  const full = await publicGet(h, "/posts/mixing-vocals-a-guide");
  assert.equal(full.status, 200);
  assert.equal(
    full.json.readTime,
    2,
    "300 words / 225 wpm, script text ignored",
  );
  assert.match(full.json.excerpt, /^word0 word1 .* word54 \[…\]$/);
  assert.deepEqual(
    full.json.categories.map((x: { slug: string }) => x.slug),
    ["recording-tips", "podcast-studio"],
  );
  assert.equal(full.json.imageUrl, "/wp-content/uploads/x.webp");
  assert.deepEqual(full.json.tags, ["mixing", "vocals"]);
  const cards = await publicGet(h, "/posts");
  assert.equal(cards.json.length, 1);
  assert.equal(cards.json[0].excerpt, full.json.excerpt);
  assert.equal("html" in cards.json[0], false);

  // Slug change on a published post: 301 from the old URL; a second change re-points it (no chain).
  const dup = await c.post("/posts", {
    title: "Other",
    slug: "mixing-vocals-a-guide",
  });
  assert.equal(dup.status, 400);
  assert.ok(dup.json.fields.slug);
  assert.equal(
    (await c.patch(`/posts/${p.id}`, { slug: "Vocal Mixing" })).json.slug,
    "vocal-mixing",
  );
  assert.equal(
    (await c.patch(`/posts/${p.id}`, { slug: "vocal-mixing-guide" })).status,
    200,
  );
  const redirects = (await publicGet(h, "/redirects")).json;
  assert.deepEqual(
    redirects.sort((a: { from: string }, b: { from: string }) =>
      a.from.localeCompare(b.from),
    ),
    [
      {
        from: "/blog/mixing-vocals-a-guide/",
        to: "/blog/vocal-mixing-guide/",
        type: 301,
      },
      {
        from: "/blog/vocal-mixing/",
        to: "/blog/vocal-mixing-guide/",
        type: 301,
      },
    ],
  );
  // Moving back to an old URL removes the redirect that would shadow it.
  await c.patch(`/posts/${p.id}`, { slug: "vocal-mixing" });
  const r2 = (await publicGet(h, "/redirects")).json;
  assert.ok(
    !r2.some((r: { from: string }) => r.from === "/blog/vocal-mixing/"),
  );
  assert.ok(
    r2.every(
      (r: { to: string; from: string }) =>
        r.to === "/blog/vocal-mixing/" && r.from !== r.to,
    ),
  );

  // Revisions: newest first, restore brings back the old content.
  const revs = await c.get(`/posts/${p.id}/revisions`);
  assert.equal(revs.json.length, 5);
  assert.deepEqual(Object.keys(revs.json[0]).sort(), [
    "createdAt",
    "id",
    "user",
  ]);
  assert.equal(revs.json[0].user.name, "editor");
  const first = revs.json.at(-1).id;
  const restored = await c.post(`/posts/${p.id}/revisions/${first}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.json.status, "draft");
  assert.equal(restored.json.slug, "mixing-vocals-a-guide");
  assert.equal((await c.get(`/posts/${p.id}/revisions`)).json.length, 6);

  // List, filters, sort.
  const list = await c.get(
    `/posts?q=mixing&status=draft&category=${catB}&sort=-updatedAt&pageSize=10`,
  );
  assert.equal(list.json.total, 1);
  assert.deepEqual(Object.keys(list.json).sort(), [
    "items",
    "page",
    "pageSize",
    "total",
  ]);
  assert.deepEqual(list.json.items[0].categories, [
    { id: catA, name: "Recording Tips" },
    { id: catB, name: "Podcasts" },
  ]);
  // The restored first revision had no featured image yet.
  assert.equal(list.json.items[0].image, null);
  await c.patch(`/posts/${p.id}`, {
    imageUrl: "/wp-content/uploads/x.webp",
    imageAlt: "Mixing desk",
  });
  assert.deepEqual((await c.get("/posts?q=mixing")).json.items[0].image, {
    src: "/wp-content/uploads/x.webp",
    alt: "Mixing desk",
  });
  assert.equal((await c.get("/posts?status=published")).json.total, 0);

  // Category with posts can't be deleted.
  const del = await c.del(`/categories/${catA}`);
  assert.equal(del.status, 400);
  assert.match(del.json.error, /still has 1 post/);

  assert.equal((await c.del(`/posts/${p.id}`)).json.ok, true);
  assert.equal((await c.get(`/posts/${p.id}`)).status, 404);
  assert.equal((await c.del(`/posts/${p.id}`)).status, 404);

  // Every write told the website to refresh.
  await h.waitForRevalidations(before + 8);
  assert.ok(
    h.revalidations() >= before + 8,
    `revalidations: ${h.revalidations() - before}`,
  );
});

test("revisions keep only the newest 30", async () => {
  const p = (await c.post("/posts", { title: "Many edits" })).json;
  for (let i = 0; i < 32; i++)
    await c.patch(`/posts/${p.id}`, { excerpt: `edit ${i}` });
  const { rows } = await h.db.query(
    `SELECT count(*)::int AS n FROM ${h.schemas.content}.revisions WHERE entity = 'post' AND entity_id = $1`,
    [String(p.id)],
  );
  assert.equal(rows[0].n, 30);
});

test("pages: route rules, reserved, home protected, duplicate, home styles for new pages, public API", async () => {
  // Seed a home page with theme assets (as the import would).
  await h.db.query(
    `INSERT INTO ${h.schemas.content}.pages (title, route, html, styles, scripts, body_class, meta) VALUES ('Home', '', '<p>home</p>', '["/a.css"]', '["/a.js"]', 'home', '{"canonical":"x"}')`,
  );
  const home = (await c.get("/pages?q=home")).json.items[0];
  assert.equal(home.url, "/");
  assert.equal((await c.del(`/pages/${home.id}`)).status, 400);
  assert.ok(
    (await c.patch(`/pages/${home.id}`, { route: "home" })).json.fields.route,
  );

  for (const route of [
    "blog/x",
    "admin",
    "api/x",
    "uploads",
    "wp-content/a",
    "booking",
    "monday-madness",
  ])
    assert.ok(
      (await c.post("/pages", { title: "x", route })).json.fields?.route,
      route,
    );
  assert.ok(
    (await c.post("/pages", { title: "x", route: "has space" })).json.fields
      .route,
  );
  assert.ok(
    (await c.post("/pages", { title: "x", route: "ok", schema: "{}" })).json
      .fields.schema,
  );

  const page = await c.post("/pages", {
    title: "Studio B",
    route: "/Rooms/Studio-B/",
    html: "<h1>B</h1>",
    schema: '[{"@type":"Place"}]',
    seo: { title: "Studio B | Kyyba", noindex: true },
  });
  assert.equal(page.status, 201);
  assert.equal(page.json.route, "rooms/studio-b");
  assert.equal(page.json.url, "/rooms/studio-b/");
  assert.ok(
    (await c.post("/pages", { title: "dup", route: "rooms/studio-b" })).json
      .fields.route,
  );

  const pub = await publicGet(h, "/pages?route=rooms/studio-b");
  assert.equal(pub.status, 200);
  assert.deepEqual(
    pub.json.styles,
    ["/a.css"],
    "new pages get the home page's styles",
  );
  assert.deepEqual(pub.json.scripts, ["/a.js"]);
  assert.equal(pub.json.seo.noindex, true);
  assert.equal(pub.json.schema, '[{"@type":"Place"}]');
  assert.equal((await publicGet(h, "/pages?route=nope")).status, 404);
  const routes = (await publicGet(h, "/pages")).json;
  assert.deepEqual(
    routes.map((r: { route: string; noindex: boolean }) => [
      r.route,
      r.noindex,
    ]),
    [
      ["", false],
      ["rooms/studio-b", true],
    ],
  );

  const copy = await c.post(`/pages/${page.json.id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.equal(copy.json.title, "Copy of Studio B");
  assert.equal(copy.json.route, "rooms/studio-b-copy");
  assert.equal(
    (await c.post(`/pages/${page.json.id}/duplicate`)).json.route,
    "rooms/studio-b-copy-2",
  );
  const homeCopy = await c.post(`/pages/${home.id}/duplicate`);
  assert.equal(homeCopy.json.route, "home-copy");
  assert.equal(
    (await publicGet(h, "/pages?route=home-copy")).json.bodyClass,
    "home",
  );

  assert.equal(
    (await c.patch(`/pages/${page.json.id}`, { html: "<h1>B2</h1>" })).json
      .html,
    "<h1>B2</h1>",
  );
  const revs = (await c.get(`/pages/${page.json.id}/revisions`)).json;
  assert.equal(revs.length, 2);
  assert.equal(
    (await c.post(`/pages/${page.json.id}/revisions/${revs[1].id}/restore`))
      .json.html,
    "<h1>B</h1>",
  );
  assert.equal((await c.del(`/pages/${copy.json.id}`)).json.ok, true);
});

test("redirects: normalised, no loops, chains flattened, own-domain URLs become paths", async () => {
  const a = await c.post("/redirects", {
    from: "https://www.kyybamusicstudios.com/old-page",
    to: "new-page",
  });
  assert.equal(a.status, 201);
  assert.deepEqual(
    [a.json.from, a.json.to, a.json.type],
    ["/old-page/", "/new-page/", 301],
  );
  const file = await c.post("/redirects", {
    from: "/files/doc.pdf",
    to: "https://example.com/doc.pdf",
    type: 302,
  });
  assert.deepEqual(
    [file.json.from, file.json.to, file.json.type],
    ["/files/doc.pdf", "https://example.com/doc.pdf", 302],
  );
  // Target is itself redirected → point straight at the final URL.
  const chain = await c.post("/redirects", {
    from: "/older/",
    to: "/old-page/",
  });
  assert.equal(chain.json.to, "/new-page/");
  // A new redirect from a URL others point at re-points them.
  await c.post("/redirects", { from: "/new-page/", to: "/newest/" });
  const all = (await c.get("/redirects?pageSize=50")).json.items;
  const map = Object.fromEntries(
    all.map((r: { from: string; to: string }) => [r.from, r.to]),
  );
  assert.equal(map["/old-page/"], "/newest/");
  assert.equal(map["/older/"], "/newest/");
  const loop = await c.post("/redirects", { from: "/newest/", to: "/older/" });
  assert.equal(loop.status, 400);
  assert.ok(loop.json.fields.to);
  assert.ok(
    (await c.post("/redirects", { from: "/self/", to: "/self" })).json.fields
      .to,
  );
  assert.ok(
    (await c.post("/redirects", { from: "/older/", to: "/x/" })).json.fields
      .from,
  );
  assert.ok(
    (await c.post("/redirects", { from: "/", to: "/x/" })).json.fields.from,
  );
  assert.ok(
    (await c.post("/redirects", { from: "/a/", to: "/b/", type: 307 })).json
      .fields.type,
  );
  const patched = await c.patch(`/redirects/${file.json.id}`, { type: 301 });
  assert.equal(patched.json.type, 301);
  assert.equal(patched.json.to, "https://example.com/doc.pdf");
  assert.equal((await c.get("/redirects?q=older")).json.total, 1);
  assert.equal((await c.del(`/redirects/${file.json.id}`)).json.ok, true);
});

test("settings: site layout (with revision), blog settings validation, booking emails admin-only", async () => {
  const empty = await c.get("/settings/site-layout");
  assert.deepEqual(
    [empty.json.header, empty.json.footer, empty.json.updatedAt],
    ["", "", null],
  );
  const saved = await c.put("/settings/site-layout", {
    header: "<header>H</header>",
    footer: "<footer>F</footer>",
  });
  assert.equal(saved.json.header, "<header>H</header>");
  assert.ok(saved.json.updatedAt);
  assert.deepEqual((await publicGet(h, "/layout")).json, {
    header: "<header>H</header>",
    footer: "<footer>F</footer>",
  });
  const { rows } = await h.db.query(
    `SELECT count(*)::int AS n FROM ${h.schemas.content}.revisions WHERE entity = 'site-layout'`,
  );
  assert.equal(rows[0].n, 1);

  assert.ok(
    (
      await c.put("/settings/blog-settings", {
        metaTitle: "Blog",
        metaDescription: "D",
        postsPerPage: 100,
      })
    ).json.fields.postsPerPage,
  );
  const blog = await c.put("/settings/blog-settings", {
    metaTitle: "Blog",
    metaDescription: "D",
    postsPerPage: 12,
    ctaHeading: "Come by",
  });
  assert.deepEqual(blog.json, {
    metaTitle: "Blog",
    metaDescription: "D",
    postsPerPage: 12,
    ctaHeading: "Come by",
  });
  assert.deepEqual((await publicGet(h, "/blog-settings")).json, blog.json);

  // Booking emails: defaults until saved; admins only.
  const def = (await publicGet(h, "/booking-emails")).json;
  assert.match(def.studio.subject, /\{reference\}/);
  await addUser(h, "boss@example.test", "Boss-Pass-12345", "admin");
  const admin = new Client(h);
  await admin.login("boss@example.test", "Boss-Pass-12345");
  const w = {
    subject: "S {reference}",
    heading: "H",
    intro: "I {name}",
    beforeYouCome: "",
    signOff: "Bye",
  };
  assert.ok(
    (
      await admin.put("/settings/booking-emails", {
        studio: { ...w, subject: "" },
        monday: w,
      })
    ).json.fields["studio.subject"],
  );
  const put = await admin.put("/settings/booking-emails", {
    studio: w,
    monday: { ...w, heading: "M" },
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.studio, w);
  assert.equal(
    (await admin.get("/settings/booking-emails")).json.monday.heading,
    "M",
  );
  assert.equal(
    (await publicGet(h, "/booking-emails")).json.studio.subject,
    "S {reference}",
  );
});

test("dashboard counts and activity; manual revalidate", async () => {
  const d = await c.get("/dashboard");
  assert.deepEqual(Object.keys(d.json.counts).sort(), [
    "drafts",
    "media",
    "pages",
    "posts",
    "published",
    "redirects",
  ]);
  assert.ok(d.json.recentPosts.length >= 1);
  assert.ok(d.json.recentActivity.length >= 1);
  const n = h.revalidations();
  assert.deepEqual((await c.post("/system/revalidate")).json, { ok: true });
  await h.waitForRevalidations(n + 1);
  assert.equal(h.revalidations(), n + 1);
});

test("public categories list only exposes published-safe fields", async () => {
  const cats = (await publicGet(h, "/categories")).json;
  assert.deepEqual(Object.keys(cats[0]).sort(), ["id", "name", "seo", "slug"]);
});
