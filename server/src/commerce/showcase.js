import path from "node:path";
import { stat, rename, writeFile } from "node:fs/promises";
import mongoose from "mongoose";
import sharp from "sharp";
import { Style, getSettings } from "../models/index.js";
import { StudioJob } from "../models/Studio.js";
import { shopCatalog } from "./shop.js";
import { mediaBase, mediaFile } from "../studio/studio.js";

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
export async function clearImage(config, url, { wait = true } = {}) {
  const media = mediaFile(config, url);
  if (!media || !(await exists(media.file))) return "";
  const dir = path.resolve(config.UPLOAD_DIR);
  const name = `clear-v2-${media.name.replace(/\.[a-z]+$/i, "")}.png`;
  const out = path.join(dir, name);
  const none = `${out}.none`;
  const url2 = `${mediaBase(config)}/media/${name}`;
  if (await exists(out)) return url2;
  if (await exists(none)) return "";
  if (!making.has(out)) {
    const work = (clearing = clearing.then(() => makeClear(media.file, out, none)).catch(() => {})).finally(() => making.delete(out));
    making.set(out, work);
  }
  if (!wait) return "";
  await making.get(out);
  return (await exists(out)) ? url2 : "";
}
async function makeClear(file, out, none) {
  const { data, info } = await sharp(file).rotate().removeAlpha().resize({ width: 900, withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const at = (i, c) => data[i * 3 + c];
  const lo = (i) => Math.min(at(i, 0), at(i, 1), at(i, 2));
  const chroma = (i) => Math.max(at(i, 0), at(i, 1), at(i, 2)) - lo(i);
  // Only the studio white itself: a cream, ivory or off-white piece sits below this (its brightest
  // channel may reach 250, its weakest stays lower), so the clearing stops at its edge and never
  // walks into it through small steps, as the looser "pale" rule of onWhite does.
  const pale = (i) => lo(i) >= 246 && chroma(i) <= 6;
  const near = (a, b) => Math.abs(at(a, 0) - at(b, 0)) <= 4 && Math.abs(at(a, 1) - at(b, 1)) <= 4 && Math.abs(at(a, 2) - at(b, 2)) <= 4;
  const clear = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const neighbours = (i) => {
    const x = i % w;
    return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1];
  };
  // 1. The backdrop, from the edges in.
  let tail = 0;
  const seed = (i) => {
    if (!clear[i] && pale(i)) (clear[i] = 1), (queue[tail++] = i);
  };
  for (let x = 0; x < w; x++) (seed(x), seed((h - 1) * w + x));
  for (let y = 0; y < h; y++) (seed(y * w), seed(y * w + w - 1));
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && pale(n) && near(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  // 1b. A floor that shades softly to grey, and a soft floor shadow: from what is cleared, on through
  // colourless pixels that change hardly at all from one to the next. A piece's edge is a sharp step and
  // a cream piece has colour, so neither is crossed.
  // Smooth, too: a floor or a shadow has no texture over a few pixels, where knit or woven fabric does.
  const smooth = (i, r = 2, most = 5) => {
    const x = i % w;
    const y = (i - x) / w;
    let min = 255;
    let max = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const v = lo(yy * w + xx);
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return max - min <= most;
  };
  const soft = (i) => lo(i) >= 200 && chroma(i) <= 6 && smooth(i);
  const gentle = (a, b) => Math.abs(at(a, 0) - at(b, 0)) <= 2 && Math.abs(at(a, 1) - at(b, 1)) <= 2 && Math.abs(at(a, 2) - at(b, 2)) <= 2;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && soft(n) && gentle(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  // 1c. Shaded backdrop next to the piece and the core of a floor shadow: grey with no colour at all,
  // where even a cream or ivory piece has a little. A pure white piece is grey with no colour too: if
  // this would take away a large part of what is left, it is the piece, and the step is undone.
  const before = tail;
  // (smooth here too, over a smaller patch: the lit edge of an ivory piece can be as grey, but it is never flat)
  // A shadow can also fall off steeply, but evenly: a ramp with no bumps along it.
  const ramp = (i) => {
    const x = i % w;
    if (x < 1 || x >= w - 1 || i < w || i >= w * (h - 1)) return false;
    return Math.abs(lo(i - 1) + lo(i + 1) - 2 * lo(i)) <= 3 && Math.abs(lo(i - w) + lo(i + w) - 2 * lo(i)) <= 3;
  };
  const grey = (i) => lo(i) >= 150 && chroma(i) <= 4 && (smooth(i, 1, 6) || ramp(i));
  const close = (a, b) => Math.abs(lo(a) - lo(b)) <= 6;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && grey(n) && close(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  if (tail - before > (w * h - before) * 0.2) {
    for (let k = before; k < tail; k++) clear[queue[k]] = 0;
    tail = before;
  }
  let cleared = tail;
  // A photo whose edges are not a plain backdrop (a room, a street): leave it to the blend.
  if (cleared < w * h * 0.2) {
    await writeFile(none, "");
    return;
  }
  // 2. Enclosed gaps (between a sleeve and the body, between the legs): backdrop grey that no step above
  // could reach, if big enough to be a gap and not so big it could be a grey piece itself.
  const seen = new Uint8Array(w * h);
  const minGap = Math.round(w * h * 0.0015);
  const maxGap = Math.round(w * h * 0.06);
  for (let start = 0; start < w * h; start++) {
    if (clear[start] || seen[start] || !grey(start)) continue;
    let n0 = 0;
    seen[start] = 1;
    queue[n0++] = start;
    for (let head = 0; head < n0; head++) {
      const i = queue[head];
      for (const n of neighbours(i)) if (n >= 0 && !seen[n] && !clear[n] && grey(n) && close(i, n)) (seen[n] = 1), (queue[n0++] = n);
    }
    if (n0 < minGap || n0 > maxGap) continue;
    for (let k = 0; k < n0; k++) clear[queue[k]] = 1;
    cleared += n0;
  }
  // 3. The edge. Its pixels are part piece, part white backdrop (a light rim on the wall if kept as they
  // are): each takes the colour of the piece just inside it, and shows as much as it is not white.
  // Against a piece too pale to tell from the white, the edge is just pulled in a pixel.
  const far = new Uint8Array(w * h).fill(255);
  let n1 = 0;
  for (let i = 0; i < w * h; i++) if (clear[i]) (far[i] = 0), (queue[n1++] = i);
  for (let head = 0; head < n1; head++) {
    const i = queue[head];
    if (far[i] >= 3) continue;
    for (const n of neighbours(i)) if (n >= 0 && far[n] === 255) (far[n] = far[i] + 1), (queue[n1++] = n);
  }
  const alpha = Buffer.alloc(w * h, 255);
  const colour = Buffer.from(data);
  for (let i = 0; i < w * h; i++) {
    if (clear[i]) {
      alpha[i] = 0;
      continue;
    }
    if (far[i] > 2) continue;
    const x = i % w;
    const y = (i - x) / w;
    const inside = [0, 0, 0];
    let count = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || far[yy * w + xx] <= 2) continue;
        for (let c = 0; c < 3; c++) inside[c] += at(yy * w + xx, c);
        count++;
      }
    }
    const piece = inside.map((sum) => sum / Math.max(count, 1));
    const telling = [0, 1, 2].filter((c) => 255 - piece[c] >= 24);
    if (!count || !telling.length) {
      if (far[i] === 1) alpha[i] = 0;
      continue;
    }
    const share = telling.reduce((sum, c) => sum + (255 - at(i, c)) / (255 - piece[c]), 0) / telling.length;
    // (mostly piece: kept whole, or the lighter bumps of a pale knit would read as part white)
    if (share >= 0.75) continue;
    alpha[i] = Math.round(255 * Math.max(0, share));
    for (let c = 0; c < 3; c++) colour[i * 3 + c] = Math.round(piece[c]);
  }
  // 4. Within three pixels of the cut, what is still light and grey (a backdrop rim, the edge of a
  // shadow) fades out by how light it is; colour and anything darker stay as they are.
  for (let i = 0; i < w * h; i++) {
    if (far[i] > 0 && far[i] <= 3 && chroma(i) <= 8 && lo(i) >= 220) alpha[i] = Math.min(alpha[i], Math.max(0, (252 - lo(i)) * 8));
  }
  // (blur hands back three channels: keep one, or the rows no longer line up with the photo)
  // Softened inwards only: spread outwards, it would show the cleared white pixels as a faint rim.
  const edge = await sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).blur(0.6).extractChannel(0).raw().toBuffer();
  for (let i = 0; i < w * h; i++) edge[i] = Math.min(edge[i], alpha[i]);
  const tmp = `${out}.${process.pid}.tmp`;
  await sharp(colour, { raw: { width: w, height: h, channels: 3 } })
    .joinChannel(edge, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer()
    .then((png) => sharp(png).trim({ threshold: 1 }).resize({ height: 1100, withoutEnlargement: true }).png({ compressionLevel: 9 }).toFile(tmp))
    .then(() => rename(tmp, out));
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

/** The rail and the looks; with `only` (a style code), just that piece's look, for its own page. */
export async function showcase({ tenantId, config, only = "" }) {
  const { styles } = await shopCatalog({ tenantId, sort: "new" });
  // The pieces staff chose to lead the home page come first, in their order; the rest stay newest first.
  const first = ((await getSettings(tenantId)).shop?.heroFirst || []).map((code) => String(code).toUpperCase());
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

  // The rail: pieces with a hanger cut-out first (they hang best), newest first within each. Never a
  // model photo: a piece made in the studio hangs only with a photo of the piece alone (a cut-out, ghost,
  // clean white or the piece-alone shot); one with only model photos stays off until it has one. A piece
  // with photos from elsewhere (no studio job) hangs its first photo.
  const rail = only ? [] : [...onSale]
    .filter((style) => {
      const found = photos.get(style.code);
      return !found || Boolean(found.hang || found.flat);
    })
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
      // On the piece's own page: the model photos of its other colours, so its ring turns through them.
      ...(only ? { colours: ((style.design && designs.get(style.design)) || []).filter((row) => row.code !== style.code && row.inStock && photos.get(row.code)?.models?.length).map((row) => ({ code: row.code, name: row.name, slug: row.slug, colour: row.colour, pricePaise: row.pricePaise, photos: photos.get(row.code).models })) } : {}),
    });
    if (looks.length >= LOOKS_MAX) break;
  }
  const all = [...rail, ...looks.flatMap((look) => look.pieces)];
  await addClear(config, [...all, ...all.flatMap((row) => row.colours || [])]);
  return { rail, looks };
}
