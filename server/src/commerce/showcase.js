import path from "node:path";
import { stat, rename } from "node:fs/promises";
import mongoose from "mongoose";
import sharp from "sharp";
import { Style } from "../models/index.js";
import { StudioJob } from "../models/Studio.js";
import { shopCatalog } from "./shop.js";
import { mediaBase } from "../studio/studio.js";

// The website's home page showcase: "the rail" (the pieces in stock hanging side by side on one rail,
// from the photo studio's cut-outs, which keep the hanger) and "Try the Look" (the AI model photos
// staff chose for a piece, with the piece and what it pairs with, to buy one piece or the whole look).
// Only photos staff ticked "Use" on are shown: an AI photo is on the website only after a person
// checked it matches the real piece.

const RAIL_MAX = 18;
const LOOKS_MAX = 12;
const PIECES_MAX = 3;
const trusted = (filter) => mongoose.trusted(filter);

// Photoroom's sandbox key stamps a watermark on every cut-out: those never go on the website. With
// the live key, cut-outs made from then on are clean (re-run the cut-out for older pieces).
// SHOWCASE_CUTOUTS=always shows them anyway (a local preview); never hides them.
export function cleanCutouts(config) {
  if (config.SHOWCASE_CUTOUTS === "always") return true;
  if (config.SHOWCASE_CUTOUTS === "never") return false;
  return Boolean(config.PHOTOROOM_API_KEY) && !String(config.PHOTOROOM_API_KEY).startsWith("sandbox_");
}

async function exists(file) {
  return Boolean(await stat(file).catch(() => null));
}

// The cut-out trimmed to the garment and its hanger, so the hook sits on the rail: made once from
// studio-<job>-cut-<n>.png and kept beside it as studio-<job>-rail-<n>.png.
const making = new Map();
async function railImage(config, jobId, n) {
  const dir = path.resolve(config.UPLOAD_DIR);
  const name = `studio-${jobId}-rail-${n}.png`;
  const out = path.join(dir, name);
  const url = `${mediaBase(config)}/media/${name}`;
  if (await exists(out)) return url;
  const cut = path.join(dir, `studio-${jobId}-cut-${n}.png`);
  if (!(await exists(cut))) return "";
  if (!making.has(out)) {
    const tmp = `${out}.${process.pid}.tmp`;
    const work = sharp(cut)
      .trim({ threshold: 8 })
      .resize({ height: 1100, withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toFile(tmp)
      .then(() => rename(tmp, out))
      .catch(() => {})
      .finally(() => making.delete(out));
    making.set(out, work);
  }
  await making.get(out);
  return (await exists(out)) ? url : "";
}

/** For each style code: the hanger cut-outs (front, back) and the model photos staff chose. */
async function studioPhotos({ tenantId, config, styles }) {
  const ids = await Style.find({ tenantId, code: trusted({ $in: styles.map((style) => style.code) }) }, { code: 1 }).lean();
  const codeOf = new Map(ids.map((row) => [String(row._id), row.code]));
  const jobs = ids.length
    ? await StudioJob.find({ tenantId, appliedTo: trusted({ $in: ids.map((row) => row._id) }) }, { appliedTo: 1, appliedAt: 1, outputs: 1, sources: 1 }).sort({ appliedAt: -1 }).lean()
    : [];
  const imagesOf = new Map(styles.map((style) => [style.code, style.images]));
  const cutouts = cleanCutouts(config);
  const found = new Map();
  for (const job of jobs) {
    const code = codeOf.get(String(job.appliedTo));
    if (!code) continue;
    const entry = found.get(code) || { hang: "", hangBack: "", models: [] };
    if (cutouts && !entry.hang) {
      entry.hang = await railImage(config, job._id, 0);
      if (entry.hang && (job.sources || []).length > 1) entry.hangBack = await railImage(config, job._id, 1);
    }
    const chosen = imagesOf.get(code) || [];
    for (const output of job.outputs || []) {
      if (output.kind === "model" && output.status === "done" && output.url && chosen.includes(output.url) && !entry.models.includes(output.url)) entry.models.push(output.url);
    }
    found.set(code, entry);
  }
  // In the order staff put the photos on the style.
  for (const [code, entry] of found) {
    const chosen = imagesOf.get(code) || [];
    entry.models.sort((a, b) => chosen.indexOf(a) - chosen.indexOf(b));
  }
  return found;
}

const withPhotos = (style, photos) => ({ ...style, hang: photos?.hang || "", hangBack: photos?.hangBack || "" });

/** The rail and the looks; with `only` (a style code), just that piece's look, for its own page. */
export async function showcase({ tenantId, config, only = "" }) {
  const { styles } = await shopCatalog({ tenantId, sort: "new" });
  const onSale = styles.filter((style) => (style.inStock || style.preorder) && style.images.length);
  const mine = only ? onSale.find((style) => style.code === only) : null;
  if (only && !mine) return { rail: [], looks: [] };
  const wanted = mine ? onSale.filter((style) => style.code === only || mine.pairsWith.includes(style.code) || (mine.design && style.design === mine.design)) : onSale;
  const photos = await studioPhotos({ tenantId, config, styles: wanted });
  const byCode = new Map(onSale.map((style) => [style.code, style]));
  // The same design in other colours (staff give the colours of one article one design code).
  const designs = new Map();
  for (const style of onSale) if (style.design) designs.set(style.design, [...(designs.get(style.design) || []), style]);
  const piece = (style) => {
    const colours = (style.design && designs.get(style.design)) || [];
    return { ...withPhotos(style, photos.get(style.code)), colours: colours.length > 1 ? colours.map((row) => withPhotos(row, photos.get(row.code))) : [] };
  };

  // The rail: pieces with a hanger cut-out first (they hang best), newest first within each.
  const rail = only ? [] : [...onSale]
    .sort((a, b) => Number(Boolean(photos.get(b.code)?.hang)) - Number(Boolean(photos.get(a.code)?.hang)))
    .slice(0, RAIL_MAX)
    .map(piece);

  // The looks: a piece in stock with a model photo staff chose, and what it pairs with (in stock).
  const looks = [];
  for (const style of onSale) {
    const models = photos.get(style.code)?.models || [];
    if (only && style.code !== only) continue;
    if (!style.inStock || !models.length) continue;
    const partners = style.pairsWith.map((code) => byCode.get(code)).filter((row) => row && row.inStock && row.code !== style.code);
    looks.push({
      key: style.code,
      title: style.name,
      occasion: style.occasion[0] || "",
      figure: models[0],
      photos: models,
      pieces: [style, ...partners].slice(0, PIECES_MAX).map(piece),
    });
    if (looks.length >= LOOKS_MAX) break;
  }
  return { rail, looks };
}
