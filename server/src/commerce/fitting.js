import mongoose from "mongoose";
import { SavedLook, Style } from "../models/index.js";
import { outfitPart, picksFor } from "./picks.js";
import { shopCatalog } from "./shop.js";
import { formPhotos } from "./showcase.js";
import { httpError } from "./orders.js";

// The website's fitting room: she puts a dress, or a top and a bottom, and a layer on the form and
// buys the whole look. This module gives the page its rail (live pieces by part of the look), the
// looks the staff styled (from the catalogue's "goes with"), graded picks for what she has on (the
// same scoring as the store's trial room, at the online stock room), and the looks she saves.

const PARTS = ["dress", "top", "bottom", "layer"];
const MAX_LOOKS = 30;
const trusted = (filter) => mongoose.trusted(filter);

/** One piece per part: a dress takes the place of a top and a bottom, and the other way round. */
export function tidyLook(pieces) {
  const byPart = new Map();
  for (const piece of pieces) {
    if (!PARTS.includes(piece.part)) continue;
    if (piece.part === "dress") { byPart.delete("top"); byPart.delete("bottom"); }
    if (piece.part === "top" || piece.part === "bottom") byPart.delete("dress");
    byPart.set(piece.part, piece);
  }
  return PARTS.map((part) => byPart.get(part)).filter(Boolean);
}

const lookKey = (codes) => [...codes].map((code) => String(code).toUpperCase()).sort().join("+");

/**
 * Looks the staff styled, from the pairings they set in the catalogue: a dress with its layer, a top
 * with its bottom (and a layer that goes with either). In-stock pieces only; no piece in more than
 * two looks, so the list shows the range. Pure.
 */
export function styledLooks(styles, limit = 6) {
  const live = styles.filter((style) => style.inStock && PARTS.includes(style.part));
  const byCode = new Map(live.map((style) => [style.code, style]));
  const pairs = (a, b) => a.pairsWith.includes(b.code) || b.pairsWith.includes(a.code);
  const of = (part) => live.filter((style) => style.part === part);
  const looks = [];
  const used = new Map();
  const add = (pieces) => {
    const key = lookKey(pieces.map((piece) => piece.code));
    if (looks.some((look) => look.key === key)) return;
    if (pieces.some((piece) => (used.get(piece.code) || 0) >= 2)) return;
    for (const piece of pieces) used.set(piece.code, (used.get(piece.code) || 0) + 1);
    const shared = pieces.map((piece) => piece.occasion).reduce((common, list) => common.filter((value) => list.includes(value)));
    // Named by an occasion the pieces share, one not used by an earlier look where there is a choice.
    const taken = new Set(looks.map((look) => look.occasion));
    const occasion = shared.find((value) => !taken.has(value)) || shared[0] || pieces[0].occasion.find((value) => !taken.has(value)) || pieces[0].occasion[0] || "";
    looks.push({ key, occasion, pieces: pieces.map((piece) => piece.code) });
  };
  for (const top of of("top")) {
    for (const bottom of of("bottom").filter((row) => pairs(top, row))) {
      const layer = of("layer").find((row) => pairs(row, top) || pairs(row, bottom));
      add(layer ? [top, bottom, layer] : [top, bottom]);
    }
  }
  for (const dress of of("dress")) {
    const layer = of("layer").find((row) => pairs(row, dress));
    add(layer ? [dress, layer] : [dress]);
  }
  return looks
    .filter((look) => look.pieces.every((code) => byCode.has(code)))
    .slice(0, limit)
    .map(({ occasion, pieces }) => ({ occasion, pieces }));
}

/** What the fitting room page needs: every live piece that is part of a look, and the styled looks. */
export async function fittingRoom({ tenantId, config = null }) {
  const { styles } = await shopCatalog({ tenantId });
  const pieces = styles.filter((style) => PARTS.includes(style.part));
  // Each piece on the form as a see-through copy of its photo alone, when there is one.
  const forms = config ? await formPhotos({ tenantId, config, styles: pieces }) : {};
  return { pieces: pieces.map((style) => ({ ...style, form: forms[style.code] || "" })), styled: styledLooks(pieces) };
}

/** Customer words for why a pick suits what she has on. No staff notes, no shop reasons. */
function reasonsFor(view, trying) {
  const reasons = [];
  if (view.parts.pair === 1) {
    const partner = trying.find((piece) => view.why.pair.toLowerCase().includes(piece.name.toLowerCase()));
    reasons.push(partner ? `Styled with the ${partner.name.toLowerCase()} at the store` : "Styled together at the store");
  }
  if (view.parts.colour >= 0.75 && view.colour) reasons.push(`${view.colour} works with what you have on`);
  if (view.parts.occasion >= 0.5 && view.why.occasion.startsWith("Same occasion:")) reasons.push(`Also for ${view.why.occasion.replace("Same occasion: ", "")}`);
  // A free-size piece fits everyone: "In your size (FREE)" read like a code, not a reason.
  if (view.parts.size >= 0.75) reasons.push(view.size === "FREE" ? "Free size" : `In your size (${view.size})`);
  return reasons.slice(0, 3);
}

/**
 * Picks for the look on the form, from the online stock room: first the parts she has not got
 * (a bottom for a top, a layer for a dress), then swaps for parts she has. Graded, never cut off:
 * the best few come first, each with its reasons.
 */
export async function fittingPicks({ tenantId, pieces, contact = null, letter = "", waist = "", limit = 4 }) {
  const result = await picksFor({ tenantId, pieces, phone: contact?.waId || "", letter, waist, limit });
  const view = (row) => ({ styleCode: row.styleCode, slug: row.styleCode.toLowerCase(), part: row.part, kind: row.kind, size: row.size, skuCode: row.skuCode, left: row.left, reasons: reasonsFor(row, result.trying) });
  return { size: { letter: result.customer.letter, waist: result.customer.waist }, complete: result.complete.map(view), swap: result.swap.map(view) };
}

// ---- Saved looks -------------------------------------------------------------------------------
const lookView = (look) => ({ _id: String(look._id), name: look.name, pieces: look.pieces.map((piece) => ({ styleCode: piece.styleCode, size: piece.size })), createdAt: look.createdAt });

export async function listLooks({ tenantId, contactId }) {
  const looks = await SavedLook.find({ tenantId, contactId }).sort({ createdAt: -1 }).limit(MAX_LOOKS).lean();
  return looks.map(lookView);
}

/** Saves a look (the same pieces again only renames it). Pieces must be in the catalogue. */
export async function saveLook({ tenantId, contactId, name = "", pieces }) {
  const codes = [...new Set(pieces.map((piece) => String(piece.styleCode).toUpperCase()))];
  const styles = await Style.find({ tenantId, code: trusted({ $in: codes }) }, { code: 1, name: 1, category: 1, outfitPart: 1 }).lean();
  const unknown = codes.filter((code) => !styles.some((style) => style.code === code));
  if (unknown.length) throw httpError(404, `Not in the collection: ${unknown.join(", ")}`, "NOT_FOUND");
  const tidy = tidyLook(codes.map((code) => ({ code, part: outfitPart(styles.find((style) => style.code === code)) })));
  if (!tidy.length) throw httpError(400, "Put at least one piece on the form first", "EMPTY_LOOK");
  const sizeOf = new Map(pieces.map((piece) => [String(piece.styleCode).toUpperCase(), String(piece.size || "").toUpperCase().slice(0, 12)]));
  const key = lookKey(tidy.map((piece) => piece.code));
  const existing = await SavedLook.findOne({ tenantId, contactId, key });
  const label = String(name || "").trim().slice(0, 60);
  if (existing) {
    if (label) existing.name = label;
    existing.pieces = tidy.map((piece) => ({ styleCode: piece.code, size: sizeOf.get(piece.code) || "" }));
    await existing.save();
    return { look: lookView(existing), already: true };
  }
  const count = await SavedLook.countDocuments({ tenantId, contactId });
  if (count >= MAX_LOOKS) throw httpError(409, `You have ${MAX_LOOKS} saved looks. Remove one to save another.`, "TOO_MANY_LOOKS");
  const look = await SavedLook.create({ tenantId, contactId, name: label || `Look ${count + 1}`, key, pieces: tidy.map((piece) => ({ styleCode: piece.code, size: sizeOf.get(piece.code) || "" })) });
  return { look: lookView(look), already: false };
}

export async function deleteLook({ tenantId, contactId, id }) {
  if (!/^[0-9a-f]{24}$/i.test(String(id))) throw httpError(404, "Look not found");
  const result = await SavedLook.deleteOne({ tenantId, contactId, _id: id });
  if (!result.deletedCount) throw httpError(404, "Look not found");
}
