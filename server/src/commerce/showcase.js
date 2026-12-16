import path from "node:path";
import { Worker } from "node:worker_threads";
import { readdir, rm, stat, rename, writeFile } from "node:fs/promises";
import mongoose from "mongoose";
import sharp from "sharp";
import { Style, getSettings } from "../models/index.js";
import { StudioJob } from "../models/Studio.js";
import { shopCatalog } from "./shop.js";
import { mediaBase, mediaFile } from "../studio/studio.js";
import { raiseAlert, resolveAlert } from "../alerts/alerts.js";
import { PATCH } from "./clear.js";
import { outlinerFromConfig } from "../studio/outline.js";
import { readFile } from "node:fs/promises";

// The website's home page showcase: "the rail" (the pieces in stock hanging side by side on one rail,
// from the photo studio's cut-outs, which keep the hanger) and "Try the Look" (the AI model photos
// staff chose for a piece, with the piece and what it pairs with, to buy one piece or the whole look).
// Only photos staff ticked "Use" on are shown: an AI photo is on the website only after a person
// checked it matches the real piece.

// The website hangs a rail per category, one hanger per design, with no limit (photos past the first
// few load as she scrolls).
const LOOKS_MAX = 12;
// The home page's ring of models: at most this many, so they stand apart instead of crowding.
export const HERO_MAX = 8;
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

// Paints a product photo's backdrop white: spreads in from the edges through pale, nearly colourless
// pixels that change only a little from one to the next (a plain or softly shaded backdrop), and stops
// at the piece (a camel or cream piece has colour; an edge is a bigger step). Already on white: as is.
async function onWhite(file, width) {
  const { data, info } = await sharp(file).removeAlpha().resize({ width }).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const image = () => sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const white = (i) => data[i * 3] >= 250 && data[i * 3 + 1] >= 250 && data[i * 3 + 2] >= 250;
  if ([0, w - 1, (h - 1) * w, h * w - 1].every(white)) return image();
  const pale = (i) => {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    return r + g + b >= 3 * 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 26;
  };
  const near = (a, b) => Math.abs(data[a * 3] - data[b * 3]) <= 7 && Math.abs(data[a * 3 + 1] - data[b * 3 + 1]) <= 7 && Math.abs(data[a * 3 + 2] - data[b * 3 + 2]) <= 7;
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const seed = (i) => {
    if (!seen[i] && pale(i)) {
      seen[i] = 1;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < w; x++) (seed(x), seed((h - 1) * w + x));
  for (let y = 0; y < h; y++) (seed(y * w), seed(y * w + w - 1));
  while (head < tail) {
    const i = queue[head++];
    const x = i % w;
    for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]) {
      if (n >= 0 && !seen[n] && pale(n) && near(i, n)) {
        seen[n] = 1;
        queue[tail++] = n;
      }
    }
  }
  for (let i = 0; i < w * h; i++) if (seen[i]) data[i * 3] = data[i * 3 + 1] = data[i * 3 + 2] = 255;
  return image();
}

// One see-through copy at a time: the server has one processor, and the shop's own requests come first.
let clearing = Promise.resolve();

/** Settles when every see-through copy asked for so far is made (for tests: a new piece's rail wait). */
export async function whenCopiesMade() {
  let last;
  while (last !== clearing) {
    last = clearing;
    await last;
  }
}

/** makeClear (clear.js) on a thread of its own; settles when the thread ends, with what it reported ({} if nothing). */
function makeClearOffThread(file, out, none, frame, check = "", guard = null) {
  return new Promise((resolve) => {
    let made = {};
    const worker = new Worker(new URL("./clear-worker.js", import.meta.url), { workerData: { file, out, none, frame, check, guard } });
    worker.on("message", (message) => (made = message || {}));
    worker.on("error", () => {});
    worker.on("exit", () => resolve(made));
  });
}

/**
 * A photo whose backdrop could not be cleared without leaving a patch (it would show as a white blotch
 * beside the model on the website): it gets no see-through copy, so the website shows it plain, and the
 * owner is told which piece, to look at it.
 */
async function reportPatch(config, source, name, patch) {
  if (!(patch >= PATCH) || !config.TENANT_ID) return;
  const tenantId = config.TENANT_ID;
  const style = await Style.findOne({ tenantId, images: mongoose.trusted({ $regex: source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") }) }, { code: 1, name: 1 }).lean();
  const which = style ? `${style.code} (${style.name})` : "a piece";
  await raiseAlert({
    tenantId,
    key: `photo-patch:${name}`,
    kind: "system",
    title: `A website photo of ${which} could not be cut out cleanly`,
    detail: `Its backdrop could not be cleared without leaving a white patch (${(patch * 100).toFixed(1)}% of the photo), so the website shows that photo plain, without a see-through copy: no white blotch, but it does not stand on the wall like the others. The photo: ${mediaBase(config)}/media/${source}. To fix it, remake or replace that photo in Catalogue.`,
  });
}

/**
 * The recheck: every see-through copy already made is measured for a patch of backdrop left behind
 * (once per copy: a .checked marker beside it, newer than the copy). One with a patch is made again,
 * with the clearing's second try at tinted corners and gaps; if a patch still shows, the copy is taken
 * away (the website shows the photo plain) and the owner told. A copy put right clears its alert.
 * The worker runs it every hour: new copies are checked as they are made, this catches the rest.
 * Returns what it did, for the log and the tests.
 */
export async function recheckCopies({ config }) {
  const dir = path.resolve(config.UPLOAD_DIR);
  const files = await readdir(dir).catch(() => []);
  const names = new Set(files);
  const done = { checked: 0, remade: 0, removed: 0 };
  for (const name of files) {
    const match = /^(clear-v2|frame-v1)-(.+)\.png$/.exec(name);
    if (!match) continue;
    const out = path.join(dir, name);
    const marker = `${out}.checked`;
    const made = await stat(out).catch(() => null);
    const checked = await stat(marker).catch(() => null);
    if (!made || (checked && checked.mtimeMs >= made.mtimeMs)) continue;
    done.checked++;
    // (a ring copy keeps the outline it was made with, measured and remade with it; the recheck never asks Gemini for a new one)
    const guard = match[1] === "frame-v1" ? await readFile(`${out}.outline.json`, "utf8").then((text) => JSON.parse(text), () => null) : null;
    const { patch } = await makeClearOffThread("", "", "", false, out, guard);
    if (patch >= PATCH) {
      const source = [".jpg", ".jpeg", ".png", ".webp"].map((ext) => `${match[2]}${ext}`).find((file) => names.has(file));
      if (!source) continue;
      const none = `${out}.none`;
      const again = await makeClearOffThread(path.join(dir, source), out, none, match[1] === "frame-v1", "", guard);
      if (await exists(none)) {
        await rm(out, { force: true });
        await reportPatch(config, source, name, again?.patch || patch);
        done.removed++;
        continue;
      }
      done.remade++;
    }
    if (config.TENANT_ID) await resolveAlert({ tenantId: config.TENANT_ID, key: `photo-patch:${name}`, by: "recheck" });
    await writeFile(marker, "");
  }
  return done;
}

/** The worker's job for the hourly recheck. */
export function createShowcaseHandlers({ config, logger }) {
  return {
    async "showcase.recheckCopies"() {
      const done = await recheckCopies({ config });
      if (done.remade || done.removed) logger?.info?.(done, "see-through copies rechecked");
    },
  };
}

/**
 * Whether the see-through copy of a photo is still to be made: a photo of the shop's own with neither a
 * copy nor a "cannot be cleared" marker yet. A photo from elsewhere never gets one, so it is not waiting.
 */
async function clearPending(config, url, { frame = false } = {}) {
  const media = mediaFile(config, url);
  if (!media || !(await exists(media.file))) return false;
  const out = path.join(path.resolve(config.UPLOAD_DIR), `${frame ? "frame-v1" : "clear-v2"}-${media.name.replace(/\.[a-z]+$/i, "")}.png`);
  return !(await exists(out)) && !(await exists(`${out}.none`));
}

/**
 * The model's rough outline in a ring photo (studio/outline.js), so its see-through copy never cuts into
 * a white piece on the white wall. Asked of Gemini once per photo and kept beside the copy
 * (<copy>.outline.json, "null" when its answer was no usable outline); without a Gemini key, or when
 * Gemini does not answer (nothing kept then), the copy is made as before.
 */
async function modelOutline(config, file, out) {
  const saved = `${out}.outline.json`;
  const known = await readFile(saved, "utf8").then((text) => JSON.parse(text), () => undefined);
  if (known !== undefined) return known;
  const outliner = (modelOutline.make || outlinerFromConfig)(config);
  if (!outliner) return null;
  // Gemini now and then answers with an outline that is no use (the tracksuit's first answer, 12-16) and
  // gets it right when asked again: once more, then the copy is made without one.
  let points = await outliner.outline(file).catch(() => undefined);
  if (points === null) points = await outliner.outline(file).catch(() => undefined);
  if (points === undefined) return null;
  await writeFile(saved, JSON.stringify(points)).catch(() => {});
  return points;
}
// (tests stand in their own outliner here)
modelOutline.make = null;
export const setOutliner = (make) => (modelOutline.make = make);

/**
 * A see-through copy of a piece's photo on white, for pieces with no studio cut-out. Before this the
 * website laid the white photo on its grey wall with a "darken" blend, which hides the white but also
 * greys out any piece lighter than the wall: a cream or white piece went see-through. Here the backdrop
 * is cleared instead, in steps that each stop at a cream, ivory or off-white piece (they all have a
 * little colour; the studio white and its shadows have none): the white from the edges in, the floor
 * where it shades softly to grey, flat or evenly shaded grey (a shadow), and gaps the piece encloses.
 * The edge pixels, part piece and part white, take the piece's colour and show only as much as they
 * are not white, so no light rim shows on the wall.
 * Made once as clear-v2-<photo>.png; a photo it cannot clear (a busy background) gets a .none marker and
 * the website keeps the blend for it. With `wait` false (the website's requests) it only starts the work,
 * one photo at a time in the background, and answers "" until the copy is ready: a request never waits
 * on it, and the piece shows with the blend until then.
 */
export async function clearImage(config, url, { wait = true, frame = false } = {}) {
  const media = mediaFile(config, url);
  if (!media || !(await exists(media.file))) return "";
  const dir = path.resolve(config.UPLOAD_DIR);
  const name = `${frame ? "frame-v1" : "clear-v2"}-${media.name.replace(/\.[a-z]+$/i, "")}.png`;
  const out = path.join(dir, name);
  const none = `${out}.none`;
  // Its address carries when it was made (?v=), so a copy made again (a better cut) is a new address:
  // photos are cached as never changing, and a phone would otherwise keep the old copy for a month.
  const versioned = async () => {
    const made = await stat(out).catch(() => null);
    return made ? `${mediaBase(config)}/media/${name}?v=${Math.round(made.mtimeMs).toString(36)}` : "";
  };
  const ready = await versioned();
  if (ready) return ready;
  if (await exists(none)) return "";
  if (!making.has(out)) {
    const work = (clearing = clearing
      .then(async () => makeClearOffThread(media.file, out, none, frame, "", frame ? await modelOutline(config, media.file, out) : null))
      // (a photo the thread could not read at all gets the marker too: the rail never waits on it for good)
      .then(async (made) => ((await exists(out)) || (await exists(none)) ? reportPatch(config, media.name, name, made?.patch) : writeFile(none, "")))
      .catch(() => {})).finally(() => making.delete(out));
    making.set(out, work);
  }
  if (!wait) return "";
  await making.get(out);
  return versioned();
}

// A co-ord without a cut-out: its "top alone" over its "bottom alone", one photo on white, made once
// as studio-<job>-set-v2.jpg, so the rail shows the whole set and not just the top.
async function setImage(config, jobId, topUrl, bottomUrl) {
  const dir = path.resolve(config.UPLOAD_DIR);
  const name = `studio-${jobId}-set-v2.jpg`;
  const out = path.join(dir, name);
  const url = `${mediaBase(config)}/media/${name}`;
  if (await exists(out)) return url;
  const topFile = mediaFile(config, topUrl)?.file;
  const bottomFile = mediaFile(config, bottomUrl)?.file;
  if (!topFile || !bottomFile || !(await exists(topFile)) || !(await exists(bottomFile))) return "";
  if (!making.has(out)) {
    const tmp = `${out}.${process.pid}.tmp`;
    const width = 900;
    const trimmed = async (file, size) => sharp(await sharp(await onWhite(file, Math.round(size * 1.15))).trim({ background: "#ffffff", threshold: 10 }).toBuffer()).resize({ width: size }).toBuffer({ resolveWithObject: true });
    const work = Promise.all([trimmed(topFile, width), trimmed(bottomFile, Math.round(width * 0.62))])
      .then(([top, bottom]) => {
        const overlap = Math.round(top.info.height * 0.12);
        return sharp({ create: { width, height: top.info.height + bottom.info.height - overlap, channels: 3, background: "#ffffff" } })
          .composite([
            { input: bottom.data, left: Math.round((width - bottom.info.width) / 2), top: top.info.height - overlap },
            { input: top.data, left: 0, top: 0 },
          ])
          .jpeg({ quality: 86 })
          .toFile(tmp);
      })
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
    // A write-up only (photos made outside the studio) says nothing about the photos: the piece shows
    // as any piece with its own photos does, never dropped from the rail for want of a studio photo.
    if (!code || !(job.outputs || []).length) continue;
    const entry = found.get(code) || { hang: "", hangBack: "", flat: "", models: [] };
    if (cutouts && !entry.hang) {
      entry.hang = await railImage(config, job._id, 0);
      if (entry.hang && (job.sources || []).length > 1) entry.hangBack = await railImage(config, job._id, 1);
    }
    const chosen = imagesOf.get(code) || [];
    // Without a clean cut-out, the rail hangs a flat photo of the piece staff chose (a ghost mannequin,
    // the clean white, or a co-ord's top on its own), never a model photo.
    if (!entry.flat) {
      const picked = (job.outputs || []).filter((output) => output.status === "done" && output.url && chosen.includes(output.url) && (output.source ?? 0) === 0);
      const rank = (output) => (output.kind === "ghost" ? 0 : output.kind === "product" && output.part === "piece" ? 1 : output.kind === "white" ? 2 : output.kind === "product" && output.part === "top" ? 3 : 9);
      const best = picked.filter((output) => rank(output) < 9).sort((a, b) => rank(a) - rank(b))[0];
      const bottom = picked.find((output) => output.kind === "product" && output.part === "bottom");
      if (best?.kind === "product" && best.part === "top" && bottom) entry.flat = (await setImage(config, job._id, best.url, bottom.url)) || best.url;
      else if (best) entry.flat = best.url;
    }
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

const withPhotos = (style, photos) => ({ ...style, hang: photos?.hang || "", hangBack: photos?.hangBack || "", flat: photos?.flat || "", clear: "" });

/** Fills `clear` (a see-through copy of the photo the piece hangs as) on every piece with no cut-out. */
async function addClear(config, pieces) {
  const done = new Map();
  for (const row of pieces) {
    if (row.hang) continue;
    const source = row.flat || row.images?.[0] || "";
    if (!source) continue;
    if (!done.has(source)) done.set(source, await clearImage(config, source, { wait: false }));
    row.clear = done.get(source);
  }
}

/**
 * Fills `clears` (model photo -> its see-through copy, whole frame) on each look and colour row. The
 * ring stands a copy solid in front of the others; a photo with none yet (or a busy backdrop) keeps
 * the blend, which lets a darker figure behind show through it.
 */
async function addFrames(config, rows) {
  for (const row of rows) {
    const clears = {};
    for (const photo of row.photos || []) {
      const clear = await clearImage(config, photo, { wait: false, frame: true });
      if (clear) clears[photo] = clear;
    }
    row.clears = clears;
  }
}

/** The rail and the looks; with `only` (a style code), just that piece's look, for its own page. */
export async function showcase({ tenantId, config, only = "" }) {
  const { styles } = await shopCatalog({ tenantId, sort: "new" });
  // The pieces staff chose to lead the home page come first, in their order; the rest stay newest first.
  const shop = (await getSettings(tenantId)).shop || {};
  const first = (shop.heroFirst || []).map((code) => String(code).toUpperCase());
  const newest = new Map(styles.map((style, index) => [style.code, index]));
  const rank = (style) => (first.includes(style.code) ? first.indexOf(style.code) : first.length);
  const onSale = styles.filter((style) => (style.inStock || style.preorder) && style.images.length).sort((a, b) => rank(a) - rank(b));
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

  // The rail: one hanger per design (the colours of one article share a design code; the other colours
  // are a tap away in its colour tags). Never a model photo: a piece made in the studio hangs only with a
  // photo of the piece alone (a cut-out, ghost, clean white or the piece-alone shot); one with only model
  // photos stays off until it has one. A piece with photos from elsewhere (no studio job) hangs its first
  // photo. Staff's picks (Settings > Website > Home page rail) are the whole rail, in their order, each in
  // the colour they chose, or the next colour of that design that can hang when it sold out. With no
  // picks: every design that can hang, those with a hanger cut-out first, newest first.
  const designOf = (style) => style.design || style.code;
  const hangable = [...onSale]
    .filter((style) => {
      const found = photos.get(style.code);
      return !found || Boolean(found.hang || found.flat);
    })
    .sort((a, b) => Number(Boolean(photos.get(b.code)?.hang)) - Number(Boolean(photos.get(a.code)?.hang)) || (newest.get(a.code) ?? 0) - (newest.get(b.code) ?? 0));
  const firstOfDesign = new Map();
  for (const style of hangable) if (!firstOfDesign.has(designOf(style))) firstOfDesign.set(designOf(style), style);
  const railPicks = [...new Set((shop.railPieces || []).map((code) => String(code).toUpperCase()))];
  const allByCode = new Map(styles.map((style) => [style.code, style]));
  let railStyles = [...firstOfDesign.values()];
  if (railPicks.length) {
    const seen = new Set();
    railStyles = [];
    for (const code of railPicks) {
      const key = allByCode.has(code) ? designOf(allByCode.get(code)) : code;
      if (seen.has(key)) continue;
      const chosen = hangable.find((style) => style.code === code) || firstOfDesign.get(key);
      if (!chosen) continue;
      seen.add(key);
      railStyles.push(chosen);
    }
  }
  const rail = only ? [] : railStyles.map(piece);

  // The looks: a piece in stock with a model photo staff chose, and what it pairs with (in stock).
  const allLooks = [];
  for (const style of onSale) {
    const models = photos.get(style.code)?.models || [];
    if (only && style.code !== only) continue;
    if (!style.inStock || !models.length) continue;
    const partners = style.pairsWith.map((code) => byCode.get(code)).filter((row) => row && row.inStock && row.code !== style.code);
    allLooks.push({
      key: style.code,
      title: style.name,
      occasion: style.occasion[0] || "",
      figure: models[0],
      photos: models,
      pieces: [style, ...partners].slice(0, PIECES_MAX).map(piece),
      // On the piece's own page: the model photos of its other colours, so its ring turns through them.
      ...(only ? { colours: ((style.design && designs.get(style.design)) || []).filter((row) => row.code !== style.code && row.inStock && photos.get(row.code)?.models?.length).map((row) => ({ code: row.code, name: row.name, slug: row.slug, colour: row.colour, pricePaise: row.pricePaise, photos: photos.get(row.code).models })) } : {}),
    });
  }
  const looks = allLooks.slice(0, LOOKS_MAX);
  // The hero's ring: the pieces staff picked for it (Settings > Website), in their order, then the
  // newest looks until it holds HERO_MAX. A picked piece that sold out or lost its model photos has
  // no look, so it drops out and the newest take its place until staff change the picks.
  const picks = [...new Set((shop.heroRing || []).map((code) => String(code).toUpperCase()))];
  const byKey = new Map(allLooks.map((look) => [look.key, look]));
  const picked = picks.map((code) => byKey.get(code)).filter(Boolean);
  const hero = only
    ? []
    : [...picked, ...allLooks.filter((look) => !picks.includes(look.key)).sort((a, b) => (newest.get(a.key) ?? 0) - (newest.get(b.key) ?? 0))].slice(0, HERO_MAX);
  const shown = [...new Set([...looks, ...hero])];
  // A piece whose see-through copy is still being made (just put live) stays off the rail until it is
  // ready, about a minute: until then it would hang as its plain photo, white space and all, and look
  // small (DRS-007). Asking for its copy starts the work; the page asks again a minute later.
  await addClear(config, rail);
  const hung = [];
  for (const row of rail) if (row.hang || row.clear || !(await clearPending(config, row.flat || row.images?.[0] || ""))) hung.push(row);
  rail.splice(0, rail.length, ...hung);
  const all = [...new Set([...rail, ...shown.flatMap((look) => look.pieces)])];
  await addClear(config, [...all, ...all.flatMap((row) => row.colours || [])]);
  await addFrames(config, [...shown, ...shown.flatMap((look) => look.colours || [])]);
  return { rail, looks, hero };
}

/**
 * For the fitting room's form: code -> a see-through copy of the photo of the piece alone (the ghost,
 * clean white or piece-alone shot), so the piece sits on the form instead of a photo card. A piece
 * with no photo of itself alone, or no copy made yet, has none and keeps its photo.
 */
export async function formPhotos({ tenantId, config, styles }) {
  const photos = await studioPhotos({ tenantId, config, styles });
  const out = {};
  for (const style of styles) {
    const flat = photos.get(style.code)?.flat;
    if (!flat) continue;
    const clear = await clearImage(config, flat, { wait: false });
    if (clear) out[style.code] = clear;
  }
  return out;
}

/**
 * What staff can pick for the home page's rail: every design with a colour that can hang (in stock,
 * with a photo of the piece alone), newest first, each with its colours that can hang.
 */
export async function railOptions({ tenantId, config }) {
  const { styles } = await shopCatalog({ tenantId, sort: "new" });
  const onSale = styles.filter((style) => (style.inStock || style.preorder) && style.images.length);
  const photos = await studioPhotos({ tenantId, config, styles: onSale });
  const groups = new Map();
  for (const style of onSale) {
    const found = photos.get(style.code);
    if (found && !found.hang && !found.flat) continue;
    const key = style.design || style.code;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ code: style.code, name: style.name, colour: style.colour, category: style.category, pricePaise: style.pricePaise, photo: found?.hang || found?.flat || style.images[0], cutout: Boolean(found?.hang) });
  }
  return [...groups.entries()].map(([design, colours]) => ({ design, name: colours[0].name, category: colours[0].category, colours }));
}

/**
 * What staff can pick for the home page's ring: every piece in stock with a model photo they ticked
 * "Use" on, newest first, with that photo.
 */
export async function heroOptions({ tenantId, config }) {
  const { styles } = await shopCatalog({ tenantId, sort: "new" });
  const inStock = styles.filter((style) => style.inStock && style.images.length);
  const photos = await studioPhotos({ tenantId, config, styles: inStock });
  return inStock
    .filter((style) => photos.get(style.code)?.models?.length)
    .map((style) => ({ code: style.code, name: style.name, category: style.category, pricePaise: style.pricePaise, photo: photos.get(style.code).models[0] }));
}
