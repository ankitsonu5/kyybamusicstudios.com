import { Router } from "express";
import { z } from "zod";
import { db } from "../db.ts";

export const forms = Router();

// Accepts submissions from the migrated contact / inquiry forms (previously
// Fluent Forms on WordPress). Stores every field as JSON.
const body = z.object({
  page: z.string().max(300).default(""),
  fields: z.record(z.string().max(100), z.union([z.string().max(5000), z.array(z.string().max(500)).max(50)])),
  // Honeypot — real users never fill this in.
  website: z.string().max(0).optional(),
});

forms.post("/:form", (req, res) => {
  const form = req.params.form.replace(/[^a-z0-9_-]/gi, "").slice(0, 60);
  const parsed = body.safeParse(req.body);
  if (!form || !parsed.success) return res.status(400).json({ error: "Invalid submission" });
  const { fields, page } = parsed.data;
  if (Object.keys(fields).length === 0 || Object.keys(fields).length > 60) return res.status(400).json({ error: "Invalid submission" });
  db.prepare("INSERT INTO form_submissions (form, page, data, ip) VALUES (?, ?, ?, ?)").run(form, page, JSON.stringify(fields), req.ip ?? "");
  res.status(201).json({ ok: true, message: "Thanks — we'll be in touch shortly." });
});
