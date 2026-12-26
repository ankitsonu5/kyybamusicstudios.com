import { Router } from "express";
import { z } from "zod";
import { insertFormSubmission } from "../db.ts";
import { isNewsletterForm, kickMailer } from "../lib/mailer.ts";

export const forms = Router();

// Accepts submissions from the migrated contact / inquiry forms (previously
// Fluent Forms on WordPress). Stores every field as JSON.
const body = z.object({
  page: z.string().max(300).default(""),
  fields: z.record(z.string().max(100), z.union([z.string().max(5000), z.array(z.string().max(500)).max(50)])),
  // Honeypot — real users never fill this in.
  website: z.string().max(0).optional(),
});

forms.post("/:form", async (req, res) => {
  const form = req.params.form.replace(/[^a-z0-9_-]/gi, "").slice(0, 60);
  const parsed = body.safeParse(req.body);
  if (!form || !parsed.success) return res.status(400).json({ error: "Invalid submission" });
  const { fields: all, page } = parsed.data;
  // The honeypot may also arrive as a field: drop it, and quietly ignore bots that fill it in.
  const { website, ...fields } = all;
  if (typeof website === "string" ? website.trim() : website?.length)
    return res.status(201).json({ ok: true, message: "Thanks — we'll be in touch shortly." });
  if (Object.keys(fields).length === 0 || Object.keys(fields).length > 60) return res.status(400).json({ error: "Invalid submission" });
  const notify = !isNewsletterForm(form);
  await insertFormSubmission(form, page, fields, req.ip ?? "", { notify });
  if (notify) kickMailer();
  res.status(201).json({ ok: true, message: "Thanks — we'll be in touch shortly." });
});
