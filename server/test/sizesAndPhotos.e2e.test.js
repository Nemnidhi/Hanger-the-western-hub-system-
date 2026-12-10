import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import mongoose from "mongoose";
import sharp from "sharp";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle, sizeLabel } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { Location, Settings, Sku, StockLevel, Style, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// Taking sizes off a piece (only sizes that never had a piece), the "Free size" label, and photos
// made smaller for the website at /media/w/<width>/<name>.

let config;
let baseUrl;
let server;

test.before(async () => {
  await connectTestDb();
  config = testConfig();
  server = http.createServer(createApp({ config }));
  baseUrl = await listen(server);
});
test.beforeEach(clearCollections);
test.after(async () => {
  server?.close();
  await mongoose.disconnect();
});

async function login(role) {
  const user = await User.create({ tenantId: config.TENANT_ID, name: role, email: `${role}@hanger.test`, role, status: "active", passwordHash: await hashPassword("Password-123-x"), mustChangePassword: false, twoFactor: { enabled: true } });
  const api = apiClient(baseUrl);
  api.setCookie(`hh_session=${await createSession({ user, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  return api;
}

test("sizes that never had a piece come off; a size with history stays; the last size cannot go", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger" });
  const store = await Location.create({ tenantId, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  const { style, skus } = await withTransaction((session) => createStyle({ tenantId, data: { code: "CRD-001", name: "Knit set", category: "co-ords", pricePaise: 300000 }, sizes: ["S", "M", "L", "FREESIZE"], session }));
  const bySize = Object.fromEntries(skus.map((sku) => [sku.size, sku]));
  await withTransaction((session) => receiveStock({ tenantId, locationId: store._id, items: [{ sku: bySize.FREESIZE, qty: 1 }, { sku: bySize.L, qty: 1 }], by: "test", session }));
  // L had a piece once (now counted to nothing): it has history, so it stays.
  await StockLevel.updateOne({ skuId: bySize.L._id }, { $set: { onHand: 0, available: 0 } });
  const owner = await login("owner");

  const result = await owner(`/api/styles/${style._id}`, { method: "PATCH", body: { removeSizes: ["S", "M", "L"] } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.deepEqual(result.data.removedSizes.sort(), ["M", "S"]);
  assert.deepEqual(result.data.keptSizes, ["L"]);
  assert.deepEqual((await Sku.find({ styleId: style._id }).lean()).map((sku) => sku.size).sort(), ["FREESIZE", "L"]);

  const last = await owner(`/api/styles/${style._id}`, { method: "PATCH", body: { removeSizes: ["L", "FREESIZE"] } });
  assert.equal(last.status, 409);
  assert.equal(await Sku.countDocuments({ styleId: style._id }), 2, "nothing removed when the last size would go");

  const staff = await login("staff");
  assert.equal((await staff(`/api/styles/${style._id}`, { method: "PATCH", body: { removeSizes: ["L"] } })).status, 403);
});

test("free size reads as Free size", () => {
  for (const size of ["FREE", "FREESIZE", "fs", "OneSize", "OS"]) assert.equal(sizeLabel(size), "Free size");
  assert.equal(sizeLabel("M"), "M");
  assert.equal(sizeLabel("32"), "32");
});

test("photos are served smaller as WebP at the widths the website uses", async () => {
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "sizetest.jpg"), await sharp({ create: { width: 1800, height: 2200, channels: 3, background: "#c8a27a" } }).jpeg().toBuffer());

  const small = await fetch(`${baseUrl}/media/w/640/sizetest.jpg`);
  assert.equal(small.status, 200);
  assert.equal(small.headers.get("content-type"), "image/webp");
  assert.match(small.headers.get("cache-control") || "", /immutable/);
  const meta = await sharp(Buffer.from(await small.arrayBuffer())).metadata();
  assert.equal(meta.width, 640);
  assert.equal(meta.format, "webp");
  // Made once, then served from the kept copy.
  assert.equal((await fetch(`${baseUrl}/media/w/640/sizetest.jpg`)).status, 200);

  for (const bad of ["/media/w/500/sizetest.jpg", "/media/w/640/nothere.jpg", "/media/w/640/..%2Fsecret.jpg", "/media/w/640/sizetest.txt"]) {
    assert.equal((await fetch(`${baseUrl}${bad}`)).status, 404, bad);
  }
  // The original is still there for Meta and Instagram.
  assert.equal((await fetch(`${baseUrl}/media/sizetest.jpg`)).headers.get("content-type"), "image/jpeg");
});

test("without a clean cut-out the rail hangs the flat photos (a co-ord's top over its bottom), never the model", async () => {
  const { showcase, whenCopiesMade } = await import("../src/commerce/showcase.js");
  const { StudioJob } = await import("../src/models/Studio.js");
  const { Style } = await import("../src/models/index.js");
  const tenantId = config.TENANT_ID;
  const cfg = testConfig({ SHOWCASE_CUTOUTS: "never", PUBLIC_BASE_URL: "https://staff.hanger.test" });
  await Settings.create({ tenantId, brandName: "The Hanger" });
  const store = await Location.create({ tenantId, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  const dir = path.resolve(cfg.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const piece = (colour, height) => sharp({ create: { width: 1000, height: 1200, channels: 3, background: "#ffffff" } }).composite([{ input: { create: { width: 600, height, channels: 3, background: colour } }, left: 200, top: 100 }]).jpeg().toBuffer();
  await writeFile(path.join(dir, "rail-top.jpg"), await piece("#c8a27a", 700));
  // The bottom on an off-white backdrop with darker corners (as Gemini sometimes makes it): cleared to white.
  const shaded = await sharp({ create: { width: 1000, height: 1200, channels: 3, background: "#f3efe9" } }).composite([{ input: { create: { width: 600, height: 1000, channels: 3, background: "#1f2d5c" } }, left: 200, top: 100 }]).jpeg().toBuffer();
  await writeFile(path.join(dir, "rail-bottom.jpg"), shaded);
  const url = (name) => `https://staff.hanger.test/media/${name}`;
  const { style, skus } = await withTransaction((session) => createStyle({ tenantId, data: { code: "CRD-050", name: "Knit set", category: "co-ords", pricePaise: 300000, images: [url("rail-model.jpg"), url("rail-top.jpg"), url("rail-bottom.jpg")] }, sizes: ["FREE"], session }));
  await Style.updateOne({ _id: style._id }, { $set: { status: "live", liveAt: new Date() } });
  await withTransaction((session) => receiveStock({ tenantId, locationId: store._id, items: [{ sku: skus[0], qty: 2 }], by: "test", session }));
  const job = await StudioJob.create({
    tenantId,
    sources: [url("src.jpg")],
    appliedTo: style._id,
    appliedAt: new Date(),
    outputs: [
      { kind: "model", key: "model-1", status: "done", url: url("rail-model.jpg") },
      { kind: "product", key: "product-top", part: "top", status: "done", url: url("rail-top.jpg") },
      { kind: "product", key: "product-bottom", part: "bottom", status: "done", url: url("rail-bottom.jpg") },
    ],
  });
  await showcase({ tenantId, config: cfg });
  await whenCopiesMade(); // (a piece just put live hangs once its see-through copy is made)
  const out = await showcase({ tenantId, config: cfg });
  const railed = out.rail.find((row) => row.code === "CRD-050");
  assert.ok(railed, JSON.stringify(out.rail.map((row) => row.code)));
  assert.equal(railed.hang, "");
  assert.equal(railed.flat, `https://staff.hanger.test/media/studio-${job._id}-set-v2.jpg`);
  const made = await sharp(path.join(dir, `studio-${job._id}-set-v2.jpg`)).metadata();
  assert.equal(made.width, 900);
  assert.ok(made.height > 900, "the top and the bottom, one over the other");
  // The off-white backdrop came off: the corners of the picture are white.
  const { data, info } = await sharp(path.join(dir, `studio-${job._id}-set-v2.jpg`)).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
  for (const [x, y] of [[0, info.height - 1], [info.width - 1, info.height - 1], [150, info.height - 2]]) assert.ok(at(x, y).every((value) => value >= 245), `white at ${x},${y}: ${at(x, y)}`);
});

test("a style saves with the AI write-up's longer fabric line (up to 60 letters, as the studio allows)", async () => {
  // DRS-012: the write-up's fabric ran past 40 letters, and Save said "Too big" with no way past it.
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger" });
  const { style } = await withTransaction((session) => createStyle({ tenantId, data: { code: "DRS-091", name: "Sequin gown", category: "dresses", pricePaise: 100 }, sizes: ["FREE"], session }));
  const owner = await login("owner");
  const fabric = "sequinned mesh over a soft stretch-knit lining";
  assert.ok(fabric.length > 40 && fabric.length <= 60);
  const result = await owner(`/api/styles/${style._id}`, { method: "PATCH", body: { attributes: { fabric } } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal((await Style.findById(style._id).lean()).attributes.fabric, fabric);
});

test("Free size only: one save adds FREE and takes off the sizes that never had a piece", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger" });
  const { style } = await withTransaction((session) => createStyle({ tenantId, data: { code: "DRS-090", name: "Knit dress", category: "dresses", pricePaise: 100 }, sizes: ["S", "M", "L", "XL"], session }));
  const owner = await login("owner");
  const result = await owner(`/api/styles/${style._id}`, { method: "PATCH", body: { addSizes: ["FREE"], removeSizes: ["S", "M", "L", "XL"] } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.deepEqual((await Sku.find({ styleId: style._id }).lean()).map((sku) => sku.size), ["FREE"]);
});
