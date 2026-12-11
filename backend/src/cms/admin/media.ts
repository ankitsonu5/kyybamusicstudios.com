import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { pool, tx } from "../../db.ts";
import { C } from "../schema.ts";
import {
  HttpError,
  intId,
  like,
  list,
  notFound,
  paging,
  parse,
  str,
} from "../http.ts";
import { audit, requirePermission } from "../auth.ts";
import { revalidateSite } from "../revalidate.ts";
import {
  MAX_UPLOAD_BYTES,
  adminMedia,
  mediaFiles,
  mediaUsage,
  removeFiles,
  storeImage,
} from "../media.ts";

export const mediaRoutes = Router();
mediaRoutes.use("/media", requirePermission("content"));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 2000 },
});

type Row = Record<string, any>;
const withUsage = async (r: Row) => ({
  ...adminMedia(r)!,
  usedIn: await mediaUsage(r),
});

mediaRoutes.get("/media", async (req, res) => {
  const { page, pageSize, offset } = paging(req, 40, 100);
  const q = str(req, "q");
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER () AS total_count FROM ${C}.media
     WHERE ($1::text IS NULL OR alt ILIKE $1 OR filename ILIKE $1) ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
    [q ? like(q) : null, pageSize, offset],
  );
  const items = await Promise.all(rows.map(withUsage));
  res.json(
    list(items, rows[0] ? Number(rows[0].total_count) : 0, page, pageSize),
  );
});

mediaRoutes.get("/media/:id", async (req, res) => {
  const r = (
    await pool.query(`SELECT * FROM ${C}.media WHERE id = $1`, [intId(req)])
  ).rows[0];
  if (!r) throw notFound("Image");
  res.json(await withUsage(r));
});

mediaRoutes.post("/media", upload.single("file"), async (req, res) => {
  if (!req.file)
    throw new HttpError(400, "Choose an image to upload.", {
      file: "Choose an image to upload.",
    });
  const alt = parse(
    z.object({ alt: z.string().trim().max(500).default("") }),
    req.body,
  ).alt;
  const stored = await storeImage(
    req.file.buffer,
    req.file.originalname || "image",
  );
  try {
    const row = await tx(async (c) => {
      const r = (
        await c.query(
          `INSERT INTO ${C}.media (filename, alt, mime, filesize, width, height, sizes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [
            stored.filename,
            alt,
            stored.mime,
            stored.filesize,
            stored.width,
            stored.height,
            JSON.stringify(stored.sizes),
          ],
        )
      ).rows[0];
      await audit(
        c,
        req.adminUser!.id,
        "media.upload",
        "media",
        r.id,
        stored.filename,
      );
      return r;
    });
    res.status(201).json({ ...adminMedia(row)!, usedIn: [] });
  } catch (e) {
    await removeFiles(stored.files);
    throw e;
  }
});

mediaRoutes.patch("/media/:id", async (req, res) => {
  const id = intId(req);
  const { alt } = parse(
    z.object({ alt: z.string().trim().max(500) }),
    req.body,
  );
  const row = await tx(async (c) => {
    const r = (
      await c.query(
        `UPDATE ${C}.media SET alt = $1, updated_at = now() WHERE id = $2 RETURNING *`,
        [alt, id],
      )
    ).rows[0];
    if (!r) throw notFound("Image");
    await audit(c, req.adminUser!.id, "media.update", "media", id, r.filename);
    return r;
  });
  revalidateSite(); // alt text is printed on the website
  res.json(await withUsage(row));
});

mediaRoutes.delete("/media/:id", async (req, res) => {
  const id = intId(req);
  const row = await tx(async (c) => {
    const r = (
      await c.query(`SELECT * FROM ${C}.media WHERE id = $1 FOR UPDATE`, [id])
    ).rows[0];
    if (!r) throw notFound("Image");
    const usedIn = await mediaUsage(r, c);
    if (usedIn.length)
      throw new HttpError(
        409,
        "This image is still used. Remove it from these items first.",
        undefined,
        { usedIn },
      );
    await c.query(`DELETE FROM ${C}.media WHERE id = $1`, [id]);
    await audit(c, req.adminUser!.id, "media.delete", "media", id, r.filename);
    return r;
  });
  await removeFiles(mediaFiles(row));
  res.json({ ok: true });
});
