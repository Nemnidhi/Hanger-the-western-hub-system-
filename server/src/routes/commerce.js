import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Invoice, Location, Order, ORDER_STATUSES, PurchaseBill, Return, Settings, Sku, StockLevel, StockMove, Style, Supplier, getSettings, Transfer } from "../models/index.js";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { withTransaction, isDuplicateKeyError } from "../db.js";
import { audit } from "../audit.js";
import { httpError, parseBody, route } from "./validate.js";
import { addSizes, createStyle, groupStyles, removeSizes, ungroupStyles, updateStyle } from "../commerce/catalog.js";
import { nextStyleCode } from "../commerce/codes.js";
import { IMPORT_MAX_ROWS, checkImport, runImport } from "../commerce/importStyles.js";
import { can } from "../auth/permissions.js";
import { adjustStock, receiveStock } from "../commerce/stock.js";
import { purchaseMonth, purchasesCsv, recordBill } from "../commerce/purchases.js";
import { createTransfer, ewayBillData } from "../commerce/transfers.js";
import { GST_STATES } from "../commerce/pincode.js";
import * as orders from "../commerce/orders.js";
import { bookCourier, cancelBooking, courierRates, refreshLabel } from "../shipping/courier.js";

// The staff app's API for the catalogue, stock, orders, invoices and settings.

const rupeesToPaise = z.number().positive().max(10_000_000).transform((rupees) => Math.round(rupees * 100));
const id = z.string().regex(/^[0-9a-f]{24}$/i, "not a valid id");
// More than this and the screens that search the list in the browser need a search on the server.
const STYLES_LIMIT = 3000;
const items = z.array(z.object({ skuCode: z.string().min(3).max(40), qty: z.number().int().min(1).max(500) })).min(1).max(200);
const paise = z.number().int().min(0).max(1_000_000_000);
const ownPhoto = z.string().regex(/^\/media\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/, "upload the bill photo here first");
// The bill that came with a delivery: pakka (GST invoice) or kaccha (no GST).
const billBody = z.object({
  kind: z.enum(["pakka", "kaccha"]),
  supplierName: z.string().trim().max(120).default(""),
  supplierGstin: z.string().trim().toUpperCase().regex(/^$|^[0-9A-Z]{15}$/, "a GSTIN has 15 letters and digits").default(""),
  billNo: z.string().trim().max(60).default(""),
  billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  amountPaise: paise.refine((value) => value > 0, "the bill amount"),
  taxPaise: paise.default(0),
  photoUrl: ownPhoto.or(z.literal("")).default(""),
  paid: z.boolean().default(false),
  paidVia: z.enum(["", "cash", "upi", "bank", "cheque"]).default(""),
  note: z.string().max(300).default(""),
});

const styleFields = {
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(40),
  description: z.string().max(2000).optional(),
  attributes: z
    .object({
      // (60, as the studio's write-up allows: an AI fabric line such as DRS-012's ran past 40 and its
      // style could not be saved)
      colour: z.string().max(60).optional(),
      fabric: z.string().max(60).optional(),
      neckline: z.string().max(60).optional(),
      sleeve: z.string().max(60).optional(),
      fit: z.string().max(60).optional(),
      pattern: z.string().max(60).optional(),
      occasion: z.array(z.string().max(60)).max(10).optional(),
    })
    .optional(),
  // Outfit picks: the part of a look, how the sizes run, and the styles it goes with.
  outfitPart: z.enum(["", "dress", "top", "bottom", "layer", "other"]).optional(),
  sizing: z.enum(["true", "runs_small", "runs_large"]).optional(),
  pairsWith: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "a style code")).max(12).optional(),
  // The same design in other colours: one code shared by the colours of one article.
  design: z.string().trim().toUpperCase().regex(/^([A-Z0-9][A-Z0-9-]{0,23})?$/, "letters, digits and dashes").optional(),
  adsOff: z.boolean().optional(),
  // From the photo studio, editable in the catalogue.
  highlights: z.array(z.string().trim().max(80)).max(6).optional(),
  imageAlt: z.string().max(300).optional(),
  social: z.object({ instagramCaption: z.string().max(2200), hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, "a hashtag without spaces").transform((value) => value.replace(/^#/, ""))).max(30) }).optional(),
  images: z.array(z.url()).max(20).optional(),
  price: rupeesToPaise,
  cost: z.number().min(0).max(10_000_000).transform((rupees) => Math.round(rupees * 100)).optional(),
  hsn: z.string().regex(/^\d{4,8}$/).optional(),
  supplierId: id.optional(),
  supplierStyleRef: z.string().max(60).optional(),
  preorder: z.boolean().optional(),
};

// A size goes into the size code and the tag's barcode (DRS-015-XL), so letters and digits only.
// A Meta template as Settings names it: Meta's names are small letters, digits and underscores, and a
// space or capital typed by hand would only fail later, when a message is sent. Blank switches it off.
const templateRef = z.object({
  name: z.string().trim().regex(/^[a-z0-9_]{0,512}$/, "a template name in small letters, digits and _ only, like order_update"),
  language: z.string().trim().regex(/^([a-z]{2,3}(_[A-Z]{2})?)?$/, "a language code like en or en_US").default("en"),
});
const sizeName = z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/, "a size in letters and digits only, like M, XL, 32 or FREE");

const toStyleData = ({ price, cost, ...rest }) => ({ ...rest, ...(price !== undefined ? { pricePaise: price } : {}), ...(cost !== undefined ? { costPaise: cost } : {}) });

export function createCommerceRouter({ config, services }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;
  // A malformed id is "not found", never a database cast error.
  router.param("id", (req, res, next, value) => (mongoose.isValidObjectId(value) ? next() : next(httpError(404, "Not found", "NOT_FOUND"))));
  const razorpayReady = Boolean(services?.razorpay);
  const courier = services?.courier || null;

  async function skusByCode(codes, session) {
    const skus = await Sku.find({ tenantId, code: mongoose.trusted({ $in: codes.map((code) => code.toUpperCase()) }) }).session(session || null);
    const missing = codes.filter((code) => !skus.some((sku) => sku.code === code.toUpperCase()));
    if (missing.length) throw httpError(404, `Unknown size codes: ${missing.join(", ")}`, "UNKNOWN_SKU");
    return (code) => skus.find((sku) => sku.code === code.toUpperCase());
  }

  async function locationByCode(code, session) {
    const location = await Location.findOne({ tenantId, code: String(code).toUpperCase() }).session(session || null);
    if (!location) throw httpError(404, `No location ${code}`, "NO_LOCATION");
    return location;
  }

  // ---- Locations and suppliers -------------------------------------------------------------------
  router.get("/api/locations", requireAuth(), route(async (req, res) => {
    res.json({ locations: await Location.find({ tenantId }).sort({ createdAt: 1 }).lean() });
  }));

  router.post("/api/locations", requireAuth(), requirePermission("settings:write"), route(async (req, res) => {
    const body = parseBody(z.object({ code: z.string().regex(/^[A-Za-z0-9]{2,6}$/), name: z.string().min(2).max(80), kind: z.enum(["store", "warehouse"]).default("store"), address: z.string().max(300).default(""), pincode: z.string().regex(/^[1-9]\d{5}$/).optional(), invoicePrefix: z.string().regex(/^[A-Za-z0-9]{2,4}$/), city: z.string().trim().max(50).default(""), gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "a 15-character GSTIN").default("") }), req);
    try {
      const location = await Location.create({ tenantId, ...body });
      await audit({ req, action: "location.create", meta: { locationId: location._id, code: location.code } });
      res.status(201).json({ location });
    } catch (error) {
      if (isDuplicateKeyError(error)) throw httpError(409, "That location code or invoice prefix is already used", "DUPLICATE");
      throw error;
    }
  }));

  router.patch("/api/locations/:code", requireAuth(), requirePermission("settings:write"), route(async (req, res) => {
    const body = parseBody(z.object({ name: z.string().min(2).max(80).optional(), address: z.string().max(300).optional(), pincode: z.string().regex(/^[1-9]\d{5}$/).optional(), city: z.string().trim().max(50).optional(), gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "a 15-character GSTIN").optional(), active: z.boolean().optional() }), req);
    const location = await Location.findOneAndUpdate({ tenantId, code: String(req.params.code).toUpperCase() }, { $set: body }, { new: true, runValidators: true });
    if (!location) throw httpError(404, "Location not found");
    await audit({ req, action: "location.update", meta: { code: location.code, fields: Object.keys(body) } });
    res.json({ location });
  }));

  router.get("/api/suppliers", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    res.json({ suppliers: await Supplier.find({ tenantId }).sort({ name: 1 }).lean() });
  }));

  router.post("/api/suppliers", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ name: z.string().trim().min(2).max(120), city: z.string().max(60).default(""), waId: z.string().regex(/^\d{10,15}$/).optional(), notes: z.string().max(1000).default("") }), req);
    try {
      res.status(201).json({ supplier: await Supplier.create({ tenantId, ...body }) });
    } catch (error) {
      if (isDuplicateKeyError(error)) throw httpError(409, "A supplier with that name exists", "DUPLICATE");
      throw error;
    }
  }));

  // ---- Styles and sizes --------------------------------------------------------------------------
  router.get("/api/styles", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    const filter = { tenantId };
    if (["draft", "live", "archived"].includes(req.query.status)) filter.status = req.query.status;
    else if (req.query.status === "selling") filter.status = mongoose.trusted({ $in: orders.COUNTER_STATUSES });
    // The stock, counter and tag screens search this list, so it carries the whole range, not a page.
    const styles = await Style.find(filter).sort({ updatedAt: -1 }).limit(STYLES_LIMIT).lean();
    const skus = await Sku.find({ styleId: mongoose.trusted({ $in: styles.map((style) => style._id) }) }).lean();
    const levels = await StockLevel.find({ skuId: mongoose.trusted({ $in: skus.map((sku) => sku._id) }) }).lean();
    res.json({
      styles: styles.map((style) => ({
        ...style,
        sizes: skus.filter((sku) => String(sku.styleId) === String(style._id)).map((sku) => ({
          code: sku.code,
          size: sku.size,
          barcode: sku.barcode || "",
          pricePaise: sku.pricePaise,
          stock: levels.filter((level) => String(level.skuId) === String(sku._id)).map(({ locationId, onHand, reserved, available }) => ({ locationId, onHand, reserved, available })),
        })),
      })),
    });
  }));

  // The next style code for a category (DRS-015), offered when a style is added.
  router.get("/api/styles/next-code", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    const category = z.string().trim().min(2).max(40).parse(String(req.query.category || "other"));
    res.json({ code: await nextStyleCode({ tenantId, category }) });
  }));

  router.post("/api/styles", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{2,23}$/), sizes: z.array(sizeName).min(1).max(15), ...styleFields }), req);
    const { sizes, ...data } = body;
    const result = await withTransaction((session) => createStyle({ tenantId, data: toStyleData(data), sizes, session }));
    await audit({ req, action: "style.create", meta: { styleId: result.style._id, code: result.style.code } });
    res.status(201).json(result);
  }));

  // Bulk upload from a spreadsheet: check first (dryRun, nothing saved), then make the drafts.
  router.post("/api/styles/import", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ rows: z.array(z.record(z.string(), z.unknown())).min(1).max(IMPORT_MAX_ROWS, `at most ${IMPORT_MAX_ROWS} rows at a time`), location: z.string().trim().max(20).default(""), dryRun: z.boolean().default(true) }), req);
    const hasStock = body.rows.some((row) => row.stock && typeof row.stock === "object" && Object.values(row.stock).some((qty) => Number(qty) > 0));
    if (hasStock && !can(req.user.role, "stock:write")) throw httpError(403, "Your role cannot receive stock: leave the stock column empty.", "FORBIDDEN");
    if (body.dryRun) {
      const { _plan, _place, ...check } = await checkImport({ tenantId, rows: body.rows, location: body.location });
      return res.json(check);
    }
    const result = await runImport({ tenantId, rows: body.rows, location: body.location, by: req.user.name });
    await audit({ req, action: "style.import", meta: { made: result.made.length, failed: result.failed.length, skipped: result.problems, pieces: result.made.reduce((sum, row) => sum + row.pieces, 0), location: body.location } });
    res.status(201).json(result);
  }));

  router.patch("/api/styles/:id", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const partial = Object.fromEntries(Object.entries(styleFields).map(([key, schema]) => [key, schema.optional()]));
    const body = parseBody(z.object({ ...partial, status: z.enum(["draft", "live", "archived"]).optional(), addSizes: z.array(sizeName).max(15).optional(), removeSizes: z.array(sizeName).max(15).optional() }), req);
    const { addSizes: newSizes, removeSizes: dropSizes, ...changes } = body;
    let sizes = { removed: [], kept: [] };
    let before = {};
    const style = await withTransaction(async (session) => {
      const found = await Style.findOne({ _id: req.params.id, tenantId }).session(session);
      if (!found) throw httpError(404, "Style not found");
      before = { pricePaise: found.pricePaise, status: found.status };
      if (newSizes?.length) await addSizes({ tenantId, style: found, sizes: newSizes, session });
      if (dropSizes?.length) sizes = await removeSizes({ tenantId, style: found, sizes: dropSizes, session });
      return updateStyle({ style: found, changes: toStyleData(changes), session });
    });
    await audit({ req, action: "style.update", targetType: "style", targetId: style._id, meta: { styleId: style._id, code: style.code, name: style.name, fields: Object.keys(body), ...(before.pricePaise !== style.pricePaise ? { priceFrom: before.pricePaise, priceTo: style.pricePaise } : {}), ...(before.status !== style.status ? { statusFrom: before.status, statusTo: style.status } : {}), ...(sizes.removed.length ? { removedSizes: sizes.removed } : {}) } });
    res.json({ style, removedSizes: sizes.removed, keptSizes: sizes.kept });
  }));

  // The same design in several colours, by ticking the styles: no code to type.
  router.post("/api/styles/group", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ ids: z.array(id).min(2, "Choose at least two styles to group.").max(30) }), req);
    const result = await withTransaction((session) => groupStyles({ tenantId, ids: body.ids, session }));
    await audit({ req, action: "style.group", meta: { design: result.design, styles: body.ids.length } });
    res.json(result);
  }));

  router.post("/api/styles/ungroup", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ ids: z.array(id).min(1).max(30) }), req);
    const result = await withTransaction((session) => ungroupStyles({ tenantId, ids: body.ids, session }));
    await audit({ req, action: "style.ungroup", meta: { styles: body.ids.length, removed: result.removed } });
    res.json(result);
  }));

  router.patch("/api/skus/:code", requireAuth(), requirePermission("catalog:write"), route(async (req, res) => {
    const body = parseBody(z.object({ barcode: z.string().trim().min(4).max(40) }), req);
    try {
      const sku = await Sku.findOneAndUpdate({ tenantId, code: String(req.params.code).toUpperCase() }, { $set: { barcode: body.barcode } }, { new: true });
      if (!sku) throw httpError(404, "Size code not found");
      res.json({ sku });
    } catch (error) {
      if (isDuplicateKeyError(error)) throw httpError(409, "That barcode is on another piece", "DUPLICATE");
      throw error;
    }
  }));

  // ---- Stock -------------------------------------------------------------------------------------
  router.get("/api/stock/moves", requireAuth(), requirePermission("stock:read"), route(async (req, res) => {
    const filter = { tenantId };
    if (req.query.sku) filter.skuCode = String(req.query.sku).toUpperCase();
    res.json({ moves: await StockMove.find(filter).sort({ at: -1 }).limit(200).lean() });
  }));

  router.post("/api/stock/receive", requireAuth(), requirePermission("stock:write"), route(async (req, res) => {
    const body = parseBody(z.object({ location: z.string(), items, supplierId: id.optional(), note: z.string().max(300).default(""), bill: billBody.optional() }), req);
    const bill = await withTransaction(async (session) => {
      const location = await locationByCode(body.location, session);
      const find = await skusByCode(body.items.map((item) => item.skuCode), session);
      const note = body.note || (body.bill ? `${body.bill.kind === "pakka" ? "Bill" : "Kaccha bill"}${body.bill.billNo ? ` ${body.bill.billNo}` : ""}` : "");
      await receiveStock({ tenantId, locationId: location._id, items: body.items.map((item) => ({ sku: find(item.skuCode), qty: item.qty })), supplierId: body.supplierId || null, by: req.user.name, note, session });
      return body.bill ? recordBill({ tenantId, bill: body.bill, supplierId: body.supplierId || null, locationId: location._id, items: body.items, by: req.user.name, session }) : null;
    });
    await audit({ req, action: "stock.receive", meta: { location: body.location, pieces: body.items.reduce((total, item) => total + item.qty, 0), purchaseBill: bill?.number } });
    res.json({ ok: true, bill });
  }));

  // ---- Purchase bills (pakka and kaccha), with what is still owed ------------------------------------
  const month = z.string().regex(/^\d{4}-\d{2}$/, "a month like 2026-12");
  router.get("/api/purchases", requireAuth(), requirePermission("reports:read"), route(async (req, res) => {
    const query = parseBody(z.object({ month, kind: z.enum(["", "pakka", "kaccha"]).default("") }), { body: req.query });
    res.json(await purchaseMonth({ tenantId, month: query.month, kind: query.kind }));
  }));

  router.get("/api/purchases.csv", requireAuth(), requirePermission("reports:read"), route(async (req, res) => {
    const query = parseBody(z.object({ month, kind: z.enum(["", "pakka", "kaccha"]).default("") }), { body: req.query });
    const { bills } = await purchaseMonth({ tenantId, month: query.month, kind: query.kind });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="purchases-${query.month}${query.kind ? `-${query.kind}` : ""}.csv"`);
    // The byte-order mark makes Excel read the file as UTF-8.
    res.send(String.fromCharCode(0xfeff) + purchasesCsv(bills, config.PUBLIC_BASE_URL || ""));
  }));

  router.patch("/api/purchases/:id", requireAuth(), requirePermission("stock:write"), route(async (req, res) => {
    const changes = parseBody(
      z.object({
        paid: z.boolean().optional(),
        paidVia: z.enum(["", "cash", "upi", "bank", "cheque"]).optional(),
        billNo: z.string().trim().max(60).optional(),
        amountPaise: paise.refine((value) => value > 0, "the bill amount").optional(),
        taxPaise: paise.optional(),
        photoUrl: ownPhoto.or(z.literal("")).optional(),
        note: z.string().max(300).optional(),
      }),
      req,
    );
    const bill = id.safeParse(req.params.id).success ? await PurchaseBill.findOne({ _id: req.params.id, tenantId }) : null;
    if (!bill) throw httpError(404, "Bill not found", "NOT_FOUND");
    Object.assign(bill, changes);
    if (bill.kind === "kaccha") bill.taxPaise = 0;
    if (bill.taxPaise > bill.amountPaise) throw httpError(400, "The GST cannot be more than the whole bill", "BAD_TAX");
    if (changes.paid === true && !bill.paidAt) {
      bill.paidAt = new Date();
      if (!bill.paidVia) bill.paidVia = "cash";
    }
    if (changes.paid === false) {
      bill.paidAt = null;
      bill.paidVia = "";
    }
    await bill.save();
    await audit({ req, action: "purchase.update", meta: { purchaseBill: bill.number, changes: Object.keys(changes) } });
    res.json({ bill });
  }));

  router.post("/api/stock/count", requireAuth(), requirePermission("stock:write"), route(async (req, res) => {
    const body = parseBody(z.object({ location: z.string(), skuCode: z.string(), counted: z.number().int().min(0).max(100000), note: z.string().min(2).max(300) }), req);
    const change = await withTransaction(async (session) => {
      const location = await locationByCode(body.location, session);
      const find = await skusByCode([body.skuCode], session);
      return adjustStock({ tenantId, locationId: location._id, sku: find(body.skuCode), counted: body.counted, by: req.user.name, note: body.note, session });
    });
    await audit({ req, action: "stock.count", meta: { skuCode: body.skuCode, change } });
    res.json({ change });
  }));

  router.post("/api/stock/transfer", requireAuth(), requirePermission("stock:write"), route(async (req, res) => {
    const body = parseBody(z.object({ from: z.string(), to: z.string(), items, note: z.string().max(300).default("") }), req);
    const transfer = await withTransaction(async (session) => {
      const [from, to] = [await locationByCode(body.from, session), await locationByCode(body.to, session)];
      const find = await skusByCode(body.items.map((item) => item.skuCode), session);
      return createTransfer({ tenantId, from, to, items: body.items.map((item) => ({ sku: find(item.skuCode), qty: item.qty })), by: req.user.name, note: body.note, session });
    });
    await audit({ req, action: "stock.transfer", meta: { from: body.from, to: body.to, transferId: transfer._id } });
    res.json({ ok: true, transfer });
  }));

  // ---- Transfers: delivery challans and e-way bill data -------------------------------------------
  router.get("/api/transfers", requireAuth(), requirePermission("stock:read"), route(async (req, res) => {
    const transfers = await Transfer.find({ tenantId }).sort({ at: -1 }).limit(100).lean();
    const names = new Map((await Location.find({ tenantId }, { code: 1, name: 1 }).lean()).map((row) => [String(row._id), row.name || row.code]));
    res.json({ transfers: transfers.map((row) => ({ ...row, from: names.get(String(row.fromLocationId)) || "", to: names.get(String(row.toLocationId)) || "", pieces: row.lines.reduce((sum, line) => sum + line.qty, 0) })) });
  }));

  async function loadTransfer(transferId) {
    if (!/^[0-9a-f]{24}$/i.test(transferId)) throw httpError(404, "Transfer not found");
    const transfer = await Transfer.findOne({ _id: transferId, tenantId });
    if (!transfer) throw httpError(404, "Transfer not found");
    return transfer;
  }

  router.get("/api/transfers/:id", requireAuth(), requirePermission("stock:read"), route(async (req, res) => {
    const transfer = await loadTransfer(req.params.id);
    const settings = await getSettings(tenantId);
    const eway = await ewayBillData({ tenantId, transfer });
    res.json({ transfer, eway, business: { legalName: settings.legalName, brandName: settings.brandName, gstin: settings.gstin, address: settings.registeredAddress }, thresholdPaise: settings.eway?.thresholdPaise ?? 50_000_00 });
  }));

  router.patch("/api/transfers/:id", requireAuth(), requirePermission("stock:write"), route(async (req, res) => {
    const body = parseBody(
      z.object({
        transport: z.object({ mode: z.enum(["road", "rail", "air", "ship"]).optional(), vehicleNo: z.string().trim().toUpperCase().regex(/^$|^[A-Z0-9]{4,15}$/, "a vehicle number like MP09AB1234").optional(), transporterName: z.string().trim().max(100).optional(), transporterId: z.string().trim().toUpperCase().regex(/^$|^[0-9A-Z]{15}$/, "a 15-character transporter ID").optional(), distanceKm: z.number().min(0).max(4000).optional() }).optional(),
        ewayBillNo: z.string().trim().regex(/^$|^\d{12}$/, "a 12-digit e-way bill number").optional(),
      }),
      req,
    );
    const transfer = await loadTransfer(req.params.id);
    if (body.transport) for (const [key, value] of Object.entries(body.transport)) if (value !== undefined) transfer.set(`transport.${key}`, value);
    if (body.ewayBillNo !== undefined) {
      transfer.ewayBillNo = body.ewayBillNo;
      transfer.ewayBillAt = body.ewayBillNo ? new Date() : null;
    }
    await transfer.save();
    await audit({ req, action: "transfer.update", meta: { transferId: transfer._id } });
    res.json({ transfer, eway: await ewayBillData({ tenantId, transfer }) });
  }));

  // ---- Orders ------------------------------------------------------------------------------------
  // Filters: status (one, or "open" / "to_ship" / "done"), channel, conversationId, q (order number,
  // phone or name).
  const STATUS_GROUPS = {
    open: ["draft", "awaiting_payment", "awaiting_confirmation"],
    to_ship: ["confirmed", "packed"],
    done: ["shipped", "delivered", "rto", "returned", "cancelled"],
  };
  router.get("/api/orders", requireAuth(), requirePermission("orders:read"), route(async (req, res) => {
    const filter = { tenantId };
    const status = String(req.query.status || "");
    if (ORDER_STATUSES.includes(status)) filter.status = status;
    else if (STATUS_GROUPS[status]) filter.status = mongoose.trusted({ $in: STATUS_GROUPS[status] });
    if (["whatsapp", "website", "store", "phone", "marketplace"].includes(req.query.channel)) filter.channel = req.query.channel;
    if (mongoose.isValidObjectId(req.query.conversationId)) filter.conversationId = req.query.conversationId;
    const q = String(req.query.q || "").trim().slice(0, 60);
    if (q) {
      const number = Number(q.replace(/^[A-Za-z]+-?/, ""));
      const digits = q.replace(/\D/g, "");
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const or = [{ "customer.name": mongoose.trusted({ $regex: escaped, $options: "i" }) }, { "shipTo.name": mongoose.trusted({ $regex: escaped, $options: "i" }) }];
      if (Number.isInteger(number) && number > 0) or.push({ number });
      if (digits.length >= 4) or.push({ "customer.phone": mongoose.trusted({ $regex: `${digits}$` }) });
      filter.$or = mongoose.trusted(or);
    }
    const settings = await getSettings(tenantId);
    res.json({ prefix: settings.orderPrefix, orders: await Order.find(filter).sort({ createdAt: -1 }).limit(200).select("-history").lean() });
  }));

  // The day at a glance: what needs doing, and today's sales (invoices less credit notes, India time).
  router.get("/api/summary", requireAuth(), requirePermission("orders:read"), route(async (req, res) => {
    const istMidnight = new Date(Math.floor((Date.now() + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000);
    const counts = await Order.aggregate([{ $match: { tenantId } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
    const byStatus = Object.fromEntries(counts.map((row) => [row._id, row.n]));
    const sales = await Invoice.aggregate([
      { $match: { tenantId, date: mongoose.trusted({ $gte: istMidnight }) } },
      { $lookup: { from: "orders", localField: "orderId", foreignField: "_id", as: "order" } },
      { $group: { _id: { kind: "$kind", channel: { $first: "$order.channel" } }, totalPaise: { $sum: "$totals.totalPaise" }, n: { $sum: 1 } } },
    ]);
    const today = { storePaise: 0, onlinePaise: 0, returnsPaise: 0, invoices: 0 };
    for (const row of sales) {
      if (row._id.kind === "credit_note") today.returnsPaise += row.totalPaise;
      else {
        today.invoices += row.n;
        if (row._id.channel === "store") today.storePaise += row.totalPaise;
        else today.onlinePaise += row.totalPaise;
      }
    }
    const lowStock = await StockLevel.countDocuments({ tenantId, onHand: mongoose.trusted({ $gt: 0 }), available: mongoose.trusted({ $lte: 1 }) });
    const needsState = await Order.countDocuments({ tenantId, status: "confirmed", invoiceId: null });
    res.json({ byStatus, today, lowStock, needsState, prefix: (await getSettings(tenantId)).orderPrefix });
  }));

  router.get("/api/orders/:id", requireAuth(), requirePermission("orders:read"), route(async (req, res) => {
    const order = await Order.findOne({ _id: req.params.id, tenantId }).lean();
    if (!order) throw httpError(404, "Order not found");
    const invoices = await Invoice.find({ orderId: order._id }).lean();
    // The first photo of each piece, for the order screen (read only; the order keeps no photos itself).
    const codes = [...new Set(order.lines.map((line) => line.styleCode).filter(Boolean))];
    const styles = codes.length ? await Style.find({ tenantId, code: mongoose.trusted({ $in: codes }) }, { code: 1, images: mongoose.trusted({ $slice: 1 }) }).lean() : [];
    const photos = Object.fromEntries(styles.filter((style) => style.images?.[0]).map((style) => [style.code, style.images[0]]));
    res.json({ order, invoices, courierReady: Boolean(courier), photos });
  }));

  // A sale at the store counter (the POS screen calls this).
  router.post("/api/store-sales", requireAuth(), requirePermission("orders:write"), route(async (req, res) => {
    const body = parseBody(z.object({ location: z.string(), items, method: z.enum(["store_cash", "store_upi", "store_card"]), customer: z.object({ name: z.string().max(80).optional(), phone: z.string().max(15).optional() }).default({}), exchangeReturnId: id.optional(), code: z.string().trim().max(20).default(""), redeem: z.number().int().min(0).max(1_000_000).default(0) }), req);
    const order = await withTransaction(async (session) => {
      const location = await locationByCode(body.location, session);
      const sale = await orders.storeSale({ tenantId, locationId: location._id, items: body.items, method: body.method, customer: body.customer, code: body.code, redeem: body.redeem, by: req.user, session });
      // An exchange: the credit from a return goes into this bill; the customer pays the difference.
      if (body.exchangeReturnId) {
        const ret = await Return.findOneAndUpdate({ _id: body.exchangeReturnId, tenantId, "refund.method": "exchange", exchangeOrderId: null }, { $set: { exchangeOrderId: sale._id } }, { new: true, session });
        if (!ret) throw httpError(409, "That exchange credit has already been used or is not an exchange.", "CREDIT_USED");
        sale.history.push(orders.historyEntry(req.user, "exchange", `credit ₹${(ret.refund.amountPaise / 100).toFixed(2)} from return ${ret.number} (order ${ret.orderNumber})`));
        await sale.save({ session });
      }
      return sale;
    });
    await audit({ req, action: "order.store_sale", targetType: "order", targetId: order._id, meta: { orderId: order._id, number: order.number, totalPaise: order.totals?.totalPaise, method: body.method, ...(order.discount?.code ? { code: order.discount.code } : {}), ...(order.discount?.pointsUsed ? { pointsUsed: order.discount.pointsUsed } : {}) } });
    res.status(201).json({ order, invoice: await Invoice.findById(order.invoiceId).lean() });
  }));

  // Staff actions on an order. Each runs in one transaction with everything it changes.
  const actions = {
    confirm: { permission: "orders:write", schema: z.object({}), run: (order, body, req, session) => orders.confirmOrder({ tenantId, order, by: req.user, session }) },
    // shopFault: the shop cancelled (out of stock, cannot deliver): a paid order is refunded in full.
    cancel: { permission: "orders:write", schema: z.object({ reason: z.string().min(2).max(200), shopFault: z.boolean().default(false) }), run: (order, body, req, session) => orders.cancelOrder({ tenantId, order, by: req.user, reason: body.reason, shopFault: body.shopFault, session }) },
    "payment-choice": { permission: "orders:write", schema: z.object({ method: z.enum(["prepaid", "cod"]) }), run: (order, body, req, session) => orders.choosePayment({ tenantId, order, method: body.method, razorpayReady, by: req.user, session }) },
    state: {
      permission: "orders:write",
      schema: z.object({ stateCode: z.string().refine((code) => Boolean(GST_STATES[code]), "unknown GST state code") }),
      run: (order, body, req, session) => orders.setDeliveryState({ tenantId, order, stateCode: body.stateCode, state: GST_STATES[body.stateCode], by: req.user, session }),
    },
    pack: { permission: "orders:fulfil", schema: z.object({}), run: (order, body, req, session) => orders.markPacked({ tenantId, order, by: req.user, session }) },
    ship: { permission: "orders:fulfil", schema: z.object({ courier: z.string().min(2).max(40), awb: z.string().min(4).max(40) }), run: (order, body, req, session) => orders.markShipped({ tenantId, order, courier: body.courier, awb: body.awb, by: req.user, session }) },
    deliver: { permission: "orders:fulfil", schema: z.object({}), run: (order, body, req, session) => orders.markDelivered({ tenantId, order, by: req.user, session }) },
    rto: { permission: "orders:fulfil", schema: z.object({ note: z.string().max(200).default("") }), run: (order, body, req, session) => orders.markRto({ tenantId, order, by: req.user, note: body.note, session }) },
    return: { permission: "orders:write", schema: z.object({ reason: z.string().min(2).max(200) }), run: (order, body, req, session) => orders.markReturned({ tenantId, order, by: req.user, reason: body.reason, session }) },
  };

  router.post("/api/orders/:id/:action", requireAuth(), route(async (req, res, next) => {
    const action = actions[req.params.action];
    if (!action) return next();
    return requirePermission(action.permission)(req, res, async (error) => {
      if (error) return next(error);
      try {
        const body = parseBody(action.schema, req);
        const order = await withTransaction(async (session) => {
          const found = await Order.findOne({ _id: req.params.id, tenantId }).session(session);
          if (!found) throw httpError(404, "Order not found");
          return action.run(found, body, req, session);
        });
        await audit({ req, action: `order.${req.params.action}`, targetType: "order", targetId: order._id, meta: { orderId: order._id, number: order.number } });
        res.json({ order });
      } catch (failure) {
        next(failure);
      }
    });
  }));

  // ---- Courier booking ---------------------------------------------------------------------------
  const weight = z.coerce.number().int().min(50).max(30000).optional();
  router.get("/api/orders/:id/courier-rates", requireAuth(), requirePermission("orders:fulfil"), route(async (req, res) => {
    const order = await Order.findOne({ _id: req.params.id, tenantId });
    if (!order) throw httpError(404, "Order not found");
    const query = parseBody(z.object({ weight }), { body: req.query });
    res.json(await courierRates({ tenantId, order, courier, weightGrams: query.weight }));
  }));

  router.post("/api/orders/:id/book-courier", requireAuth(), requirePermission("orders:fulfil"), route(async (req, res) => {
    const body = parseBody(z.object({ courierId: z.number().int().positive(), weightGrams: weight }), req);
    const order = await bookCourier({ tenantId, orderId: req.params.id, courierId: body.courierId, weightGrams: body.weightGrams, courier, by: req.user });
    await audit({ req, action: "order.book_courier", meta: { orderId: order._id, awb: order.shipment.awb } });
    res.json({ order });
  }));

  router.post("/api/orders/:id/courier-label", requireAuth(), requirePermission("orders:fulfil"), route(async (req, res) => {
    res.json({ order: await refreshLabel({ tenantId, orderId: req.params.id, courier }) });
  }));

  router.post("/api/orders/:id/cancel-courier", requireAuth(), requirePermission("orders:fulfil"), route(async (req, res) => {
    const order = await cancelBooking({ tenantId, orderId: req.params.id, courier, by: req.user });
    await audit({ req, action: "order.cancel_courier", meta: { orderId: order._id } });
    res.json({ order });
  }));

  // The pickup addresses saved in the Shiprocket account (for the Settings page).
  router.get("/api/shipping/pickup-locations", requireAuth(), requirePermission("settings:read"), route(async (req, res) => {
    res.json({ ready: Boolean(courier), locations: courier ? await courier.pickupLocations() : [] });
  }));

  router.get("/api/invoices/:id", requireAuth(), requirePermission("orders:read"), route(async (req, res) => {
    const invoice = await Invoice.findOne({ _id: req.params.id, tenantId }).lean();
    if (!invoice) throw httpError(404, "Invoice not found");
    res.json({ invoice });
  }));

  // ---- Settings ----------------------------------------------------------------------------------
  router.get("/api/settings", requireAuth(), requirePermission("settings:read"), route(async (req, res) => {
    res.json({ settings: await getSettings(tenantId), paymentsReady: razorpayReady, courierReady: Boolean(courier) });
  }));

  router.patch("/api/settings", requireAuth(), requirePermission("settings:write"), route(async (req, res) => {
    const body = parseBody(
      z.object({
        brandName: z.string().min(2).max(80).optional(),
        brand: z
          .object({
            city: z.string().trim().max(60).optional(),
            line: z.string().trim().min(2).max(40).optional(),
            about: z.string().trim().max(300).optional(),
            colour: z.string().trim().transform((value) => value.replace(/^#/, "")).refine((value) => /^$|^[0-9A-Fa-f]{6}$/.test(value), "a colour like 7A2E4F").optional(),
          })
          .optional(),
        legalName: z.string().max(120).optional(),
        gstin: z.string().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/).optional(),
        registeredAddress: z.string().max(300).optional(),
        stateCode: z.string().refine((code) => Boolean(GST_STATES[code])).optional(),
        orderPrefix: z.string().regex(/^[A-Z]{2,5}$/).optional(),
        onlineLocationCode: z.string().max(6).optional(),
        defaultHsn: z.string().regex(/^\d{4,8}$/).optional(),
        paymentHoldMinutes: z.number().int().min(5).max(1440).optional(),
        refunds: z.object({ staffLimitPaise: z.number().int().min(0).max(100_000_000).optional(), feePct: z.number().min(0).max(10).optional() }).optional(),
        delivery: z.object({ chargePaise: z.number().int().min(0).max(1_000_000).optional(), freeAbovePaise: z.number().int().min(0).max(100_000_000).optional() }).optional(),
        cod: z.object({ enabled: z.boolean().optional(), maxOrderPaise: z.number().int().min(0).optional(), lowBelow: z.number().min(0).max(1).optional(), highFrom: z.number().min(0).max(1).optional(), confirmHours: z.number().int().min(1).max(72).optional(), feePaise: z.number().int().min(0).max(1_000_000).optional() }).optional(),
        shipping: z.object({ pickupLocation: z.string().trim().max(60).optional(), weightGrams: z.number().int().min(50).max(30000).optional(), lengthCm: z.number().int().min(1).max(200).optional(), breadthCm: z.number().int().min(1).max(200).optional(), heightCm: z.number().int().min(1).max(200).optional() }).optional(),
        picks: z
          .object({
            weights: z.object(Object.fromEntries(["size", "pair", "colour", "occasion", "taste", "push"].map((key) => [key, z.number().int().min(0).max(40)]))).optional(),
            newDays: z.number().int().min(1).max(90).optional(),
            slowDays: z.number().int().min(7).max(365).optional(),
            autoSend: z.boolean().optional(),
            autoSendDelayMinutes: z.number().int().min(10).max(1440).optional(),
            minGapDays: z.number().int().min(1).max(60).optional(),
            template: templateRef.optional(),
          })
          .optional(),
        broadcasts: z
          .object({
            minGapDays: z.number().int().min(0).max(30).optional(),
            dailyLimit: z.number().int().min(50).max(100000).optional(),
            sendFromHour: z.number().int().min(0).max(23).optional(),
            sendUntilHour: z.number().int().min(1).max(24).optional(),
          })
          .refine((value) => value.sendFromHour === undefined || value.sendUntilHour === undefined || value.sendFromHour < value.sendUntilHour, "Sending must start before it ends")
          .optional(),
        shop: z
          .object({
            loginTemplate: templateRef.optional(),
            whatsappNumber: z.string().trim().max(20).optional(),
            upiId: z.union([z.literal(""), z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,64}$/, "a UPI ID like thehanger@okhdfc")]).optional(),
            instagram: z.string().trim().max(60).optional(),
            supportEmail: z.union([z.literal(""), z.email().max(120)]).optional(),
            supportPhone: z.union([z.literal(""), z.string().trim().regex(/^\+?[\d\s-]{10,16}$/, "a phone number")]).optional(),
            grievanceName: z.string().trim().max(80).optional(),
            storeHours: z.string().trim().max(120).optional(),
            heroFirst: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, "a style code like DRS-006")).max(20).optional(),
            heroRing: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, "a style code like DRS-006")).max(8, "at most 8 pieces in the ring").optional(),
            railPieces: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, "a style code like DRS-006")).max(500).optional(),
            ga4Id: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^G-[A-Z0-9]{4,16}$/, "a GA4 measurement id like G-AB12CD34EF")]).optional(),
            // The code alone, or the whole <meta name="google-site-verification" content="..."> tag pasted in.
            searchConsole: z
              .string()
              .trim()
              .max(300)
              .transform((value) => (/content="([^"]+)"/.exec(value)?.[1] || value).trim())
              .refine((value) => value === "" || /^[\w-]{10,100}$/.test(value), "the code from Search Console's HTML tag")
              .optional(),
            shippingNote: z.string().trim().max(300).optional(),
            returnsNote: z.string().trim().max(300).optional(),
            sizeCharts: z.array(z.object({ name: z.string().trim().min(1).max(60), categories: z.array(z.string().trim().toLowerCase().max(40)).max(20), unit: z.string().trim().max(20).default("inches"), columns: z.array(z.string().trim().max(20)).min(2).max(8), rows: z.array(z.array(z.string().trim().max(12)).max(8)).max(20), note: z.string().trim().max(200).default("") })).max(10).optional(),
          })
          .optional(),
        eway: z.object({ thresholdPaise: z.number().int().min(0).max(1_00_00_000_00).optional(), defaultDistanceKm: z.number().min(0).max(4000).optional() }).optional(),
        brief: z
          .object({
            enabled: z.boolean().optional(),
            hour: z.number().int().min(5).max(12).optional(),
            minute: z.number().int().min(0).max(59).optional(),
            phones: z.array(z.string().trim().regex(/^\+?[\d\s-]{10,16}$/, "a mobile number")).max(5).optional(),
            template: templateRef.optional(),
          })
          .optional(),
        buying: z
          .object({
            coverDays: z.number().int().min(7).max(180).optional(),
            leadDays: z.number().int().min(1).max(120).optional(),
            minMarkupPct: z.number().min(0).max(300).optional(),
            trialDays: z.number().int().min(7).max(90).optional(),
            calendar: z
              .array(z.object({ name: z.string().trim().min(2).max(60), date: z.iso.date(), yearly: z.boolean().default(false), buyWeeksBefore: z.number().int().min(0).max(26).default(4), categories: z.array(z.string().trim().toLowerCase().max(40)).max(20).default([]), note: z.string().trim().max(200).default("") }))
              .max(40)
              .optional(),
          })
          .optional(),
        loyalty: z
          .object({
            enabled: z.boolean().optional(),
            rupeesPerPoint: z.number().int().min(1).max(10000).optional(),
            pointValuePaise: z.number().int().min(1).max(10000).optional(),
            maxRedeemPct: z.number().min(0).max(100).optional(),
            minRedeemPoints: z.number().int().min(0).max(100000).optional(),
            referrerPoints: z.number().int().min(0).max(100000).optional(),
            referralDiscountPct: z.number().min(0).max(50).optional(),
            tiers: z
              .array(z.object({ name: z.string().trim().min(2).max(30), minSpendPaise: z.number().int().min(0).max(1_000_000_00), multiplier: z.number().min(1).max(5), perk: z.string().trim().max(120).default("") }))
              .min(1)
              .max(6)
              .refine((tiers) => tiers.some((tier) => tier.minSpendPaise === 0), "One tier must start at Rs 0")
              .refine((tiers) => new Set(tiers.map((tier) => tier.minSpendPaise)).size === tiers.length, "Two tiers start at the same spend")
              .optional(),
          })
          .optional(),
        studio: z
          .object({
            backdrop: z.string().regex(/^#?[0-9A-Fa-f]{6}$/).transform((value) => value.replace("#", "").toUpperCase()).optional(),
            voice: z.string().max(600).optional(),
            hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, "a hashtag without spaces").transform((value) => value.replace(/^#/, ""))).max(10).optional(),
            monthlyLimit: z.number().int().min(0).max(1_000_000).optional(),
            modelEngine: z.enum(["gemini", "photoroom"]).optional(),
            modelLook: z.string().trim().max(200).optional(),
            styleGuide: z.string().trim().max(800).optional(),
          })
          .optional(),
        tags: z
          .object({
            brandLine: z.string().trim().max(30).optional(),
            qrUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(200)]).optional(),
            footer: z.string().trim().max(30).optional(),
            showName: z.boolean().optional(),
            widthMm: z.number().min(25).max(110).optional(),
            heightMm: z.number().min(15).max(80).optional(),
          })
          .optional(),
        templates: z.object({ orderUpdate: templateRef.optional() }).optional(),
        savedReplies: z.array(z.object({ title: z.string().trim().min(1, "a short name").max(40), text: z.string().trim().min(2, "the reply").max(1000) })).max(30).optional(),
        stylist: z
          .object({
            enabled: z.boolean().optional(),
            dailyLimit: z.number().int().min(1).max(100).optional(),
            pauseMinutes: z.number().int().min(0).max(1440).optional(),
            handoffHours: z.number().int().min(1).max(168).optional(),
            notes: z.string().trim().max(1500).optional(),
          })
          .optional(),
        ads: z.object({ sendPurchases: z.boolean().optional(), channels: z.array(z.enum(["website", "whatsapp", "store"])).max(3).optional() }).optional(),
        instagram: z
          .object({
            commentReplies: z.boolean().optional(),
            humanAgent: z.boolean().optional(),
            matchScreenshots: z.boolean().optional(),
            nudge: z.boolean().optional(),
            publicReply: z.string().trim().max(200).optional(),
            // A keyword, or "*" for any comment (tried after the keywords).
            rules: z.array(z.object({ keyword: z.string().trim().toLowerCase().max(30).refine((value) => value === "*" || value.length >= 2, "a keyword of 2 letters or more, or * for any comment"), reply: z.string().trim().min(2).max(900), publicReply: z.string().trim().max(200).default("") })).max(20).optional(),
          })
          .optional(),
        replies: z
          .object({
            whatsapp: z.boolean().optional(),
            instagram: z.boolean().optional(),
            welcome: z.string().trim().min(2).max(500).optional(),
            storeHours: z.string().trim().max(120).optional(),
            pauseMinutes: z.number().int().min(0).max(1440).optional(),
            handoffHours: z.number().int().min(1).max(168).optional(),
            dailyLimit: z.number().int().min(1).max(100).optional(),
            rules: z
              .array(
                z.object({
                  keywords: z.array(z.string().trim().toLowerCase().min(2).max(40)).min(1).max(10),
                  reply: z.string().trim().max(900).default(""),
                  codes: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "a style code like DRS-015")).max(5).default([]),
                  handoff: z.boolean().default(false),
                }).refine((rule) => rule.reply || rule.handoff || rule.codes.length, "a rule needs a reply, pieces, or hand over to staff"),
              )
              .max(40)
              .optional(),
          })
          .optional(),
      }),
      req,
    );
    const set = {};
    for (const [key, value] of Object.entries(body)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const [inner, innerValue] of Object.entries(value)) set[`${key}.${inner}`] = innerValue;
      } else set[key] = value;
    }
    if (body.gstin && body.stateCode === undefined) set.stateCode = body.gstin.slice(0, 2);
    await getSettings(tenantId);
    const settings = await Settings.findOneAndUpdate({ tenantId }, { $set: set }, { new: true, runValidators: true });
    await audit({ req, action: "settings.update", meta: { fields: Object.keys(set) } });
    res.json({ settings });
  }));

  return router;
}
