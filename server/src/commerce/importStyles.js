import mongoose from "mongoose";
import { z } from "zod";
import { Location, Style } from "../models/index.js";
import { withTransaction } from "../db.js";
import { createStyle } from "./catalog.js";
import { receiveStock } from "./stock.js";
import { codePrefix, nextStyleCode } from "./codes.js";

// Bulk upload: many pieces from one spreadsheet (saved as CSV in the staff app, which reads it and
// sends the rows). Every piece goes in as a draft, with or without photos; a piece goes live from the
// catalogue once it has a photo. Sizes make the size codes; a stock column receives the pieces into
// one location. Checked first (nothing saved), then made row by row, so one bad row does not stop
// the rest and the reply says what happened to each.

export const IMPORT_MAX_ROWS = 500;

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "a style code like DRS-015 (letters, digits, dashes)");
const size = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, "a size in letters and digits, like M, XL, 32 or FREE");
const words = z.string().trim().max(40);

export const importRow = z.object({
  row: z.number().int().min(1),
  code: z.union([z.literal(""), code]).default(""),
  name: z.string().trim().min(2, "a name of at least 2 letters").max(120),
  category: z.string().trim().toLowerCase().min(2, "a category, like dresses or tops").max(40),
  price: z.number({ error: "a price in rupees" }).min(1, "a price of at least Rs 1").max(10_000_000),
  cost: z.number().min(0).max(10_000_000).optional(),
  sizes: z.array(size).min(1, "at least one size").max(15),
  // Pieces per size; a size left out has none.
  stock: z
    .record(z.string(), z.number().int("whole pieces only").min(0).max(10_000))
    .default({})
    .transform((stock) => Object.fromEntries(Object.entries(stock).map(([key, qty]) => [key.trim().toUpperCase(), qty]))),
  colour: words.toLowerCase().default(""),
  fabric: words.default(""),
  occasion: z.array(words.toLowerCase()).max(10).default([]),
  part: z.enum(["", "dress", "top", "bottom", "layer", "other"], { error: "part: dress, top, bottom, layer or other" }).default(""),
  design: z.string().trim().toUpperCase().regex(/^([A-Z0-9][A-Z0-9-]{0,23})?$/, "design: letters, digits and dashes").default(""),
  pairsWith: z.array(code).max(12).default([]),
  hsn: z.string().trim().regex(/^(\d{4,8})?$/, "HSN: 4 to 8 digits").default(""),
  description: z.string().trim().max(2000).default(""),
  images: z.array(z.url()).max(20).default([]),
});

function issueText(error) {
  return error.issues.map((issue) => {
    const field = issue.path.filter((part) => typeof part === "string")[0];
    return field && !issue.message.toLowerCase().startsWith(field) ? `${field}: ${issue.message}` : issue.message;
  });
}

/**
 * Checks the rows without saving anything. Each row: its code (a new one by category when blank),
 * the pieces it brings in and what is wrong with it. `location` is needed only when a row has stock.
 */
export async function checkImport({ tenantId, rows, location = "" }) {
  if (!rows.length) return { rows: [], ready: 0, problems: 0, pieces: 0, location: null };
  const place = location ? await Location.findOne({ tenantId, code: String(location).toUpperCase() }).lean() : null;
  const given = rows.map((raw) => ({ raw, parsed: importRow.safeParse(raw) }));
  const named = given.filter((entry) => entry.parsed.success && entry.parsed.data.code).map((entry) => entry.parsed.data.code);
  const taken = new Set(named.length ? (await Style.find({ tenantId, code: mongoose.trusted({ $in: named }) }, { code: 1 }).lean()).map((style) => style.code) : []);
  const seen = new Map();
  // New codes, one past the highest in each category, counting the codes this sheet gives as well.
  const next = new Map();
  const newCode = async (category) => {
    const prefix = codePrefix(category);
    if (!next.has(prefix)) {
      const inSheet = named.filter((given) => given.startsWith(`${prefix}-`) && /^\d+$/.test(given.slice(prefix.length + 1))).map((given) => Number(given.slice(prefix.length + 1)));
      next.set(prefix, Math.max(Number((await nextStyleCode({ tenantId, category })).slice(prefix.length + 1)), ...inSheet.map((number) => number + 1)));
    }
    for (;;) {
      const candidate = `${prefix}-${String(next.get(prefix)).padStart(3, "0")}`;
      next.set(prefix, next.get(prefix) + 1);
      if (!taken.has(candidate) && !seen.has(candidate) && !named.includes(candidate)) return candidate;
    }
  };

  const out = [];
  for (const { raw, parsed } of given) {
    const row = Number(raw?.row) || out.length + 1;
    if (!parsed.success) {
      out.push({ row, code: String(raw?.code || ""), name: String(raw?.name || ""), ok: false, problems: issueText(parsed.error), pieces: 0, photos: 0 });
      continue;
    }
    const data = parsed.data;
    const problems = [];
    let styleCode = data.code;
    if (styleCode && taken.has(styleCode)) problems.push(`${styleCode} is already in the catalogue`);
    if (styleCode && seen.has(styleCode)) problems.push(`${styleCode} is also on row ${seen.get(styleCode)}`);
    if (!styleCode) styleCode = await newCode(data.category);
    seen.set(styleCode, row);
    const sizes = [...new Set(data.sizes)];
    const unknown = Object.keys(data.stock).filter((key) => !sizes.includes(key));
    if (unknown.length) problems.push(`stock for ${unknown.join(", ")}, which is not in the sizes`);
    const pieces = Object.values(data.stock).reduce((sum, qty) => sum + qty, 0);
    if (pieces && !location) problems.push("has stock: choose the location it is in");
    else if (pieces && !place) problems.push(`no location ${location}`);
    out.push({ row, code: styleCode, name: data.name, ok: !problems.length, problems, pieces, photos: data.images.length, data: { ...data, code: styleCode, sizes } });
  }
  const ready = out.filter((entry) => entry.ok);
  return {
    rows: out.map(({ data, ...entry }) => entry),
    ready: ready.length,
    problems: out.length - ready.length,
    pieces: ready.reduce((sum, entry) => sum + entry.pieces, 0),
    location: place ? { code: place.code, name: place.name } : null,
    _plan: ready.map((entry) => entry.data),
    _place: place,
  };
}

/** Makes the rows that passed the check: drafts, their sizes and their stock. */
export async function runImport({ tenantId, rows, location = "", by = "" }) {
  const checked = await checkImport({ tenantId, rows, location });
  const made = [];
  const failed = [];
  for (const data of checked._plan) {
    try {
      const result = await withTransaction(async (session) => {
        const { style, skus } = await createStyle({
          tenantId,
          sizes: data.sizes,
          session,
          data: {
            code: data.code,
            name: data.name,
            category: data.category,
            pricePaise: Math.round(data.price * 100),
            ...(data.cost !== undefined ? { costPaise: Math.round(data.cost * 100) } : {}),
            description: data.description,
            attributes: { colour: data.colour, fabric: data.fabric, occasion: data.occasion },
            outfitPart: data.part,
            design: data.design,
            pairsWith: data.pairsWith,
            hsn: data.hsn,
            images: data.images,
          },
        });
        const items = skus.map((sku) => ({ sku, qty: data.stock[sku.size] ?? 0 })).filter((item) => item.qty > 0);
        if (items.length) await receiveStock({ tenantId, locationId: checked._place._id, items, by, note: "Bulk upload", session });
        return { style, pieces: items.reduce((sum, item) => sum + item.qty, 0) };
      });
      made.push({ code: data.code, styleId: String(result.style._id), name: data.name, pieces: result.pieces, images: data.images });
    } catch (error) {
      failed.push({ code: data.code, name: data.name, problem: error.message || "could not be saved" });
    }
  }
  const { _plan, _place, ...check } = checked;
  return { ...check, made, failed };
}
