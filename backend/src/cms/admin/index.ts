// /api/admin — the CMS admin API (docs/ADMIN_API.md). Session cookie auth,
// CSRF on every write, role checks per route.
import express, { Router } from "express";
import { cmsErrorHandler } from "../http.ts";
import { loadSession, requireAuth, requireCsrf } from "../auth.ts";
import { authRoutes } from "./auth.ts";
import { contentRoutes } from "./content.ts";
import { mediaRoutes } from "./media.ts";
import { adminOnlyRoutes } from "./users.ts";
import { scheduleRoutes } from "./schedule.ts";

export const cmsAdmin = Router();
cmsAdmin.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  next();
});
// Post and page HTML can be large (the global JSON limit is 100 kB).
cmsAdmin.use(express.json({ limit: "5mb" }));
cmsAdmin.use(loadSession);
cmsAdmin.use(requireCsrf);
cmsAdmin.use("/auth", authRoutes);
cmsAdmin.use(requireAuth);
cmsAdmin.use(contentRoutes);
cmsAdmin.use(mediaRoutes);
cmsAdmin.use(scheduleRoutes);
cmsAdmin.use(adminOnlyRoutes);
cmsAdmin.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});
cmsAdmin.use(cmsErrorHandler);
