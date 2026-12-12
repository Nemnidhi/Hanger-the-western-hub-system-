import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { InstagramPost, Location, Settings } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// The website's home page extras: the pieces the owner leads with, the store hours, the Instagram strip.

let config;
let server;
let baseUrl;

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

async function stockedStyles(tenantId, codes) {
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  const made = {};
  await withTransaction(async (session) => {
    for (const [index, code] of codes.entries()) {
      const result = await createStyle({ tenantId, data: { code, name: `Piece ${code}`, category: "dresses", pricePaise: 199900, images: [`https://img.test/${code}.jpg`] }, sizes: ["M"], session });
      result.style.status = "live";
      // Made in order, so the last one is the newest.
      result.style.liveAt = new Date(Date.now() - (codes.length - index) * 60000);
      await result.style.save({ session });
      made[code] = result;
    }
    await receiveStock({ tenantId, locationId: online._id, items: codes.map((code) => ({ sku: made[code].skus[0], qty: 2 })), by: "test", session });
  });
  return made;
}

test("the rail hangs the owner's rail picks in her order (the typed lead pieces no longer order it); with none, newest first", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL", shop: { heroFirst: ["DRS-001", "DRS-002"], storeHours: "Mon to Sat, 11 am to 9 pm" } });
  await stockedStyles(tenantId, ["DRS-001", "DRS-002", "COR-001", "COR-002"]);
  const api = apiClient(baseUrl);

  const { status, data } = await api("/api/shop/showcase");
  assert.equal(status, 200);
  assert.deepEqual(data.rail.map((piece) => piece.code), ["COR-002", "COR-001", "DRS-002", "DRS-001"], "no rail picks: newest first");
  await Settings.updateOne({ tenantId }, { $set: { "shop.railPieces": ["DRS-001", "COR-001"] } });
  assert.deepEqual((await api("/api/shop/showcase")).data.rail.map((piece) => piece.code), ["DRS-001", "COR-001"], "only her picks, in her order");

  const info = await api("/api/shop/info");
  assert.equal(info.data.storeHours, "Mon to Sat, 11 am to 9 pm");
  assert.deepEqual(info.data.heroFirst, ["DRS-001", "DRS-002"]);
});

test("the Instagram strip: posted posts with a link, newest first, each pointing at its piece", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const made = await stockedStyles(tenantId, ["DRS-001", "JKT-001"]);
  const post = (code, extra) => ({ tenantId, styleId: made[code].style._id, code, images: [`https://img.test/post-${code}.jpg`], ...extra });
  await InstagramPost.create([
    post("DRS-001", { status: "posted", permalink: "https://instagram.com/p/old", postedAt: new Date(Date.now() - 86400000) }),
    post("JKT-001", { status: "posted", permalink: "https://instagram.com/p/new", postedAt: new Date() }),
    post("JKT-001", { status: "queued" }),
    post("DRS-001", { status: "posted", permalink: "", postedAt: new Date() }),
  ]);
  const { status, data } = await apiClient(baseUrl)("/api/shop/instagram");
  assert.equal(status, 200);
  assert.deepEqual(data.posts, [
    { image: "https://img.test/post-JKT-001.jpg", permalink: "https://instagram.com/p/new", slug: "jkt-001", name: "Piece JKT-001" },
    { image: "https://img.test/post-DRS-001.jpg", permalink: "https://instagram.com/p/old", slug: "drs-001", name: "Piece DRS-001" },
  ]);
});
