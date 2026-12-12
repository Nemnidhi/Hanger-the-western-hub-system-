import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { createHandlers } from "../src/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { withTransaction } from "../src/db.js";
import { hashPassword } from "../src/security/password.js";
import { createSession } from "../src/auth/sessions.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { cancelOrder, storeSale } from "../src/commerce/orders.js";
import { createGa4Handlers } from "../src/ads/ga4.js";
import { googleFeed } from "../src/commerce/shop.js";
import { adsSummary, purchaseEvent } from "../src/ads/meta.js";
import { resetGoogleCache } from "../src/ads/google.js";
import { matchRule } from "../src/instagram/instagram.js";
import { Contact, Conversation, InstagramComment, InstagramMessage, InstagramThread, Location, Message, Order, Settings, Style, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, inboundTextPayload, listen, sign, startFakeMeta, testConfig } from "./helpers.js";

// The later modules: the WhatsApp stylist, purchases to Meta's Conversions API with the ad they came
// from, the Ads page (Meta's spend beside our own sales), and Instagram DMs and comment replies.

const IG = "17841400000000001";
let meta;
let config;
let server;
let baseUrl;
let handlers;
let staff;
let store;
const later = () => new Date(Date.now() + 5 * 60_000);

async function seed() {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", legalName: "The Hanger Western Hub", gstin: "23ABCDE1234F1Z5", stateCode: "23", onlineLocationCode: "ONL", stylist: { enabled: true } });
  const [online, shop] = await Location.create([
    { tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" },
    { tenantId, code: "ST1", name: "Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "ST1" },
  ]);
  store = shop;
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`https://img.test/${data.code}.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const dress = await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900, attributes: { colour: "sage green", occasion: ["brunch"] } }, ["S", "M", "L"]);
    const jacket = await make({ code: "JKT-001", name: "Cropped denim jacket", category: "jackets", pricePaise: 249900, attributes: { colour: "blue", occasion: ["brunch"] } }, ["S", "M"]);
    await make({ code: "TOP-001", name: "Satin cami", category: "tops", pricePaise: 89900, attributes: { colour: "black" } }, ["M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: dress.skus[0], qty: 3 }, { sku: dress.skus[1], qty: 2 }, { sku: jacket.skus[1], qty: 2 }], by: "test", session });
    await receiveStock({ tenantId, locationId: shop._id, items: [{ sku: dress.skus[1], qty: 2 }], by: "test", session });
  });
}

async function whatsappIn(payload) {
  const raw = JSON.stringify(payload);
  const response = await fetch(`${baseUrl}/webhooks/whatsapp`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers);
}

async function instagramIn(body) {
  const raw = JSON.stringify(body);
  const response = await fetch(`${baseUrl}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers, { now: later });
}

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({
    META_GRAPH_BASE: meta.baseUrl,
    META_CATALOG_ID: "555000111",
    STYLIST_STAND_IN: true,
    SHOP_CODE_STAND_IN: true,
    META_PIXEL_ID: "112233445566",
    META_AD_ACCOUNT_ID: "998877",
    META_ADS_TOKEN: "test-ads-token-0123456789",
    INSTAGRAM_ACCOUNT_ID: IG,
    INSTAGRAM_ACCESS_TOKEN: "test-instagram-token-0123456789",
    INSTAGRAM_GRAPH_BASE: meta.baseUrl,
  });
  handlers = createHandlers({ config });
  server = http.createServer(createApp({ config, services: createServices(config), logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
});
test.beforeEach(async () => {
  await clearCollections();
  meta.requests.length = 0;
  const owner = await User.create({ tenantId: config.TENANT_ID, name: "Owner", email: "owner@hanger.test", role: "owner", status: "active", passwordHash: await hashPassword("Owner-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  staff = apiClient(baseUrl);
  staff.setCookie(`hh_session=${await createSession({ user: owner, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
});
test.after(async () => {
  server.close();
  await meta.close();
  await mongoose.disconnect();
});

test("the stylist answers a question with pieces in stock, hands a return to staff, and keeps quiet after", async () => {
  await seed();
  const from = "919800000051";
  await whatsappIn(inboundTextPayload({ from, id: "wamid.sty.1", text: "Do you have a linen dress for a brunch?" }));
  const answer = await Message.findOne({ purpose: "stylist" });
  assert.ok(answer, "the stylist replied");
  assert.equal(answer.type, "products", "picks as a product list from the catalogue");
  assert.ok(answer.replyTo, "linked to her message");
  const ids = answer.data.products.sections[0].productRetailerIds;
  assert.ok(ids.includes("DRS-001-S") || ids.includes("DRS-001-M"), `in-stock size of the dress, got ${ids}`);
  assert.ok(!ids.some((id) => id.startsWith("TOP-001")), "nothing out of stock");
  const sent = meta.requests.find((request) => request.body?.interactive?.type === "product_list");
  assert.equal(sent.body.interactive.action.catalog_id, "555000111");

  await whatsappIn(inboundTextPayload({ from, id: "wamid.sty.2", text: "The dress I got is damaged, I want to return it" }));
  const conversation = await Conversation.findOne({});
  assert.ok(conversation.stylistOffUntil > new Date(), "handed over");
  assert.match(conversation.stylistNote, /complaint|return/);
  assert.equal(await Message.countDocuments({ purpose: "stylist" }), 2, "she is told a person will reply");

  await whatsappIn(inboundTextPayload({ from, id: "wamid.sty.3", text: "Also any jacket?" }));
  assert.equal(await Message.countDocuments({ purpose: "stylist" }), 2, "quiet while staff have the chat");

  // Staff turn it back on from the inbox; a staff reply then keeps it quiet for the pause.
  const patched = await staff(`/api/conversations/${conversation._id}`, { method: "PATCH", body: { stylist: "on" } });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  assert.equal(patched.data.data.stylistOffUntil, null);
  const reply = await staff(`/api/conversations/${conversation._id}/messages`, { method: "POST", body: { text: "Sorry about that, sending a pickup." } });
  assert.equal(reply.status, 202, JSON.stringify(reply.data));
  await whatsappIn(inboundTextPayload({ from, id: "wamid.sty.4", text: "Any denim jacket in M?" }));
  assert.equal(await Message.countDocuments({ purpose: "stylist" }), 2, "staff replied a moment ago");

  // Turned off in Settings: no stylist jobs at all.
  await Settings.updateOne({}, { $set: { "stylist.enabled": false, "stylist.pauseMinutes": 0 } });
  await whatsappIn(inboundTextPayload({ from: "919800000052", id: "wamid.sty.5", text: "Denim jacket?" }));
  assert.equal(await Message.countDocuments({ purpose: "stylist" }), 2);
});

test("a confirmed website order goes to the Conversions API once, with hashed details and the ad click; store sales as physical_store", async () => {
  await seed();
  const shop = apiClient(baseUrl);
  const code = await shop("/api/shop/login/code", { method: "POST", body: { phone: "9800000061" } });
  await shop("/api/shop/login/verify", { method: "POST", body: { phone: "9800000061", code: code.data.devCode } });
  const placed = await shop("/api/shop/orders", {
    method: "POST",
    body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address: { name: "Asha Jain", address: "Flat 12, Shanti Apartment, Vijay Nagar, Indore", pincode: "452010" }, method: "cod", attribution: { source: "instagram", medium: "paid", campaign: "Diwali Edit", fbclid: "IwAR0abc", landedAt: new Date(Date.now() - 3600_000).toISOString() } },
  });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  assert.equal(placed.data.order.status, "confirmed");
  const order = await Order.findById(placed.data.order._id);
  assert.equal(order.attribution.campaign, "Diwali Edit");
  assert.ok(order.attribution.userAgent, "kept for Meta");

  await drain(handlers, { now: later });
  const events = meta.requests.filter((request) => request.url === "/v24.0/112233445566/events");
  assert.equal(events.length, 1);
  const [event] = events[0].body.data;
  assert.equal(events[0].auth, "Bearer test-ads-token-0123456789");
  assert.equal(event.event_name, "Purchase");
  assert.equal(event.action_source, "website");
  assert.equal(event.event_id, `purchase-${order._id}`);
  assert.equal(event.custom_data.value, 1999);
  assert.equal(event.custom_data.currency, "INR");
  assert.match(event.user_data.ph[0], /^[0-9a-f]{64}$/, "phone hashed");
  assert.ok(!JSON.stringify(event).includes("9800000061"), "no plain phone");
  assert.match(event.user_data.fbc, /^fb\.1\.\d+\.IwAR0abc$/);
  assert.equal((await Order.findById(order._id)).metaEvent.status, "sent");
  await drain(handlers, { now: later });
  assert.equal(meta.requests.filter((request) => request.url.endsWith("/events")).length, 1, "once");

  await withTransaction((session) => storeSale({ tenantId: config.TENANT_ID, locationId: store._id, items: [{ skuCode: "DRS-001-M", qty: 1 }], method: "store_upi", customer: { phone: "9800000062", name: "Neha" }, by: "test", session }));
  await drain(handlers, { now: later });
  const storeEvent = meta.requests.filter((request) => request.url.endsWith("/events")).at(-1).body.data[0];
  assert.equal(storeEvent.action_source, "physical_store");

  // A WhatsApp order after a Click-to-WhatsApp ad carries the ad's click id.
  const contact = await Contact.create({ tenantId: config.TENANT_ID, waId: "919800000063", adReferral: { sourceId: "120000111", sourceType: "ad", headline: "New in: linen", ctwaClid: "ARclid", at: new Date() } });
  const ctwa = purchaseEvent({ order: { _id: "x", channel: "whatsapp", contactId: contact._id, customer: { phone: contact.waId }, shipTo: {}, totals: { totalPaise: 100 }, lines: [], attribution: { ctwaClid: "ARclid" }, createdAt: new Date() }, contact, config });
  assert.equal(ctwa.action_source, "business_messaging");
  assert.equal(ctwa.user_data.ctwa_clid, "ARclid");

  // Turned off: skipped, not sent.
  await Settings.updateOne({}, { $set: { "ads.sendPurchases": false } });
  await withTransaction((session) => storeSale({ tenantId: config.TENANT_ID, locationId: store._id, items: [{ skuCode: "DRS-001-M", qty: 1 }], method: "store_cash", by: "test", session }));
  await drain(handlers, { now: later });
  assert.equal(meta.requests.filter((request) => request.url.endsWith("/events")).length, 2);
  assert.equal(await Order.countDocuments({ "metaEvent.status": "skipped" }), 1);
});

test("GA4: a confirmed website order goes from the server once, joined to her visit; a cancellation goes as a refund; store sales never", async () => {
  await seed();
  const tenantId = config.TENANT_ID;
  const sent = [];
  const google = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  };
  const withGa4 = { ...handlers, ...createGa4Handlers({ config: { ...config, GA4_API_SECRET: "test-ga4-secret" }, fetchImpl: google, now: later }) };

  // The owner sets the measurement id and Search Console's tag (pasted whole) in Settings > Website.
  const bad = await staff("/api/settings", { method: "PATCH", body: { shop: { ga4Id: "UA-1234" } } });
  assert.equal(bad.status, 400);
  const saved = await staff("/api/settings", { method: "PATCH", body: { shop: { ga4Id: "g-test12345", searchConsole: '<meta name="google-site-verification" content="abcDEF123_-xyz789" />' } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const info = (await apiClient(baseUrl)("/api/shop/info")).data;
  assert.equal(info.ga4Id, "G-TEST12345");
  assert.equal(info.searchConsole, "abcDEF123_-xyz789");

  const shop = apiClient(baseUrl);
  const code = await shop("/api/shop/login/code", { method: "POST", body: { phone: "9800000071" } });
  await shop("/api/shop/login/verify", { method: "POST", body: { phone: "9800000071", code: code.data.devCode } });
  const placed = await shop("/api/shop/orders", {
    method: "POST",
    body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address: { name: "Asha Jain", address: "Flat 12, Shanti Apartment, Vijay Nagar, Indore", pincode: "452010" }, method: "cod", attribution: { source: "google", medium: "cpc", campaign: "Brand", gclid: "Cj0abc", gaClientId: "1234567890.1765500000", gaSessionId: "1765500123", consent: "granted" } },
  });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  const order = await Order.findById(placed.data.order._id);
  assert.equal(order.attribution.gaClientId, "1234567890.1765500000");
  assert.equal(order.attribution.consent, "granted");

  await drain(withGa4, { now: later });
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /^https:\/\/www\.google-analytics\.com\/mp\/collect\?measurement_id=G-TEST12345&api_secret=test-ga4-secret$/);
  const [purchase] = sent[0].body.events;
  assert.equal(sent[0].body.client_id, "1234567890.1765500000", "joined to her visit");
  assert.equal(purchase.name, "purchase");
  const prefix = (await Settings.findOne({ tenantId }).lean()).orderPrefix;
  assert.equal(purchase.params.transaction_id, `${prefix}${prefix ? "-" : ""}${order.number}`);
  assert.equal(purchase.params.currency, "INR");
  assert.equal(purchase.params.value, order.totals.totalPaise / 100);
  assert.equal(purchase.params.payment_type, "cod");
  assert.equal(purchase.params.session_id, "1765500123");
  assert.deepEqual(purchase.params.items[0], { item_id: "DRS-001", item_name: "Linen midi dress", item_variant: "S", item_category: "dresses", item_category2: "sage green", price: 1999, quantity: 1, index: 0 });
  assert.ok(!JSON.stringify(sent[0].body).includes("9800000071") && !JSON.stringify(sent[0].body).includes("Asha"), "nothing personal");
  assert.equal((await Order.findById(order._id)).gaEvent.status, "sent");
  await drain(withGa4, { now: later });
  assert.equal(sent.length, 1, "once");

  // Cancelled after it was confirmed (a credit note): the refund, for the whole order.
  await withTransaction(async (session) => {
    const fresh = await Order.findById(order._id).session(session);
    await cancelOrder({ tenantId, order: fresh, by: "test", reason: "changed her mind", session });
  });
  await drain(withGa4, { now: () => new Date(Date.now() + 10 * 60_000) });
  assert.equal(sent.length, 2);
  const [refund] = sent[1].body.events;
  assert.equal(refund.name, "refund");
  assert.equal(refund.params.transaction_id, purchase.params.transaction_id);
  assert.equal(refund.params.items[0].item_id, "DRS-001");
  assert.ok(refund.params.value > 0);
  assert.equal((await Order.findById(order._id)).gaEvent.refunds.length, 1);

  // Without her agreeing to cookies, her browser id is not kept: the sale still counts, on its own.
  const second = await shop("/api/shop/orders", {
    method: "POST",
    body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address: { name: "Asha Jain", address: "Flat 12, Shanti Apartment, Vijay Nagar, Indore", pincode: "452010" }, method: "cod", attribution: { gaClientId: "1234567890.1765500000", consent: "denied" } },
  });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  assert.equal((await Order.findById(second.data.order._id)).attribution.gaClientId, "");
  await drain(withGa4, { now: later });
  assert.equal(sent.length, 3);
  assert.notEqual(sent[2].body.client_id, "1234567890.1765500000");
  assert.deepEqual(sent[2].body.consent, { ad_user_data: "DENIED", ad_personalization: "DENIED" });

  // A store sale is not a website visit: nothing to GA4.
  await withTransaction((session) => storeSale({ tenantId, locationId: store._id, items: [{ skuCode: "DRS-001-M", qty: 1 }], method: "store_upi", by: "test", session }));
  await drain(withGa4, { now: later });
  assert.equal(sent.length, 3);
});

test("a piece kept out of Google Shopping and ads leaves the Merchant feed and is hidden in Meta's catalogue; it stays on the website", async () => {
  await seed();
  const id = String((await Style.findOne({ code: "JKT-001" }).lean())._id);
  const changed = await staff(`/api/styles/${id}`, { method: "PATCH", body: { adsOff: true } });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const feed = await googleFeed({ tenantId: config.TENANT_ID, siteUrl: "https://shop.test" });
  assert.ok(feed.includes("DRS-001-S") && !feed.includes("JKT-001"), "out of the Google feed");
  await handlers["catalog.syncMeta"]({});
  const items = meta.requests.filter((request) => request.url.endsWith("/items_batch")).flatMap((request) => request.body.requests.map((row) => row.data));
  assert.equal(items.find((item) => item.id.startsWith("JKT-001")).visibility, "staging");
  assert.equal(items.find((item) => item.id.startsWith("DRS-001")).visibility, "published");
  assert.equal((await apiClient(baseUrl)("/api/shop/styles/JKT-001")).status, 200, "still on the website");
});

test("the Ads page sets Meta's spend per campaign beside our own sales from it", async () => {
  await seed();
  meta.onGet("/v24.0/act_998877/insights", (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      data: [
        { campaign_id: "c1", campaign_name: "Diwali Edit", ad_id: "a1", spend: "500.00", impressions: "20000", clicks: "400", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "3998" }] },
        { campaign_id: "c2", campaign_name: "Click to WhatsApp", ad_id: "120000111", spend: "250.50", impressions: "9000", clicks: "120" },
      ],
    }));
  });
  const tenantId = config.TENANT_ID;
  const make = (number, totalPaise, attribution, channel = "website") =>
    Order.create({ tenantId, number, channel, customer: { phone: "919800000070" }, locationId: store._id, lines: [{ skuId: new mongoose.Types.ObjectId(), skuCode: "DRS-001-S", styleCode: "DRS-001", name: "Linen midi dress", size: "S", qty: 1, unitPaise: totalPaise, hsn: "6204", gstRate: 5 }], totals: { itemsPaise: totalPaise, totalPaise }, status: "confirmed", confirmedAt: new Date(), attribution });
  await make(901, 199900, { source: "instagram", medium: "paid", campaign: "diwali edit" });
  await make(902, 249900, { source: "meta", medium: "whatsapp ad", adId: "120000111", ctwaClid: "x" }, "whatsapp");
  await make(903, 89900, { source: "google", medium: "cpc", campaign: "brand" });
  await make(904, 99900, {});

  const summary = await staff("/api/ads/summary?days=7");
  assert.equal(summary.status, 200, JSON.stringify(summary.data));
  assert.equal(summary.data.connected, true);
  const [diwali, ctwa] = summary.data.campaigns;
  assert.equal(diwali.name, "Diwali Edit");
  assert.equal(diwali.spendPaise, 50000);
  assert.equal(diwali.orders, 1, "matched by name, any case");
  assert.equal(diwali.roas, 4);
  assert.equal(diwali.metaPurchases, undefined);
  assert.equal(diwali.platformPurchases, 2);
  assert.equal(diwali.platform, "meta");
  assert.equal(summary.data.platforms.google.connected, false, "no Google keys");
  assert.equal(ctwa.orders, 1, "the WhatsApp ad, matched by ad id");
  assert.deepEqual(summary.data.others.map((row) => row.source).sort(), ["direct", "google"]);
  assert.equal(summary.data.totals.salesPaise, 199900 + 249900 + 89900 + 99900);
  assert.equal((await staff("/api/ads/summary?days=3")).status, 400);
});

test("the Ads page sets Google's campaigns beside Meta's, and counts gclid / utm sales for the Google campaign", async () => {
  await seed();
  resetGoogleCache();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (String(url).startsWith("https://oauth.test/token")) return json({ access_token: "google-access-1", expires_in: 3600 });
    if (String(url).includes("googleAds:searchStream"))
      return json([{ results: [
        { campaign: { id: "2001", name: "Search - brand", advertisingChannelType: "SEARCH" }, metrics: { costMicros: "400000000", impressions: "900", clicks: "80", conversions: 2, conversionsValue: 4200 } },
        { campaign: { id: "2002", name: "PMax dresses", advertisingChannelType: "PERFORMANCE_MAX" }, metrics: { costMicros: "150000000", impressions: "5000", clicks: "40", conversions: 0, conversionsValue: 0 } },
      ] }]);
    if (String(url).includes("/insights")) return json({ data: [{ campaign_id: "c1", campaign_name: "Diwali Edit", ad_id: "a1", spend: "100.00", impressions: "1000", clicks: "10" }] });
    return json({ error: { message: "unexpected" } }, 404);
  };
  const google = { ...config, GOOGLE_ADS_CUSTOMER_ID: "123-456-7890", GOOGLE_ADS_LOGIN_CUSTOMER_ID: "1112223333", GOOGLE_ADS_DEVELOPER_TOKEN: "dev-token-0123456789", GOOGLE_ADS_CLIENT_ID: "client-id-0123456789", GOOGLE_ADS_CLIENT_SECRET: "client-secret-0123", GOOGLE_ADS_REFRESH_TOKEN: "refresh-token-0123456789", GOOGLE_ADS_API_BASE: "https://ads.test", GOOGLE_ADS_API_VERSION: "v26", GOOGLE_OAUTH_TOKEN_URL: "https://oauth.test/token", META_AD_ACCOUNT_ID: "445566" };
  const tenantId = config.TENANT_ID;
  const make = (number, totalPaise, attribution) =>
    Order.create({ tenantId, number, channel: "website", customer: { phone: "919800000071" }, locationId: store._id, lines: [{ skuId: new mongoose.Types.ObjectId(), skuCode: "DRS-001-S", styleCode: "DRS-001", name: "Linen midi dress", size: "S", qty: 1, unitPaise: totalPaise, hsn: "6204", gstRate: 5 }], totals: { itemsPaise: totalPaise, totalPaise }, status: "confirmed", confirmedAt: new Date(), attribution });
  await make(911, 200000, { source: "google", medium: "cpc", campaign: "search - BRAND", gclid: "Cj0abc" });
  await make(912, 100000, { source: "google", medium: "cpc", campaign: "2002", gclid: "Cj0def" });
  await make(913, 50000, { gclid: "Cj0ghi" });
  await make(914, 70000, { source: "instagram", medium: "paid", campaign: "diwali edit" });

  const summary = await adsSummary({ tenantId, config: google, fetchImpl, days: 7 });
  const search = summary.campaigns.find((row) => row.id === "2001");
  const pmax = summary.campaigns.find((row) => row.id === "2002");
  assert.equal(search.platform, "google");
  assert.equal(search.kind, "SEARCH");
  assert.equal(search.spendPaise, 40000, "cost micros to paise");
  assert.equal(search.orders, 1, "matched by name, any case");
  assert.equal(search.roas, 5);
  assert.equal(search.platformPurchases, 2);
  assert.equal(pmax.orders, 1, "matched by the campaign id in utm_campaign");
  assert.equal(summary.platforms.google.spendPaise, 55000);
  assert.equal(summary.platforms.google.salesPaise, 300000);
  assert.equal(summary.platforms.meta.salesPaise, 70000, "an Instagram sale stays with Meta");
  assert.deepEqual(summary.others.map((row) => `${row.source}|${row.medium}`), ["google|paid"], "a bare gclid with no campaign is still Google");
  assert.equal(summary.totals.spendPaise, 65000);
  const report = calls.find((call) => call.url.includes("searchStream"));
  assert.equal(report.url, "https://ads.test/v26/customers/1234567890/googleAds:searchStream");
  assert.equal(report.init.headers.Authorization, "Bearer google-access-1");
  assert.equal(report.init.headers["developer-token"], "dev-token-0123456789");
  assert.equal(report.init.headers["login-customer-id"], "1112223333");
  assert.match(JSON.parse(report.init.body).query, /FROM campaign WHERE segments.date BETWEEN '\d{4}-\d{2}-\d{2}' AND/);

  // Google refusing does not take Meta down with it.
  resetGoogleCache();
  const refusing = async (url, init) => (String(url).includes("searchStream") ? new Response(JSON.stringify([{ error: { message: "PERMISSION_DENIED" } }]), { status: 403 }) : fetchImpl(url, init));
  const partial = await adsSummary({ tenantId, config: google, fetchImpl: refusing, days: 14 });
  assert.match(partial.platforms.google.error, /PERMISSION_DENIED/);
  assert.equal(partial.platforms.meta.error, "");
  assert.equal(partial.platforms.meta.spendPaise, 10000);
});

test("Instagram: a DM opens a thread, staff reply inside 24 hours, a comment with a keyword gets a private and a public reply", async () => {
  await seed();
  meta.onGet("/v24.0/igsid-501", (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ username: "asha.styles", name: "Asha" }));
  });
  const dm = { object: "instagram", entry: [{ id: IG, time: Date.now(), messaging: [{ sender: { id: "igsid-501" }, recipient: { id: IG }, timestamp: Date.now(), message: { mid: "ig.mid.1", text: "Is the linen dress available in M?" } }] }] };
  await instagramIn(dm);
  await instagramIn(dm);
  const thread = await InstagramThread.findOne({ igsid: "igsid-501" });
  assert.equal(thread.unread, 1, "the same message twice is stored once");
  assert.equal(thread.username, "asha.styles", "profile filled in");

  const list = await staff("/api/instagram/threads");
  assert.equal(list.data.threads[0].windowOpen, true);
  const reply = await staff(`/api/instagram/threads/${thread._id}/messages`, { method: "POST", body: { text: "Yes! Two left in M." } });
  assert.equal(reply.status, 202, JSON.stringify(reply.data));
  await drain(handlers, { now: later });
  const sent = meta.requests.find((request) => request.url === `/v24.0/${IG}/messages` && request.body.recipient.id === "igsid-501");
  assert.equal(sent.body.message.text, "Yes! Two left in M.");
  assert.equal((await InstagramMessage.findOne({ direction: "out" })).status, "sent");

  // Linked to her phone: her orders show beside the thread.
  await Contact.create({ tenantId: config.TENANT_ID, waId: "919800000080", name: "Asha" });
  const linked = await staff(`/api/instagram/threads/${thread._id}`, { method: "PATCH", body: { phone: "98000 00080" } });
  assert.ok(linked.data.thread.contactId);

  // Outside 24 hours: refused with a reason.
  await InstagramThread.updateOne({ _id: thread._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3600_000) } });
  const late = await staff(`/api/instagram/threads/${thread._id}/messages`, { method: "POST", body: { text: "Hi again" } });
  assert.equal(late.status, 409);

  // Comments: rules on; "price?" matches "price", "priceless" does not.
  assert.ok(matchRule("Price?", [{ keyword: "price" }]));
  assert.equal(matchRule("priceless look", [{ keyword: "price" }]), null);
  await Settings.updateOne({}, { $set: { "instagram.commentReplies": true } });
  const comment = (id, text) => ({ object: "instagram", entry: [{ id: IG, time: Date.now(), changes: [{ field: "comments", value: { id, text, from: { id: "igsid-777", username: "neha.k" }, media: { id: "m1" } } }] }] });
  await instagramIn(comment("c-1", "Price?"));
  await instagramIn(comment("c-2", "Love this"));
  // No piece tagged on the post: the owner's reply as text with Shop now / Order on WhatsApp buttons.
  const privateReply = meta.requests.find((request) => request.body?.recipient?.comment_id === "c-1");
  const buttonReply = privateReply.body.message.attachment?.payload;
  assert.equal(buttonReply?.template_type, "button", JSON.stringify(privateReply.body));
  assert.equal(buttonReply.buttons[0].title, "Shop now");
  // The shop link carries the chat's marks and the link's own token (the link log).
  assert.match(buttonReply.buttons[0].url, /^https:\/\/store\.hanger\.test\/shop\?utm_source=instagram&utm_medium=dm&.*&cl=[\w-]{16}$/);
  assert.doesNotMatch(buttonReply.text, /https?:\/\//, "the link is the button, not in the text");
  assert.ok(meta.requests.find((request) => request.url === "/v24.0/c-1/replies"), "public reply under the comment");
  assert.equal(meta.requests.filter((request) => request.body?.recipient?.comment_id).length, 1, "only the keyword comment");
  const saved = await InstagramComment.findOne({ commentId: "c-1" });
  assert.equal(saved.privateReply.status, "sent");
  assert.equal(saved.publicReply.status, "sent");
  const comments = await staff("/api/instagram/comments");
  assert.equal(comments.data.comments.length, 2);
});
