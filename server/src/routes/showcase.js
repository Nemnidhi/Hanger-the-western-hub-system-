import express from "express";
import { route } from "./validate.js";
import { showcase } from "../commerce/showcase.js";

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
  return router;
}
