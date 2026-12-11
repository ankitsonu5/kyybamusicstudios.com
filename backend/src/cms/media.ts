// Image uploads: validated by content (magic bytes), re-encoded to WebP with
// sharp (strips EXIF/GPS and neutralises polyglots), plus three smaller sizes.
// Files live in backend/media/uploads, served by the backend at /uploads/<file>.
import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileTypeFromBuffer } from "file-type";
import sharp, { type Sharp } from "sharp";
import { pool, type Queryable } from "../db.ts";
import { C } from "./schema.ts";
import { HttpError, slugify } from "./http.ts";

export const UPLOAD_DIR =
  process.env.MEDIA_UPLOAD_DIR ||
  path.join(import.meta.dirname, "..", "..", "media", "uploads");
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const MAX_WIDTH = 2000;
const SIZES = { thumbnail: 400, card: 768, large: 1280 } as const;
type SizeName = keyof typeof SIZES;
type Size = { filename: string; width: number; height: number };

export const uploadUrl = (filename: string) =>
  `/uploads/${encodeURIComponent(filename)}`;

export async function storeImage(buffer: Buffer, originalName: string) {
  if (buffer.length > MAX_UPLOAD_BYTES)
    throw new HttpError(413, "File is too large (max 15 MB).");
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !IMAGE_TYPES.has(type.mime))
    throw new HttpError(
      400,
      "Unsupported file type. Upload a JPEG, PNG, WebP, GIF or AVIF image.",
      {
        file: "Unsupported file type.",
      },
    );
  let img: Sharp;
  let srcWidth = 0;
  try {
    img = sharp(buffer, {
      limitInputPixels: 80_000_000,
      animated: false,
    }).rotate();
    const meta = await img.metadata();
    srcWidth = meta.autoOrient?.width ?? meta.width ?? 0;
  } catch {
    throw new HttpError(
      400,
      "The image could not be read. It may be damaged.",
      { file: "Unreadable image." },
    );
  }
  if (!srcWidth)
    throw new HttpError(400, "The image has no readable dimensions.", {
      file: "Unreadable image.",
    });

  const base =
    slugify(originalName.replace(/\.[a-z0-9]+$/i, ""))
      .slice(0, 60)
      .replace(/-+$/, "") || "image";
  const stem = `${base}-${randomBytes(4).toString("hex")}`;
  await mkdir(UPLOAD_DIR, { recursive: true });
  const written: string[] = [];
  const write = async (name: string, data: Buffer) => {
    await writeFile(path.join(UPLOAD_DIR, name), data, { flag: "wx" });
    written.push(name);
  };
  try {
    const main = await img
      .clone()
      .resize({
        width: Math.min(srcWidth, MAX_WIDTH),
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    const filename = `${stem}.webp`;
    await write(filename, main.data);
    const sizes: Partial<Record<SizeName, Size>> = {};
    for (const [name, width] of Object.entries(SIZES) as [SizeName, number][]) {
      if (width >= main.info.width) continue; // no upscaled copies
      const v = await img
        .clone()
        .resize({ width })
        .webp({ quality: name === "large" ? 82 : 80 })
        .toBuffer({ resolveWithObject: true });
      const vName = `${stem}-${width}w.webp`;
      await write(vName, v.data);
      sizes[name] = {
        filename: vName,
        width: v.info.width,
        height: v.info.height,
      };
    }
    return {
      filename,
      mime: "image/webp",
      filesize: main.info.size,
      width: main.info.width,
      height: main.info.height,
      sizes,
      files: written,
    };
  } catch (e) {
    await removeFiles(written);
    throw e;
  }
}

export async function removeFiles(names: string[]) {
  for (const n of names) {
    if (!n || n.includes("/") || n.includes("\\") || n.startsWith("."))
      continue;
    await unlink(path.join(UPLOAD_DIR, n)).catch(() => {});
  }
}

export const mediaFiles = (r: {
  filename: string;
  sizes?: Record<string, Size> | null;
}) => [r.filename, ...Object.values(r.sizes ?? {}).map((s) => s.filename)];

// ── serialisation ───────────────────────────────────────────────────────────
type Row = Record<string, any>;

/** Media as the admin API returns it (docs/ADMIN_API.md). */
export function adminMedia(r: Row | null | undefined) {
  if (!r?.id) return null;
  const sizes: Record<string, Size & { url: string }> = {};
  for (const [k, s] of Object.entries((r.sizes ?? {}) as Record<string, Size>))
    if (s?.filename) sizes[k] = { ...s, url: uploadUrl(s.filename) };
  return {
    id: r.id,
    filename: r.filename,
    alt: r.alt ?? "",
    mime: r.mime,
    filesize: r.filesize,
    width: r.width,
    height: r.height,
    url: uploadUrl(r.filename),
    thumbnailUrl: uploadUrl(
      sizes.thumbnail?.filename ?? sizes.card?.filename ?? r.filename,
    ),
    sizes,
    createdAt: r.created_at,
  };
}

/** Media as the website reads it (same fields lib/cms.ts used from Payload). */
export function publicMedia(r: Row | null | undefined) {
  if (!r?.id) return null;
  return {
    id: r.id,
    filename: r.filename,
    alt: r.alt ?? "",
    mimeType: r.mime,
    width: r.width,
    height: r.height,
    sizes: r.sizes ?? {},
  };
}

export async function mediaById(
  ids: (number | null | undefined)[],
  q: Queryable = pool,
): Promise<Map<number, Row>> {
  const unique = [
    ...new Set(ids.filter((x): x is number => typeof x === "number")),
  ];
  if (!unique.length) return new Map();
  const { rows } = await q.query(
    `SELECT * FROM ${C}.media WHERE id = ANY($1::int[])`,
    [unique],
  );
  return new Map(rows.map((r) => [r.id as number, r]));
}

export async function mediaExists(
  q: Queryable,
  id: number | null | undefined,
): Promise<boolean> {
  if (id == null) return true;
  return (
    (await q.query(`SELECT 1 FROM ${C}.media WHERE id = $1`, [id])).rowCount ===
    1
  );
}

/** Where a media item is used (blocks deletion). */
export async function mediaUsage(m: Row, q: Queryable = pool) {
  const pattern = `%/uploads/${m.filename.replace(/\.webp$/, "")}%`;
  const { rows } = await q.query(
    `SELECT 'post' AS type, id::text, title FROM ${C}.posts WHERE image_id = $1 OR seo_image_id = $1 OR html LIKE $2
     UNION ALL SELECT 'page', id::text, title FROM ${C}.pages WHERE seo_image_id = $1 OR html LIKE $2
     UNION ALL SELECT 'category', id::text, name FROM ${C}.categories WHERE seo_image_id = $1
     UNION ALL SELECT 'settings', key, key FROM ${C}.settings WHERE value::text LIKE $2`,
    [m.id, pattern],
  );
  return rows.map((r) => ({
    type: r.type,
    id: r.type === "settings" ? r.id : Number(r.id),
    title: r.title,
  }));
}
