import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { mkdir, rm } from "node:fs/promises";
import sharp from "sharp";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { Location, Settings, StudioJob } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";
import { mediaBase } from "../src/studio/studio.js";
import { showcase } from "../src/commerce/showcase.js";

// The website home page's showcase: the rail of pieces (studio cut-outs with the hanger first) and
// "Try the Look" (model photos staff chose, with the piece and what it pairs with).

let config;
let server;
let baseUrl;

test.before(async () => {
  await connectTestDb();
  config = testConfig({ PHOTOROOM_API_KEY: "live-test-key-0123456789" });
  server = http.createServer(createApp({ config }));
  baseUrl = await listen(server);
});
test.beforeEach(clearCollections);
test.after(async () => {
  server?.close();
  await mongoose.disconnect();
});

test("the rail and the looks: cut-outs first, only model photos staff chose, pairs in stock, nothing sold out", async () => {
  const tenantId = config.TENANT_ID;
  const media = (name) => `${mediaBase(config)}/media/${name}`;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  const made = {};
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const result = await createStyle({ tenantId, data, sizes, session });
      result.style.status = "live";
      result.style.liveAt = new Date();
      await result.style.save({ session });
      made[data.code] = result;
      return result;
    };
    // The co-ord: the studio's white photo and one of its two model photos chosen; it pairs with the bag.
    await make({ code: "CRD-001", name: "Braided knit co-ord", category: "co-ords", pricePaise: 249900, images: [media("studio-a-white.jpg"), media("studio-a-model-1.jpg")], attributes: { occasion: ["festive"] }, pairsWith: ["BAG-001", "TOP-009"] }, ["S", "M"]);
    await make({ code: "BAG-001", name: "Gold chain bag", category: "other", pricePaise: 129900, images: ["https://img.test/bag.jpg"] }, ["FREE"]);
    await make({ code: "TOP-009", name: "Sold-out top", category: "tops", pricePaise: 99900, images: ["https://img.test/top.jpg"] }, ["M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: made["CRD-001"].skus[0], qty: 2 }, { sku: made["BAG-001"].skus[0], qty: 1 }], by: "test", session });
  });
  const job = await StudioJob.create({
    tenantId,
    sources: [media("front.jpg")],
    outputs: [
      { kind: "white", key: "white", status: "done", url: media("studio-a-white.jpg") },
      { kind: "model", key: "model-1", status: "done", url: media("studio-a-model-1.jpg"), generated: true },
      { kind: "model", key: "model-2", status: "done", url: media("studio-a-model-2.jpg"), generated: true },
    ],
    copyStatus: "done",
    appliedTo: made["CRD-001"].style._id,
    appliedAt: new Date(),
  });
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const cut = path.join(dir, `studio-${job._id}-cut-0.png`);
  const rail = path.join(dir, `studio-${job._id}-rail-0.png`);
  // A cut-out with see-through margins round the garment: the rail copy is trimmed to it.
  await sharp({ create: { width: 200, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 100, height: 200, channels: 4, background: { r: 120, g: 20, b: 40, alpha: 1 } } }, left: 50, top: 50 }])
    .png()
    .toFile(cut);
  try {
    const api = apiClient(baseUrl);
    const { status, data } = await api("/api/shop/showcase");
    assert.equal(status, 200);
    assert.deepEqual(data.rail.map((piece) => piece.code), ["CRD-001", "BAG-001"], "in stock only, the piece with a cut-out first");
    assert.equal(data.rail[0].hang, media(`studio-${job._id}-rail-0.png`));
    const trimmed = await sharp(rail).metadata();
    assert.deepEqual([trimmed.width, trimmed.height], [100, 200], "trimmed to the garment, so the hook sits on the rail");
    assert.equal(data.rail[1].hang, "", "no studio cut-out: the store shows its first photo");
    assert.ok(data.rail[1].sizes.length, "sizes, to add from the rail");
    assert.equal(data.rail[1].images[0], "https://img.test/bag.jpg");

    assert.equal(data.looks.length, 1);
    const [look] = data.looks;
    assert.deepEqual(look.photos, [media("studio-a-model-1.jpg")], "only the model photo staff chose");
    assert.equal(look.figure, media("studio-a-model-1.jpg"));
    assert.equal(look.pieces[0].hang, media(`studio-${job._id}-rail-0.png`));
    assert.deepEqual(look.pieces.map((piece) => piece.code), ["CRD-001", "BAG-001"], "the pair in stock, not the sold-out one");
    assert.ok(look.pieces[0].sizes.some((size) => size.inStock), "sizes for the bag");
    assert.equal(look.occasion, "festive");

    // Photoroom's sandbox key watermarks cut-outs: none of them on the website then.
    const sandbox = await showcase({ tenantId, config: { ...config, PHOTOROOM_API_KEY: "sandbox_test-key-0123456789" } });
    assert.ok(sandbox.rail.every((piece) => piece.hang === ""), "no watermarked cut-outs");
  } finally {
    await rm(cut, { force: true });
    await rm(rail, { force: true });
  }
});
