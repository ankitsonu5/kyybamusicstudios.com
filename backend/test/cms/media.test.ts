// Media upload: magic-byte check, sharp re-encode + sizes, usage check, delete.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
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
  await addUser(h, "ed@example.test", "Editor-Pass-123", "editor");
  c = new Client(h);
  await c.login("ed@example.test", "Editor-Pass-123");
});
after(() => h.stop());

const form = (data: Buffer, name: string, type: string, alt?: string) => {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(data)], { type }), name);
  if (alt !== undefined) f.append("alt", alt);
  return f;
};

test("upload re-encodes to WebP with sizes, serves it, and blocks deleting used images", async () => {
  const jpeg = await sharp({
    create: { width: 3000, height: 1500, channels: 3, background: "#336699" },
  })
    .withMetadata({ exif: { IFD0: { Copyright: "secret-gps-holder" } } })
    .jpeg()
    .toBuffer();
  const res = await c.req(
    "POST",
    "/media",
    form(jpeg, "Studio A Photo.JPG", "image/jpeg", "Studio A"),
  );
  assert.equal(res.status, 201, JSON.stringify(res.json));
  const m = res.json;
  assert.match(m.filename, /^studio-a-photo-[0-9a-f]{8}\.webp$/);
  assert.equal(m.mime, "image/webp");
  assert.equal(m.alt, "Studio A");
  assert.deepEqual([m.width, m.height], [2000, 1000], "max width 2000");
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(m.sizes).map(([k, v]) => [
        k,
        (v as { width: number }).width,
      ]),
    ),
    { thumbnail: 400, card: 768, large: 1280 },
  );
  assert.equal(m.url, `/uploads/${m.filename}`);
  assert.equal(m.thumbnailUrl, m.sizes.thumbnail.url);
  assert.deepEqual(m.usedIn, []);
  for (const f of [
    m.filename,
    ...Object.values(m.sizes).map((s) => (s as { filename: string }).filename),
  ])
    assert.ok(existsSync(join(h.uploadDir, f)), f);
  const meta = await sharp(join(h.uploadDir, m.filename)).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.exif, undefined, "metadata stripped");

  // Served by the backend at /uploads/<file>.
  const served = await fetch(`${h.base}${m.url}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/webp");

  // Alt text edit, list + search.
  assert.equal(
    (await c.patch(`/media/${m.id}`, { alt: "Studio A at night" })).json.alt,
    "Studio A at night",
  );
  const list = await c.get("/media?q=night");
  assert.equal(list.json.total, 1);

  // Use it in a published post → the website sees Payload-compatible media; delete is refused.
  const post = await c.post("/posts", {
    title: "With image",
    status: "published",
    imageId: m.id,
    seo: { imageId: m.id },
  });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  assert.equal(post.json.image.id, m.id);
  const card = (await publicGet(h, "/posts")).json[0];
  assert.deepEqual(Object.keys(card.image).sort(), [
    "alt",
    "filename",
    "height",
    "id",
    "mimeType",
    "sizes",
    "width",
  ]);
  assert.equal(card.image.sizes.card.width, 768);
  const blocked = await c.del(`/media/${m.id}`);
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.json.usedIn, [
    { type: "post", id: post.json.id, title: "With image" },
  ]);
  assert.equal((await c.get(`/media/${m.id}`)).json.usedIn.length, 1);

  // Also blocked while only referenced in HTML.
  await c.patch(`/posts/${post.json.id}`, {
    imageId: null,
    imageUrl: "/x.webp",
    seo: { imageId: null },
    html: `<img src="${m.sizes.large.url}">`,
  });
  assert.equal((await c.del(`/media/${m.id}`)).status, 409);

  await c.del(`/posts/${post.json.id}`);
  assert.deepEqual((await c.del(`/media/${m.id}`)).json, { ok: true });
  assert.deepEqual(readdirSync(h.uploadDir), [], "files removed");
  assert.equal((await fetch(`${h.base}${m.url}`)).status, 404);
});

test("small images get no upscaled sizes", async () => {
  const png = await sharp({
    create: { width: 500, height: 300, channels: 4, background: "#fff0" },
  })
    .png()
    .toBuffer();
  const res = await c.req("POST", "/media", form(png, "logo.png", "image/png"));
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.json.sizes), ["thumbnail"]);
  assert.equal(res.json.width, 500);
});

test("rejects non-images by content (not by name or declared type), missing files and no CSRF", async () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  const r1 = await c.req("POST", "/media", form(svg, "pic.png", "image/png"));
  assert.equal(r1.status, 400);
  assert.ok(r1.json.fields.file);
  const html = Buffer.from("<html><body>hi</body></html>");
  assert.equal(
    (await c.req("POST", "/media", form(html, "a.jpg", "image/jpeg"))).status,
    400,
  );
  const pdf = Buffer.from("%PDF-1.4\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n");
  assert.equal(
    (await c.req("POST", "/media", form(pdf, "a.jpg", "image/jpeg"))).status,
    400,
  );
  assert.equal((await c.req("POST", "/media", new FormData())).status, 400);
  const jpeg = await sharp({
    create: { width: 10, height: 10, channels: 3, background: "#000" },
  })
    .jpeg()
    .toBuffer();
  assert.equal(
    (
      await c.req("POST", "/media", form(jpeg, "a.jpg", "image/jpeg"), {
        "x-csrf-token": "",
      })
    ).status,
    403,
  );
  // Nothing was written: only the earlier logo.png (main file + thumbnail) is on disk.
  assert.equal(readdirSync(h.uploadDir).length, 2);
});

test("files over 15 MB are refused", async () => {
  const big = Buffer.alloc(15 * 1024 * 1024 + 10, 0xff);
  big[0] = 0xff;
  big[1] = 0xd8;
  big[2] = 0xff;
  const res = await c.req("POST", "/media", form(big, "big.jpg", "image/jpeg"));
  assert.equal(res.status, 413);
  assert.match(res.json.error, /15 MB/);
});
