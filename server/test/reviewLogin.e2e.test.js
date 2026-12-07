import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { LoginCode } from "../src/models/Shop.js";
import { Location, Message, Order, Settings } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, startFakeMeta, testConfig } from "./helpers.js";

// The reviewer's sign-in (Razorpay checking the website before it goes live): one number signs in
// with a fixed code and no WhatsApp message; its orders can only be paid online and are marked TEST.
// Everyone else still gets a WhatsApp code.

const REVIEW_PHONE = "9811122233";
const REVIEW_CODE = "482913";
let meta;
let config;
let server;
let baseUrl;

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({
    META_GRAPH_BASE: meta.baseUrl,
    REVIEW_LOGIN_PHONE: REVIEW_PHONE,
    REVIEW_LOGIN_CODE: REVIEW_CODE,
    RAZORPAY_KEY_ID: "rzp_test_review0001",
    RAZORPAY_KEY_SECRET: "review-test-secret",
    RAZORPAY_WEBHOOK_SECRET: "review-webhook-secret",
    RAZORPAY_API_BASE: "http://127.0.0.1:9",
  });
  server = http.createServer(createApp({ config, services: createServices(config), logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
});
test.beforeEach(async () => {
  await clearCollections();
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", legalName: "The Hanger Western Hub", gstin: "23ABCDE1234F1Z5", stateCode: "23", onlineLocationCode: "ONL", cod: { enabled: true } });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    const made = await createStyle({ tenantId, data: { code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900, images: ["/media/DRS-001.jpg"], attributes: { colour: "sage" } }, sizes: ["S", "M"], session });
    made.style.status = "live";
    made.style.liveAt = new Date();
    await made.style.save({ session });
    await receiveStock({ tenantId, locationId: online._id, items: made.skus.map((sku) => ({ sku, qty: 3 })), by: "test", session });
  });
});
test.after(async () => {
  server.close();
  await meta.close();
  await mongoose.disconnect();
});

test("the review number signs in with its fixed code, sends no WhatsApp, and can only pay online; its order is marked TEST", async () => {
  const api = apiClient(baseUrl);
  const asked = await api("/api/shop/login/code", { method: "POST", body: { phone: REVIEW_PHONE } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  assert.equal(asked.data.via, "review");
  assert.equal(asked.data.devCode, undefined, "the fixed code is never sent back");
  assert.equal(await Message.countDocuments({}), 0, "nothing goes out on WhatsApp");

  const wrong = await api("/api/shop/login/verify", { method: "POST", body: { phone: REVIEW_PHONE, code: "000000" } });
  assert.equal(wrong.status, 400);
  const verified = await api("/api/shop/login/verify", { method: "POST", body: { phone: REVIEW_PHONE, code: REVIEW_CODE } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));

  const address = { name: "Razorpay Review", address: "Flat 12, Vijay Nagar, Indore", pincode: "452010" };
  const cod = await api("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address, method: "cod" } });
  assert.equal(cod.status, 409);
  assert.match(JSON.stringify(cod.data), /review account/);

  const paid = await api("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address, method: "prepaid" } });
  assert.equal(paid.status, 201, JSON.stringify(paid.data));
  const order = await Order.findOne({});
  assert.equal(order.status, "awaiting_payment");
  assert.match(order.customer.name, /^TEST /);
  assert.ok(order.history.some((row) => row.event === "test"));
});

test("the review code works only for the review number, and the usual limits still hold", async () => {
  const api = apiClient(baseUrl);
  const other = await api("/api/shop/login/code", { method: "POST", body: { phone: "9822233344" } });
  assert.notEqual(other.data?.via, "review");
  const guess = await api("/api/shop/login/verify", { method: "POST", body: { phone: "9822233344", code: REVIEW_CODE } });
  assert.notEqual(guess.status, 200, "the fixed code does not open any other number");

  assert.equal((await api("/api/shop/login/code", { method: "POST", body: { phone: REVIEW_PHONE } })).status, 200);
  assert.equal((await api("/api/shop/login/code", { method: "POST", body: { phone: REVIEW_PHONE } })).status, 429, "one code a minute, as for everyone");
  assert.equal(await LoginCode.countDocuments({ waId: "91" + REVIEW_PHONE }), 1);
});

test("both review settings or neither", async () => {
  assert.throws(() => testConfig({ REVIEW_LOGIN_PHONE: REVIEW_PHONE }), /REVIEW_LOGIN/);
  assert.throws(() => testConfig({ REVIEW_LOGIN_PHONE: REVIEW_PHONE, REVIEW_LOGIN_CODE: "12ab56" }), /6 digits/);
});
