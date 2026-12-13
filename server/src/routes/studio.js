import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { can } from "../auth/permissions.js";
import { audit } from "../audit.js";
import { StudioJob, getSettings } from "../models/index.js";
import { httpError, parseBody, route } from "./validate.js";
import { addPieceShot, applyStudioJob, colourOptions, remakeShot, retryStudioJob, startColourJobs, startJobColours, startStudioJob, studioStatus } from "../studio/studio.js";
import { CATEGORIES } from "../studio/copywriter.js";

// The photo studio for the staff app: start a job from uploaded photos, follow it, try failed parts
// again, and apply the checked photos and write-up to a style (or a new draft style).

const id = z.string().refine((value) => mongoose.isValidObjectId(value), "an id");
const word = z.string().trim().max(60);
const colourWord = z.string().trim().min(2).max(40).regex(/^[\p{L} -]+$/u, "a colour name in words, like black or camel");

export function createStudioRouter({ config, services }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;
  router.param("jobId", (req, res, next, value) => (mongoose.isValidObjectId(value) ? next() : next(httpError(404, "Not found", "NOT_FOUND"))));

  async function loadJob(req) {
    const job = await StudioJob.findOne({ _id: req.params.jobId, tenantId });
    if (!job) throw httpError(404, "Studio job not found", "NOT_FOUND");
    return job;
  }

  router.get("/api/studio/status", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    res.json(await studioStatus({ tenantId, config, services }));
  }));

  router.get("/api/studio/jobs", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    const jobs = await StudioJob.find({ tenantId }).sort({ createdAt: -1 }).limit(80);
    res.json({ jobs: jobs.map((job) => job.toJSON()), ready: await studioStatus({ tenantId, config, services }) });
  }));

  router.get("/api/studio/jobs/:jobId", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    res.json({ job: (await loadJob(req)).toJSON() });
  }));

  router.post("/api/studio/jobs", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const body = parseBody(
      z.object({
        images: z.array(z.string().max(500)).min(1).max(4),
        notes: z.string().trim().max(600).default(""),
        styleId: id.optional(),
        // From a supplier's catalogue photo, before the pieces arrive: the style becomes a pre-order.
        preorder: z.boolean().default(false),
        // images: the front first, then the back. modelCount: how many AI model shots (0-6); modelEngine:
        // who makes them ("compare": one Gemini and one Photoroom shot, to choose between them).
        extras: z
          .object({ model: z.boolean().default(false), modelCount: z.number().int().min(0).max(6).default(1), modelEngine: z.enum(["gemini", "photoroom", "compare"]).optional(), ghost: z.boolean().default(false), separates: z.boolean().default(false), detail: z.boolean().default(false), piece: z.boolean().default(false) })
          .default({ model: false, modelCount: 1, ghost: false }),
        // plain: false = no cut-out photos (white, backdrop), for a supplier's collage.
        plain: z.boolean().default(true),
        // What the piece is (the model photos and the write-up follow it), and its other colours: each a
        // name and a photo of that colour, made from this piece's photos once it is applied to a style.
        pieceType: z.enum(["", "top", "bottom", "dress", "set", "layer"]).default(""),
        styling: z.string().trim().max(300).default(""),
        colours: z.array(z.object({ colour: colourWord, image: z.string().max(500) })).max(8).default([]),
        // Bulk import from a supplier's pictures: make the draft style by itself when the photos are done.
        // colour + design: one of several colours shown in the same picture, each its own piece.
        draft: z
          .object({
            sizes: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, "a size in letters and digits only, like M, XL, 32 or FREE")).min(1).max(15),
            colour: z.string().trim().max(40).default(""),
            design: z.string().trim().toUpperCase().regex(/^([A-Z0-9][A-Z0-9-]{0,23})?$/, "a design code: letters, digits and dashes").default(""),
          })
          .optional(),
      }),
      req,
    );
    const settings = await getSettings(tenantId);
    const extras = { ...body.extras, plain: body.plain, modelEngine: body.extras.modelEngine || settings.studio?.modelEngine || "gemini" };
    const job = await startStudioJob({ tenantId, config, services, sources: body.images, notes: body.notes, extras, styleId: body.styleId || null, preorder: body.preorder, draft: body.draft || null, pieceType: body.pieceType, styling: body.styling, colours: body.colours, by: req.user?.name || "" });
    await audit({ req, action: "studio.start", meta: { studioJobId: job._id, photos: body.images.length, extras: body.extras, plain: body.plain, draft: Boolean(body.draft), pieceType: body.pieceType, styling: body.styling, colours: body.colours.map((row) => row.colour) } });
    res.status(201).json({ job: job.toJSON() });
  }));

  // "Add colours" to a live piece: its photos (and what each is), then one job per new colour.
  router.get("/api/studio/colours/:styleId", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.styleId)) throw httpError(404, "Style not found", "NOT_FOUND");
    res.json(await colourOptions({ tenantId, styleId: req.params.styleId }));
  }));

  router.post("/api/studio/colours", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const body = parseBody(
      z.object({
        styleId: id,
        // Each colour: its name and the box staff drew round it in the supplier's picture (uploaded).
        colours: z.array(z.object({ colour: z.string().trim().min(2).max(40).regex(/^[\p{L} -]+$/u, "a colour name in words, like black or camel"), image: z.string().max(500) })).min(1).max(8),
        // The live piece's photos to make in each new colour (its model photos, the piece alone...).
        photos: z.array(z.string().max(500)).min(1).max(6),
      }),
      req,
    );
    const jobs = await startColourJobs({ tenantId, config, services, styleId: body.styleId, colours: body.colours, photos: body.photos, by: req.user?.name || "" });
    await audit({ req, action: "studio.colours", meta: { styleId: body.styleId, colours: body.colours.map((row) => row.colour), photos: body.photos.length, studioJobIds: jobs.map((job) => job._id) } });
    res.status(201).json({ jobs: jobs.map((job) => job.toJSON()) });
  }));

  // The piece on its own (no model), for the website's rail, added to a piece already made.
  router.post("/api/studio/jobs/:jobId/piece", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const job = await addPieceShot({ tenantId, config, services, job: await loadJob(req) });
    await audit({ req, action: "studio.piece", meta: { studioJobId: job._id } });
    res.json({ job: job.toJSON() });
  }));

  // "Add colours": one photo made again.
  router.post("/api/studio/jobs/:jobId/remake", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const { key } = parseBody(z.object({ key: z.string().trim().min(1).max(40) }), req);
    const job = await remakeShot({ tenantId, config, services, job: await loadJob(req), key });
    await audit({ req, action: "studio.remake", meta: { studioJobId: job._id, key } });
    res.json({ job: job.toJSON() });
  }));

  router.post("/api/studio/jobs/:jobId/retry", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const job = await retryStudioJob({ tenantId, services, job: await loadJob(req) });
    res.json({ job: job.toJSON() });
  }));

  router.post("/api/studio/jobs/:jobId/apply", requireAuth(), requirePermission("catalog:write", "studio:use"), route(async (req, res) => {
    const body = parseBody(
      z
        .object({
          styleId: id.optional(),
          newStyle: z
            .object({
              code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "a style code like DRS-014"),
              sizes: z.array(z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/, "a size in letters and digits only, like M, XL, 32 or FREE")).min(1).max(15),
              price: z.number().min(1).max(1_000_000),
            })
            .optional(),
          images: z.array(z.string().max(500)).max(10).default([]),
          name: z.string().trim().min(2).max(120).optional(),
          category: z.enum(CATEGORIES).optional(),
          description: z.string().max(2000).optional(),
          outfitPart: z.enum(["", "dress", "top", "bottom", "layer", "other"]).optional(),
          highlights: z.array(z.string().trim().max(80)).max(6).optional(),
          altText: z.string().max(300).optional(),
          instagramCaption: z.string().max(2200).optional(),
          hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, "a hashtag without spaces").transform((value) => value.replace(/^#/, ""))).max(30).optional(),
          attributes: z.object({ colour: word, fabric: word, neckline: word, sleeve: word, fit: word, pattern: word, occasion: z.array(word).max(6) }).partial().optional(),
        })
        .refine((value) => Boolean(value.styleId) !== Boolean(value.newStyle), "Choose a style, or give a code, sizes and price for a new one"),
      req,
    );
    // Staff with the studio only can make a new draft style; changing an existing style needs catalog:write.
    if (body.styleId && !can(req.user.role, "catalog:write")) throw httpError(403, "Your role can make a new draft style from the studio; ask a manager to change an existing style.", "FORBIDDEN");
    const job = await loadJob(req);
    const { styleId, newStyle, images, ...fields } = body;
    const style = await applyStudioJob({ tenantId, job, styleId, newStyle: newStyle && { code: newStyle.code, sizes: newStyle.sizes, pricePaise: Math.round(newStyle.price * 100) }, images, fields });
    await audit({ req, action: "studio.apply", meta: { studioJobId: job._id, styleId: style._id, created: Boolean(newStyle), photos: images.length } });
    // The other colours given with the piece start now, from the photos just put on it.
    const colours = await startJobColours({ tenantId, config, services, job, style, by: req.user?.name || "" });
    if (colours.started) await audit({ req, action: "studio.colours", meta: { styleId: style._id, colours: job.colours.map((row) => row.colour), studioJobId: job._id } });
    res.json({ style: { _id: style._id, code: style.code, name: style.name, status: style.status }, colours });
  }));

  return router;
}
