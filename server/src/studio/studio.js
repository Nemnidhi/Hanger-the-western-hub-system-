import path from "node:path";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import mongoose from "mongoose";
import { getSettings, Sku, Style, StudioJob } from "../models/index.js";
import { enqueue, RetryableError } from "../jobs/queue.js";
import { withTransaction } from "../db.js";
import { createStyle, updateStyle } from "../commerce/catalog.js";
import { nextStyleCode } from "../commerce/codes.js";
import { CATEGORIES } from "./copywriter.js";
import { GENERATED_KINDS, MODEL_POSES } from "./photoroom.js";
import { composeOnColour } from "./compose.js";
import { colourCheck, swatchOf } from "./colour.js";

// The photo studio's work: a studio job per piece, one queue job per photo kind and one for the
// write-up (so a slow AI model shot never holds up the clean photo), and "apply" to put the chosen
// photos and the checked write-up on a style.

const MAX_ATTEMPTS = 4;
// Claude takes images up to 5 MB each; the staff app shrinks photos before upload, this is the guard.
const COPY_IMAGE_LIMIT = 5 * 1024 * 1024;
const MEDIA_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const rupees = (paise) => `Rs ${(paise / 100).toLocaleString("en-IN")}`;

export function mediaBase(config) {
  return (config.PUBLIC_BASE_URL || `http://localhost:${config.PORT}`).replace(/\/$/, "");
}

/** The file behind one of our own /media URLs, or null (anything else is refused: no fetching other sites). */
export function mediaFile(config, url) {
  let pathname;
  try {
    pathname = new URL(url, "http://local").pathname;
  } catch {
    return null;
  }
  const match = /^\/media\/([A-Za-z0-9_-]+\.(jpg|jpeg|png|webp))$/.exec(pathname);
  return match ? { file: path.join(path.resolve(config.UPLOAD_DIR), match[1]), name: match[1], mediaType: MEDIA_TYPES[match[2]] } : null;
}

async function readSource(config, url) {
  const media = mediaFile(config, url);
  if (!media) throw Object.assign(new Error("The photo is not one of the shop's uploads"), { permanent: true });
  const buffer = await readFile(media.file).catch(() => null);
  if (!buffer) throw Object.assign(new Error("The uploaded photo is missing on the server"), { permanent: true });
  return { buffer, mediaType: media.mediaType, name: media.name };
}

// ---- Which service makes each photo, and what it costs ---------------------------------------------
// white / studio: the cut-out (Photoroom's cheap Remove Background) composed on our server; else a
//   Photoroom edit (or the development stand-in).
// model: Gemini (the default, about a third of Photoroom's price) or a Photoroom edit, per job.
// ghost: a Photoroom edit.

/** How a photo will be made with the services connected now: "cutout", "gemini", "edit" or null. */
export function routeFor(output, services) {
  if ((output.kind === "white" || output.kind === "studio") && services.studioCutout) return "cutout";
  if (output.kind === "model" && output.engine !== "photoroom" && services.studioGemini) return "gemini";
  if (output.kind === "product") return services.studioGemini ? "gemini" : null;
  if (output.kind === "model" && output.engine === "gemini" && !services.studioImages) return null;
  return services.studioImages ? "edit" : null;
}

/** What one photo by `route` costs, in US dollars (the edit stand-in is free). */
export function priceUsd(route, config, services) {
  if (route === "cutout") return config.STUDIO_PRICE_CUTOUT_USD;
  if (route === "gemini") return config.STUDIO_PRICE_GEMINI_USD;
  if (route === "edit") return services.studioImages?.name === "photoroom" ? config.STUDIO_PRICE_PHOTOROOM_EDIT_USD : 0;
  return 0;
}

// The write-up's price in US dollars per million tokens, input and output. Gemini 3.8 Flash is on an offer price until
// 31 Dec 2026 (then $1.50 / $7.50); an unknown Gemini model is costed at that later price.
const COPY_PRICES = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
  "gemini-3.8-flash": [0.75, 3.75],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  gemini: [1.5, 7.5],
};
const COPY_ESTIMATES_USD = { claude: 0.03, gemini: 0.01 };
const copyEstimateUsd = (copywriter) => (copywriter && copywriter.name !== "stand-in" ? COPY_ESTIMATES_USD[copywriter.name] ?? 0.03 : 0);

export function copyCostUsd(usage, model) {
  if (!usage) return 0;
  const [input, output] = COPY_PRICES[model] || (String(model).startsWith("gemini") ? COPY_PRICES.gemini : COPY_PRICES["claude-opus-5-5"]);
  return ((usage.input || 0) * input + (usage.output || 0) * output) / 1e6;
}

/** What a planned job should cost, in US dollars: one cut-out per photo used, each AI photo, the write-up. */
export function estimateUsd(plan, { config, services, copy = true }) {
  const cutSources = new Set();
  let total = 0;
  for (const output of plan) {
    const route = routeFor(output, services);
    if (route === "cutout") cutSources.add(output.source);
    else total += priceUsd(route, config, services);
  }
  total += cutSources.size * priceUsd("cutout", config, services);
  if (copy) total += copyEstimateUsd(services.copywriter);
  return total;
}

const inr = (usd, config) => Math.round(usd * config.USD_INR * 100) / 100;

/** The first moment of this calendar month in India. */
function monthStart(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000);
}

/** What the studio has spent this month, in US dollars. */
export async function studioSpendUsd({ tenantId, now = new Date() }) {
  const [row] = await StudioJob.aggregate([
    { $match: { tenantId, createdAt: { $gte: monthStart(now) } } },
    { $project: { cost: { $add: [{ $ifNull: ["$copyCostUsd", 0] }, { $sum: { $map: { input: "$outputs", as: "o", in: { $ifNull: ["$$o.costUsd", 0] } } } }] } } },
    { $group: { _id: null, total: { $sum: "$cost" } } },
  ]);
  return row?.total || 0;
}

/** What the studio can do right now, its prices in rupees and this month's spend, for the staff screen. */
export async function studioStatus({ tenantId, config, services }) {
  const settings = await getSettings(tenantId);
  return {
    images: services.studioImages ? services.studioImages.name : null,
    cutout: services.studioCutout ? services.studioCutout.name : null,
    gemini: services.studioGemini ? services.studioGemini.name : null,
    copy: services.copywriter ? services.copywriter.name : null,
    // Rupees per photo by each route, for the cost shown before a job starts.
    prices: {
      cutout: inr(config.STUDIO_PRICE_CUTOUT_USD, config),
      gemini: services.studioGemini ? inr(config.STUDIO_PRICE_GEMINI_USD, config) : null,
      photoroom: services.studioImages?.name === "photoroom" ? inr(config.STUDIO_PRICE_PHOTOROOM_EDIT_USD, config) : services.studioImages ? 0 : null,
      copy: inr(copyEstimateUsd(services.copywriter), config),
    },
    spentThisMonth: inr(await studioSpendUsd({ tenantId }), config),
    monthlyLimit: settings.studio?.monthlyLimit || 0,
    modelEngine: settings.studio?.modelEngine || "gemini",
    usdInr: config.USD_INR,
  };
}

const keyOf = (output) => output.key || output.kind;
export const PIECE_SHOT = { kind: "product", key: "product-piece", source: 0, part: "piece", engine: "gemini", label: "The piece alone (for the rail)" };

/**
 * The photos a job makes. The first upload is the front, the second (if any) the back: a clean white
 * photo of each, the brand backdrop from the front, then the AI model shots asked for (0-6), each in a
 * different pose, the last from the back when there is a back photo. modelEngine "compare" makes one
 * Gemini and one Photoroom shot of the same pose, to choose between them.
 */
export function studioPlan({ sources = 1, extras = {} }) {
  const back = sources > 1;
  const plan = [];
  // plain: false leaves out the cut-out photos (white, backdrop): a supplier's catalogue picture is a
  // collage with their watermark, so only the AI photos made from it are worth having.
  if (extras.plain !== false) {
    plan.push({ kind: "white", key: "white", source: 0, label: back ? "Clean white, front" : "Clean white" });
    if (back) plan.push({ kind: "white", key: "white-back", source: 1, label: "Clean white, back" });
    plan.push({ kind: "studio", key: "studio", source: 0, label: "Brand backdrop" });
  }
  const engine = ["gemini", "photoroom", "compare"].includes(extras.modelEngine) ? extras.modelEngine : "gemini";
  if (extras.model && engine === "compare") {
    plan.push({ kind: "model", key: "model-gemini", source: 0, pose: "standing", engine: "gemini", label: "On a model: Gemini" });
    plan.push({ kind: "model", key: "model-photoroom", source: 0, pose: "standing", engine: "photoroom", label: "On a model: Photoroom" });
  } else {
    const models = extras.model ? Math.min(6, Math.max(0, Number(extras.modelCount ?? 1))) : 0;
    for (let index = 1; index <= models; index += 1) {
      const fromBack = back && models > 1 && index === models;
      const pose = fromBack ? "back" : MODEL_POSES[(index - 1) % MODEL_POSES.length];
      plan.push({ kind: "model", key: models === 1 ? "model" : `model-${index}`, source: fromBack ? 1 : 0, pose, engine, label: models === 1 ? "On a model (AI)" : `On a model (AI) ${index}${fromBack ? ", back" : ""}` });
    }
  }
  if (extras.ghost) plan.push({ kind: "ghost", key: "ghost", source: 0, engine: "photoroom", label: "Ghost mannequin (AI)" });
  // Product photos with no model, by Gemini: a co-ord set's top and bottom each on their own, and a
  // close-up of the design and the fabric.
  if (extras.separates) {
    plan.push({ kind: "product", key: "product-top", source: 0, part: "top", engine: "gemini", label: "The top alone" });
    plan.push({ kind: "product", key: "product-bottom", source: 0, part: "bottom", engine: "gemini", label: "The bottom alone" });
  }
  if (extras.detail) plan.push({ kind: "product", key: "product-detail", source: 0, part: "detail", engine: "gemini", label: "Close-up: design and fabric" });
  // The piece on its own (an invisible mannequin, no model): what the website's rail hangs.
  if (extras.piece) plan.push(PIECE_SHOT);
  return plan;
}

/** Starts a studio job: the photos staff uploaded, their notes, and which extra AI shots they want. */
export async function startStudioJob({ tenantId, config, services, sources, notes = "", extras = {}, styleId = null, preorder = false, draft = null, pieceType = "", styling = "", colours = [], by = "", now = new Date() }) {
  for (const url of [...sources, ...colours.map((row) => row.image)]) {
    const media = mediaFile(config, url);
    if (!media || !(await stat(media.file).catch(() => null))) throw fail(400, "Upload the photos here first (they must be the shop's own uploads).", "BAD_SOURCE");
  }
  if (colours.length) {
    if (draft) throw fail(400, "A bulk-import piece gives its colours in the import itself.", "BAD_DRAFT");
    if (!services.studioGemini?.recolour) throw fail(409, "Other colours need Gemini connected.", "NOT_CONNECTED");
    const names = colours.map((row) => row.colour.trim().toLowerCase());
    if (new Set(names).size < names.length) throw fail(400, "A colour is there twice.", "DUPLICATE_COLOUR");
  }
  if (styleId && !(await Style.exists({ _id: styleId, tenantId }))) throw fail(404, "Style not found", "NOT_FOUND");
  const plan = studioPlan({ sources: sources.length, extras });
  if (draft && styleId) throw fail(400, "A bulk-import piece makes its own new style", "BAD_DRAFT");
  if (draft && !plan.some((shot) => routeFor(shot, services))) throw fail(409, "Choose at least one AI photo (model or product): the supplier's picture itself is not used.", "NO_PHOTOS");
  const copyReady = Boolean(services.copywriter);
  // The monthly limit: a job that would take the month past it is refused before anything is paid for.
  const limit = (await getSettings(tenantId)).studio?.monthlyLimit || 0;
  if (limit > 0) {
    const spent = inr(await studioSpendUsd({ tenantId, now }), config);
    const cost = inr(estimateUsd(plan, { config, services, copy: copyReady }), config);
    if (spent + cost > limit) {
      throw fail(409, `This month's photo studio limit of ₹${limit.toLocaleString("en-IN")} would be passed (₹${Math.round(spent).toLocaleString("en-IN")} spent, this piece about Rs ${Math.ceil(cost)}). Make fewer model photos, or raise the limit in Settings.`, "STUDIO_LIMIT");
    }
  }
  return withTransaction(async (session) => {
    const [job] = await StudioJob.create(
      [{
        tenantId, sources, notes, styleId, preorder, createdBy: by, pieceType, styling, colours: colours.map((row) => ({ colour: row.colour.trim().toLowerCase(), image: row.image })),
        ...(draft ? { draft: { sizes: draft.sizes, colour: draft.colour || "", design: draft.design || "", state: "waiting" } } : {}),
        outputs: plan.map((shot) => {
          const ready = Boolean(routeFor(shot, services));
          return { ...shot, generated: GENERATED_KINDS.has(shot.kind), status: ready ? "queued" : "skipped", error: ready ? "" : "Photo service not connected" };
        }),
        copyStatus: copyReady ? "queued" : "skipped",
        copyError: copyReady ? "" : "Write-ups not connected",
      }],
      { session },
    );
    for (const shot of plan) if (routeFor(shot, services)) await enqueue("studio.image", { jobId: String(job._id), kind: shot.kind, key: shot.key }, { maxAttempts: MAX_ATTEMPTS, session });
    if (copyReady) await enqueue("studio.copy", { jobId: String(job._id) }, { maxAttempts: MAX_ATTEMPTS, session });
    return job;
  });
}

/**
 * Adds the piece-alone photo to a job that has none (or whose one failed): one Gemini product shot of the
 * whole piece, for the website's rail. Within the month's studio limit.
 */
export async function addPieceShot({ tenantId, config, services, job, now = new Date() }) {
  if (!routeFor(PIECE_SHOT, services)) throw fail(409, "The piece-alone photo needs Gemini connected.", "NOT_CONNECTED");
  const existing = job.outputs.find((output) => keyOf(output) === PIECE_SHOT.key);
  if (existing && existing.status !== "failed") throw fail(409, existing.status === "done" ? "This piece already has its piece-alone photo." : "The piece-alone photo is being made.", "ALREADY");
  const limit = (await getSettings(tenantId)).studio?.monthlyLimit || 0;
  if (limit > 0) {
    const spent = inr(await studioSpendUsd({ tenantId, now }), config);
    if (spent + inr(estimateUsd([PIECE_SHOT], { config, services, copy: false }), config) > limit) throw fail(409, `This month's photo studio limit of ₹${limit.toLocaleString("en-IN")} would be passed. Raise the limit in Settings.`, "STUDIO_LIMIT");
  }
  return withTransaction(async (session) => {
    const fresh = await StudioJob.findOne({ _id: job._id, tenantId }).session(session);
    const at = fresh.outputs.findIndex((output) => keyOf(output) === PIECE_SHOT.key);
    if (at >= 0) Object.assign(fresh.outputs[at], { status: "queued", error: "" });
    else fresh.outputs.push({ ...PIECE_SHOT, generated: true, status: "queued" });
    await fresh.save({ session });
    await enqueue("studio.image", { jobId: String(fresh._id), kind: PIECE_SHOT.kind, key: PIECE_SHOT.key }, { maxAttempts: MAX_ATTEMPTS, session });
    return fresh;
  });
}

// ---- Add colours to a live piece ------------------------------------------------------------------

const titleWord = (text) => String(text || "").trim().replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());

/** "Wine Knit Co-ord Set" in black -> "Black Knit Co-ord Set"; a name without its colour gets it in front. */
export function colourName(name, baseColour, colour) {
  const plain = String(name || "").trim();
  const was = String(baseColour || "").trim();
  if (was) {
    const pattern = new RegExp(`\\b${was.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (pattern.test(plain)) return plain.replace(pattern, titleWord(colour)).slice(0, 120);
  }
  return `${titleWord(colour)} ${plain}`.trim().slice(0, 120);
}

/**
 * What each of a style's photos is, from the studio jobs that made them: { url: { kind, part } }.
 * Photos staff uploaded by hand are not in it.
 */
async function photoKinds({ tenantId, urls }) {
  const jobs = await StudioJob.find({ tenantId, "outputs.url": mongoose.trusted({ $in: urls }) }, { outputs: 1 }).lean();
  const kinds = {};
  for (const job of jobs) for (const output of job.outputs) if (urls.includes(output.url)) kinds[output.url] = { kind: output.kind, part: output.part || "" };
  return kinds;
}

/** The photos of a live piece that "Add colours" can recolour, each with what it is. */
export async function colourOptions({ tenantId, styleId }) {
  const style = await Style.findOne({ _id: styleId, tenantId }).lean();
  if (!style) throw fail(404, "Style not found", "NOT_FOUND");
  const kinds = await photoKinds({ tenantId, urls: style.images });
  const sizes = (await Sku.find({ tenantId, styleId: style._id }, { size: 1 }).lean()).map((sku) => sku.size);
  return {
    style: { _id: style._id, code: style.code, name: style.name, colour: style.attributes?.colour || "", design: style.design || "", pricePaise: style.pricePaise, sizes },
    photos: style.images.map((url) => {
      const found = kinds[url];
      const kind = found?.kind || "";
      return { url, kind, part: found?.part || "", model: kind === "model", suggested: kind === "model" || (kind === "product" && found.part === "piece") || kind === "ghost" };
    }),
  };
}

/**
 * "Add colours": one studio job per colour the supplier's picture shows, each recolouring the live
 * piece's own chosen photos (same model, pose and light) to that colour, the supplier's box of it the
 * colour reference. Each job writes its colour's write-up and, when done, makes a draft piece copied
 * from the live one (price, sizes, category) in the same design group, so the website shows the
 * colours as choices of one piece.
 */
export async function startColourJobs({ tenantId, config, services, styleId, colours, photos, by = "", now = new Date() }) {
  if (!services.studioGemini?.recolour) throw fail(409, "Adding colours needs Gemini connected.", "NOT_CONNECTED");
  const style = await Style.findOne({ _id: styleId, tenantId });
  if (!style) throw fail(404, "Style not found", "NOT_FOUND");
  const refs = [...new Set(photos)];
  if (!refs.length) throw fail(400, "Choose at least one of the piece's photos to make in the new colours.", "NO_PHOTOS");
  const stranger = refs.find((url) => !style.images.includes(url) || !mediaFile(config, url));
  if (stranger) throw fail(400, "Only the piece's own photos (uploaded to the shop) can be recoloured.", "BAD_PHOTO");
  const seen = new Set();
  for (const row of colours) {
    const key = row.colour.trim().toLowerCase();
    if (seen.has(key)) throw fail(400, `"${row.colour}" is there twice.`, "DUPLICATE_COLOUR");
    if (key === String(style.attributes?.colour || "").trim().toLowerCase()) throw fail(400, `${style.code} is already ${row.colour}: leave that colour out.`, "SAME_COLOUR");
    seen.add(key);
    const media = mediaFile(config, row.image);
    if (!media || !(await stat(media.file).catch(() => null))) throw fail(400, "Upload each colour's box first (it must be the shop's own upload).", "BAD_SOURCE");
  }
  const kinds = await photoKinds({ tenantId, urls: refs });
  const plan = refs.map((url, index) => {
    const known = kinds[url];
    const model = !known || known.kind === "model";
    const part = model ? "" : known.part === "detail" ? "detail" : known.kind === "product" && known.part ? known.part : "piece";
    return { kind: model ? "model" : "product", key: `colour-${index + 1}`, source: 0, part, engine: "gemini", ref: url, label: model ? `On the model ${index + 1}` : part === "piece" ? "The piece alone (for the rail)" : part === "detail" ? "Close-up" : `The ${part} alone` };
  });
  const copyReady = Boolean(services.copywriter);
  const limit = (await getSettings(tenantId)).studio?.monthlyLimit || 0;
  if (limit > 0) {
    const spent = inr(await studioSpendUsd({ tenantId, now }), config);
    const cost = inr(estimateUsd(plan, { config, services, copy: copyReady }), config) * colours.length;
    if (spent + cost > limit) throw fail(409, `This month's photo studio limit of ₹${limit.toLocaleString("en-IN")} would be passed (₹${Math.round(spent).toLocaleString("en-IN")} spent, these colours about Rs ${Math.ceil(cost)}). Choose fewer photos or colours, or raise the limit in Settings.`, "STUDIO_LIMIT");
  }
  // Read each box's colours now (quick, on our server): the colour check compares every photo with them.
  const swatches = [];
  for (const row of colours) swatches.push(await swatchOf((await readSource(config, row.image)).buffer));
  const sizes = (await Sku.find({ tenantId, styleId: style._id }, { size: 1 }).lean()).map((sku) => sku.size);
  const design = style.design || style.code.slice(0, 24);
  const about = String(style.description || "").replace(/\s+/g, " ").slice(0, 400);
  return withTransaction(async (session) => {
    // The live piece joins (or starts) the design group the new colours will share.
    if (!style.design) {
      await Style.updateOne({ _id: style._id, tenantId }, { $set: { design } }, { session });
      await Sku.updateMany({ tenantId, styleId: style._id }, { $set: { metaDirty: true } }, { session });
    }
    const jobs = [];
    for (const [index, row] of colours.entries()) {
      const colour = row.colour.trim().toLowerCase();
      const [job] = await StudioJob.create(
        [{
          tenantId,
          sources: [row.image],
          notes: [`This is the ${colour} colourway of the shop's piece "${style.name}" (${style.code}); the photo is the supplier's, on a hanger.`, about ? `About the design: ${about}` : "", `Name it like "${colourName(style.name, style.attributes?.colour, colour)}".`].filter(Boolean).join("\n").slice(0, 600),
          createdBy: by,
          draft: { sizes: sizes.length ? sizes : ["FREE"], colour, design, state: "waiting" },
          recolour: { fromStyleId: style._id, fromCode: style.code, swatch: swatches[index].main, accent: swatches[index].accent },
          outputs: plan.map((shot) => ({ ...shot, generated: true, status: "queued" })),
          copyStatus: copyReady ? "queued" : "skipped",
          copyError: copyReady ? "" : "Write-ups not connected",
        }],
        { session },
      );
      for (const shot of plan) await enqueue("studio.image", { jobId: String(job._id), kind: shot.kind, key: shot.key }, { maxAttempts: MAX_ATTEMPTS, session });
      if (copyReady) await enqueue("studio.copy", { jobId: String(job._id) }, { maxAttempts: MAX_ATTEMPTS, session });
      jobs.push(job);
    }
    return jobs;
  });
}

/**
 * The other colours given with a New piece, started once the piece is applied to a style: one "Add
 * colours" job per colour, recolouring the photos applied that show the piece whole (model photos, the
 * piece alone, a ghost mannequin), up to 6. Started once; a refusal (the month's limit, no such photo)
 * is kept on the job and returned, and never undoes the apply.
 */
export async function startJobColours({ tenantId, config, services, job, style, by = "" }) {
  if (!job.colours?.length || job.colourJobs?.length) return { started: 0, error: "" };
  const fresh = await StudioJob.findOne({ _id: job._id, tenantId }, { outputs: 1 }).lean();
  const whole = new Set((fresh?.outputs || []).filter((output) => output.status === "done" && (output.kind === "model" || output.kind === "ghost" || (output.kind === "product" && output.part === "piece"))).map((output) => output.url));
  const photos = style.images.filter((url) => whole.has(url)).slice(0, 6);
  try {
    if (!photos.length) throw fail(400, "The other colours are made from the piece's model photos or its piece-alone photo: put at least one on the piece, then use Add colours.", "NO_PHOTOS");
    const jobs = await startColourJobs({ tenantId, config, services, styleId: style._id, colours: job.colours, photos, by });
    await StudioJob.updateOne({ _id: job._id, tenantId }, { $set: { colourJobs: jobs.map((row) => row._id), colourError: "" } });
    return { started: jobs.length, error: "" };
  } catch (error) {
    const message = error?.status ? error.message : "The other colours could not be started.";
    await StudioJob.updateOne({ _id: job._id, tenantId }, { $set: { colourError: message } });
    return { started: 0, error: `${message} Add them from Add colours instead.` };
  }
}

/**
 * "Add colours": makes one photo again (staff did not like its colour or look), within the month's
 * studio limit. The new photo replaces the old one, also on the draft piece when it is already made.
 */
export async function remakeShot({ tenantId, config, services, job, key, now = new Date() }) {
  const output = job.outputs.find((row) => keyOf(row) === key);
  if (!output) throw fail(404, "No such photo in this job", "NOT_FOUND");
  if (!job.recolour || !output.ref) throw fail(409, "Only a new colour's photos can be made again here.", "NOT_COLOUR");
  if (output.status === "queued") throw fail(409, "This photo is being made.", "ALREADY");
  if (!routeFor(output, services)) throw fail(409, "Making it again needs Gemini connected.", "NOT_CONNECTED");
  const limit = (await getSettings(tenantId)).studio?.monthlyLimit || 0;
  if (limit > 0) {
    const spent = inr(await studioSpendUsd({ tenantId, now }), config);
    if (spent + inr(estimateUsd([output], { config, services, copy: false }), config) > limit) throw fail(409, `This month's photo studio limit of ₹${limit.toLocaleString("en-IN")} would be passed. Raise the limit in Settings.`, "STUDIO_LIMIT");
  }
  return withTransaction(async (session) => {
    const fresh = await StudioJob.findOne({ _id: job._id, tenantId }).session(session);
    const at = fresh.outputs.findIndex((row) => keyOf(row) === key);
    Object.assign(fresh.outputs[at], { status: "queued", error: "" });
    await fresh.save({ session });
    await enqueue("studio.image", { jobId: String(fresh._id), kind: output.kind, key }, { maxAttempts: MAX_ATTEMPTS, session });
    return fresh;
  });
}

/** Queues again the parts that failed (or were skipped because a service was not connected then). */
export async function retryStudioJob({ tenantId, services, job }) {
  const again = job.outputs.filter((output) => (output.status === "failed" || output.status === "skipped") && routeFor(output, services));
  const keys = again.map(keyOf);
  const copyAgain = job.copyStatus === "failed" || (job.copyStatus === "skipped" && services.copywriter);
  const draftAgain = job.draft?.state === "failed" && !job.appliedTo;
  if (!keys.length && !copyAgain && !draftAgain) throw fail(409, "Nothing to try again", "NOTHING_TO_RETRY");
  if (!keys.length && !copyAgain) {
    await StudioJob.updateOne({ _id: job._id, tenantId, "draft.state": "failed" }, { $set: { "draft.state": "waiting", "draft.error": "" } });
    await makeDraftStyle({ tenantId, jobId: job._id });
    return StudioJob.findOne({ _id: job._id, tenantId });
  }
  return withTransaction(async (session) => {
    const fresh = await StudioJob.findOne({ _id: job._id, tenantId }).session(session);
    for (const output of fresh.outputs) if (keys.includes(keyOf(output))) Object.assign(output, { status: "queued", error: "" });
    if (copyAgain) Object.assign(fresh, { copyStatus: "queued", copyError: "" });
    if (draftAgain) Object.assign(fresh.draft, { state: "waiting", error: "" });
    await fresh.save({ session });
    for (const output of again) await enqueue("studio.image", { jobId: String(fresh._id), kind: output.kind, key: keyOf(output) }, { maxAttempts: MAX_ATTEMPTS, session });
    if (copyAgain) await enqueue("studio.copy", { jobId: String(fresh._id) }, { maxAttempts: MAX_ATTEMPTS, session });
    return fresh;
  });
}

/** Records a failed part: a permanent failure at once, a retryable one only on its last attempt. */
async function recordFailure({ tenantId, jobId, index = -1, error, attempt }) {
  const last = !(error instanceof RetryableError) || attempt >= MAX_ATTEMPTS;
  if (!last) return;
  const message = String(error.message || error).slice(0, 300);
  if (index >= 0) await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { [`outputs.${index}.status`]: "failed", [`outputs.${index}.error`]: message } });
  else await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { copyStatus: "failed", copyError: message } });
}

export function createStudioHandlers({ config, services }) {
  const tenantId = config.TENANT_ID;
  const { studioImages, studioCutout, studioGemini, copywriter } = services;
  // One cut-out per uploaded photo, kept beside the uploads: the white and backdrop photos share it, so
  // it is paid for once. The promise map stops two parts of a job paying for it at the same moment.
  const cutting = new Map();
  async function cutoutFor(job, sourceIndex, source) {
    const name = `studio-${job._id}-cut-${sourceIndex}.png`;
    const file = path.join(path.resolve(config.UPLOAD_DIR), name);
    const kept = await readFile(file).catch(() => null);
    if (kept) return { buffer: kept, paid: false };
    const key = `${job._id}:${sourceIndex}`;
    if (!cutting.has(key)) {
      cutting.set(key, (async () => {
        const { buffer } = await studioCutout.cutout({ image: source });
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, buffer);
        return buffer;
      })().finally(() => setTimeout(() => cutting.delete(key), 60_000)));
      return { buffer: await cutting.get(key), paid: true };
    }
    return { buffer: await cutting.get(key), paid: false };
  }
  return {
    async "studio.image"({ jobId, kind, key = kind }, { job: queued } = {}) {
      const job = await StudioJob.findOne({ _id: jobId, tenantId });
      const index = job ? job.outputs.findIndex((row) => keyOf(row) === key) : -1;
      const output = index >= 0 ? job.outputs[index] : null;
      const route = output ? routeFor(output, services) : null;
      if (!output || output.status === "done" || !route) return;
      try {
        const settings = await getSettings(tenantId);
        const source = await readSource(config, job.sources[output.source] || job.sources[0]);
        let made;
        let costUsd = priceUsd(route, config, services);
        if (route === "cutout") {
          const cut = await cutoutFor(job, output.source, source);
          if (!cut.paid) costUsd = 0;
          const colour = output.kind === "white" ? "FFFFFF" : settings.studio?.backdrop || "F4ECE6";
          made = { buffer: await composeOnColour(cut.buffer, { kind: output.kind, colour }), mediaType: "image/jpeg" };
        } else if (route === "gemini" && output.ref && job.recolour) {
          // "Add colours": the live piece's own photo, recoloured to the supplier's box of this colour.
          made = await studioGemini.recolour({ base: await readSource(config, output.ref), swatch: source, swatchHex: job.recolour.swatch, colour: job.draft?.colour || "", accent: job.recolour.accent, alone: output.kind !== "model" });
        } else if (route === "gemini") {
          const images = [await readSource(config, job.sources[0])];
          if (job.sources[1]) images.push(await readSource(config, job.sources[1]));
          made = output.kind === "product"
            ? await studioGemini.product({ images, part: output.part || "top", notes: job.notes, colour: job.draft?.colour || "", piece: job.pieceType || "" })
            : await studioGemini.model({ images, pose: output.pose || "standing", notes: job.notes, look: settings.studio?.modelLook || "", colour: job.draft?.colour || "", piece: job.pieceType || "", styling: job.styling || "", guide: settings.studio?.styleGuide || "" });
        } else {
          made = await studioImages.render({ image: source, kind: output.kind, backdrop: settings.studio?.backdrop, pose: output.pose || "standing" });
        }
        const ext = made.mediaType === "image/jpeg" ? "jpg" : made.mediaType === "image/webp" ? "webp" : "png";
        // Made again: a new file name, so no phone or browser shows the old photo from its cache.
        const before = output.url || "";
        const name = `studio-${jobId}-${key}${before ? `-${Date.now().toString(36)}` : ""}.${ext}`;
        const dir = path.resolve(config.UPLOAD_DIR);
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, name), made.buffer);
        const url = `${mediaBase(config)}/media/${name}`;
        // The colour check: how close the made photo's colour is to the supplier's box. A check that cannot
        // read the photo leaves it unchecked; it never stops the photo.
        const check = job.recolour?.swatch ? await colourCheck(made.buffer, job.recolour.swatch, job.recolour.accent).catch(() => null) : null;
        await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { [`outputs.${index}.status`]: "done", [`outputs.${index}.url`]: url, [`outputs.${index}.error`]: "", [`outputs.${index}.costUsd`]: (before ? output.costUsd || 0 : 0) + costUsd, ...(check ? { [`outputs.${index}.colourCheck`]: check } : {}) } });
        // A photo made again for a piece already made: the new one takes the old one's place on the piece.
        if (before && before !== url && job.appliedTo) {
          const swapped = await Style.updateOne({ _id: job.appliedTo, tenantId, images: before }, { $set: { "images.$": url } });
          if (swapped.modifiedCount) await Sku.updateMany({ tenantId, styleId: job.appliedTo }, { $set: { metaDirty: true } });
        }
        // The piece alone asked for later, for a piece already made: it goes on the piece's photos (last),
        // so the website's rail can hang it.
        if (key === PIECE_SHOT.key && job.appliedTo) {
          const placed = await Style.updateOne({ _id: job.appliedTo, tenantId, images: mongoose.trusted({ $ne: url }), "images.9": mongoose.trusted({ $exists: false }) }, { $push: { images: url } });
          if (placed.modifiedCount) await Sku.updateMany({ tenantId, styleId: job.appliedTo }, { $set: { metaDirty: true } });
        }
      } catch (error) {
        await recordFailure({ tenantId, jobId, index, error, attempt: queued?.attempts ?? MAX_ATTEMPTS });
        if (error instanceof RetryableError) throw error;
      } finally {
        if (job?.draft) await makeDraftStyle({ tenantId, jobId });
      }
    },

    async "studio.copy"({ jobId }, { job: queued } = {}) {
      const job = await StudioJob.findOne({ _id: jobId, tenantId });
      if (!job || job.copyStatus === "done" || !copywriter) return;
      try {
        const settings = await getSettings(tenantId);
        const images = [];
        for (const url of job.sources.slice(0, 4)) {
          const source = await readSource(config, url);
          if (source.buffer.length <= COPY_IMAGE_LIMIT) images.push({ mediaType: source.mediaType, base64: source.buffer.toString("base64") });
        }
        if (!images.length) throw Object.assign(new Error("The photos are over 5 MB; upload them again from the studio screen (it shrinks them)"), { permanent: true });
        const style = job.styleId ? await Style.findById(job.styleId).lean() : null;
        const sizes = style ? (await Sku.find({ tenantId, styleId: style._id }).lean()).map((sku) => sku.size) : [];
        const { usage, ...copy } = await copywriter.write({
          images,
          context: { brandName: settings.brandName, city: settings.brand?.city || "", line: settings.brand?.line || "", voice: settings.studio?.voice, hashtags: settings.studio?.hashtags || [], notes: [job.notes, PIECE_NOTES[job.pieceType] || "", job.draft?.colour ? `Write about the ${job.draft.colour} one only (the photo may show the design in other colours too).` : "", job.preorder ? PREORDER_NOTE : ""].filter(Boolean).join("\n"), styleName: style?.name || "", price: style ? rupees(style.pricePaise) : "", sizes },
        });
        Object.assign(copy, pieceFollows(job.pieceType, copy));
        await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { copy, copyStatus: "done", copyError: "", copyCostUsd: copyCostUsd(usage, usage?.model || config.STUDIO_COPY_MODEL) } });
      } catch (error) {
        await recordFailure({ tenantId, jobId, error, attempt: queued?.attempts ?? MAX_ATTEMPTS });
        if (error instanceof RetryableError) throw error;
      } finally {
        if (job?.draft) await makeDraftStyle({ tenantId, jobId });
      }
    },
  };
}

/**
 * Puts the checked result on a style: the chosen photos first (in the order chosen, then the style's
 * earlier photos), the write-up, attributes and Instagram caption. With `newStyle` it makes a draft
 * style instead. Only photos from this studio job can be chosen.
 */
// What the writer is told about the piece, as staff said what it is.
const PIECE_NOTES = {
  top: "Staff say: this is a top, sold on its own. Any bottoms in a photo are not part of it.",
  bottom: "Staff say: this is a bottom (trousers, skirt or shorts), sold on its own. Any top in a photo is not part of it.",
  dress: "Staff say: this is a dress.",
  set: "Staff say: this is a co-ord set; every garment shown is part of it and sold together.",
  layer: "Staff say: this is an outer layer (jacket, shrug, cardigan or cape), sold on its own.",
};
// The write-up's category and outfit part, kept in line with what staff said the piece is.
const PIECE_KINDS = {
  top: { part: "top", categories: ["tops", "shirts", "t-shirts"] },
  bottom: { part: "bottom", categories: ["trousers", "jeans", "skirts", "shorts"] },
  dress: { part: "dress", categories: ["dresses", "jumpsuits"] },
  set: { part: "dress", categories: ["co-ords"] },
  layer: { part: "layer", categories: ["jackets", "cardigans", "shrugs"] },
};
export function pieceFollows(pieceType, copy = {}) {
  const kind = PIECE_KINDS[pieceType];
  if (!kind) return {};
  return { outfitPart: kind.part, category: kind.categories.includes(copy.category) ? copy.category : kind.categories[0] };
}

// What the writer is told for a pre-order, so the copy does not promise stock the shop does not have.
export const PREORDER_NOTE = "Pre-order: the piece is not in the shop yet (shown from the supplier's photo). Do not say it is in stock. End the Instagram caption with 'Coming soon - DM to reserve yours.'";
const PREORDER_LINE = "Coming soon - DM to reserve yours.";

export async function applyStudioJob({ tenantId, job, styleId, newStyle, images, fields }) {
  const allowed = new Set([...job.sources, ...job.outputs.filter((output) => output.status === "done").map((output) => output.url)]);
  const chosen = [...new Set(images)];
  const stranger = chosen.find((url) => !allowed.has(url));
  if (stranger) throw fail(400, "Only photos from this studio job can be applied", "BAD_IMAGE");
  const data = {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.category ? { category: fields.category } : {}),
    ...(fields.description !== undefined ? { description: fields.description } : {}),
    ...(fields.outfitPart !== undefined ? { outfitPart: fields.outfitPart } : {}),
    ...(fields.design ? { design: fields.design } : {}),
    ...(fields.highlights ? { highlights: fields.highlights } : {}),
    ...(fields.altText !== undefined ? { imageAlt: fields.altText } : {}),
    ...(fields.instagramCaption !== undefined || fields.hashtags ? { social: { instagramCaption: fields.instagramCaption || "", hashtags: fields.hashtags || [] } } : {}),
  };
  // A pre-order: the style is marked so the website shows "Coming soon", and the caption says so.
  if (job.preorder) {
    data.preorder = true;
    if (data.social && !/coming soon/i.test(data.social.instagramCaption)) data.social.instagramCaption = [data.social.instagramCaption.trim(), PREORDER_LINE].filter(Boolean).join("\n\n");
  }
  return withTransaction(async (session) => {
    let style;
    if (newStyle) {
      if (!chosen.length) throw fail(400, "Choose at least one photo for the new style", "NO_IMAGES");
      ({ style } = await createStyle({
        tenantId,
        data: { code: newStyle.code, name: fields.name || newStyle.code, category: fields.category || "other", pricePaise: newStyle.pricePaise, attributes: fields.attributes || {}, images: chosen, ...data },
        sizes: newStyle.sizes,
        session,
      }));
    } else {
      const found = await Style.findOne({ _id: styleId, tenantId }).session(session);
      if (!found) throw fail(404, "Style not found", "NOT_FOUND");
      const merged = [...chosen, ...found.images.filter((url) => !chosen.includes(url))].slice(0, 10);
      const attributes = fields.attributes ? { ...found.attributes.toObject?.() ?? found.attributes, ...fields.attributes } : undefined;
      style = await updateStyle({ style: found, changes: { ...data, images: merged, ...(attributes ? { attributes } : {}) }, session });
    }
    await StudioJob.updateOne({ _id: job._id, tenantId }, { $set: { appliedTo: style._id, appliedAt: new Date() } }, { session });
    return style;
  });
}

// The photos a bulk-import draft takes, best first: models, then product shots, then the rest.
const DRAFT_ORDER = { model: 0, product: 1, ghost: 2, white: 3, studio: 4 };
const clip = (value, max) => String(value || "").trim().slice(0, max);

/**
 * A bulk-import job's draft style, made once every part is finished (done, failed or skipped): the next
 * code in the copy's category, the write-up and Instagram caption, the AI photos (never the supplier's
 * own picture), the sizes asked for and a Rs 1 placeholder price, so it cannot go live until staff set
 * the price. The "waiting" -> "making" claim makes sure two parts finishing together make one style.
 */
export async function makeDraftStyle({ tenantId, jobId }) {
  const job = await StudioJob.findOne({ _id: jobId, tenantId });
  if (!job?.draft || job.draft.state !== "waiting" || job.appliedTo) return null;
  if (job.copyStatus === "queued" || job.outputs.some((output) => output.status === "queued")) return null;
  const claimed = await StudioJob.updateOne({ _id: jobId, tenantId, "draft.state": "waiting" }, { $set: { "draft.state": "making" } });
  if (!claimed.modifiedCount) return null;
  try {
    const done = job.outputs.filter((output) => output.status === "done" && output.url);
    // A new colour keeps the live piece's photo order; a bulk-import piece leads with its model photos.
    const images = (job.recolour ? done : [...done].sort((a, b) => (DRAFT_ORDER[a.kind] ?? 9) - (DRAFT_ORDER[b.kind] ?? 9))).map((output) => output.url).slice(0, 10);
    if (!images.length) throw fail(409, "No photo was made for this piece; try again or make it by hand.", "NO_IMAGES");
    if (job.recolour) return await makeColourStyle({ tenantId, job, images });
    const copy = job.copy || {};
    const category = CATEGORIES.includes(copy.category) ? copy.category : "other";
    const word = (value) => clip(value, 60);
    const fields = {
      category,
      ...(copy.name ? { name: clip(copy.name, 120) } : {}),
      description: clip(copy.websiteDescription, 2000),
      outfitPart: ["", "dress", "top", "bottom", "layer", "other"].includes(copy.outfitPart) ? copy.outfitPart : "",
      highlights: (copy.highlights || []).map((line) => clip(line, 80)).filter(Boolean).slice(0, 6),
      altText: clip(copy.altText, 300),
      instagramCaption: clip(copy.instagramCaption, 2200),
      hashtags: (copy.hashtags || []).map((tag) => String(tag).replace(/^#/, "").trim()).filter((tag) => /^[\p{L}\p{N}_]{1,60}$/u.test(tag)).slice(0, 30),
      design: job.draft.design || "",
      attributes: { colour: word(job.draft.colour || copy.colour), fabric: word(copy.fabricLooksLike), pattern: word(copy.pattern), fit: word(copy.fit), neckline: word(copy.neckline), sleeve: word(copy.sleeve), occasion: (copy.occasion || []).map(word).filter(Boolean).slice(0, 6) },
    };
    let style;
    // Another piece may take the same next code at the same moment: then take the one after.
    for (let attempt = 0; !style; attempt += 1) {
      const code = await nextStyleCode({ tenantId, category });
      try {
        style = await applyStudioJob({ tenantId, job, newStyle: { code, sizes: job.draft.sizes.length ? job.draft.sizes : ["FREE"], pricePaise: 100 }, images, fields: { ...fields, name: fields.name || code } });
      } catch (error) {
        if (error.code !== "DUPLICATE_CODE" || attempt >= 4) throw error;
      }
    }
    await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { "draft.state": "made", "draft.styleId": style._id, "draft.error": "" } });
    return style;
  } catch (error) {
    await StudioJob.updateOne({ _id: jobId, tenantId }, { $set: { "draft.state": "failed", "draft.error": clip(error.message || error, 300) } });
    return null;
  }
}

/**
 * An "Add colours" job's draft: a copy of the live piece in the new colour, with its price, sizes,
 * category and design group, the recoloured photos, and the colour's write-up (else the live piece's
 * words). Staff add the stock and put it live.
 */
async function makeColourStyle({ tenantId, job, images }) {
  const base = await Style.findOne({ _id: job.recolour.fromStyleId, tenantId }).lean();
  if (!base) throw fail(404, `${job.recolour.fromCode || "The piece"} is gone, so the new colour cannot copy it.`, "NOT_FOUND");
  const copy = job.copy || {};
  const colour = job.draft.colour;
  const attributes = { ...(base.attributes || {}), colour: clip(colour, 60) };
  const fields = {
    name: colourName(base.name, base.attributes?.colour, colour),
    category: base.category,
    description: clip(copy.websiteDescription || base.description, 2000),
    outfitPart: base.outfitPart || "",
    highlights: (base.highlights?.length ? base.highlights : copy.highlights || []).map((line) => clip(line, 80)).filter(Boolean).slice(0, 6),
    altText: clip(copy.altText || `${colourName(base.name, base.attributes?.colour, colour)}`, 300),
    instagramCaption: clip(copy.instagramCaption || base.social?.instagramCaption, 2200),
    hashtags: (copy.hashtags?.length ? copy.hashtags : base.social?.hashtags || []).map((tag) => String(tag).replace(/^#/, "").trim()).filter((tag) => /^[\p{L}\p{N}_]{1,60}$/u.test(tag)).slice(0, 30),
    design: job.draft.design || base.design || "",
    attributes,
  };
  let style;
  for (let attempt = 0; !style; attempt += 1) {
    const code = await nextStyleCode({ tenantId, category: base.category });
    try {
      style = await applyStudioJob({ tenantId, job, newStyle: { code, sizes: job.draft.sizes.length ? job.draft.sizes : ["FREE"], pricePaise: base.pricePaise }, images, fields });
    } catch (error) {
      if (error.code !== "DUPLICATE_CODE" || attempt >= 4) throw error;
    }
  }
  await StudioJob.updateOne({ _id: job._id, tenantId }, { $set: { "draft.state": "made", "draft.styleId": style._id, "draft.error": "" } });
  return style;
}

export const isObjectId = (value) => mongoose.isValidObjectId(value);
