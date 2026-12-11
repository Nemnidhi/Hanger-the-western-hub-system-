import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac } from "node:crypto";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { createHandlers } from "../src/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { cancelOrder, dueOnDelivery, expireHold } from "../src/commerce/orders.js";
import { returnPieces } from "../src/commerce/returns.js";
import { Invoice, Location, Order, Settings } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, startFakeMeta, testConfig } from "./helpers.js";

// The owner's charges and the policy behind them: delivery (free above a value), the cash on delivery
// charge paid online first, a 10-minute payment window whose link is cancelled at Razorpay, prepaid
// refunds less the gateway's charge (in full when it is the shop's fault), and the opening video a
// wrong, damaged or defective piece needs.

let meta;
let razorpay;
let config;
let server;
let baseUrl;
let handlers;
const PHONE = "9800000043";
const ADDRESS = { name: "Asha Jain", address: "Flat 12, Shanti Apartment, Vijay Nagar, Indore", pincode: "452010" };

async function startFakeRazorpay() {
  const requests = [];
  let count = 0;
  const fake = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ url: req.url, body: JSON.parse(body || "{}") });
      count += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `plink_${count}`, short_url: `https://rzp.test/i/${count}` }));
    });
  });
  const url = await listen(fake);
  return { url, requests, close: () => new Promise((resolve) => fake.close(resolve)) };
}

async function seed(settings = {}) {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", legalName: "The Hanger Western Hub", gstin: "23ABCDE1234F1Z5", stateCode: "23", onlineLocationCode: "ONL", ...settings });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`https://img.test/${data.code}.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const dress = await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900 }, ["S", "M"]);
    const jacket = await make({ code: "JKT-001", name: "Cropped denim jacket", category: "jackets", pricePaise: 249900 }, ["M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: dress.skus[0], qty: 5 }, { sku: dress.skus[1], qty: 5 }, { sku: jacket.skus[0], qty: 5 }], by: "test", session });
  });
}

async function signIn(api) {
  const asked = await api("/api/shop/login/code", { method: "POST", body: { phone: PHONE } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  const verified = await api("/api/shop/login/verify", { method: "POST", body: { phone: PHONE, code: asked.data.devCode } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
}

async function paid(linkId, amountPaise) {
  const raw = Buffer.from(JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: linkId, amount_paid: amountPaise } } } }));
  const signature = createHmac("sha256", config.RAZORPAY_WEBHOOK_SECRET).update(raw).digest("hex");
  const response = await fetch(`${baseUrl}/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": signature, "x-razorpay-event-id": `evt_${linkId}` }, body: raw });
  assert.equal(response.status, 200);
}

const order = (api, sku, method) => api("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: sku, qty: 1 }], address: ADDRESS, method } });

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  razorpay = await startFakeRazorpay();
  config = testConfig({ META_GRAPH_BASE: meta.baseUrl, RAZORPAY_KEY_ID: "rzp_test_key", RAZORPAY_KEY_SECRET: "rzp-test-secret", RAZORPAY_WEBHOOK_SECRET: "rzp-webhook-secret", RAZORPAY_API_BASE: razorpay.url, SHOP_CODE_STAND_IN: true });
  handlers = createHandlers({ config });
  server = http.createServer(createApp({ config, services: createServices(config), logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
});
test.beforeEach(async () => {
  await clearCollections();
  razorpay.requests.length = 0;
});
test.after(async () => {
  server.close();
  await meta.close();
  await razorpay.close();
  await mongoose.disconnect();
});

test("delivery is charged below the owner's free-delivery value, paid with the order and billed on its invoice", async () => {
  await seed({ delivery: { chargePaise: 9900, freeAbovePaise: 200000 } });
  const api = apiClient(baseUrl);
  await signIn(api);
  const info = await api("/api/shop/info");
  assert.equal(info.data.deliveryPaise, 9900);
  assert.equal(info.data.freeDeliveryAbovePaise, 200000);
  assert.equal(info.data.holdMinutes, 10, "the payment window is 10 minutes by default");

  const below = await api("/api/shop/quote", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }] } });
  assert.equal(below.data.deliveryPaise, 9900);
  assert.equal(below.data.totalPaise, 199900 + 9900);
  const above = await api("/api/shop/quote", { method: "POST", body: { items: [{ skuCode: "JKT-001-M", qty: 1 }] } });
  assert.equal(above.data.deliveryPaise, 0, "free at the owner's value or more");

  const placed = await order(api, "DRS-001-S", "prepaid");
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  assert.equal(placed.data.order.totalPaise, 209800);
  assert.equal(placed.data.order.deliveryPaise, 9900);
  const saved = await Order.findById(placed.data.order._id);
  assert.equal(Math.round((saved.holdUntil - saved.createdAt) / 60_000), 10);
  await drain(handlers);
  assert.equal(razorpay.requests[0].body.amount, 209800, "the link asks for the pieces and delivery");
  await paid(saved.payment.linkId || (await Order.findById(saved._id)).payment.linkId, 209800);
  const confirmed = await Order.findById(saved._id);
  assert.equal(confirmed.status, "confirmed");
  const invoice = await Invoice.findById(confirmed.invoiceId);
  assert.equal(invoice.totals.totalPaise, 209800);
  const delivery = invoice.lines.find((line) => line.charge === "delivery");
  assert.ok(delivery, "delivery is a line of the invoice");
  assert.equal(delivery.totalPaise, 9900);
  assert.equal(delivery.rate, invoice.lines[0].rate, "taxed like the clothes it came with");
});

test("cash on delivery with a charge: the charge is paid online first, which confirms it; the courier collects the rest", async () => {
  await seed({ cod: { enabled: true, feePaise: 4900, lowBelow: 0.35, highFrom: 0.6, confirmHours: 12 } });
  const api = apiClient(baseUrl);
  await signIn(api);
  const quote = await api("/api/shop/quote", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }] } });
  assert.equal(quote.data.codFeePaise, 4900);
  assert.equal(quote.data.totalPaise, 199900, "the COD charge is added only when COD is chosen");

  const placed = await order(api, "DRS-001-S", "cod");
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  assert.equal(placed.data.order.status, "awaiting_payment");
  assert.equal(placed.data.order.cod.feeDue, true);
  assert.equal(placed.data.order.totalPaise, 204800);
  await drain(handlers);
  assert.equal(razorpay.requests.length, 1);
  assert.equal(razorpay.requests[0].body.amount, 4900, "the link asks only for the COD charge");
  assert.match(razorpay.requests[0].body.reference_id, /-COD$/);

  await paid((await Order.findById(placed.data.order._id)).payment.linkId, 4900);
  const confirmed = await Order.findById(placed.data.order._id);
  assert.equal(confirmed.status, "confirmed", "paying the charge confirms the order");
  assert.ok(confirmed.cod.feePaidAt);
  assert.notEqual(confirmed.payment.status, "paid", "the rest is still to be paid on delivery");
  assert.equal(dueOnDelivery(confirmed), 199900, "the courier collects the order less the charge paid");
  const view = await api(`/api/shop/orders/${confirmed._id}`);
  assert.equal(view.data.order.dueOnDeliveryPaise, 199900);
  assert.equal(view.data.order.cod.feePaid, true);
  const invoice = await Invoice.findById(confirmed.invoiceId);
  assert.equal(invoice.totals.totalPaise, 204800);
  assert.equal(invoice.lines.find((line) => line.charge === "cod")?.totalPaise, 4900);
});

test("an unpaid order lapses after the payment window, and its payment link is cancelled at Razorpay", async () => {
  await seed();
  const api = apiClient(baseUrl);
  await signIn(api);
  const placed = await order(api, "DRS-001-S", "prepaid");
  await drain(handlers);
  const saved = await Order.findById(placed.data.order._id);
  const linkId = saved.payment.linkId;
  assert.ok(linkId);
  await withTransaction((session) => expireHold({ tenantId: config.TENANT_ID, order: saved, session, now: new Date(saved.holdUntil.getTime() + 1000) }));
  assert.equal((await Order.findById(saved._id)).status, "cancelled");
  await drain(handlers);
  assert.ok(razorpay.requests.some((request) => request.url === `/v1/payment_links/${linkId}/cancel`), "the link can no longer be paid");
});

test("a paid order she cancels is refunded less the transaction charge; one the shop cancels, in full", async () => {
  await seed({ refunds: { staffLimitPaise: 200000, feePct: 2.36 } });
  const api = apiClient(baseUrl);
  await signIn(api);
  const pay = async (sku) => {
    const placed = await order(api, sku, "prepaid");
    await drain(handlers);
    const saved = await Order.findById(placed.data.order._id);
    await paid(saved.payment.linkId, saved.totals.totalPaise);
    return Order.findById(saved._id);
  };
  const hers = await pay("DRS-001-S");
  assert.equal(hers.status, "confirmed");
  const cancelled = await withTransaction(async (session) => cancelOrder({ tenantId: config.TENANT_ID, order: await Order.findById(hers._id).session(session), by: "staff", reason: "she changed her mind", session }));
  assert.equal(cancelled.refundDue.feePaise, Math.round(199900 * 0.0236));
  assert.equal(cancelled.refundDue.amountPaise, 199900 - Math.round(199900 * 0.0236));
  assert.equal(razorpay.requests.filter((request) => request.url.endsWith("/cancel")).length, 0, "a paid link is not cancelled");

  const ours = await pay("DRS-001-M");
  const shop = await withTransaction(async (session) => cancelOrder({ tenantId: config.TENANT_ID, order: await Order.findById(ours._id).session(session), by: "staff", reason: "out of stock", shopFault: true, session }));
  assert.deepEqual([shop.refundDue.amountPaise, shop.refundDue.feePaise], [199900, 0]);
});

test("returns: a damaged piece needs her opening video and is refunded in full; a size return to her card keeps the charge", async () => {
  await seed({ refunds: { staffLimitPaise: 2000000, feePct: 2.36 } });
  const api = apiClient(baseUrl);
  await signIn(api);
  const placed = await api("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }, { skuCode: "JKT-001-M", qty: 1 }], address: ADDRESS, method: "prepaid" } });
  await drain(handlers);
  const saved = await Order.findById(placed.data.order._id);
  await paid(saved.payment.linkId, saved.totals.totalPaise);
  await Order.updateOne({ _id: saved._id }, { $set: { status: "delivered" } });
  const take = (items, videoSeen = false) =>
    withTransaction(async (session) => returnPieces({ tenantId: config.TENANT_ID, order: await Order.findById(saved._id).session(session), items, refund: { method: "original" }, videoSeen, by: "owner", session }));

  await assert.rejects(take([{ skuCode: "DRS-001-S", qty: 1, reason: "damaged", condition: "damaged" }]), (error) => error.code === "VIDEO_NEEDED");
  const damaged = await take([{ skuCode: "DRS-001-S", qty: 1, reason: "damaged", condition: "damaged" }], true);
  assert.deepEqual([damaged.ret.refund.amountPaise, damaged.ret.refund.feePaise], [199900, 0]);
  assert.equal(damaged.ret.videoSeen, true);

  const size = await take([{ skuCode: "JKT-001-M", qty: 1, reason: "too_small" }]);
  assert.equal(size.ret.refund.feePaise, Math.round(249900 * 0.0236));
  assert.equal(size.ret.refund.amountPaise, 249900 - Math.round(249900 * 0.0236));
});
