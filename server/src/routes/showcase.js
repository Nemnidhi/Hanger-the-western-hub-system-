import express from "express";
import { route } from "./validate.js";
import { HERO_MAX, heroOptions, showcase } from "../commerce/showcase.js";
import { requireAuth, requirePermission } from "../auth/middleware.js";

// The website home page's rail of pieces and its "Try the Look" lookbook. Public, read only.
export function createShowcaseRouter({ config }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;
  router.get(
    "/api/shop/showcase",
    route(async (req, res) => {
      // ?piece=<style code>: only that piece's look (its model photos), for the piece's own page.
      const piece = typeof req.query.piece === "string" && /^[A-Za-z0-9-]{1,40}$/.test(req.query.piece) ? req.query.piece.toUpperCase() : "";
      res.json(await showcase({ tenantId, config, only: piece }));
    }),
  );
  // For the staff app's picker: the pieces that can stand in the home page's ring.
  router.get(
    "/api/showcase/hero-options",
    requireAuth(),
    requirePermission("settings:read"),
    route(async (req, res) => {
      res.json({ max: HERO_MAX, options: await heroOptions({ tenantId, config }) });
    }),
  );
  return router;
}
