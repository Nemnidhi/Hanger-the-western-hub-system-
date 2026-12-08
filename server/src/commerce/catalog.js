import { Order, PurchaseOrder, Sku, StockLevel, StockMove, Style } from "../models/index.js";
import { enqueue } from "../jobs/queue.js";
import mongoose from "mongoose";
import { isDuplicateKeyError } from "../db.js";

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

export const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL", "4XL", "5XL", "FREE"];

/** A size as customers read it: "M", or "Free size" for FREE, FREESIZE, FS, ONESIZE or OS. */
export const sizeLabel = (size) => (/^(FREE(SIZE)?|FS|ONESIZE|OS)$/i.test(String(size).trim()) ? "Free size" : String(size));

/** Sizes in the usual order (XS before S before M...), then numeric sizes, then anything else. */
export function sortSizes(sizes) {
  const rank = (size) => {
    const index = SIZE_ORDER.indexOf(size);
    if (index >= 0) return [0, index];
    if (/^\d+$/.test(size)) return [1, Number(size)];
    return [2, size];
  };
  return [...sizes].sort((a, b) => {
    const [ga, va] = rank(a);
    const [gb, vb] = rank(b);
    return ga - gb || (va < vb ? -1 : va > vb ? 1 : 0);
  });
}

/** A new style with one SKU per size (code = STYLE-SIZE). Starts as a draft, not shown anywhere. */
export async function createStyle({ tenantId, data, sizes, session }) {
  const cleanSizes = sortSizes([...new Set(sizes.map((size) => String(size).trim().toUpperCase()).filter(Boolean))]);
  if (!cleanSizes.length) throw httpError(400, "Give at least one size", "NO_SIZES");
  try {
    const [style] = await Style.create([{ tenantId, ...data, status: "draft" }], { session });
    const skus = await Sku.create(
      cleanSizes.map((size) => ({ tenantId, styleId: style._id, styleCode: style.code, code: `${style.code}-${size}`, size, pricePaise: style.pricePaise })),
      { session, ordered: true },
    );
    return { style, skus };
  } catch (error) {
    if (isDuplicateKeyError(error)) throw httpError(409, `Style code ${data.code} is already used`, "DUPLICATE_CODE");
    throw error;
  }
}

/** Adds sizes to an existing style. */
export async function addSizes({ tenantId, style, sizes, session }) {
  const existing = new Set((await Sku.find({ styleId: style._id }).session(session)).map((sku) => sku.size));
  const fresh = sortSizes([...new Set(sizes.map((size) => String(size).trim().toUpperCase()).filter((size) => size && !existing.has(size)))]);
  if (!fresh.length) return [];
  return Sku.create(fresh.map((size) => ({ tenantId, styleId: style._id, styleCode: style.code, code: `${style.code}-${size}`, size, pricePaise: style.pricePaise })), { session, ordered: true });
}

/**
 * Removes sizes that never had a piece: no stock moves, no stock, no orders and no purchase orders
 * (a size typed by mistake, or S/M/L on a free-size piece). A size with any history stays (it shows as
 * sold out). Sizes already sent to Meta's catalogue are taken off there too.
 */
export async function removeSizes({ tenantId, style, sizes, session }) {
  const wanted = new Set(sizes.map((size) => String(size).trim().toUpperCase()).filter(Boolean));
  const all = await Sku.find({ styleId: style._id }).session(session);
  const picked = all.filter((sku) => wanted.has(sku.size));
  if (picked.length && picked.length >= all.length) throw httpError(409, "A piece needs at least one size: add the right size first, then remove the others.", "LAST_SIZE");
  const removed = [];
  const kept = [];
  for (const sku of picked) {
    const levels = await StockLevel.find({ skuId: sku._id }).session(session).lean();
    const used =
      levels.some((level) => level.onHand || level.reserved) ||
      (await StockMove.exists({ skuId: sku._id }).session(session)) ||
      (await Order.exists({ "lines.skuId": sku._id }).session(session)) ||
      (await PurchaseOrder.exists({ "lines.skuId": sku._id }).session(session));
    if (used) {
      kept.push(sku.size);
      continue;
    }
    await StockLevel.deleteMany({ skuId: sku._id }, { session });
    await Sku.deleteOne({ _id: sku._id }, { session });
    removed.push(sku.size);
    if (sku.metaSyncedAt) await enqueue("catalog.deleteMeta", { codes: [sku.code] }, { session });
  }
  return { removed, kept };
}

/** Changes a style. A new price goes to every size; any change is sent to Meta's catalogue. */
export async function updateStyle({ style, changes, session }) {
  const { status, ...rest } = changes;
  Object.assign(style, rest);
  if (status && status !== style.status) {
    style.status = status;
    if (status === "live" && !style.liveAt) style.liveAt = new Date();
  }
  if (style.status === "live" && !style.images.length) throw httpError(409, "Add at least one photo before putting a style live.", "NO_IMAGES");
  // A piece from the bulk import starts at a Rs 1 placeholder: it cannot go live until it has a real price.
  if (status === "live" && style.pricePaise <= 100) throw httpError(409, "Set the selling price before putting this piece live.", "NO_PRICE");
  await style.save({ session });
  const set = { metaDirty: true };
  if (changes.pricePaise) set.pricePaise = changes.pricePaise;
  await Sku.updateMany({ styleId: style._id }, { $set: set }, { session });
  return style;
}

/**
 * Groups styles as one design in several colours (the website shows them as colour choices of one
 * piece). Keeps a design code one of them already has (the most used, so adding a colour to a group
 * keeps the group's code); otherwise the first style's own code, made unique if another design has it.
 */
export async function groupStyles({ tenantId, ids, session }) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length < 2) throw httpError(400, "Choose at least two styles to group.", "TOO_FEW");
  const styles = await Style.find({ tenantId, _id: mongoose.trusted({ $in: unique }) }, { code: 1, design: 1 }).session(session || null).lean();
  if (styles.length !== unique.length) throw httpError(404, "Some of those styles were not found.", "NOT_FOUND");
  const ordered = unique.map((id) => styles.find((style) => String(style._id) === id));
  const counts = new Map();
  for (const style of ordered) if (style.design) counts.set(style.design, (counts.get(style.design) || 0) + 1);
  let design = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  if (!design) {
    const base = ordered[0].code.toUpperCase().slice(0, 21);
    design = base;
    for (let n = 2; await Style.exists({ tenantId, design, _id: mongoose.trusted({ $nin: unique }) }).session(session || null); n += 1) design = `${base}-${n}`;
  }
  await Style.updateMany({ tenantId, _id: mongoose.trusted({ $in: unique }) }, { $set: { design } }, { session });
  return { design, count: await Style.countDocuments({ tenantId, design }).session(session || null) };
}

/** Takes styles out of their design group: each shows on its own again. */
export async function ungroupStyles({ tenantId, ids, session }) {
  const unique = [...new Set(ids.map(String))];
  const result = await Style.updateMany({ tenantId, _id: mongoose.trusted({ $in: unique }), design: mongoose.trusted({ $ne: "" }) }, { $set: { design: "" } }, { session });
  return { removed: result.modifiedCount };
}
